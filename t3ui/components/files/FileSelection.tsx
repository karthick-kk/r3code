// FileSelectionToolbar, adapted to the native virtual list and code editor. Keep the controls in
// a strip so that scrolling a selected line out of the list doesn't unmount the actions.
import { cleanup, computed, effect, signal, Text, View, type ViewProps, type ViewRef } from "nsh";
import { backendConnectionGeneration, backendUrl, openThread } from "../../store";
import { EscapeCancel } from "../EscapeCancel";
import { attachExtraContext } from "../composer/contextChips";
import { placeContextReference } from "../composer/terminalContext";
import { fileSurfaceId } from "../rightPanel/panelLogic";
import { currentPanelKey, currentWorkspace, panelStateFor } from "../rightPanel/panelState";
import { TimelineIcon } from "../thread/markdown/TimelineIcon";
import { composerQuestionControls } from "../thread/userInputControls";
import { fileLineRange, fileReviewCommentMarker, fileReviewCommentRecord, formatFileCommentRange, nextFileCommentId, type FileLineRange, type FileSource } from "./fileComments";
import { FileSurfaceAction } from "./fileSurfaceChrome";

interface Selection extends FileLineRange {
  anchor: number;
  commenting: boolean;
  source: FileSource;
  scope: string;
  connection: number;
  editing: boolean;
  collapse?: () => void;
}

export function createFileSelection(file: { cwd: string; relativePath: string }, source: () => FileSource | null, editing = () => false) {
  const scope = computed(() => JSON.stringify([backendUrl(), openThread()?.id, file.cwd, file.relativePath]));
  const picked = signal<Selection | null>(null);
  const note = signal("");
  const rows = new Map<ViewRef, () => number>();
  let live = true;
  let dragging: number | null = null;
  cleanup(() => { live = false; });

  // A tab can stay mounted behind another tab. Don't let a hidden selection handle Escape,
  // or reuse a range after a refresh, change of mode, connection or thread switch.
  const active = computed(() => {
    const panel = panelStateFor(currentPanelKey());
    const id = fileSurfaceId(file.relativePath);
    return !panel.surfaces.some((s) => s.id === id) || (panel.open && panel.activeId === id);
  });
  function matches(value: Selection) {
    return live && value.scope === scope() && value.connection === backendConnectionGeneration()
      && value.source === source() && value.editing === editing();
  }
  function current() {
    const value = picked();
    return value && active() && matches(value) ? value : null;
  }
  function reset() {
    dragging = null;
    picked.set(null);
    note.set("");
  }
  effect(() => {
    const value = picked();
    // A pending comment can wait for its tab to be shown again; a transient highlight can't.
    if (value && (!matches(value) || (!value.commenting && !active()))) reset();
  });
  function cancel() {
    const value = current();
    reset();
    value?.collapse?.();
  }
  function pick(range: FileLineRange, anchor: number, commenting: boolean, collapse?: () => void) {
    const contents = source();
    if (!live || !active() || contents === null) return;
    picked.set({
      ...range, anchor, commenting, source: contents, scope: scope(),
      connection: backendConnectionGeneration(), editing: editing(), ...(collapse ? { collapse } : {}),
    });
  }
  function selectLine(line: number, extend: boolean, comment = false) {
    if (editing()) return;
    const previous = current();
    if (previous?.commenting && !extend && note().trim()) return;
    const anchor = extend && previous ? previous.anchor : line;
    pick(fileLineRange(anchor, line), anchor, comment || (extend && !!previous?.commenting));
  }
  function selectEditor(range: FileLineRange | null, collapse: () => void) {
    if (!editing() || !active() || current()?.commenting) return;
    if (range) pick(range, range.startLine, false, collapse);
    else reset();
  }
  function comment() {
    const value = current();
    if (!value) return;
    picked.set({ ...value, commenting: true });
    value.collapse?.();
  }
  function contains(line: number) {
    const range = current();
    return !!range && line >= range.startLine && line <= range.endLine;
  }

  // Hit-test mounted rows rather than assuming a fixed height: lines wrap and comments
  // can sit between them. Shift-click also works across scrolls.
  function startDrag(line: number) {
    if (current()?.commenting) return;
    dragging = line;
    selectLine(line, false);
  }
  function moveDrag(line: number) {
    if (dragging !== null) selectLine(line, true);
  }
  async function endDrag(line: number, pressY: number | undefined, delta: number, cancelled: boolean) {
    if (dragging !== line) return;
    dragging = null;
    if (cancelled) { cancel(); return; }
    const value = current();
    if (!value || value.commenting) return;
    const frames = await Promise.all([...rows].map(async ([row, number]) => {
      const n = number();
      const box = await row.measure().catch(() => null);
      return { n, box: rows.get(row)?.() === n ? box : null };
    }));
    if (current() !== value) return;
    const origin = frames.find((item) => item.n === line)?.box;
    if (!origin) return;
    const y = (pressY ?? origin.pagePosition.y + origin.bounds.size.height / 2) + delta;
    const hit = frames.find(({ box }) => box && box.pagePosition.y <= y && y < box.pagePosition.y + box.bounds.size.height);
    if (hit) selectLine(hit.n, true);
  }

  function targetThread() {
    const thread = openThread();
    const workspace = currentWorkspace();
    if (!thread || (workspace && (workspace.threadId !== thread.id || workspace.cwd !== file.cwd))) return null;
    return thread.id;
  }
  function canQuote() {
    const id = targetThread();
    return !!id && !composerQuestionControls(JSON.stringify([backendUrl(), id]));
  }
  function submit(action: "quote" | "comment") {
    const value = current();
    if (!value) return null;
    const text = value.commenting ? note().trim() : "";
    if (action === "quote" ? !canQuote() : !text) return null;
    const entry = { id: nextFileCommentId(), startLine: value.startLine, endLine: value.endLine, text };
    const threadId = targetThread();
    if (threadId) {
      const record = fileReviewCommentRecord(entry, file.relativePath, value.source);
      // A note stays under the line either way. Only Quote edits the current prompt.
      attachExtraContext(threadId, record, action === "quote");
      if (action === "quote") placeContextReference(fileReviewCommentMarker(record));
    }
    cancel();
    return text ? entry : null;
  }
  return { scope, current, contains, rows, startDrag, moveDrag, endDrag, selectLine, selectEditor, comment, cancel, canQuote, submit, note };
}

