import { expect, test } from "nsh/test";
import { createTerminalFind } from "./terminalFind";
import { withTerminalFind } from "./terminalFindPage";

test("an open page diverts the host's fallback keys until a close or replacement page, including read-only sessions", () => {
  const posted: unknown[] = [], states: boolean[] = [];
  const find = createTerminalFind(m => posted.push(m), open => states.push(open));
  find.ready(true);
  expect(find.forward("l", "l")).toBe(false);
  find.noteOpen(true);
  find.noteOpen(true);
  expect(find.forward("enter", "\r")).toBe(true);
  expect(find.forward("ctrl+c", "\x03")).toBe(true);
  expect(find.forward("cmd+k", "\x0c")).toBe(true);
  expect(find.forward("x", "x")).toBe(true);
  expect(find.forward("escape", "\x1b")).toBe(true);
  expect(find.forward("tab", "\t")).toBe(true); // still waiting for the page
  find.noteOpen(false);
  expect(find.forward("enter", "\r")).toBe(false);
  expect(posted).toEqual([{ type: "find", key: "enter" }, { type: "find", key: "text", text: "x" }, { type: "find", key: "escape" }]);
  expect(states).toEqual([true, false]);
  find.forward("cmd+f", "");
  find.close();
  expect(posted.slice(-2)).toEqual([{ type: "find", key: "open" }, { type: "find", key: "close" }]);
  find.ready(false);
  find.forward("cmd+f", "");
  expect(find.forward("l", "l")).toBe(false);
});

test("renderer shape changes leave the original document alone", () => {
  const html = '<div id="terminal"></div><script>v({type:"ready",cols:c.cols,rows:c.rows})</script>';
  expect(withTerminalFind(html)).toBe(html);
});
