import { expect, test } from "nsh/test";
import {
  applyConfigEventForTest, applyShellEventForTest, createThread, draftThreadGroup, launchModelThread, openThread,
  readThreadGroup, sendDraft, setBackendStatusForTest, setComposerDraft, setRequestBackendForTest, setSelectedModel, threadById, threadFromShell, threadGroupsEnabled,
} from "../../store";
import { environmentConfigs, environmentConnections, routePayload, scopeShellRecord } from "../../environments/connectionManager";
import { buildThreadMenu, setGroupPinned, setThreadGroup, threadMenuState } from "./threadActions";
import { adjacentGroupMembers, canGroupThread, sidebarThreadGroups, visibleThreadGroup } from "./threadGroups";
import { orderedThreadIds, sidebarSections } from "./sidebarModel";

const one = { id: "team_a-1", name: "Release" };
const other = { id: "other", name: "Release" };
const remoteId = "saved:lab";
const shell = (id: string, group: unknown, projectId = "p") => ({ id, title: id, projectId, group, status: "idle", updatedAt: "2026-06-01T00:00:00Z" });
const config = (supported: boolean, enabled: boolean) => ({ environment: { capabilities: { threadGroups: supported } }, settings: { threadGroupsEnabled: enabled } });
const enable = (supported = true, enabled = true) => applyConfigEventForTest({ type: "snapshot", config: config(supported, enabled) });
const snapshot = (threads: unknown[]) => applyShellEventForTest({ kind: "snapshot", snapshot: { threads, projects: [{ id: "p", title: "One" }, { id: "q", title: "Two" }] } });
const menu = (id: string) => buildThreadMenu(threadMenuState({ thread: threadById(id)!, now: Date.now(), connected: true, hasProject: true, presets: [] })).map((item) => item.label);

setRequestBackendForTest(async () => ({}));
setBackendStatusForTest("connected");

test("a shell group is validated and retained across toggles, and an update can remove it", () => {
  for (const value of [null, {}, { id: "saved:lab:scoped", name: "wrong" }, { id: "a", name: " \t" }, { id: "a", name: "a\nb" }, { id: "a", name: "x".repeat(81) }]) {
    expect(readThreadGroup(value)).toBe(null);
  }
  enable(false, true);
  snapshot([shell("a", one)]);
  expect(threadById("a")?.group).toEqual(one);
  expect(visibleThreadGroup(threadById("a")!)).toBe(null);
  expect(menu("a")).not.toContain("Remove from group");
  enable(true, false);
  expect(sidebarThreadGroups()).toEqual([]);
  applyConfigEventForTest({ type: "settingsUpdated", payload: { settings: { threadGroupsEnabled: true } } });
  expect(visibleThreadGroup(threadById("a")!)).toEqual(one);
  expect(menu("a")).toContain("Move to group…");
  expect(menu("a")).toContain("Remove from group");
  applyShellEventForTest({ kind: "thread.updated", location: "active", thread: shell("a", null) });
  expect(threadById("a")?.group).toBe(null);
  expect(menu("a")).toContain("Add to group…");
});

test("blocks share a global id, not a name; disabled environments never inherit primary settings", () => {
  enable();
  const remote = scopeShellRecord(remoteId, shell("a", one));
  const thread = threadFromShell(remote)!;
  const first = threadFromShell(shell("a", one))!;
  const middle = threadFromShell(shell("b", other))!;
  environmentConnections.set({ [remoteId]: { phase: "connected", error: null } });
  environmentConfigs.set({ [remoteId]: config(true, false) });
  snapshot([shell("a", one), shell("b", other), remote]);
  expect(visibleThreadGroup(thread)).toBe(null);
  expect(sidebarThreadGroups().length).toBe(2);
  expect(adjacentGroupMembers([first, middle, thread])).toEqual([first, middle, thread]);
  environmentConfigs.set({ [remoteId]: config(true, true) });
  expect(adjacentGroupMembers([first, middle, thread])).toEqual([first, thread, middle]);
  expect(sidebarThreadGroups().find((entry) => entry.group.id === one.id)?.members.map((member) => member.id)).toEqual(["a", "saved:lab:a"]);
  expect(orderedThreadIds()).toEqual(sidebarSections().loose.map((item) => item.id));
  enable(false, false);
  expect(threadGroupsEnabled(remoteId)).toBe(true);
  expect(sidebarThreadGroups()[0].members.map((member) => member.id)).toEqual(["saved:lab:a"]);
  environmentConnections.set({});
  expect(threadGroupsEnabled(remoteId)).toBe(false);
});

