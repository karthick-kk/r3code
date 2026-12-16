// ThreadSubagentsPanel: the panel inspects the selected thread's family. Only the tab is persisted.
import { computed, effect, keymap, signal, Text, View, type ViewRef } from "nsh";
import { Tooltip } from "nsh/base";
import { noteFocusArea } from "../../commands/workspaceFocus";
import { environmentConnections, managedEnvironmentIds, parseScopedKey } from "../../environments/connectionManager";
import { familyRowStillPresent } from "../../environments/familyRemovals";
import { serverEnvironmentIdOf } from "../../environments/machineMentions";
import { serverEnvironment } from "../../pages/settings/settingsState";
import {
  allThreads, archivedThreads, backendConnected, isLocalDraft, isServerThread, openThread, openThreadById,
  threadById, threadRunsFor, threadSubagentRecordsFor, threadSyncPhase,
} from "../../store";
import { FadeScroll } from "../FadeScroll";
import { HIcon } from "../header/HeaderIcons";
import { RelationIcon } from "../header/LineageRows";
import { agentElapsedLabel } from "../header/lineageLogic";
import { isActiveAgentStatus } from "../header/workflowModel";
import { overlayOpenBesidesSheet } from "./nativeOcclusion";
import { currentPanelKey, panelKeyFor, panelStateFor } from "./panelState";
import { subagentsOverview, type SubagentRow } from "./subagentsLogic";

/** A linked environment names a server, not a saved profile. Never fall back to a coincident primary id. */
function remoteScope(serverId: string): string | null {
  if (backendConnected() && serverEnvironment()?.environmentId === serverId) return "";
  const matching = managedEnvironmentIds().filter((id) => environmentConnections()[id]?.phase === "connected" && serverEnvironmentIdOf(id, null) === serverId);
  return matching.length === 1 ? matching[0]! : null;
}

export function currentSubagents(panelKey: string) {
  const owner = openThread();
  if (!owner || panelKey !== panelKeyFor(owner.id) || !isServerThread(owner.id)) return null;
  const environment = owner.environmentId ?? "";
  const archived = new Set(archivedThreads().map((thread) => thread.id));
  return subagentsOverview({
    owner, threads: allThreads().filter((thread) => threadById(thread.id) === thread && !isLocalDraft(thread.id)),
    agents: threadSubagentRecordsFor(owner.id), runs: threadRunsFor(owner.id), remoteScope,
    removed: (id) => !familyRowStillPresent(environment, parseScopedKey(id)?.localId ?? id, -1) || archived.has(id),
  });
}

