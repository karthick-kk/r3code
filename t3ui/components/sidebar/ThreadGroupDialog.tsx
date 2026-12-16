// ThreadGroupDialog: create or join by name, or visit the members from a sidebar badge.
import { cleanup, computed, effect, Scroll, signal, Text, token, View, type Signal } from "nsh";
import { Dialog } from "nsh/base";
import { allProjects, createThread, openThread, openThreadById, readThreadGroup, threadById, type Thread, type ThreadGroup } from "../../store";
import { managedEnvironment } from "../../environments/connectionManager";
import { serverEnvironment } from "../../pages/settings/settingsState";
import { DialogInput } from "../DialogInput";
import { DialogCloseButton } from "../DialogCloseButton";
import { dialogBackdropStyle, dialogPopupMotion, keepPressInDialog } from "../dialogSurface";
import { DIALOG_MS } from "../motion/motionTokens";
import { useOverlayOpen } from "../rightPanel/nativeOcclusion";
import { Glyph } from "./SidebarGlyph";
import { canGroupThread, sidebarThreadGroups, threadGroupDialog } from "./threadGroups";
import { groupPinTargets, setGroupPinned, setThreadGroup } from "./threadActions";
import { clearThreadSelection } from "./threadSelection";

const projectFor = (thread: Thread) => allProjects().find((project) => project.id === thread.projectId);
function locationOf(thread: Thread) {
  const machine = thread.environmentId ? managedEnvironment(thread.environmentId)?.label ?? thread.environmentId : serverEnvironment()?.label ?? "This machine";
  return [projectFor(thread)?.name, machine].filter(Boolean).join(" · ");
}

function Action(props: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <View role="button" accessibilityLabel={props.label} onPress={props.onPress} disabled={props.disabled}
      class={`h-8 items-center justify-center rounded-lg px-3 ${props.primary ? "bg-primary" : "border border-input hover:bg-accent"} ${props.disabled ? "opacity-50" : ""}`}>
      <Text class={`text-sm font-medium ${props.primary ? "text-primary-foreground" : "text-foreground"}`}>{props.label}</Text>
    </View>
  );
}

