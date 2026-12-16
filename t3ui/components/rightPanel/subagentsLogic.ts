// Native counterpart of client-runtime's threadSubagents overview, over R3's already-loaded shell and projection.
import type { Thread } from "../../store";
import { formatSubagentDisplayTitle, relationshipStatusLabel } from "../header/lineageLogic";
import { deriveWorkflowGroups, isActiveAgentStatus, readProjectedAgents, type ProjectedAgent } from "../header/workflowModel";
import { subagentRowDetail } from "../thread/timeline/subagents";

export type SubagentsActivity = "Needs approval" | "Needs input" | "Running" | null;
export interface SubagentRow {
  key: string;
  depth: number;
  /** Only a currently loaded conversation is a route. Task ids and unloaded child ids never are. */
  threadId: string | null;
  title: string;
  status: string;
  label: string;
  detail: string;
  providerInstanceId: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

interface Work {
  title: string | null;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  updatedAt?: number;
  providerInstanceId?: string | null;
  model?: string | null;
  result?: string | null;
  progress?: string | null;
  remoteLabel?: string;
}
interface Entry { key: string; parent: string; shell?: Thread; work?: Work }

const text = (value: unknown) => typeof value === "string" ? value.trim() || null : null;
const threadKey = (id: string) => `thread:${id}`;
const scoped = (environment: string, id: string) => environment && !id.startsWith(`${environment}:`) ? `${environment}:${id}` : id;
const statusOf = (status: string) => {
  switch (status) {
    case "preparing": case "starting": case "queued": return "pending";
    case "in_progress": return "running";
    case "awaiting": case "blocked": return "waiting";
    case "error": return "failed";
    case "stopped": case "rolled_back": return "interrupted";
    default: return status;
  }
};

function describe({ key, shell, work }: Entry, owner: Thread) {
  const meta = shell?.meta;
  const shellStatus = statusOf(meta?.activityRunStatus ?? meta?.runStatus ?? shell?.status ?? "idle");
  const live = isActiveAgentStatus(shellStatus);
  // A direct prompt can restart a child after its parent's last record settled. Don't show the old result then.
  const latestStart = Math.max(meta?.latestRunRequestedAt ?? 0, meta?.latestRunStartedAt ?? 0);
  const restarted = live || latestStart > (work?.completedAt ?? work?.updatedAt ?? work?.startedAt ?? 0);
  const projected = work && (isActiveAgentStatus(work.status) || !restarted) ? work : null;
  const status = projected?.status ?? shellStatus;
  const request = live && !shell?.relations?.providerSubagent ? meta?.pendingRequestKind : null;
  const attention = !request || request === "auth_refresh" ? null : request === "user_input" ? "Needs input" : "Needs approval";
  const active = isActiveAgentStatus(status);
  const startedAt = projected?.startedAt ?? (active ? meta?.activityStartedAt : null) ?? meta?.latestRunStartedAt ?? null;
  const completedAt = active ? null : projected?.completedAt ?? meta?.latestRunCompletedAt ?? null;
  const title = formatSubagentDisplayTitle(text(shell?.title) ?? text(work?.title) ?? "Subagent") || "Subagent";
  const preview = subagentRowDetail({ status, progress: projected?.progress ?? null, result: projected?.result ?? (status === "failed" ? shell?.error ?? null : null) });
  const detail = [work?.remoteLabel ? `on ${work.remoteLabel}` : null, meta?.model ?? work?.model,
    shell?.branch !== owner.branch ? shell?.branch : null, preview?.slice(0, 240)].filter(Boolean).join(" · ");
  const row: SubagentRow = {
    key, depth: 0, threadId: shell?.id ?? null, title, status, label: attention ?? relationshipStatusLabel(status), detail,
    startedAt, completedAt, providerInstanceId: meta?.providerInstanceId ?? work?.providerInstanceId ?? null,
  };
  const activity: SubagentsActivity = attention ?? (active ? "Running" : null);
  return { row, activity, time: Math.max(shell?.updatedAt ?? 0, shell?.createdAt ?? 0, work?.updatedAt ?? 0, startedAt ?? 0, completedAt ?? 0) };
}

export function subagentsOverview(input: {
  owner: Thread;
  threads: readonly Thread[];
  agents: readonly Record<string, unknown>[];
  runs: readonly Record<string, unknown>[];
  /** Server environment id -> connected store scope ("" is the primary). Unknown is not the primary. */
  remoteScope?: (serverId: string) => string | null;
  removed?: (id: string) => boolean;
}): { rows: SubagentRow[]; activity: SubagentsActivity } {
  const { owner } = input;
  const root = threadKey(owner.id);
  const environment = owner.environmentId ?? "";
  const local = (id: string) => scoped(environment, id);
  const byId = new Map<string, Thread>();
  for (const thread of input.threads) if (thread.id && !byId.has(thread.id)) byId.set(thread.id, thread);

  // Saved-environment shells have scoped ids; a subscription's projection can still carry server-local ids.
  const raw = new Map(input.agents.map((agent) => [agent.id, agent]));
  const rolledBack = new Set(input.runs.filter((run) => run.status === "rolled_back").map((run) => run.id));
  const excluded = new Set<string>();
  const kept = new Set<string>();
  const selected = new Map<string, ProjectedAgent>();
  const updated = (agent: ProjectedAgent) => Date.parse(text(raw.get(agent.id)?.updatedAt) ?? "") || 0;
  const priority = (agent: ProjectedAgent) => ["running", "waiting"].includes(statusOf(agent.status)) ? 1 : 0;
  for (const agent of readProjectedAgents({ subagents: [...raw.values()] })) {
    if (!agent.id.trim() || (agent.threadId && local(agent.threadId) !== owner.id)) continue;
    const reverted = agent.status === "rolled_back" || (agent.runId !== null && rolledBack.has(agent.runId));
    const remote = agent.remoteChild;
    const child = !remote && agent.childThreadId ? local(agent.childThreadId) : null;
    const ids = reverted ? excluded : kept;
    if (child) ids.add(child);
    for (const member of agent.workflow?.agents ?? []) if (member.childThreadId) ids.add(local(member.childThreadId));
    if (reverted || child === owner.id) continue;
    const key = remote ? `remote:${JSON.stringify([remote.environmentId, remote.threadId])}` : child ? threadKey(child) : `task:${agent.id}`;
    const previous = selected.get(key);
    // A running spawn wins over a queued follow-up. Otherwise the most recent attempt owns this row.
    if (!previous || priority(agent) > priority(previous) || (priority(agent) === priority(previous) &&
      (agent.startedAt ?? updated(agent)) >= (previous.startedAt ?? updated(previous)))) selected.set(key, agent);
  }
  for (const id of kept) excluded.delete(id);

  const entries = new Map<string, Entry>();
  for (const shell of byId.values()) {
    const lineage = shell.relations?.lineage;
    if (shell.id === owner.id || shell.environmentId !== owner.environmentId || excluded.has(shell.id) ||
      !lineage?.parentThreadId || lineage.sideChat || lineage.relationshipToParent !== "subagent") continue;
    const key = threadKey(shell.id);
    entries.set(key, { key, parent: threadKey(lineage.parentThreadId), shell });
  }
  function add(key: string, child: string | null, work: Work, parent = root) {
    const entry = entries.get(key);
    if (entry) {
      // Keep real lineage, even when a nested child also appears in the root projection.
      if (!entry.work) entry.work = work;
      if (parent !== root && entry.parent === root && key !== parent) entry.parent = parent;
      return;
    }
    const shell = child ? byId.get(child) : undefined;
    if (child && (child === owner.id || excluded.has(child) || (shell ? shell.environmentId !== owner.environmentId || shell.relations?.lineage : input.removed?.(child)))) return;
    entries.set(key, { key, parent, work, ...(shell ? { shell } : {}) });
  }
  for (const [key, agent] of selected) {
    const data = raw.get(agent.id);
    const remote = agent.remoteChild;
    const work: Work = {
      ...agent, status: statusOf(agent.status), updatedAt: updated(agent), model: text(data?.model),
      progress: text(data?.progress), result: text(data?.error) ?? text(data?.result),
    };
    if (remote) {
      const scope = input.remoteScope?.(remote.environmentId);
      const target = scope != null && scope !== environment ? byId.get(scoped(scope, remote.threadId)) : undefined;
      const shell = target && (target.environmentId ?? "") === scope && target.id !== owner.id ? target : undefined;
      entries.set(key, { key, parent: root, work: { ...work, title: agent.title ?? remote.title, remoteLabel: remote.label }, ...(shell ? { shell } : {}) });
      continue;
    }
    add(key, agent.childThreadId ? local(agent.childThreadId) : null, work);
    const group = deriveWorkflowGroups([agent])[0];
    if (!group || !entries.has(key)) continue;
    for (const member of [...group.phases.flatMap((phase) => phase.members), ...group.unphasedMembers]) {
      const id = member.childThreadId ? local(member.childThreadId) : null;
      add(id ? threadKey(id) : `member:${member.id}`, id, member, key);
    }
  }
  for (const task of owner.banner?.pendingBackgroundTasks ?? []) {
    if (task.kind !== "subagent" || raw.has(task.taskId)) continue;
    const child = task.childThreadId ? local(task.childThreadId) : null;
    const key = child ? threadKey(child) : `task:${task.taskId}`;
    if (!entries.has(key)) add(key, child, { title: task.description ?? null, status: "pending", startedAt: null, completedAt: null });
  }

  // Walk only reachable branches. Both passes are iterative so malformed cycles and very deep families are safe.
  const children = new Map<string, Entry[]>();
  for (const entry of entries.values()) {
    const siblings = children.get(entry.parent);
    if (siblings) siblings.push(entry); else children.set(entry.parent, [entry]);
  }
  const visible = new Map<string, ReturnType<typeof describe>>();
  const order = [root];
  for (const parent of order) {
    for (const entry of children.get(parent) ?? []) {
      if (entry.key === root || visible.has(entry.key)) continue;
      visible.set(entry.key, describe(entry, owner));
      order.push(entry.key);
    }
  }
  const active = new Set<string>();
  for (const key of order.reverse()) {
    if (visible.get(key)?.activity || active.has(key)) {
      active.add(key);
      const parent = entries.get(key)?.parent;
      if (parent) active.add(parent);
    }
  }
  const rows: SubagentRow[] = [];
  const stack = [{ key: root, depth: -1 }];
  let activity: SubagentsActivity = null;
  while (stack.length) {
    const { key, depth } = stack.pop()!;
    const item = visible.get(key);
    if (item) {
      rows.push({ ...item.row, depth });
      if (item.activity === "Needs approval" || (item.activity === "Needs input" && activity !== "Needs approval") || !activity) activity = item.activity;
    }
    const siblings = children.get(key) ?? [];
    // Push in reverse order: active subtrees first, newest first, stable by identity on ties.
    siblings.sort((a, b) => Number(active.has(a.key)) - Number(active.has(b.key)) || visible.get(a.key)!.time - visible.get(b.key)!.time || b.key.localeCompare(a.key));
    for (const child of siblings) stack.push({ key: child.key, depth: depth + 1 });
  }
  return { rows, activity };
}