type FileSelection = ReturnType<typeof createFileSelection>;

export function SelectableLine(props: { selection: FileSelection; line: number; children?: ViewProps["children"] }) {
  const selection = props.selection;
  let pressY: number | undefined;
  // List reuses a mounted cell for another line. Read its current number even on a press.
  const number = () => props.line;
  let row: ViewRef | null = null;
  function register(node: ViewRef | null) {
    if (row) selection.rows.delete(row);
    row = node;
    if (node) selection.rows.set(node, number);
  }
  cleanup(() => register(null));
  return (
    <View class="min-w-0 flex-1 flex-row hover:bg-muted" role="button" accessibilityLabel={`Select line ${number()}`}
      accessibilityState={{ selected: selection.contains(number()) }} ref={register}
      onPress={(event) => selection.selectLine(number(), event.modifiers.shift)}
      onPressDown={(event) => { pressY = event.pagePosition.y; }}
      onPanStart={() => selection.startDrag(number())}
      onMouseEnter={(event) => { if (event.pressedButton === "left") selection.moveDrag(number()); }}
      onPanEnd={(event) => void selection.endDrag(number(), pressY, event.translation.y, event.cancelled)}>
      {props.children}
    </View>
  );
}

export function QuoteButton(props: { selection: FileSelection; onPress: () => void }) {
  return (
    <View role="button" accessibilityLabel="Quote selection in composer" disabled={!props.selection.canQuote()} onPress={props.onPress}
      class={`h-6 shrink-0 flex-row items-center gap-1 rounded-md px-2 ${props.selection.canQuote() ? "hover:bg-accent" : "opacity-40"}`}>
      <TimelineIcon name="quote" size={12} />
      <Text class="text-xs font-medium text-foreground">Quote</Text>
    </View>
  );
}

export function FileSelectionToolbar(props: { selection: FileSelection; allowComment?: boolean }) {
  const value = props.selection;
  const label = () => { const range = value.current(); return range ? formatFileCommentRange(range.startLine, range.endLine) : ""; };
  return (
    <View class="shrink-0 flex-row items-center gap-1 border-t border-border bg-card px-2 py-1" accessibilityLabel="File selection">
      <EscapeCancel onCancel={value.cancel} />
      <Text class="shrink-0 text-xs font-medium text-foreground">{label()}</Text>
      <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{!value.canQuote() ? "Open a chat to quote" : !value.current()?.editing ? "Shift-click to extend" : ""}</Text>
      <QuoteButton selection={value} onPress={() => value.submit("quote")} />
      {props.allowComment ? <View role="button" accessibilityLabel="Comment on selection" onPress={value.comment} class="h-6 shrink-0 flex-row items-center gap-1 rounded-md px-2 hover:bg-accent">
        <TimelineIcon name="message-circle" size={12} />
        <Text class="text-xs text-foreground">Comment</Text>
      </View> : null}
      <FileSurfaceAction label="Clear selection" icon="x" onPress={value.cancel} />
    </View>
  );
}
