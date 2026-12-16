import { expect, test } from "nsh/test";
import { fileReviewCommentRecord } from "../files/fileComments";
import { reviewCommentRecord, restoreDiffComments } from "../diff/diffComments";
import { parseStoredEntries } from "./promptStash";
import {
  attachExtraContext, attachPullRequest, attachedExtraContexts, attachedPullRequests, chipsFor, clearSendContext,
  contextDetailFor, contextMarker, detachPullRequest, extraContextMarker, inlineContextIds, mergeSavedContexts,
  pullRequestContextRecord, pullRequestMarker, readSavedContexts, rememberMention, removeMentionToken,
  removeReviewCommentReference, restoreContextRecords, restorePastedContexts, sendContextFor, sendExtrasFor,
  settleSendContext, takeContextRecords, textWithMarkers, threadContextRecord, toComposerContextId,
} from "./contextChips";

const pr = { number: 12, title: "Fix the queue", url: "https://github.com/acme/app/pull/12", headBranch: "fix/queue", baseBranch: "main", state: "open", isDraft: false };

test("a pull request becomes a review-comment record whose id is a safe slug with a digest", () => {
  const record = pullRequestContextRecord(pr);
  expect(record.kind).toBe("review-comment");
  expect(record.label).toBe("#12");
  expect(record.sectionId).toBe("pull-request:12");
  expect(record.pullRequest).toMatchObject({ number: 12, headBranch: "fix/queue", baseBranch: "main", state: "open" });
  expect(record.text).toContain("The pull request is #12, titled `Fix the queue`");
  expect(record.contextId).toMatch(/^[a-z0-9_-]{1,128}$/i);
  expect(pullRequestContextRecord(pr).contextId).toBe(record.contextId);
  expect(toComposerContextId("plain_id-1")).toBe("plain_id-1");
  expect(pullRequestContextRecord({ ...pr, url: "https://gitlab.com/a/b/-/merge_requests/3" }).text).toContain("The merge request is");
});

test("attached references ride the send as context records plus a marker appended to the text", () => {
  attachPullRequest("t1", pr);
  attachPullRequest("t1", pr);
  const { records, markers } = sendContextFor("t1");
  expect(records.length).toBe(1);
  expect(markers).toBe(contextMarker("review-comment", records[0]!.contextId, "#12"));
  expect(markers.startsWith("[#12](t3-context://v1/review-comment/")).toBe(true);
  expect(textWithMarkers("look at this", markers)).toBe(`look at this ${markers}`);
  expect(textWithMarkers("", markers)).toBe(markers);
  expect(sendExtrasFor("t1").context?.records.length).toBe(1);
  expect(chipsFor("t1", "")[0]).toMatchObject({ kind: "pull-request", label: "#12", detail: "Fix the queue" });
  detachPullRequest("t1", records[0]!.contextId);
  expect(sendExtrasFor("t1")).toEqual({});
  attachPullRequest("t1", pr);
  clearSendContext("t1");
  expect(chipsFor("t1", "")).toEqual([]);
});

test("file and skill mentions show as chips only while the prompt still names them", () => {
  rememberMention("t2", "@src/app.ts", "file");
  rememberMention("t2", "$review", "skill");
  expect(chipsFor("t2", "see @src/app.ts and $review please").map((chip) => [chip.kind, chip.label])).toEqual([["file", "app.ts"], ["skill", "review"]]);
  expect(chipsFor("t2", "see @src/app.ts").map((chip) => chip.label)).toEqual(["app.ts"]);
  expect(removeMentionToken("see @src/app.ts and more", "@src/app.ts")).toBe("see and more");
  expect(removeMentionToken("$review", "$review")).toBe("");
  expect(chipsFor(undefined, "x")).toEqual([]);
});

