// Snapshot/stream examples for the T3 Code (MIT) terminal protocol.
import { expect, test } from "nsh/test";
import { createTerminalReplay } from "./terminalReplay";

const observe = { threadId: "t", terminalId: "term-1" };
const attach = { ...observe, cwd: "/work", resume: true };
const bounded = { maxHistoryBytes: 512 * 1024 };
const full = (history: string, sequence = 1, sessionGeneration = "one") => ({ history, sequence, sessionGeneration });
const delta = (history: string, sequence: number, generation = "one") => ({ ...full(history, sequence, generation), incremental: true });

function pane(limit?: number) {
  const sent: string[] = [];
  const replay = createTerminalReplay(m => sent.push(`${m.type}:${m.data}`), limit);
  replay.bind("server/t/term-1", false);
  return { replay, sent };
}

test("only the pane that painted a snapshot can resume; observe has no launch or parser options", () => {
  const { replay, sent } = pane();
  const first = replay.request(observe, true);
  expect(first.payload).toEqual({ ...observe, ...bounded });
  expect(first.snapshot(full("base"), false)).toBe("applied");
  replay.live({ type: "output", sequence: 2, data: "x" });
  replay.live({ type: "activity", sequence: 3 });
  replay.bind("server/t/term-1", false);
  const next = replay.request(observe, true);
  expect(next.payload).toEqual({ ...observe, ...bounded, sessionGeneration: "one", afterSequence: 3 });
  expect(pane().replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
  expect(next.snapshot(delta("yz", 6), false)).toBe("applied");
  // Reusing this subscription input must not replay x..z over a more recent screen.
  expect(next.payload).toEqual({ ...observe, ...bounded });
  expect(next.snapshot(delta("yz", 6), false)).toBe("duplicate");
  expect(replay.live({ type: "output", sequence: 6, data: "z" })).toBe(false);
  replay.live({ type: "output", sequence: 7, data: "!" });
  const again = replay.request(attach, true);
  expect(again.payload).toEqual({ ...attach, ...bounded, sessionGeneration: "one", afterSequence: 7 });
  expect(again.snapshot(delta("", 7), false)).toBe("applied");
  expect(replay.request(attach, true).snapshot(delta("", 9), false)).toBe("applied");
  expect(replay.request(attach, true).payload.afterSequence).toBe(9);
  expect(sent).toEqual(["reset:base", "output:x", "output:yz", "output:!"]);
  expect(replay.text()).toBe("basexyz!");
});

test("full fallback replaces rather than appends, even for lag recovery after an incremental first snapshot", () => {
  const { replay, sent } = pane();
  replay.request(attach, false).snapshot(full("a"), false);
  const request = replay.request(attach, true);
  request.snapshot(delta("b", 2), false);
  request.snapshot(full("c", 4), false);
  request.snapshot(full("c", 4), false);
  request.snapshot(full("c", 1, "two"), false);
  request.snapshot(full("c", 2, "two"), true);
  expect(sent).toEqual(["reset:a", "output:b", "reset:c", "reset:c", "reset:c"]);
  expect(replay.text()).toBe("c");
  expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded, sessionGeneration: "two", afterSequence: 2 });
  // Queries recovered after a lag reset have no sequence. Don't reuse an old position for them.
  replay.live({ type: "output", data: "\x1b[6n" });
  expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
});

test("clear resets with a raw pending prefix, and no cursor until a new generation is known", () => {
  const { replay, sent } = pane();
  replay.request(attach, false).snapshot(full("old"), false);
  replay.live({ type: "cleared", sequence: 2, pendingControlSequence: "\x1b[3" });
  replay.live({ type: "output", sequence: 3, data: "1mnew" });
  const next = replay.request(attach, true);
  expect(next.payload).toEqual({ ...attach, ...bounded });
  expect(replay.text()).toBe("\x1b[31mnew");
  next.snapshot(full("new", 3, "two"), false);
  replay.live({ type: "cleared", sequence: 4 });
  expect(sent).toEqual(["reset:old", "reset:\x1b[3", "output:1mnew", "reset:new", "reset:"]);
  expect(replay.text()).toBe("");
});

test("a lost, clipped, restarted or different session never supplies a cursor", () => {
  const { replay } = pane(5);
  const start = () => replay.request(attach, false).snapshot(full("abc"), false);
  const noCursor = () => expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
  start();
  replay.live({ type: "output", sequence: 2, data: "def" });
  expect(replay.text()).toBe("bcdef");
  noCursor();
  start();
  replay.bind("server/t/term-1", true);
  expect(replay.text()).toBe("");
  noCursor();
  start();
  replay.bind("other-server/t/term-1", false);
  expect(replay.text()).toBe("");
  noCursor();
  start();
  replay.live({ type: "closed" });
  noCursor();
  start();
  replay.invalidate();
  noCursor();
  start();
  replay.notice("!");
  noCursor();
});

test("unexpected, overlapping and wrong-generation incremental snapshots never overwrite or double-append", () => {
  const { replay, sent } = pane();
  expect(replay.request(observe, true).snapshot(delta("stray", 1), false)).toBe("resync");
  replay.request(observe, false).snapshot(full("a"), false);
  const request = replay.request(observe, true);
  request.snapshot(delta("b", 2), false);
  expect(request.snapshot(delta("bc", 3), false)).toBe("resync");
  expect(replay.request(observe, true).payload).toEqual({ ...observe, ...bounded });
  replay.request(observe, false).snapshot(full("abc", 3), false);
  expect(replay.request(observe, true).snapshot(delta("wrong", 4, "new"), false)).toBe("resync");
  expect(sent).toEqual(["reset:a", "output:b", "reset:abc"]);
  expect(replay.text()).toBe("abc");
});

test("legacy and invalid snapshot coordinates are never sent as cursor fields", () => {
  const { replay } = pane();
  for (const value of [{ history: "legacy" }, full("x", 2, " "), full("x", 2, "a".repeat(129)), full("x", 1.5),
    full("x", -1), full("x", Number.MAX_SAFE_INTEGER + 1), { ...full("x"), historySequenceState: 3 }]) {
    replay.request(attach, false).snapshot(value, false);
    expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
  }
  replay.request(attach, false).snapshot(full("", 0), false);
  expect(replay.request(attach, true).payload.afterSequence).toBe(0);
  expect(replay.request(attach, false).payload).toEqual({ ...attach, ...bounded });
});

test("a rebuilt renderer or changed base while a request is outstanding needs a full snapshot", () => {
  const { replay, sent } = pane();
  replay.request(attach, false).snapshot(full("a"), false);
  const pending = replay.request(attach, true);
  replay.invalidate();
  expect(pending.snapshot(delta("b", 2), false)).toBe("resync");
  expect(replay.text()).toBe("a");
  replay.request(attach, false).snapshot(full("ab", 2), false);
  const stale = replay.request(attach, true);
  replay.live({ type: "output", sequence: 3, data: "c" });
  expect(stale.snapshot(delta("cd", 4), false)).toBe("resync");
  expect(sent).toEqual(["reset:a", "reset:ab", "output:c"]);
});

test("missing live output or an invalid output event prevents cursor reuse", () => {
  const { replay } = pane();
  replay.request(attach, false).snapshot(full("a"), false);
  replay.live({ type: "output", sequence: 3, data: "c" });
  expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
  replay.request(attach, false).snapshot(full("abc", 3), false);
  expect(replay.live({ type: "output", sequence: 4 })).toBe(false);
  expect(replay.request(attach, true).payload).toEqual({ ...attach, ...bounded });
});
