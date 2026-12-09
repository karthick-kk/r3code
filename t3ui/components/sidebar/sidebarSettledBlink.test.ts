// The settled row must survive every shell event of a child side chat. When a side-chat turn streams
// thread.updated events, the settled thread must stay in the Settled section with its Thread identity
// intact, so MotionEach never unmounts and remounts the row (the sidebar blink: enter animation replay).
import { expect, test } from "nsh/test";
import { applyShellEventForTest } from "../../store";
import { sidebarSections } from "./sidebarModel";

const NOW = Date.parse("2026-11-11T22:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const lineage = (over: Record<string, unknown> = {}) => ({ parentThreadId: null, relationshipToParent: null, rootThreadId: null, sideChat: false, ...over });
const shell = (id: string, over: Record<string, unknown> = {}) => ({
  id, projectId: "project-1", title: id, status: "completed", providerInstanceId: "codex", providerInstanceHistory: ["codex"],
  lineage: lineage(), settledOverride: null, settledAt: null, archivedAt: null,
  latestRunId: `run:${id}`, activeRunId: null, latestRunCompletedAt: iso(7_200_000), latestUserMessageAt: iso(7_200_000),
  createdAt: iso(10_800_000), updatedAt: iso(7_200_000), ...over,
});
const sidechat = (msAgo: number) => shell("sidechat-1", {
  title: "Side chat", status: "running", activeRunId: "run:sidechat-1", latestRunId: "run:sidechat-1",
  activityRunStatus: "running", activityRunStartedAt: iso(60_000), updatedAt: iso(msAgo),
  lineage: lineage({ parentThreadId: "settled-1", sideChat: true, rootThreadId: "settled-1" }),
});

test("a side chat's shell events leave the settled row's section and Thread identity untouched", () => {
  applyShellEventForTest({
    kind: "snapshot",
    snapshot: {
      projects: [{ id: "project-1", title: "enter-bash", workspaceRoot: "/work/eb", createdAt: iso(10_800_000), updatedAt: iso(7_200_000) }],
      threads: [
        shell("settled-1", { title: "What's this project about?", settledOverride: "settled", settledAt: iso(7_200_000) }),
        sidechat(60_000),
      ],
    },
  });
  const before = sidebarSections(NOW).settled;
  expect(before.map((thread) => thread.id)).toEqual(["settled-1"]);
  for (let i = 1; i <= 5; i++) {
    applyShellEventForTest({ kind: "thread.updated", sequence: 100 + i, location: "active", thread: sidechat(60_000 - i) });
    const after = sidebarSections(NOW).settled;
    expect(after.map((thread) => thread.id)).toEqual(["settled-1"]);
    expect(after[0]).toBe(before[0]);
  }
});

test("an update to the settled thread that carries no settledOverride drops it out of the section", () => {
  applyShellEventForTest({
    kind: "snapshot",
    snapshot: {
      projects: [{ id: "project-1", title: "enter-bash", workspaceRoot: "/work/eb", createdAt: iso(10_800_000), updatedAt: iso(7_200_000) }],
      threads: [shell("settled-1", { title: "What's this project about?", settledOverride: "settled", settledAt: iso(7_200_000) })],
    },
  });
  expect(sidebarSections(NOW).settled.map((thread) => thread.id)).toEqual(["settled-1"]);
  // A partial record without settledOverride: meta.settled reads false, so the row leaves the shelf.
  applyShellEventForTest({ kind: "thread.updated", sequence: 101, location: "active", thread: { id: "settled-1", projectId: "project-1", title: "What's this project about?", status: "completed", updatedAt: iso(59_000) } });
  expect(sidebarSections(NOW).settled.map((thread) => thread.id)).toEqual([]);
});
