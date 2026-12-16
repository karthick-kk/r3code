import { expect, test } from "nsh/test";
import { attachmentFileFromPath, attachmentUploadLimit, FILE_CHANGED, MAX_DIRECT_FILE_BYTES, MAX_FILE_BYTES, MAX_IMAGE_BYTES, progressUploadBody, type AttachmentFileSystem } from "./backend/attachments";
import { addAttachment, addAttachmentPath, applyConfigEventForTest, applyThreadEventForTest, attachmentCapabilities, composerDraft, createThread, draftAttachmentFile, draftAttachments, findDraftAttachmentByContextId, openThread, readMessage, removeAttachment, requestBackend, setAttachmentIOForTest, setBackendStatusForTest, setRequestBackendForTest, threadMessagesFor, uploadedDraftAttachments, withThreadScope } from "./store";
import { attachmentContextId } from "./components/composer/contextChips";
import { fileAttachmentCapabilityBlockReason, pastedTextFits } from "./components/composer/attachmentIntake";
import { splitAttachments } from "./components/thread/mediaLayout";

const MiB = 1024 * 1024;
const local = "ws://127.0.0.1:3773/ws";
const selected = "/private/example/secret-folder/clip.mov";
const size = 50 * MiB + 17;
const offer = { maxUploadBytes: 2 * 1024 * MiB };

function fakeFiles(bytes = size) {
  const info = { size: bytes, mtimeMs: 10, isFile: () => true };
  const reads: [number, number][] = [];
  const chunk = new Uint8Array(MiB);
  let whole = 0;
  const files: AttachmentFileSystem = {
    stat: async () => ({ ...info }),
    readFile: async () => { whole++; if (bytes > MiB) throw new Error("whole-file read"); return new Uint8Array(bytes); },
    readFileRange: async (path, offset, length) => {
      if (path !== selected) throw new Error("unexpected file");
      reads.push([offset, length]);
      return chunk.subarray(0, length);
    },
  };
  return { files, info, reads, whole: () => whole };
}

test("only an advertised direct route and a range-capable host lift the legacy limit", () => {
  const { files } = fakeFiles();
  for (const url of [local, "wss://localhost/ws", "ws://[::1]:3773/ws", "ws://100.101.102.103/ws", "ws://[fd7a:115c:a1e0::1]/ws", "wss://desk.tail1234.ts.net/ws"]) {
    expect(attachmentUploadLimit(url, offer, [], files)).toBe(MAX_DIRECT_FILE_BYTES);
  }
  for (const url of ["ws://desk/ws", "ws://192.168.1.10/ws", "wss://public.example/ws", "wss://desk.ts.net.invalid/ws", "ws://100.128.1.1/ws", "bad URL"]) {
    expect(attachmentUploadLimit(url, offer, [], files)).toBe(MAX_FILE_BYTES);
  }
  const peer = { ...offer, tailscalePeer: true };
  expect(attachmentUploadLimit("ws://desk/ws", peer, [], files)).toBe(MAX_DIRECT_FILE_BYTES);
  expect(attachmentUploadLimit("ws://desk/ws", { ...offer, tailscalePeer: "true" }, [], files)).toBe(MAX_FILE_BYTES);
  expect(attachmentUploadLimit(local, peer, [{ url: local, relay: {} }], files)).toBe(MAX_FILE_BYTES);
  expect(attachmentUploadLimit(local, peer, [{ url: "ws://localhost:3773/ws", ssh: { localPort: 3773 } }], files)).toBe(MAX_FILE_BYTES);
  expect(attachmentUploadLimit("ws://localhost/tunnel/ws", peer, [], files)).toBe(MAX_FILE_BYTES);
  expect(attachmentUploadLimit(local, null, [], files)).toBe(0);
  expect(attachmentUploadLimit(local, { maxUploadBytes: Infinity }, [], files)).toBe(0);
  expect(attachmentUploadLimit(local, { maxUploadBytes: 17 }, [], files)).toBe(17);
  expect(attachmentUploadLimit(local, { maxUploadBytes: size }, [], files)).toBe(size);
  expect(attachmentUploadLimit(local, { maxUploadBytes: 4 * 1024 * MiB }, [], files)).toBe(MAX_DIRECT_FILE_BYTES);
  delete files.readFileRange;
  expect(attachmentUploadLimit(local, peer, [], files)).toBe(MAX_FILE_BYTES);
});

