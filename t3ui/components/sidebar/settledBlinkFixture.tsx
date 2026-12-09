// Render probe for the settled-row blink: the real settled-shelf chain (computed sections ->
// visibleSettled -> MotionEach -> Each) with a mount counter on the row, so a test can tell a
// remount (counter up) from an in-place update (counter fixed). The fixture seeds the store and
// fires one side-chat thread.updated per press of the "fire" button.
import { cleanup, computed, mount, Text, View } from "nsh";
import { MotionEach } from "../motion/Motion";
import { allProjects, applyShellEventForTest } from "../../store";
import { sidebarSections, visibleSettled } from "./sidebarModel";
import type { Thread } from "../../store";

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

applyShellEventForTest({
  kind: "snapshot",
  snapshot: {
    projects: [{ id: "project-1", title: "enter-bash", workspaceRoot: "/work/eb", createdAt: iso(10_800_000), updatedAt: iso(7_200_000) }],
    threads: [shell("settled-1", { title: "What's this project about?", settledOverride: "settled", settledAt: iso(7_200_000) }), sidechat(60_000), shell("active-1", { title: "Active thread", status: "completed" })],
  },
});

let events = 0;
const mountCounts: Record<string, number> = {};
const cleanCounts: Record<string, number> = {};
const sections = computed(() => sidebarSections());
// The fixed Sidebar wraps the settled shelf in this: a primitive computed, so a shell event
// rewriting the projects signal cannot recreate the branch (and the rows' enter animations).
const hasProjects = computed(() => allProjects().length > 0);

function ProbedRow(props: { thread: () => Thread }) {
  const id = props.thread().id;
  mountCounts[id] = (mountCounts[id] ?? 0) + 1;
  cleanup(() => { cleanCounts[id] = (cleanCounts[id] ?? 0) + 1; });
  return <View><Text>{`row:${mountCounts[id]}m/${cleanCounts[id] ?? 0}c:${id}`}</Text></View>;
}

function Fixture() {
  const working = computed(() => sections().working);
  return (
    <View class="h-[600px] w-[400px]">
      <Text>fixture-alive</Text>
      <View accessibilityLabel="fire" onPress={() => { events += 1; applyShellEventForTest({ kind: "thread.updated", sequence: 100 + events, location: "active", thread: sidechat(60_000 - events) }); }}>
        <Text>fire</Text>
      </View>
      <View accessibilityLabel="fire-other" onPress={() => { events += 1; applyShellEventForTest({ kind: "thread.updated", sequence: 200 + events, location: "active", thread: shell("active-1", { title: "Active thread", status: "completed", updatedAt: iso(60_000 - events) }) }); }}>
        <Text>fire-other</Text>
      </View>
      <View accessibilityLabel="fire-stop" onPress={() => { events += 1; applyShellEventForTest({ kind: "thread.updated", sequence: 300 + events, location: "active", thread: shell("sidechat-1", { title: "Side chat", status: "completed", activeRunId: null, latestRunId: "run:sidechat-1", activityRunStatus: "completed", updatedAt: iso(60_000 - events), lineage: lineage({ parentThreadId: "settled-1", sideChat: true, rootThreadId: "settled-1" }) }) }); }}>
        <Text>fire-stop</Text>
      </View>
      {working().length > 0 ? (
        <View class="gap-px">
          <MotionEach of={() => working()} key={(t) => t.id}>
            {(thread) => <ProbedRow thread={thread} />}
          </MotionEach>
        </View>
      ) : null}
      {hasProjects() ? (
        <View class="gap-px">
          <MotionEach of={() => visibleSettled(sections())} key={(t) => t.id}>
            {(thread) => <ProbedRow thread={thread} />}
          </MotionEach>
        </View>
      ) : null}
    </View>
  );
}
mount(Fixture);
