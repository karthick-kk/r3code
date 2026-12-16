import { expect, open, test } from "nsh/test";
import { fileReviewCommentMarker, fileReviewCommentRecord, inferFenceLanguage, selectedEditorLines } from "./fileComments";

const quote = { id: "quote-1", startLine: 4, endLine: 2, text: "  " };
test("a zero-note file quote keeps the entire inclusive range, normalized line breaks and indentation", () => {
  const record = fileReviewCommentRecord(quote, "src/a[b].TS", "one\rtwo\r\n  three\n\nfive");
  expect(record).toEqual({ version: 1, kind: "review-comment", contextId: "review-comment_quote-1", label: "a b .TS L2 to L4",
    sectionId: "file:src/a[b].TS", sectionTitle: "File excerpt", filePath: "src/a[b].TS", startIndex: 1, endIndex: 3,
    rangeLabel: "L2 to L4", text: "", diff: "two\n  three\n", fenceLanguage: "ts" });
  expect(fileReviewCommentMarker(record)).toBe("[a b .TS L2 to L4](t3-context://v1/review-comment/review-comment_quote-1)");
});

test("file review fields obey the producer and wire UTF-16 limits, including surrogate boundaries", () => {
  const path = "p".repeat(249) + "🚀" + "p".repeat(1796) + "🚀/" + "a".repeat(199) + "🚀.TS";
  const cut = "\n… truncated …";
  const long = (limit: number) => "x".repeat(limit - cut.length - 1) + "🚀" + "y".repeat(100);
  const record = fileReviewCommentRecord({ ...quote, startLine: 1, endLine: 1, text: long(16_000) }, path, long(32_000));
  expect(record.sectionId).toBe("file:" + "p".repeat(249));
  expect(record.filePath).toBe(path.slice(0, 2047));
  expect(record.label).toBe("a".repeat(199));
  expect(record.fenceLanguage).toBe("ts");
  expect(record.text).toBe("x".repeat(16_000 - cut.length - 1) + cut);
  expect(record.diff).toBe("x".repeat(32_000 - cut.length - 1) + cut);
  expect(inferFenceLanguage("sample." + "a".repeat(63) + "🚀")).toBe("a".repeat(63));
  expect(inferFenceLanguage("x.bad format")).toBe("text");
  expect(inferFenceLanguage("x.bad`")).toBe("text");
});

test("editor ranges ignore carets, include partial lines, exclude a final column zero and span multiple selections", () => {
  const a = { line: 1, column: 2 };
  const b = { line: 3, column: 0 };
  expect(selectedEditorLines([{ anchor: a, head: a }], 4)).toBe(null);
  expect(selectedEditorLines([{ anchor: b, head: a }], 4)).toEqual({ startLine: 2, endLine: 3 });
  expect(selectedEditorLines([{ anchor: b, head: { ...b, column: 1 } }, { anchor: a, head: b }], 4)).toEqual({ startLine: 2, endLine: 4 });
});

const fixture = () => open("./FileQuoteFixture.tsx", { width: 900, height: 700 });
type App = Awaited<ReturnType<typeof fixture>>;
const records = (app: App) => JSON.parse(app.texts().find((s) => s.startsWith("Records: "))!.slice(9));
const action = "label:Quote selection in composer";

test("Shift-click in either direction quotes once at the caret; removing the marker drops its record", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("Set caret");
  await app.press("label:Select line 3");
  await app.keyboard.down("shift");
  await app.press("label:Select line 2");
  await app.keyboard.up("shift");
  await app.waitFor("text:L2 to L3");
  await app.press(action);
  expect(app.shows(action)).toBe(false);
  expect(app.shows("label:File comment")).toBe(false);
  expect(records(app).length).toBe(1);
  const record = records(app)[0];
  expect(record).toMatchObject({ kind: "review-comment", sectionId: "file:src/demo.ts", sectionTitle: "File excerpt", text: "", diff: "  beta\ngamma", startIndex: 1, endIndex: 2 });
  expect(app.texts()).toContain("Prompt: Explain " + fileReviewCommentMarker(record) + " please");
  await app.press("Remove marker");
  expect(records(app)).toEqual([]);
});

test("gutter and toolbar comments still work alongside a single-line quote in an unmounted composer", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("label:Select line 1");
  await app.press("label:Comment on selection");
  await app.type("label:Comment on lines L1", "Explain this");
  await app.press("label:Comment");
  await app.waitFor("label:File comment");
  expect(app.texts()).toContain("Prompt: Explain please");
  await app.press("label:Comment on line 3");
  await app.press(action);
  const [note, excerpt] = records(app);
  expect(note).toMatchObject({ sectionTitle: "File comment", text: "Explain this", rangeLabel: "L1" });
  expect(excerpt).toMatchObject({ sectionTitle: "File excerpt", text: "", rangeLabel: "L3", diff: "gamma" });
  expect(app.texts()).toContain("Prompt: Explain please " + fileReviewCommentMarker(excerpt) + " ");
  expect(app.count("label:File comment")).toBe(1);
  await app.press("label:Delete comment");
  expect(records(app)).toEqual([excerpt]);
});

