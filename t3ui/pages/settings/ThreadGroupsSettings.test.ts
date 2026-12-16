import { expect, test } from "nsh/test";
import { environmentConfigs, environmentConnections } from "../../environments/connectionManager";
import { setBackendStatusForTest, threadGroupsEnabled } from "../../store";
import { acceptsSavedSetting, defaultOfSetting, scopeOfSetting } from "./settingsDefaults";
import { availableSettingsSearchItems } from "./settingsSearchAvailability";
import { observeServerConfigEvent, serverSettings } from "./settingsState";
import { configureSettingsSync, configureSettingsTarget, readSetting, writeSetting } from "./settingsSync";

const config = (supported: boolean) => ({ environment: { capabilities: { threadGroups: supported } }, settings: { threadGroupsEnabled: false } });
const searchable = () => availableSettingsSearchItems().some((item) => item.id === "thread-groups");

test("thread groups are a default-off server setting, searchable only on a capable machine", () => {
  expect(scopeOfSetting("threadGroupsEnabled")).toBe("server");
  expect(defaultOfSetting("threadGroupsEnabled")).toBe(false);
  expect(acceptsSavedSetting("threadGroupsEnabled", true)).toBe(false);
  observeServerConfigEvent({ type: "snapshot", config: config(false) });
  expect(searchable()).toBe(false);
  environmentConfigs.set({ "saved:lab": config(true) });
  environmentConnections.set({ "saved:lab": { phase: "connected", error: null } });
  expect(searchable()).toBe(true);
  environmentConnections.set({});
  expect(searchable()).toBe(false);
  observeServerConfigEvent({ type: "snapshot", config: config(true) });
  expect(searchable()).toBe(true);
});

test("a pending beta write and its response stay with the selected machine; the sidebar waits for confirmation", async () => {
  setBackendStatusForTest("connected");
  observeServerConfigEvent({ type: "snapshot", config: config(true) });
  environmentConfigs.set({ "saved:lab": config(true) });
  environmentConnections.set({ "saved:lab": { phase: "connected", error: null } });
  let target: string | null = null;
  configureSettingsTarget(() => target);
  let accept!: (result: unknown) => void;
  const calls: unknown[] = [];
  configureSettingsSync({ connected: () => true, request: (method, payload) => {
    calls.push([method, payload]);
    return new Promise((resolve) => { accept = resolve; });
  } });
  const result = writeSetting("threadGroupsEnabled", "server", true);
  expect(calls).toEqual([["server.updateSettings", { patch: { threadGroupsEnabled: true } }]]);
  expect(readSetting("threadGroupsEnabled", "server")).toBe(true);
  expect(threadGroupsEnabled()).toBe(false);
  target = "saved:lab";
  expect(readSetting("threadGroupsEnabled", "server")).toBe(false);
  accept({ threadGroupsEnabled: true });
  await result;
  expect(serverSettings()?.threadGroupsEnabled).toBe(true);
  expect(threadGroupsEnabled()).toBe(true);
  expect(threadGroupsEnabled(target)).toBe(false);
  target = null;
});