test("stat gates images, 50 MiB, the server's exact limit and 2 GiB before any whole-file read", async () => {
  for (const [path, bytes, limit] of [[selected, 0, size], [selected, size, size - 1], [selected, MAX_DIRECT_FILE_BYTES + 1, MAX_DIRECT_FILE_BYTES + 1], ["/a.png", MAX_IMAGE_BYTES + 1, size], ["/a.heic", size, size]] as const) {
    const fake = fakeFiles(bytes);
    await expect(attachmentFileFromPath(path, limit, fake.files)).rejects.toThrow();
    expect(fake.whole()).toBe(0);
    expect(fake.reads).toEqual([]);
  }
  const boundary = fakeFiles(MAX_FILE_BYTES);
  await expect(attachmentFileFromPath(selected, size, boundary.files)).rejects.toThrow("whole-file read");
  expect(boundary.whole()).toBe(1);
  for (const bytes of [MAX_FILE_BYTES + 1, MAX_DIRECT_FILE_BYTES]) {
    const fake = fakeFiles(bytes);
    const source = await attachmentFileFromPath(`file://${selected}`, bytes, fake.files);
    expect(source.size).toBe(bytes);
    expect("readRange" in source).toBe(true);
    expect(JSON.stringify(source)).not.toContain("secret-folder");
    expect(fake.whole()).toBe(0);
    expect(fake.reads).toEqual([]);
  }
  const legacy = fakeFiles();
  delete legacy.files.readFileRange;
  await expect(attachmentFileFromPath(selected, size, legacy.files)).rejects.toThrow("50 MB");
  expect(legacy.whole()).toBe(0);
  const small = fakeFiles(3);
  delete small.files.readFileRange;
  const file = await attachmentFileFromPath(selected, size, small.files);
  expect(file instanceof File).toBe(true);
  expect(file.size).toBe(3);
  expect(small.whole()).toBe(1);
});

test("a changed size, mtime, missing tail or cancellation never hands the affected bytes to fetch", async () => {
  for (const change of ["mtime", "size", "short", "before"]) {
    const { files, info } = fakeFiles();
    let count = 0;
    files.readFileRange = async (_, _offset, length) => {
      count++;
      if (change === "mtime") info.mtimeMs++;
      if (change === "size") info.size++;
      return new Uint8Array(change === "short" ? length - 1 : length);
    };
    const source = await attachmentFileFromPath(selected, size, files);
    if (change === "before") info.mtimeMs++;
    const progress: number[] = [];
    const reader = progressUploadBody(source, (n) => progress.push(n)).getReader();
    await expect(reader.read()).rejects.toThrow(FILE_CHANGED);
    expect(count).toBe(change === "before" ? 0 : 1);
    expect(progress).toEqual([]);
  }
  const { files } = fakeFiles();
  const controller = new AbortController();
  let started!: () => void;
  const reading = new Promise<void>((resolve) => { started = resolve; });
  let finish!: (bytes: Uint8Array) => void;
  files.readFileRange = () => new Promise((resolve) => { finish = resolve; started(); });
  const source = await attachmentFileFromPath(selected, size, files);
  const seen: number[] = [];
  const reader = progressUploadBody(source, (n) => seen.push(n), { signal: controller.signal }).getReader();
  const pending = reader.read();
  await reading;
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  finish(new Uint8Array(MiB));
  await Promise.resolve();
  expect(seen).toEqual([]);
});

function configure(maxUploadBytes: number) {
  applyConfigEventForTest({ type: "snapshot", config: { environment: { environmentId: "test", label: "Fake", capabilities: { attachmentUploads: true, fileAttachments: { maxUploadBytes } } } } });
}

async function withUpload(files: AttachmentFileSystem, transport: typeof fetch, run: (calls: { method: string; payload: unknown }[]) => Promise<void>) {
  const calls: { method: string; payload: unknown }[] = [];
  setAttachmentIOForTest({ files, fetch: transport });
  setRequestBackendForTest(async (method, payload) => {
    calls.push({ method, payload });
    return { attachmentId: "server-id", relativeUrl: "/api/attachments/upload/signed" };
  });
  setBackendStatusForTest("connected", local);
  configure(size);
  createThread(null);
  try { await run(calls); }
  finally {
    for (const item of draftAttachments()) removeAttachment(item.id);
    setBackendStatusForTest("disconnected");
    setRequestBackendForTest(null);
    setAttachmentIOForTest(null);
  }
}

