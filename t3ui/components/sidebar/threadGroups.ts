// Thread groups span projects and machines. Membership always comes from the shell, not a local list of edits.
import { signal } from "nsh";
import { allThreads, isDraftThread, sidebarDrafts, threadById, threadGroupsEnabled, type Thread, type ThreadGroup } from "../../store";
import { parseScopedKey } from "../../environments/connectionManager";
import { isListedThread } from "./subagentRequests";

export function visibleThreadGroup(thread: Thread): ThreadGroup | null {
  return thread.group && threadGroupsEnabled(thread.environmentId) ? thread.group : null;
}

/** A draft has a local id even on a saved project. Never send a command for it to the primary. */
export function canGroupThread(thread: Thread): boolean {
  return threadGroupsEnabled(thread.environmentId) && isListedThread(thread) &&
    parseScopedKey(thread.id)?.environmentId === thread.environmentId && threadById(thread.id) !== undefined &&
    !isDraftThread(thread.id);
}

/** Like adjacentGroupMembers, keep a block at its first member, preserving all other relative ordering. */
export function adjacentGroupMembers(threads: Thread[]): Thread[] {
  const blocks = new Map<string, Thread[]>();
  for (const thread of threads) {
    const group = visibleThreadGroup(thread);
    if (!group) continue;
    const members = blocks.get(group.id);
    if (members) members.push(thread);
    else blocks.set(group.id, [thread]);
  }
  if (!blocks.size) return threads;
  return threads.flatMap((thread) => {
    const group = visibleThreadGroup(thread);
    if (!group) return [thread];
    const members = blocks.get(group.id)!;
    return members[0] === thread ? members : [];
  });
}

export interface SidebarThreadGroup { group: ThreadGroup; members: Thread[] }

/** All loaded, listed threads; a project filter or a collapsed shelf must not hide a destination. */
export function sidebarThreadGroups(): SidebarThreadGroup[] {
  const drafts = new Set(sidebarDrafts().map((draft) => draft.id));
  const groups = new Map<string, SidebarThreadGroup>();
  for (const thread of allThreads()) {
    if (!isListedThread(thread) || drafts.has(thread.id)) continue;
    const group = visibleThreadGroup(thread);
    if (!group) continue;
    const found = groups.get(group.id);
    if (found) found.members.push(thread);
    else groups.set(group.id, { group, members: [thread] });
  }
  return [...groups.values()].sort((a, b) => a.group.name.localeCompare(b.group.name) || a.group.id.localeCompare(b.group.id));
}

/** A chooser keeps the original thread, including its expectedGroup, even if a shell update arrives while typing. */
export const threadGroupDialog = signal<{ kind: "choose" | "members"; thread: Thread } | null>(null);