test("an attachment chip is appended once, removed with its attachment, and becomes a context record on send", async () => {
  const { appendAttachmentReference, attachmentContextRecords, removeAttachmentReference } = await import("./contextChips");
  const item = { id: "a1", kind: "image" as const, name: "shot.png", mimeType: "image/png", sizeBytes: 10, uploadedId: "up-1" };
  const once = appendAttachmentReference("look", item);
  expect(once).toBe("look [shot.png](t3-context://v1/image/image_a1) ");
  expect(appendAttachmentReference(once, item)).toBe(once);
  expect(attachmentContextRecords(once, [item])).toEqual([{ version: 1, contextId: "image_a1", kind: "image", label: "shot.png", attachmentId: "up-1", name: "shot.png", mimeType: "image/png", sizeBytes: 10 }]);
  expect(removeAttachmentReference(once, item)).toBe("look ");
});

test("saved review comments and context records are read back and merged without replacing live ones", () => {
  const saved = readSavedContexts(JSON.stringify({
    extras: { t1: [{ ...threadContextRecord({ environmentId: "env", threadId: "thread" }, "Old"), contextId: "ctx_saved_thread" }, { kind: "bogus" }], bad: "x" },
    referenced: { t1: [{ ...pullRequestContextRecord(pr), contextId: "ctx_saved_pr" }] },
  }));
  expect(Object.keys(saved.extras)).toEqual(["t1"]);
  expect(saved.extras.t1).toHaveLength(1);
  mergeSavedContexts(saved);
  mergeSavedContexts(saved);
  expect(attachedExtraContexts("t1").map((record) => record.contextId)).toEqual(["ctx_saved_thread"]);
  expect(attachedPullRequests("t1").map((record) => record.contextId)).toEqual(["ctx_saved_pr"]);
  expect(readSavedContexts("not json")).toEqual({ extras: {}, referenced: {} });
});

const excerpt = (id: string, text = "") => fileReviewCommentRecord(
  { id, startLine: 2, endLine: 3, text }, "src/#12.ts", "skip\r\n  const x = '🍵';\r\n\nlast",
);

test("a draft recovers excerpts in either bucket and only validated PR metadata makes a PR chip", () => {
  const quote = excerpt("old-bucket");
  const other = excerpt("new-bucket");
  const reference = pullRequestContextRecord(pr);
  const bad = { version: 1, kind: "review-comment", contextId: "bad", label: "#9" };
  const saved = readSavedContexts(JSON.stringify({
    extras: { mixed: [other, reference, other] },
    referenced: { mixed: [quote, bad, { ...reference, contextId: "bad-pr", pullRequest: {} }, { ...quote, contextId: "bad-quote", diff: 3 }] },
  }));
  mergeSavedContexts(saved);
  mergeSavedContexts(saved);
  expect(attachedExtraContexts("mixed")).toEqual([other, quote]);
  expect(attachedPullRequests("mixed")).toEqual([reference]);
  expect(chipsFor("mixed", "").map((chip) => chip.detail)).toEqual([pr.title]);
  expect(contextDetailFor("mixed", quote.kind, quote.label)).toBe("src/#12.ts L2 to L3");
  expect(inlineContextIds.has(quote.contextId)).toBe(true);
  const marker = extraContextMarker(quote);
  expect(settleSendContext("mixed", marker, inlineContextIds)).toBe(pullRequestMarker(reference));
  expect(sendExtrasFor("mixed").context?.records).toEqual([reference, quote]);
  expect(restorePastedContexts("pasted", marker + " " + marker)).toBe(1);
  expect(restorePastedContexts("pasted", marker)).toBe(0);
  expect(chipsFor("pasted", marker)).toEqual([]);
  expect(attachedExtraContexts("pasted")).toEqual([quote]);
  expect(settleSendContext("pasted", "deleted", inlineContextIds)).toBe("");
  expect(sendExtrasFor("pasted")).toEqual({});
});