test("the store streams on demand, deduplicates, keeps paths private, and caps only chat wire records", async () => {
  const fake = fakeFiles();
  const progress: number[] = [];
  let total = 0;
  let target = "";
  await withUpload(fake.files, async (url, init) => {
    target = String(url);
    const reader = (init!.body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      progress.push(draftAttachments()[0]!.progress ?? 0);
    }
    return new Response("");
  }, async (calls) => {
    expect(attachmentCapabilities().maxFileBytes).toBe(size);
    expect(withThreadScope("saved:other:t", () => attachmentCapabilities().maxFileBytes)).toBe(MAX_FILE_BYTES);
    await expect(addAttachment({ name: "pasted.txt", type: "text/plain", size } as File)).rejects.toThrow("50 MB");
    await addAttachmentPath(selected);
    await addAttachmentPath(selected);
    expect(target).toBe("http://127.0.0.1:3773/api/attachments/upload/signed");
    expect(total).toBe(size);
    expect(fake.whole()).toBe(0);
    expect(fake.reads.length).toBe(51);
    expect(fake.reads.every(([offset, length], i) => offset === i * MiB && length === Math.min(MiB, size - offset))).toBe(true);
    expect(progress.at(-1)).toBe(1);
    expect(progress.every((value, i) => i === 0 || value >= progress[i - 1]!)).toBe(true);
    expect(new Set(progress).size > 10).toBe(true);
    const [item] = draftAttachments();
    expect(draftAttachments().length).toBe(1);
    expect(item).toMatchObject({ name: "clip.mov", sizeBytes: size, mimeType: "video/quicktime", status: "uploaded" });
    expect(draftAttachmentFile(item!.id)).toBe(undefined);
    expect(findDraftAttachmentByContextId(attachmentContextId("file", item!.id), "outside")).toBe(undefined);
    expect(fileAttachmentCapabilityBlockReason({ known: true, supported: true, files: [item!], maxFileBytes: size })).toBeNull();
    expect(calls.filter((c) => c.method === "attachments.createUploadUrl").map((c) => c.payload)).toEqual([{ type: "file", name: "clip.mov", mimeType: "video/quicktime", sizeBytes: size }]);
    const attachments = uploadedDraftAttachments(openThread()!.id);
    const encoded = [{ ...attachments[0], sizeBytes: MAX_FILE_BYTES, fullSizeBytes: size }];
    await requestBackend("orchestration.launchThread", { initialMessage: { attachments } });
    await requestBackend("orchestration.dispatchCommand", { type: "message.dispatch", attachments });
    await requestBackend("orchestration.dispatchCommand", { type: "runtime-request.respond", attachmentsByQuestionId: { answer: attachments } });
    expect(calls.slice(-3).map((c) => c.payload)).toEqual([{ initialMessage: { attachments: encoded } }, { type: "message.dispatch", attachments: encoded }, { type: "runtime-request.respond", attachmentsByQuestionId: { answer: encoded } }]);
    expect(JSON.stringify([calls, draftAttachments(), composerDraft()])).not.toContain("secret-folder");
    expect(attachments[0]!.sizeBytes).toBe(size);
    const message = readMessage({ id: "m", role: "user", text: "test", attachments: encoded });
    expect(message!.attachments).toEqual(attachments);
    const id = openThread()!.id;
    applyThreadEventForTest(id, { kind: "event", event: { type: "turn-item.updated", payload: { id: "turn", type: "user_message", messageId: "turn-only", text: "sent", attachments: encoded } } });
    expect(threadMessagesFor(id).find((m) => m.id === "turn-only")?.attachments).toEqual(attachments);
    const media = splitAttachments(message!.attachments!);
    expect(media.files).toEqual(attachments);
    expect(media.videos.length).toBe(0);
    const { downloadAttachment } = await import("./components/thread/MessageMedia");
    let loaded = false;
    await downloadAttachment(media.files[0]!, async () => { loaded = true; return new Blob([]); }, async () => {});
    expect(loaded).toBe(false);
  });
});