export function SubagentsPanel(props: { panelKey: string; model: () => ReturnType<typeof currentSubagents> }) {
  const panelKey = props.panelKey;
  const visible = computed(() => {
    const state = panelStateFor(panelKey);
    return currentPanelKey() === panelKey && state.open && state.activeId === "subagents";
  });
  const rows = () => visible() ? props.model()?.rows ?? [] : [];
  const empty = computed(() => rows().length === 0);
  const now = signal(Date.now());
  const ticking = computed(() => rows().some((row) => row.startedAt !== null && isActiveAgentStatus(row.status)));
  effect(() => {
    if (!ticking()) return;
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), 1000);
    return () => clearInterval(timer);
  });

  // Navigation goes to the main conversation, not a side-chat tab (closing one can delete an unused side chat).
  function open(row: SubagentRow) {
    const id = row.threadId;
    if (!id || !visible() || overlayOpenBesidesSheet() || !rows().some((item) => item.key === row.key && item.threadId === id)) return;
    const target = threadById(id);
    if (target && target.environmentId === parseScopedKey(id)?.environmentId && id !== openThread()?.id && isServerThread(id)) openThreadById(id);
  }

  // Like sidebarTree, move actual keyboard focus; the native button handles Enter and Space.
  const refs = new Map<string, ViewRef>();
  const focused = signal<string | null>(null);
  effect(() => {
    const key = focused();
    if (!key) return;
    if (!visible()) { focused.set(null); return; }
    if (overlayOpenBesidesSheet()) return;
    const available = rows().filter((row) => row.threadId);
    const index = available.findIndex((row) => row.key === key);
    if (index < 0) { focused.set(null); return; }
    const move = (at: number) => () => { const next = available[at]; if (next) refs.get(next.key)?.focus(); };
    return keymap.bind({ up: move(index - 1), down: move(index + 1), home: move(0), end: move(available.length - 1) }, { when: "notEditing", repeat: true });
  });
  return (
    <View class="min-h-0 w-full min-w-0 flex-1" testID="thread-subagents-panel">
      {visible() ? empty() ? (
        <View class="min-h-0 flex-1 items-center justify-center gap-2 p-6">
          <HIcon name="bot" size={24} />
          <Text class="text-sm font-medium text-muted-foreground">{threadSyncPhase() === "loading" ? "Loading…" : "No subagents yet"}</Text>
        </View>
      ) : (
        <FadeScroll surface="background" class="min-h-0 flex-1" contentClass="gap-0.5 p-1.5" role="list" accessibilityLabel="Subagents">
          <Each of={rows()} key={(row) => row.key}>{(row) => {
            const key = row().key;
            const available = () => row().threadId !== null;
            const elapsed = () => agentElapsedLabel(row(), now());
            const failed = () => row().status === "failed";
            return (
              <View
                ref={(node: ViewRef | null) => { if (node) refs.set(key, node); else refs.delete(key); }}
                role={available() ? "button" : "text"}
                focusable={available()}
                accessibilityLabel={available() ? `Open ${row().title}` : row().title}
                accessibilityValue={{ text: row().label }}
                onFocus={() => { focused.set(key); noteFocusArea("rightPanel"); }}
                onBlur={() => { if (focused() === key) focused.set(null); }}
                onPress={available() ? () => open(row()) : undefined}
                class={`relative min-w-0 flex-row items-center gap-2.5 rounded-md px-2.5 py-2 ${available() ? "hover:bg-accent-50" : ""}`}
                style={{ marginLeft: Math.min(row().depth, 5) * 14 }}
                tooltip={<Tooltip class="max-w-80 rounded-md border border-border bg-popover px-2 py-1">
                  <Text class="text-xs font-medium text-popover-foreground">{`${row().title} · ${row().label}`}</Text>
                  {row().detail ? <Text class="text-xs text-muted-foreground">{row().detail}</Text> : null}
                  {!available() ? <Text class="text-xs text-muted-foreground">Conversation unavailable</Text> : null}
                </Tooltip>}
              >
                {row().depth ? <View class="absolute inset-y-0 left-0 w-px bg-border" /> : null}
                <RelationIcon row={{ providerInstanceId: row().providerInstanceId, kind: "subagent", isAgent: true, isParent: false, status: row().status }} />
                <View class="min-w-0 flex-1 gap-0.5">
                  <Text class="min-w-0 truncate text-sm font-medium text-foreground">{row().title}</Text>
                  {row().detail ? <Text class={`min-w-0 truncate text-xs ${failed() ? "text-destructive" : "text-muted-foreground"}`}>{row().detail}</Text> : null}
                </View>
                <View class="shrink-0 items-end">
                  <Text class={`text-xs ${failed() ? "text-destructive" : row().label.startsWith("Needs ") ? "text-info-foreground" : "text-muted-foreground"}`}>{row().label}</Text>
                  {elapsed() ? <Text class="text-2xs tabular-nums text-muted-foreground">{elapsed()}</Text> : null}
                </View>
                {available() ? <HIcon name="arrow-up-right" size={14} /> : null}
                {focused() === key ? <View testID="Subagent focus" class="absolute inset-0 rounded-md border-2 border-ring" style={{ pointerEvents: "none" }} /> : null}
              </View>
            );
          }}</Each>
        </FadeScroll>
      ) : null}
    </View>
  );
}