function GroupPicker(props: { thread: Thread; choosing: boolean; busy: Signal<boolean> }) {
  const name = signal("");
  const busy = props.busy;
  const error = signal("");
  const groups = computed(sidebarThreadGroups);
  const selected = () => groups().find((entry) => entry.group.id === props.thread.group?.id);
  const members = () => selected()?.members ?? [];
  const query = () => name().trim().toLowerCase();
  const named = () => groups().filter(({ group }) => group.name.toLowerCase() === query());
  const choices = () => groups().filter(({ group }) => group.id !== props.thread.group?.id && group.name.toLowerCase().includes(query()));
  const duplicateNames = computed(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { group } of groups()) {
      const key = group.name.toLowerCase();
      if (seen.has(key)) duplicates.add(key);
      seen.add(key);
    }
    return duplicates;
  });
  const choiceDetail = (group: ThreadGroup, thread: Thread) => duplicateNames().has(group.name.toLowerCase())
    ? `${group.id.slice(0, 8)} · ${locationOf(thread)}` : locationOf(thread);
  const close = () => { if (!busy()) threadGroupDialog.set(null); };
  const run = async (apply: () => Promise<unknown>) => {
    if (busy()) return;
    const request = threadGroupDialog();
    busy.set(true);
    error.set("");
    try {
      await apply();
      if (threadGroupDialog() === request) threadGroupDialog.set(null);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : "Could not update the group. Try again.");
    } finally { if (threadGroupDialog() === request) busy.set(false); }
  };
  const choose = (group: ThreadGroup) => void run(() => setThreadGroup(props.thread, group));
  const submit = () => {
    if (busy() || !query()) return;
    const matches = named();
    if (matches.length > 1) { error.set("Several groups have this name. Choose one from the list."); return; }
    if (matches.length === 1) {
      if (matches[0].group.id === props.thread.group?.id) { error.set("This thread is already in that group."); return; }
      choose(matches[0].group);
      return;
    }
    const group = readThreadGroup({ id: crypto.randomUUID(), name: name() });
    if (!group) { error.set("Use up to 80 characters without control characters."); return; }
    choose(group);
  };
  const pinned = () => members().some((member) => member.pinned);
  const pin = () => {
    const entry = selected();
    if (entry) void run(() => setGroupPinned(entry.group, entry.members, !pinned()));
  };
  const start = () => {
    const group = selected()?.group;
    const project = projectFor(props.thread);
    if (!group || !project || !canGroupThread(props.thread)) return;
    close();
    createThread(project.id, { group });
  };
  const visit = (thread: Thread) => {
    close();
    clearThreadSelection();
    openThreadById(thread.id);
  };
  return (
    <View class="relative gap-4 rounded-2xl border border-border bg-background p-6" onPress={keepPressInDialog}>
      <DialogCloseButton onClose={close} />
      <View class="gap-1 pr-6">
        <Text class="truncate text-lg font-semibold text-foreground">{props.choosing ? (props.thread.group ? "Move to group" : "Add to group") : selected()?.group.name ?? "Thread group"}</Text>
        <Text class="truncate text-sm text-muted-foreground">{props.choosing ? props.thread.title : `${members().length} ${members().length === 1 ? "thread" : "threads"} · ${locationOf(props.thread)}`}</Text>
      </View>
      {props.choosing ? (
        <>
          <DialogInput autoFocus accessibilityLabel="Group name" placeholder="Group name" value={name()}
            onChange={(event) => { name.set(event.value); error.set(""); }} onSubmit={submit}
            class="h-8 rounded-lg border border-input bg-background px-3 text-sm text-foreground" />
          {choices().length ? (
            <Scroll class="max-h-[240px]">
              <Each of={choices()} key={(entry) => entry.group.id}>
                {(entry) => (
                  <View role="button" accessibilityLabel={`Join ${entry().group.name}`} disabled={busy()} onPress={() => choose(entry().group)}
                    class="h-10 flex-row items-center gap-2 rounded-md px-2 hover:bg-accent">
                    <Glyph name="layers" size={14} />
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{entry().group.name}</Text>
                    <Text class="max-w-[160px] truncate text-xs text-muted-foreground">{choiceDetail(entry().group, entry().members[0])}</Text>
                  </View>
                )}
              </Each>
            </Scroll>
          ) : null}
        </>
      ) : (
        <Scroll class="max-h-[288px]">
          <Each of={members()} key={(item) => item.id}>
            {(item) => (
              <View role="button" accessibilityLabel={`Open ${item().title} · ${locationOf(item())}`} disabled={busy()}
                onPress={() => visit(item())} class="h-12 flex-row items-center gap-2 rounded-md px-2 hover:bg-accent">
                <View class="min-w-0 flex-1">
                  <Text class="truncate text-sm text-foreground">{item().title}</Text>
                  <Text class="truncate text-xs text-muted-foreground">{locationOf(item())}</Text>
                </View>
                {item().pinned ? <Glyph name="pin" size={14} /> : null}
                {openThread()?.id === item().id ? <Glyph name="check" size={14} /> : null}
              </View>
            )}
          </Each>
        </Scroll>
      )}
      {error() ? <Text class="text-sm" style={{ color: token("error-foreground") }}>{error()}</Text> : null}
      <View class="flex-row justify-end gap-2">
        {props.choosing ? (
          <>
            <Action label="Cancel" disabled={busy()} onPress={close} />
            <Action label={named().length ? "Add to group" : "Create group"} primary disabled={busy() || !query()} onPress={submit} />
          </>
        ) : (
          <>
            {groupPinTargets(members(), !pinned()).length ? <Action label={pinned() ? "Unpin group" : "Pin group"} disabled={busy()} onPress={pin} /> : null}
            {projectFor(props.thread) ? <Action label="New thread in group" primary disabled={busy()} onPress={start} /> : null}
          </>
        )}
      </View>
    </View>
  );
}

export function ThreadGroupDialogHost() {
  const open = () => threadGroupDialog() !== null;
  const busy = signal(false);
  useOverlayOpen(open, "thread group dialog", DIALOG_MS);
  cleanup(() => threadGroupDialog.set(null));
  effect(() => {
    const request = threadGroupDialog();
    if (!request) { busy.set(false); return; }
    if (!canGroupThread(request.thread) || (request.kind === "members" && threadById(request.thread.id)?.group?.id !== request.thread.group?.id)) {
      threadGroupDialog.set(null);
    }
  });
  return (
    <Dialog open={open()} animation="fade" onOpenChange={({ open }) => { if (!open && !busy()) threadGroupDialog.set(null); }}
      backdropStyle={dialogBackdropStyle()} style={[{ margin: "auto", width: 420, maxWidth: "90%" }, dialogPopupMotion(open)]}>
      {threadGroupDialog() ? <GroupPicker busy={busy} thread={threadGroupDialog()!.thread} choosing={threadGroupDialog()!.kind === "choose"} /> : null}
    </Dialog>
  );
}
