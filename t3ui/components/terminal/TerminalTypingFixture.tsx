// terminalTyping: keys the app receives while the drawer wants the keyboard are written to the terminal sink.
import { effect, mount, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { createTerminalFind } from "./terminalFind";
import { bindTerminalTyping, drawerTypingWanted, setTerminalTypeSink } from "./terminalTyping";

function TerminalTypingFixture() {
  const written = signal("");
  const keys = signal<string[]>([]);
  const find = createTerminalFind(({ key, text }) => {
    keys.update(all => [...all, text ?? key]);
    if (key === "escape") find.noteOpen(false);
  });
  find.ready(true);
  setTerminalTypeSink((data, key) => {
    if (!find.forward(key, data)) written.update((all) => all + JSON.stringify(data).slice(1, -1));
  });
  effect(() => { if (!drawerTypingWanted()) return; return bindTerminalTyping(); });
  return (
    <View>
      <Text>{`pty=[${written()}]`}</Text>
      <Text>{`find=[${keys().join(",")}]`}</Text>
      <View role="button" accessibilityLabel="Want" onPress={() => drawerTypingWanted.set(true)}><Text>Want</Text></View>
      <View role="button" accessibilityLabel="Release" onPress={() => drawerTypingWanted.set(false)}><Text>Release</Text></View>
      <Input accessibilityLabel="Field" value="" />
    </View>
  );
}
mount(TerminalTypingFixture);
