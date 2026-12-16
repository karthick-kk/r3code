import { mount, signal, Text, View } from "nsh";
import { Sidebar } from "../Sidebar";
import { ToastHost } from "../toast/ToastHost";
import {
  applyConfigEventForTest, applyShellEventForTest, openThread, setBackendStatusForTest, setRequestBackendForTest,
} from "../../store";

const group = { id: "g", name: "Release" };
const command = signal("");
const pins = signal<string[]>([]);
const failure = signal(false);
const config = { environment: { environmentId: "local", label: "My Mac", capabilities: { threadGroups: true } }, settings: { threadGroupsEnabled: true } };
setRequestBackendForTest(async (method, payload) => {
  if (method === "orchestration.dispatchCommand") {
    const cmd = payload as { type: string; threadId: string; group?: typeof group; expectedGroup?: typeof group };
    if (cmd.type === "thread.group.set") {
      command.set(`${cmd.threadId}: ${cmd.expectedGroup?.name ?? "none"} → ${cmd.group?.name ?? "none"}`);
      if (failure()) throw new Error("Group changed on the server");
    }
    if (cmd.type === "thread.pin") pins.update((ids) => [...ids, cmd.threadId]);
  }
  return method === "server.getConfig" ? config : {};
});
setBackendStatusForTest("connected");
applyConfigEventForTest({ type: "snapshot", config });
const first = { id: "a", projectId: "p", title: "Plan", status: "idle", updatedAt: "2026-06-01T00:00:00Z" };
applyShellEventForTest({ kind: "snapshot", snapshot: {
  projects: [{ id: "p", title: "One" }, { id: "q", title: "Two" }],
  threads: [first, { ...first, id: "b", title: "Code", group }, { ...first, projectId: "q", id: "c", title: "Ship", group }],
} });

mount(() => (
  <View class="flex-1 flex-row">
    <Sidebar />
    <View class="flex-1 gap-2 p-3">
      <Text>{command()}</Text>
      <Text>{`Pinned requests: ${pins().join(", ")}`}</Text>
      <Text>{`Open: ${openThread()?.title} · ${openThread()?.group?.name ?? "none"}`}</Text>
      <View role="button" accessibilityLabel="Receive group" onPress={() => applyShellEventForTest({ kind: "thread.updated", location: "active", thread: { ...first, group } })}><Text>Receive</Text></View>
      <View role="button" accessibilityLabel="Disable beta" onPress={() => applyConfigEventForTest({ type: "settingsUpdated", payload: { settings: { threadGroupsEnabled: false } } })}><Text>Disable</Text></View>
      <View role="button" accessibilityLabel="Reject" onPress={() => failure.set(true)}><Text>Reject</Text></View>
    </View>
    <ToastHost />
  </View>
));
