// Headless shell and detail events only. No application bootstrap or backend connection.
import { mount, Text, View, windowSize } from "nsh";
import { Input } from "nsh/base";
import { applyShellEventForTest, applyThreadEventForTest, createThread, openThread, openThreadById, setRequestBackendForTest } from "../../store";
import { RightPanel } from "./RightPanel";
import { currentPanelKey, panelStateFor, toggleRightPanelAction } from "./panelState";

const request = async (method: string) => method === "review.getDiffPreview" ? { sources: [] } : {};
setRequestBackendForTest(request);
const main = { id: "main", projectId: "project", title: "Main" };
const other = { id: "other", projectId: "loose", title: "Other" };
const worker = { id: "worker", projectId: "project", title: "Subagent: Review", status: "running", lineage: { parentThreadId: "main", relationshipToParent: "subagent" } };
const nested = { ...worker, id: "nested", title: "Tests", status: "waiting", activityRunStatus: "waiting", pendingRuntimeRequest: { kind: "user_input" }, lineage: { ...worker.lineage, parentThreadId: "worker" } };
const update = (thread: object) => applyShellEventForTest({ kind: "thread.updated", location: "active", thread });
applyShellEventForTest({ kind: "snapshot", snapshot: {
  projects: [{ id: "project", title: "Demo", workspaceRoot: "/fixture" }],
  threads: [main, other, worker, nested, { ...worker, id: "fork", title: "Not an agent", lineage: { ...worker.lineage, relationshipToParent: "fork" } }],
} });
openThreadById("main");
const task = { id: "task-1", childThreadId: "worker", title: "Worker task", status: "running", progress: "Reading changes" };
applyThreadEventForTest("main", { kind: "snapshot", projection: { subagents: [task, { id: "missing", title: "Unloaded", status: "failed", childThreadId: "unknown" }] } });
toggleRightPanelAction();

function Fixture() {
  return (
    <View class="min-h-0 flex-1 flex-row bg-background">
      <View class="min-w-0 flex-1">
        <Text>{"Selected: " + openThread()?.id}</Text>
        <Text>{"Tabs: " + panelStateFor(currentPanelKey()).surfaces.map((tab) => tab.id).join(",")}</Text>
        <Text onPress={() => openThreadById("main")}>Return to main</Text>
        <Text onPress={() => openThreadById("other")}>Switch thread</Text>
        <Text onPress={() => createThread("project")}>New draft</Text>
        <Text onPress={toggleRightPanelAction}>Panel toggle</Text>
        <Text onPress={() => update({ ...worker, id: "second", title: "Second helper", projectId: "loose", lineage: { ...worker.lineage, parentThreadId: "other" } })}>Add helper</Text>
        <Text onPress={() => update({ ...nested, pendingRuntimeRequest: { kind: "command_approval" } })}>Request approval</Text>
        <Text onPress={() => applyThreadEventForTest("main", { kind: "event", event: { type: "subagent.updated", payload: { ...task, progress: "Checking types" } } })}>Progress update</Text>
        <Text onPress={() => applyShellEventForTest({ kind: "thread.removed", location: "active", sequence: 10, threadId: "worker" })}>Remove worker</Text>
        <Text onPress={() => applyThreadEventForTest("main", { kind: "snapshot", projection: { subagents: [] } })}>Clear projection</Text>
        <Text onPress={() => applyThreadEventForTest("other", { kind: "snapshot", projection: { subagents: [
          { id: "linked", title: "Remote build", status: "running", remoteChild: { environmentId: "elsewhere", threadId: "worker", label: "Build machine" } },
        ] } })}>Linked task</Text>
        <Input accessibilityLabel="Draft" class="h-9 w-full" />
      </View>
      <RightPanel request={request} windowWidth={() => windowSize().width} rowWidth={() => windowSize().width} />
    </View>
  );
}
mount(Fixture);