test("no draft accepts a stale selection after a thread, file, source or editor mode change", async () => {
  const app = await fixture();
  await app.press("label:Select line 1");
  expect(app.enabled(action)).toBe(false);
  await app.press("Open chat");
  expect(app.shows(action)).toBe(false);
  await app.press("label:Select line 2");
  await app.press("Switch file");
  await app.waitFor("label:Select line 2");
  expect(app.shows(action)).toBe(false);
  await app.press("label:Select line 1");
  await app.press("External edit");
  await app.waitFor("text:new first");
  expect(app.shows(action)).toBe(false);
  await app.press("label:Select line 1");
  await app.press("label:Edit file");
  expect(app.shows(action)).toBe(false);
  await app.press("label:Done editing");
  await app.press("label:Select line 2");
  await app.press(action);
  expect(records(app)[0]).toMatchObject({ filePath: "other.ts", diff: "new second" });
});

test("dragging across full-file rows quotes the indexed text beyond the truncated preview", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("Full text");
  await app.waitFor("label:Select line 3");
  await app.drag("label:Select line 3", { y: -20 });
  await app.waitFor("text:L2 to L3");
  await app.press(action);
  expect(records(app)[0]).toMatchObject({ filePath: "large.txt", diff: "second\nthird" });
});

test("Shift-click spans recycled list cells after scrolling; Escape cancels without adding anything", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("Many rows");
  await app.waitFor("text:row 1");
  await app.press("label:Select line 1");
  await app.waitFor(action);
  await app.keyboard.press("escape");
  await app.waitFor(action, { state: "gone" });
  expect(records(app)).toEqual([]);
  await app.press("label:Select line 3");
  await app.scroll("id:File preview", 5000);
  await app.waitFor("text:row 250");
  await app.keyboard.down("shift");
  await app.press("label:Select line 250");
  await app.keyboard.up("shift");
  await app.press(action);
  const record = records(app)[0];
  expect(record.rangeLabel).toBe("L3 to L250");
  expect(record.diff.split("\n").at(-1)).toBe("row 250");
});

test("hiding a tab dismisses the selection but preserves a range comment in progress", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("Show tab");
  await app.press("label:Select line 1");
  await app.press("Hide tab");
  await app.press("Show tab");
  expect(app.shows(action)).toBe(false);
  await app.press("label:Comment on line 1");
  await app.keyboard.down("shift");
  await app.press("label:Comment on line 2");
  await app.keyboard.up("shift");
  await app.type("label:Comment on lines L1 to L2", "keep me");
  await app.press("Hide tab");
  expect(app.shows(action)).toBe(false);
  await app.press("Show tab");
  await app.press(action);
  expect(records(app)[0]).toMatchObject({ sectionTitle: "File comment", text: "keep me", diff: "alpha\n  beta" });
  expect(app.shows("label:File comment")).toBe(true);
});

test("an editor highlight quotes the latest edit, not the original disk contents", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("label:Edit file");
  await app.type("label:Edit src/demo.ts", "new ");
  await app.keyboard.press("mod+a");
  await app.waitFor(action);
  await app.press(action);
  expect(records(app)[0]).toMatchObject({ rangeLabel: "L1 to L4", diff: "new alpha\n  beta\ngamma\ndelta" });
  expect(app.shows(action)).toBe(false);
});

test("Quote with a note inserts at the caret and deleting that annotation removes its marker", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("Set caret");
  await app.press("label:Comment on line 2");
  await app.type("label:Comment on lines L2", "  why?  ");
  await app.press(action);
  await app.waitFor("label:File comment");
  const [note] = records(app);
  expect(note).toMatchObject({ sectionTitle: "File comment", text: "why?", diff: "  beta", rangeLabel: "L2" });
  expect(app.texts()).toContain("Prompt: Explain " + fileReviewCommentMarker(note) + " please");
  await app.press("label:Delete comment");
  expect(records(app)).toEqual([]);
  expect(app.texts()).toContain("Prompt: Explain please");
});

test("a quote with a note cannot follow an external edit into the new source", async () => {
  const app = await fixture();
  await app.press("Open chat");
  await app.press("label:Comment on line 2");
  await app.type("label:Comment on lines L2", "stale");
  await app.press("External edit");
  await app.waitFor("text:new second");
  expect(app.shows(action)).toBe(false);
  expect(records(app)).toEqual([]);
  await app.press("label:Select line 2");
  await app.press(action);
  expect(records(app)[0]).toMatchObject({ text: "", diff: "new second" });
});
