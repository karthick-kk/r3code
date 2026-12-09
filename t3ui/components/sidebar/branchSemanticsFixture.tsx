// nsh branch semantics that the sidebar shelf conditionals depend on (see the hasProjects comment in
// Sidebar.tsx): a JSX branch is recreated whenever a condition's dependency is written, even when the
// boolean stays the same — unless the condition ends in a computed whose value is unchanged, because
// then the write never reaches the branch. Branch A (primitive computed) must survive same-value
// writes; branch B (direct signal read) is recreated by them.
import { cleanup, computed, mount, signal, Text, View } from "nsh";

const projects = signal([{ id: "p1" }]);
const hasProjects = computed(() => projects().length > 0);
const counts: Record<string, number> = { a: 0, ac: 0, b: 0, bc: 0 };

function Probed(props: { name: "a" | "b" }) {
  counts[props.name] += 1;
  cleanup(() => { counts[props.name + "c"] += 1; });
  return <View><Text>{`${props.name}:${counts[props.name]}m/${counts[props.name + "c"]}c`}</Text></View>;
}

function Fixture() {
  return (
    <View class="h-[200px] w-[300px]">
      <View accessibilityLabel="same" onPress={() => { projects.set([{ id: "p1" }]); }}>
        <Text>same</Text>
      </View>
      {hasProjects() ? <Probed name="a" /> : null}
      {projects().length > 0 ? <Probed name="b" /> : null}
    </View>
  );
}
mount(Fixture);
