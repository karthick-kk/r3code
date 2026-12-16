import { expect, test } from "nsh/test";
import { fileReviewCommentRecord } from "../files/fileComments";
import { attachExtraContext, attachPullRequest, attachedPullRequests, extraContextMarker, inlineContextIds, pullRequestContextRecord, pullRequestMarker, replyPrompt, sendContextFor, sendExtrasFor, settleSendContext, textWithMarkers, type ResponseContextRecord } from "./contextChips";

const pr = { number: 12, title: "Fix login", url: "https://github.com/o/r/pull/12", headBranch: "fix", baseBranch: "main", state: "open" as const, isDraft: false };

test("replying attaches one bounded response and preserves the draft", () => {
  const source = { environmentId: "env", threadId: "thread", messageId: "first", itemId: "item-1", body: "  " + "x".repeat(299) + "💡 tail",
    subagents: [{ environmentId: "remote", threadId: "helper", title: "Helper [result]" }] };
  const prompt = replyPrompt("thread", "My draft", source);
  const initial = sendExtrasFor("thread").context?.records[0] as ResponseContextRecord;
  expect(initial.citation.text).toBe("x".repeat(299));
  expect(initial.itemId).toBe("item-1");
  expect(initial.subagents).toEqual([{ environmentId: "remote", threadId: "helper", title: "Helper result" }]);
  expect(replyPrompt("thread", prompt, source)).toBe(prompt);
  const replaced = replyPrompt("thread", prompt, { ...source, messageId: "second", itemId: "item-2", body: "Another response" });
  const records = sendExtrasFor("thread").context?.records as ResponseContextRecord[];
  expect(records.map((record) => record.itemId)).toEqual(["item-2"]);
  expect(replaced).toBe(`${extraContextMarker(records[0]!)} My draft`);
  expect(settleSendContext("thread", replaced, inlineContextIds)).toBe("");
  expect(settleSendContext("thread", "My draft", inlineContextIds)).toBe("");
  expect(sendExtrasFor("thread").context).toBe(undefined);
});

test("an inline pull request token sends its marker once, as the prompt holds it, with its record", () => {
  attachPullRequest("t1", pr);
  const record = pullRequestContextRecord(pr);
  const prompt = `review ${pullRequestMarker(record)} please`;
  const missing = settleSendContext("t1", prompt, new Set([record.contextId]));
  expect(missing).toBe("");
  expect(textWithMarkers(prompt, missing)).toBe(prompt);
  expect(attachedPullRequests("t1").map((item) => item.contextId)).toEqual([record.contextId]);
});

test("deleting the token drops the reference from the send", () => {
  attachPullRequest("t2", pr);
  const record = pullRequestContextRecord(pr);
  expect(settleSendContext("t2", "review please", new Set([record.contextId]))).toBe("");
  expect(attachedPullRequests("t2")).toEqual([]);
});

test("normal dispatch and the side chat context carry the same file review and PR exactly once", async () => {
  const store = await import("../../store");
  const id = "thread:quoted-send";
  const time = new Date().toISOString();
  const commands: unknown[] = [];
  store.setRequestBackendForTest(async (method, payload) => {
    if (method === "orchestration.dispatchCommand") commands.push(payload);
    return {};
  });
  try {
    store.setBackendStatusForTest("connected");
    store.applyConfigEventForTest({ type: "snapshot", config: { providers: [
      { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "gpt-6.1-sol", name: "GPT" }] },
    ] } });
    store.applyShellEventForTest({ kind: "snapshot", snapshot: {
      projects: [{ id: "p", title: "Demo", workspaceRoot: "/demo", createdAt: time, updatedAt: time }],
      threads: [{ id, projectId: "p", title: "Demo", creationSource: "web", providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-6.1-sol" }, status: "completed", createdAt: time, updatedAt: time }],
    } });
    store.openThreadById(id);
    store.setSelectedModel("codex", "gpt-6.1-sol");
    const quote = fileReviewCommentRecord({ id: "exact", startLine: 1, endLine: 2, text: "  Here  " }, "src/a.ts", "  x\r\ny  \n");
    const reference = pullRequestContextRecord(pr);
    attachExtraContext(id, quote, true);
    attachPullRequest(id, pr);
    const draft = "Explain " + extraContextMarker(quote) + " please";
    store.setComposerDraft(draft);
    const text = textWithMarkers(draft, settleSendContext(id, draft, inlineContextIds));
    const context = { version: 1, records: [reference, quote] };
    expect(text).toBe(draft + " " + pullRequestMarker(reference));
    expect(sendContextFor(id, text)).toEqual(context);
    expect(sendContextFor(id, "no markers")).toBe(undefined);
    store.sendDraft({ text });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "message.dispatch", text, context });
    expect(store.threadMessages().find((item) => item.role === "user")?.context).toEqual(context);
  } finally {
    store.setRequestBackendForTest(null);
  }
});
