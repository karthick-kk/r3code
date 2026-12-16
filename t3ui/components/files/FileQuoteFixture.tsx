import { mount, signal, Text, View } from "nsh";
import { applyShellEventForTest, composerDraft, createThread, openThread, setComposerDraft } from "../../store";
import { attachedExtraContexts, inlineContextIds, settleSendContext } from "../composer/contextChips";
import { markerAtCaret, setContextInsertionHandler } from "../composer/terminalContext";
import { openFileAction } from "../rightPanel/panelState";
import { FilePreview } from "./FilePreview";
import { noteUnsavedEdit, setFilesystemAccessForTest } from "./fileSaveRuntime";

const path = signal("src/demo.ts");
const cwd = "/project";
setFilesystemAccessForTest("writable");
applyShellEventForTest({ kind: "snapshot", snapshot: { projects: [{ id: "quote-project", title: "Demo", workspaceRoot: cwd, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" }], threads: [] } });
async function request(method: string, body: unknown) {
  if (method !== "projects.readFile") return {};
  const { relativePath } = body as { relativePath: string };
  if (relativePath === "many.txt") return { relativePath, contents: Array.from({ length: 250 }, (_, index) => `row ${index + 1}`).join("\n") };
  if (relativePath === "large.txt") return { relativePath, contents: "first", truncated: true, byteLength: 2_000_000 };
  return { relativePath, contents: "alpha\r\n  beta\r\ngamma\r\ndelta\r\n", truncated: false };
}
const chat = () => createThread("quote-project", { prompt: "Explain please" });
const registerCaret = () => setContextInsertionHandler((marker) => {
  const prompt = composerDraft();
  setComposerDraft(prompt.slice(0, 7) + markerAtCaret(prompt.slice(0, 7), marker) + prompt.slice(8));
  return true;
});
function remove() {
  setComposerDraft("new prompt");
  settleSendContext(openThread()!.id, composerDraft(), inlineContextIds);
}
mount(() => (
  <View class="flex-1">
    <View class="flex-row gap-2">
      <View onPress={chat}><Text>Open chat</Text></View>
      <View onPress={registerCaret}><Text>Set caret</Text></View>
      <View onPress={remove}><Text>Remove marker</Text></View>
      <View onPress={() => path.set("other.ts")}><Text>Switch file</Text></View>
      <View onPress={() => path.set("many.txt")}><Text>Many rows</Text></View>
      <View onPress={() => openFileAction(path())}><Text>Show tab</Text></View>
      <View onPress={() => openFileAction("another.ts")}><Text>Hide tab</Text></View>
      <View onPress={() => path.set("large.txt")}><Text>Full text</Text></View>
      <View onPress={() => noteUnsavedEdit({ cwd, relativePath: path() }, "new first\rnew second")}><Text>External edit</Text></View>
    </View>
    <Text>{"Prompt: " + composerDraft()}</Text>
    <Text>{"Records: " + JSON.stringify(attachedExtraContexts(openThread()?.id))}</Text>
    <FilePreview cwd={cwd} relativePath={path()} request={request} fullFileAvailable={() => true}
      readBytes={async () => new TextEncoder().encode("first\r\nsecond\rthird\n")} />
  </View>
));