test("losing the large-file capability aborts the stream and releases its ticket", async () => {
  const fake = fakeFiles();
  let aborted = false;
  await withUpload(fake.files, async (_, init) => {
    const reader = (init!.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    configure(MAX_FILE_BYTES);
    aborted = init!.signal!.aborted;
    await reader.read();
    return new Response("");
  }, async (calls) => {
    await expect(addAttachmentPath(selected)).rejects.toThrow();
    expect(aborted).toBe(true);
    expect(fake.reads.length).toBe(1);
    expect(draftAttachments()[0]!.status).toBe("ready");
    expect(calls.some((c) => c.method === "attachments.delete")).toBe(true);
    expect(JSON.stringify(draftAttachments())).not.toContain("rangeFile");
  });
});

test("only streamed files can use the increased limit; clipboard size counts UTF-8 bytes", () => {
  const text = "a".repeat(32 * 1024 - 1) + "🙂";
  expect(pastedTextFits(text, 32 * 1024 + 3)).toBe(true);
  expect(pastedTextFits(text, 32 * 1024 + 2)).toBe(false);
  expect(pastedTextFits("a".repeat(MAX_FILE_BYTES + 1), MAX_DIRECT_FILE_BYTES)).toBe(false);
});

test("a cancelled reader does not prefetch or report more progress", async () => {
  const fake = fakeFiles(MAX_DIRECT_FILE_BYTES);
  const source = await attachmentFileFromPath(selected, MAX_DIRECT_FILE_BYTES, fake.files);
  const seen: number[] = [];
  const reader = progressUploadBody(source, (fraction) => seen.push(fraction)).getReader();
  await Promise.resolve();
  expect(fake.reads.length).toBe(0);
  await reader.read();
  await reader.cancel();
  expect(fake.reads).toEqual([[0, MiB]]);
  expect(seen).toEqual([MiB / MAX_DIRECT_FILE_BYTES]);
});

test("a modified path must be selected again and fills the existing chip instead of duplicating it", async () => {
  const fake = fakeFiles();
  let attempts = 0;
  await withUpload(fake.files, async (_, init) => {
    const reader = (init!.body as ReadableStream<Uint8Array>).getReader();
    if (++attempts === 1) fake.info.mtimeMs++;
    while (!(await reader.read()).done) { /* consume without buffering */ }
    return new Response("");
  }, async () => {
    await expect(addAttachmentPath(selected)).rejects.toThrow(FILE_CHANGED);
    const first = draftAttachments()[0]!;
    expect(first.status).toBe("failed");
    expect(first.error).toContain("Choose this file again");
    expect(fake.reads.length).toBe(0);
    await addAttachmentPath(selected);
    expect(draftAttachments().length).toBe(1);
    expect(draftAttachments()[0]).toMatchObject({ id: first.id, status: "uploaded" });
  });
});

test("the last range ends at 2 GiB without wrapping a signed 32-bit offset", async () => {
  // Every mock range is a view of the same 1 MiB buffer; never allocate a 2 GiB fixture.
  const fake = fakeFiles(MAX_DIRECT_FILE_BYTES);
  const source = await attachmentFileFromPath(selected, MAX_DIRECT_FILE_BYTES, fake.files);
  const progress: number[] = [];
  const reader = progressUploadBody(source, (fraction) => progress.push(fraction)).getReader();
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
  }
  expect(bytes).toBe(2 ** 31);
  expect(fake.reads.length).toBe(2048);
  expect(fake.reads.at(-1)).toEqual([2 ** 31 - MiB, MiB]);
  expect(fake.whole()).toBe(0);
  expect(progress.length).toBe(21);
  expect(progress.at(-1)).toBe(1);
});

test("removing the draft before the ticket arrives discards it without starting a range read", async () => {
  const fake = fakeFiles();
  let fetched = false;
  await withUpload(fake.files, async () => { fetched = true; return new Response(""); }, async () => {
    let minted!: (ticket: unknown) => void;
    let start!: () => void;
    const requested = new Promise<void>((resolve) => { start = resolve; });
    const deleted: unknown[] = [];
    setRequestBackendForTest(async (method, payload) => {
      if (method === "attachments.createUploadUrl") return new Promise((resolve) => { minted = resolve; start(); });
      if (method === "attachments.delete") deleted.push(payload);
    });
    const upload = addAttachmentPath(selected);
    await requested;
    const [draft] = draftAttachments();
    expect(JSON.stringify(draft)).not.toContain("secret-folder");
    expect(JSON.stringify(draft)).not.toContain("rangeFile");
    removeAttachment(draft!.id);
    minted({ attachmentId: "late-ticket", relativeUrl: "/api/attachments/upload/signed" });
    await expect(upload).rejects.toThrow("cancelled");
    expect(deleted).toEqual([{ attachmentId: "late-ticket" }]);
    expect(fetched).toBe(false);
    expect(fake.reads.length).toBe(0);
    expect(draftAttachments().length).toBe(0);
  });
});
