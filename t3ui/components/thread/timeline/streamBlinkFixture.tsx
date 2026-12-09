// Regression guard for the streaming-flicker fix. Each mechanism is counted so a test can prove
// the fix holds:
// M1 (markdown): the last block's fade plays once per block INSERT, not per token. Extending the
//    last block (a token) must NOT replay the fade; adding a block must. Mirrors ChatMarkdown's
//    MarkdownFlow seenBlocks gate.
// M2 (live row): the expanded content sits behind `expanded() ? ... : null`. With `expanded` a
//    primitive computed (the Sidebar.tsx pattern), replacing the live row object (same id) during
//    streaming keeps the content mounted instead of recreating it. Mirrors LiveWorkRowInner.
import { cleanup, computed, List, mount, signal, Text, untracked, View } from "nsh";
import { enterStyle } from "../../motion/Motion";
import { streamingBlockFadeIn } from "../../motion/motionTokens";

const rowMounts = signal(0);
const rowCleans = signal(0);
const contentMounts = signal(0);
const contentCleans = signal(0);
const fadePlays = signal(0);

type LiveRowData = { id: string; kind: "live"; thought: string; items: { id: string; text: string }[] };
type Row = LiveRowData | { id: string; kind: "message"; body: string };

function asKind<K extends string>(row: Row | undefined, kind: K): Extract<Row, { kind: K }> | undefined {
  return row !== undefined && row.kind === kind ? (row as Extract<Row, { kind: K }>) : undefined;
}

const rows = signal<Row[]>([
  { id: "m1", kind: "message", body: "Settled assistant reply." },
  { id: "live", kind: "live", thought: "first thought", items: [{ id: "i1", text: "tool one" }, { id: "i2", text: "tool two" }] },
]);
const expandedActivity = signal<Record<string, boolean>>({});
const streamBlocks = signal(["Settled paragraph.", "streaming paragraph, part one"]);
const streaming = signal(true);
const tick = signal(0);

function countedEnterStyle() {
  fadePlays.update((value) => value + 1);
  return enterStyle(streamingBlockFadeIn);
}

function ExpandedContent(props: { row: () => LiveRowData }) {
  contentMounts.update((value) => value + 1);
  cleanup(() => { contentCleans.update((value) => value + 1); });
  return (
    <View>
      <Text>{`content:${contentMounts()}m/${contentCleans()}c`}</Text>
      <Each of={props.row().items} key={(item) => item.id}>
        {(item) => <View><Text>{item().text}</Text></View>}
      </Each>
    </View>
  );
}

function LiveRow(props: { row: () => LiveRowData; expandedActivity: () => Record<string, boolean> }) {
  rowMounts.update((value) => value + 1);
  cleanup(() => { rowCleans.update((value) => value + 1); });
  const row = props.row;
  // M2 fix: primitive computed, so a same-id row replacement keeps this branch mounted.
  const expanded = computed(() => Boolean(props.expandedActivity()[row().id]));
  return (
    <View>
      <Text>{`thought:${row().thought}`}</Text>
      <Text>{`row:${rowMounts()}m/${rowCleans()}c`}</Text>
      {expanded() ? <ExpandedContent row={row} /> : null}
    </View>
  );
}

// M1 fix: the last block fades only when it is a newly inserted block (block count grew), never when
// a token merely extends it.
function MarkdownFlowLike() {
  const entries = () => streamBlocks().map((text, index) => ({ text, index }));
  const last = () => streamBlocks().length - 1;
  let seenBlocks = 0;
  return (
    <View>
      <Each of={entries()} key="index">
        {(entry) => {
          const isLast = entry().index === last();
          const count = streamBlocks().length;
          const inserted = isLast && count > seenBlocks;
          if (isLast) seenBlocks = count;
          return (
            <View style={[untracked(() => streaming()) && inserted ? countedEnterStyle() : null]}>
              <Text>{entry().text}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function Counters() {
  return (
    <Text>{`counts r:${rowMounts()}/${rowCleans()} c:${contentMounts()}/${contentCleans()} f:${fadePlays()} t:${tick()}`}</Text>
  );
}

function Button(props: { label: string; onPress: () => void }) {
  return (
    <View role="button" accessibilityLabel={props.label} onPress={() => { props.onPress(); tick.update((value) => value + 1); }}>
      <Text>{props.label}</Text>
    </View>
  );
}

function Fixture() {
  return (
    <View class="h-[800px] w-[900px]">
      <Button label="expand" onPress={() => expandedActivity.update((current) => ({ ...current, live: !current.live }))} />
      <Button label="thought" onPress={() => rows.update((all) => all.map((row) => row.id === "live" && row.kind === "live" ? { ...row, thought: `${row.thought} x` } : row))} />
      <Button label="token" onPress={() => streamBlocks.update((all) => [...all.slice(0, -1), `${all[all.length - 1]} more`])} />
      <Button label="insert" onPress={() => streamBlocks.update((all) => [...all, "a new block"])} />
      <List class="h-[300px]" each={rows()} keyExtractor={(row) => row.id}>
        {(entry) => (
          <View>
            <If when={asKind(entry(), "live")}>
              {(live) => <LiveRow row={live} expandedActivity={expandedActivity} />}
            </If>
          </View>
        )}
      </List>
      <MarkdownFlowLike />
      <Counters />
    </View>
  );
}

mount(Fixture);
