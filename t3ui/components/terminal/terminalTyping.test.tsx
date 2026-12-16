// The drawer terminal gets the keys the app receives while it wants the keyboard (the host cannot focus its web view).
import { expect, open, test } from "nsh/test";

test("typed keys and named keys go to the terminal only while the drawer wants the keyboard", async () => {
  const app = await open("./TerminalTypingFixture.tsx");
  await app.keyboard.press("a");
  await expect(app.texts()).toContain("pty=[]");
  await app.press("label:Want");
  await app.keyboard.press("l");
  await app.keyboard.press("s");
  await app.keyboard.press("enter");
  await app.keyboard.press("ctrl+c");
  await app.waitFor("text:pty=[ls\\r\\u0003]");
  await app.press("label:Release");
  await app.keyboard.press("x");
  await expect(app.texts()).toContain("pty=[ls\\r\\u0003]");
});

test("Cmd+F without native WebView focus diverts typing and navigation, Escape restores the shell", async () => {
  const app = await open("./TerminalTypingFixture.tsx", { platform: "macos" });
  await app.press("label:Want");
  for (const key of ["cmd+f", "a", "b", "backspace", "enter", "shift+enter", "ctrl+c", "cmd+k", "escape", "l"]) {
    await app.keyboard.press(key);
  }
  expect(app.texts()).toContain("find=[open,a,b,backspace,enter,shift+enter,escape]");
  expect(app.texts()).toContain("pty=[l]");
});