test("an older saved record never overwrites a live quote or its paste lookup", () => {
  const live = excerpt("live");
  attachExtraContext("live", live);
  mergeSavedContexts(readSavedContexts(JSON.stringify({ extras: { live: [{ ...live, diff: "outdated" }] } })));
  restoreContextRecords("live", [{ ...live, diff: "stale stash" }]);
  const token = extraContextMarker(live);
  expect(restorePastedContexts("copy", token.replace("/review-comment/", "/terminal/"))).toBe(0);
  expect(restorePastedContexts("copy", token)).toBe(1);
  expect(sendExtrasFor("copy").context?.records).toEqual([live]);
});

test("stash restores a quote, a note, a diff selection and a PR; only unplaced annotations append on send", () => {
  const quote = excerpt("stashed");
  const note = excerpt("note", "Look here");
  const diff = reviewCommentRecord({ id: "diff", path: "src/#12.ts", side: "new", start: 0, end: 0, text: "Why?" }, "@@ -0,0 +1,1 @@\n+new\n", "Changes")!;
  const reference = pullRequestContextRecord(pr);
  const prompt = extraContextMarker(quote) + " " + pullRequestMarker(reference);
  attachExtraContext("before", quote);
  attachExtraContext("before", note);
  attachExtraContext("before", diff);
  attachPullRequest("before", pr);
  const records = takeContextRecords("before");
  expect(sendExtrasFor("before")).toEqual({});
  inlineContextIds.delete(quote.contextId);
  const stash = parseStoredEntries(JSON.stringify([{ id: "one", createdAt: "now", prompt, records }]))[0]!;
  restoreContextRecords("after", stash.records!);
  restoreContextRecords("after", stash.records!);
  expect(chipsFor("after", prompt).map((chip) => chip.id)).toEqual([reference.contextId]);
  expect(attachedExtraContexts("after")).toEqual([quote, note, diff]);
  expect(restoreDiffComments(attachedExtraContexts("after"), (path) => "file:" + path).map((comment) => comment.id)).toEqual([diff.contextId]);
  expect(settleSendContext("after", prompt, inlineContextIds)).toBe(extraContextMarker(note) + " " + extraContextMarker(diff));
  expect(sendExtrasFor("after").context?.records).toEqual([reference, quote, note, diff]);
  expect(restorePastedContexts("elsewhere", extraContextMarker(diff) + " " + prompt)).toBe(3);
  expect(attachedPullRequests("elsewhere")).toEqual([reference]);
  expect(attachedExtraContexts("elsewhere")).toEqual([diff, quote]);
  expect(settleSendContext("elsewhere", "removed", inlineContextIds)).toBe("");
  expect(sendExtrasFor("elsewhere")).toEqual({});
  expect(settleSendContext("after", "deleted quote " + pullRequestMarker(reference), inlineContextIds)).toBe(extraContextMarker(note) + " " + extraContextMarker(diff));
  expect(attachedExtraContexts("after")).toEqual([note, diff]);
});

test("a quoted note stays inline through stash and saved draft without adding draft fields to the send", () => {
  const note = excerpt("quoted-note", "A note");
  const marker = extraContextMarker(note);
  const otherMarker = extraContextMarker(excerpt("same-label"));
  attachExtraContext("q", note, true);
  const records = takeContextRecords("q");
  restoreContextRecords("q-stash", JSON.parse(JSON.stringify(records)));
  mergeSavedContexts(readSavedContexts(JSON.stringify({ extras: { "q-restart": records } })));
  for (const id of ["q-stash", "q-restart"]) {
    expect(attachedExtraContexts(id)).toEqual([note]);
    expect(settleSendContext(id, marker.replace(note.label, "renamed"), inlineContextIds)).toBe("");
    expect(sendExtrasFor(id).context?.records).toEqual([note]);
    expect(settleSendContext(id, otherMarker, inlineContextIds)).toBe("");
    expect(sendExtrasFor(id)).toEqual({});
  }
  expect(removeReviewCommentReference(marker + " " + otherMarker + " " + marker + " ", note.contextId)).toBe(otherMarker);
});