test("group changes preserve expectedGroup from the menu, target the owning machine, and never manufacture a shell update", async () => {
  enable();
  environmentConnections.set({ [remoteId]: { phase: "connected", error: null } });
  environmentConfigs.set({ [remoteId]: config(true, true) });
  snapshot([shell("a", null), scopeShellRecord(remoteId, shell("a", one))]);
  const calls: Array<Record<string, unknown>> = [];
  setRequestBackendForTest(async (method, payload) => {
    if (method === "orchestration.dispatchCommand") calls.push(payload as Record<string, unknown>);
    return {};
  });
  await setThreadGroup(threadById("a")!, one);
  expect(calls[0]).toEqual({ commandId: calls[0].commandId, type: "thread.group.set", threadId: "a", expectedGroup: null, group: one });
  expect(typeof calls[0].commandId).toBe("string");
  expect(threadById("a")?.group).toBe(null);
  const original = threadById("saved:lab:a")!;
  applyShellEventForTest({ kind: "thread.updated", location: "active", thread: scopeShellRecord(remoteId, shell("a", other)) });
  await setThreadGroup(original, null);
  expect(routePayload(calls[1])).toEqual({ environmentId: remoteId, payload: { type: "thread.group.set", commandId: calls[1].commandId, threadId: "a", group: null, expectedGroup: one } });
  expect(threadById("saved:lab:a")?.group).toEqual(other);
  environmentConfigs.set({ [remoteId]: config(true, false) });
  let failed = false;
  try { await setThreadGroup(original, null); } catch { failed = true; }
  expect(failed).toBe(true);
  expect(calls.length).toBe(2);
});

test("group pin uses existing thread commands and does not wake a snoozed member", async () => {
  enable();
  snapshot([shell("a", one), { ...shell("b", one), snoozedUntil: "2099-09-04T10:00:00Z" }, shell("c", one)]);
  const calls: string[] = [];
  setRequestBackendForTest(async (method, payload) => {
    const command = payload as { type: string; threadId: string };
    if (method === "orchestration.dispatchCommand") calls.push(`${command.type}:${command.threadId}`);
    return {};
  });
  await setGroupPinned(one, sidebarThreadGroups()[0].members, true);
  expect(calls).toEqual(["thread.pin:c", "thread.pin:a"]);
  expect(threadById("a")?.pinned).toBe(false);
});

test("draft reuse respects group identity; launch includes the group only when the destination offers it", async () => {
  enable();
  snapshot([]);
  const launches: Record<string, unknown>[] = [];
  setRequestBackendForTest(async (method, payload) => {
    if (method === "orchestration.launchThread") launches.push(payload as Record<string, unknown>);
    return {};
  });
  createThread("p");
  const plain = openThread()!.id;
  createThread("p", { group: one });
  const draftId = openThread()!.id;
  expect(draftId).not.toBe(plain);
  expect(canGroupThread(openThread()!)).toBe(false);
  createThread("p", { group: other });
  expect(openThread()!.id).not.toBe(draftId);
  createThread("p", { group: one });
  expect(openThread()!.id).toBe(draftId);
  const launch = () => launchModelThread({ draftId, threadId: "fresh", modelSelection: {}, text: "test", branch: "main" });
  await launch();
  expect(launches[0].group).toEqual(one);
  enable(true, false);
  expect(draftThreadGroup(openThread()!)).toBe(null);
  await launch();
  expect("group" in launches[1]).toBe(false);
  createThread("p");
  expect(openThread()!.id).toBe(plain);
});

test("first send on a saved project routes the draft to that project and preserves the shared group id", () => {
  applyConfigEventForTest({ type: "snapshot", config: { ...config(false, false), providers: [
    { instanceId: "codex", driver: "codex", displayName: "Codex", models: [{ slug: "test", name: "Test" }] },
  ] } });
  environmentConnections.set({ [remoteId]: { phase: "connected", error: null } });
  environmentConfigs.set({ [remoteId]: config(true, true) });
  const launches: unknown[] = [];
  setRequestBackendForTest(async (method, payload) => {
    if (method === "orchestration.launchThread") launches.push(payload);
    return {};
  });
  createThread("saved:lab:p", { group: one, workspace: { type: "root" } });
  const draft = openThread()!;
  setSelectedModel("codex", "test");
  setComposerDraft("First message");
  sendDraft();
  expect(launches.length).toBe(1);
  const routed = routePayload(launches[0]);
  expect(routed?.environmentId).toBe(remoteId);
  const command = routed?.payload as Record<string, unknown>;
  expect(command.threadId).toBe(draft.id);
  expect(command.projectId).toBe("p");
  expect(command.group).toEqual(one);
});
