import { expect, test } from "nsh/test";
import { threadFromShell } from "../../store";
import { subagentsOverview } from "./subagentsLogic";

const shell = (id: string, parent: string | null, fields: Record<string, unknown> = {}) => threadFromShell({
  id, title: id, projectId: "demo", status: "completed", ...parent ? { lineage: { parentThreadId: parent, relationshipToParent: "subagent" } } : {}, ...fields,
})!;
const owner = shell("main", null);
const base = { owner, threads: [owner], agents: [], runs: [] };

test("walks only this family's subagents, active branches first, once per child, without cycling through the owner", () => {
  const parent = shell("main", "worker");
  const worker = shell("worker", "main", { title: "Subagent: /root/team/fix_ui" });
  const nested = shell("nested", "worker", { status: "running", pendingRuntimeRequest: { kind: "user_input" } });
  const result = subagentsOverview({ ...base, owner: parent, threads: [parent,
    shell("done", "main", { updatedAt: "2026-06-01" }), nested, worker, shell("worker", "main", { title: "Duplicate" }),
    shell("x", "y"), shell("y", "x"), shell("self", "self"), shell("other", "elsewhere"),
    shell("fork", "main", { lineage: { parentThreadId: "main", relationshipToParent: "fork" } }),
    shell("side", "main", { lineage: { parentThreadId: "main", sideChat: true, relationshipToParent: "subagent" } }), shell("below-side", "side"),
  ], agents: [{ id: "loop", childThreadId: "main", status: "running" }, { id: "stale", childThreadId: "side", status: "running" }] });
  expect(result.rows.map((r) => [r.title, r.depth, r.label])).toEqual([["Fix Ui", 0, "Done"], ["nested", 1, "Needs input"], ["done", 0, "Done"]]);
  expect(result.activity).toBe("Needs input");
});

test("merges follow-ups by child without making a task id, missing child, or removed child into a route", () => {
  const child = shell("worker", "main", { title: "Checks" });
  const result = subagentsOverview({ ...base, threads: [owner, child], removed: (id) => id === "deleted", agents: [
    { id: "before", childThreadId: "worker", status: "completed", result: "Old" },
    { id: "current", childThreadId: "worker", status: "running", startedAt: "2026-06-01", progress: "Checking `types`" },
    { id: "later", childThreadId: "worker", status: "pending", startedAt: "2026-06-02" },
    { id: "worker", title: "No thread", status: "failed" }, { id: "missing", childThreadId: "new", title: "Not loaded", status: "pending" },
    { id: "gone", childThreadId: "deleted", status: "completed" }, { id: "foreign", threadId: "unrelated", status: "running" },
  ] });
  expect(result.rows.length).toBe(3);
  expect(result.rows[0]).toMatchObject({ threadId: "worker", title: "Checks", label: "Running", detail: "Checking types" });
  expect(result.rows.slice(1).map((r) => r.threadId)).toEqual([null, null]);
  expect(result.activity).toBe("Running");
});

test("a resumed child supersedes stale results; approval outranks input and ended requests are ignored", () => {
  const result = subagentsOverview({ ...base, threads: [owner,
    shell("question", "main", { activityRunStatus: "waiting", pendingRuntimeRequest: { kind: "user_input" } }),
    shell("resumed", "main", { activityRunStatus: "running", pendingRuntimeRequest: { kind: "command_approval" } }),
    shell("ended", "main", { pendingRuntimeRequest: { kind: "user_input" } }),
    shell("auth", "main", { status: "running", pendingRuntimeRequest: { kind: "auth_refresh" } }),
  ], agents: [{ id: "a", childThreadId: "resumed", status: "completed", result: "Old reply" }] });
  expect(result.activity).toBe("Needs approval");
  expect(result.rows.find((r) => r.threadId === "resumed")).toMatchObject({ label: "Needs approval", detail: "", status: "running" });
  expect(result.rows.find((r) => r.threadId === "ended")?.label).toBe("Done");
  expect(result.rows.find((r) => r.threadId === "auth")?.label).toBe("Running");
});

test("rolled-back runs hide whole branches unless the child is referenced again", () => {
  const old = { id: "a", runId: "old", childThreadId: "child", status: "completed" };
  const input = { ...base, threads: [owner, shell("child", "main"), shell("nested", "child")],
    runs: [{ id: "old", status: "rolled_back" }], agents: [old] };
  expect(subagentsOverview(input)).toEqual({ rows: [], activity: null });
  expect(subagentsOverview({ ...input, agents: [old, { ...old, id: "again", runId: "new" }] }).rows.map((r) => r.threadId)).toEqual(["child", "nested"]);
});

test("saved parents resolve local projection ids only in their own environment; linked server ids need an explicit match", () => {
  const remote = { environmentId: "saved:box" };
  const parent = shell("saved:box:main", null, remote);
  const input = { ...base, owner: parent, threads: [parent, shell("child", "saved:box:main"), shell("saved:box:child", parent.id, remote),
    shell("saved:else:child", parent.id, { environmentId: "saved:else" })], agents: [
      { id: "a", threadId: "main", childThreadId: "child", status: "running", progress: "Local to box" },
      { id: "b", status: "failed", remoteChild: { threadId: "child", environmentId: "unmapped", label: "Unknown" } },
      { id: "c", status: "completed", remoteChild: { threadId: "child", environmentId: "primary-id", label: "Laptop" } },
    ] };
  const { rows } = subagentsOverview({ ...input, remoteScope: (server) => server === "primary-id" ? "" : null });
  expect(rows.length).toBe(3);
  expect(rows.find((r) => r.detail === "Local to box")?.threadId).toBe("saved:box:child");
  expect(rows.find((r) => r.detail === "on Unknown")?.threadId).toBeNull();
  expect(rows.find((r) => r.detail === "on Laptop")?.threadId).toBe("child");
  expect(subagentsOverview(input).rows.filter((r) => r.threadId).length).toBe(1);
});

test("workflow members, their descendants and pending work are not duplicated by shell records", () => {
  const parent = shell("main", null, { pendingBackgroundTasks: [
    { kind: "subagent", taskId: "workflow" }, { kind: "subagent", taskId: "new", description: "Queue review" }, { kind: "command", taskId: "skip" },
  ] });
  const result = subagentsOverview({ ...base, owner: parent, threads: [parent, shell("member", "main"), shell("below", "member")], agents: [
    { id: "workflow", title: "Coordinator", status: "running", startedAt: "2026-06-01", workflow: { agents: [{ index: 0, state: "running", label: "Review", childThreadId: "member" }] } },
  ] });
  expect(result.rows.map((r) => [r.title, r.depth])).toEqual([["Coordinator", 0], ["member", 1], ["below", 2], ["Queue review", 0]]);
});
