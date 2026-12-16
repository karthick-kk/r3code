// Run with Node 24: node --test t3ui/components/terminal/terminalFindPage.test.mjs
// The NSH test VM deliberately disallows evaluating a page script. Only compile the static source here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTerminalFind } from "./terminalFind.ts";
import { INSTALL_TERMINAL_FIND } from "./terminalFindPage.ts";

// Exercise the same standalone script as the WebView with just the DOM and Ghostty operations it uses.
function page(lines, cols = 80, mac = true) {
  const messages = [];
  const buttons = [{}, {}, {}];
  const count = { textContent: "" };
  const listeners = new Map();
  const listen = (type, fn) => listeners.set(type, fn);
  const fire = (type, event = {}) => listeners.get(type)(event);
  let active;
  const input = { addEventListener: listen };
  const field = {
    value: "", maxLength: 200, selectionStart: 0, selectionEnd: 0, addEventListener: listen,
    focus() { active = field; },
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; },
    setRangeText(text, start, end) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
  };
  const bar = {
    hidden: true, style: {}, addEventListener: listen,
    querySelector: (name) => name === "input" ? field : count,
    querySelectorAll: () => buttons,
    contains: (element) => element === field || buttons.includes(element),
  };
  let selection = null;
  const view = { offset: Math.max(0, lines.length - 2), len: 2 };
  const core = {
    selectionRange: () => selection,
    clearSelection() { selection = null; },
    setSelection(start, end) {
      const point = ({ x, y, tag }) => ({ x, y: tag === 2 ? y : y + view.offset });
      selection = { start: point(start), end: point(end) };
    },
    selectAll() {
      if (!lines.length) return null;
      return selection = { start: { x: 0, y: 0 }, end: { x: 0, y: lines.length - 1 } };
    },
    findRows: () => lines.slice(selection.start.y).join("\n"),
    screenPointToViewport: (x, y) => ({ x, y: y - view.offset }),
    snapshot: () => ({ rowData: lines.slice(view.offset, view.offset + view.len).map(line => ({
      cells: [...line].flatMap(text => text === "界" ? [{ text, wide: 1 }, { text: "", wide: 2 }] : [{ text, wide: 0 }]),
    })) }),
  };
  const terminal = {
    input, cols, core, theme: { foreground: { r: 255, g: 255, b: 255 } },
    focus() { active = input; fire("focus"); },
    clearSelection: core.clearSelection, requestRender() {},
    readScrollbarState: () => view,
    scrollViewport(n) { view.offset = Math.max(0, Math.min(view.offset + n, lines.length - view.len)); },
  };
  const window = { addEventListener: listen, nsh: { postMessage: (data) => messages.push(JSON.parse(data)) } };
  const install = new Function("window", "document", "navigator", "return (" + INSTALL_TERMINAL_FIND + ")");
  install(window, { getElementById: () => bar }, { platform: mac ? "MacIntel" : "Linux" })(terminal);
  terminal.focus();
  return {
    field, bar, count, buttons, core, view, messages,
    query(value) { field.value = value; fire("input"); },
    key(key, mods = {}) {
      let stopped = false, prevented = false;
      fire("keydown", { key, target: active, preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; }, ...mods });
      return stopped && prevented;
    },
    message(data) {
      let stopped = false;
      fire("message", { data: JSON.stringify(data), stopImmediatePropagation() { stopped = true; } });
      if (!stopped && data.type === "focus") terminal.focus();
    },
    inTerminal: () => active === input,
  };
}

test("only the find chord opens the bar; repeated Cmd+F selects the query, Escape restores the shell", () => {
  const p = page(["match"]);
  for (const mods of [{}, { ctrlKey: true }, { metaKey: true, altKey: true }, { metaKey: true, shiftKey: true }]) {
    assert.equal(p.key("f", mods), false);
  }
  assert.equal(p.key("F", { metaKey: true }), true);
  assert.equal(p.bar.hidden, false);
  p.query("match");
  assert.equal(p.key("f", { metaKey: true }), true);
  assert.equal(p.field.selectionEnd, 5);
  p.message({ type: "focus" });
  assert.equal(p.inTerminal(), false);
  assert.equal(p.key("Escape", { isComposing: true }), false);
  assert.equal(p.key("Enter", { keyCode: 229 }), false);
  assert.equal(p.inTerminal(), false);
  assert.equal(p.key("Escape"), true);
  assert.equal(p.inTerminal(), true);
  assert.equal(p.bar.hidden, true);
  assert.equal(p.core.selectionRange(), null);
  assert.equal(p.field.value, "");
  assert.deepEqual(p.messages, [{ type: "find-state", open: true }, { type: "find-state", open: false }]);
  const other = page([], 80, false);
  assert.equal(other.key("f", { ctrlKey: true }), false);
  assert.equal(other.key("F", { ctrlKey: true, shiftKey: true }), true);
});

test("newest first, wrap both ways, re-read changing rows, select full wide cells and scroll to the physical match", () => {
  const lines = ["界[a]界", "", "", "[A]界 [a]界"];
  const p = page(lines);
  p.key("f", { metaKey: true });
  p.query("[a]界");
  assert.equal(p.count.textContent, "3/3");
  assert.deepEqual(p.core.selectionRange(), { start: { x: 6, y: 3 }, end: { x: 10, y: 3 } });
  assert.equal(p.key("Enter"), true);
  assert.equal(p.count.textContent, "1/3");
  assert.equal(p.view.offset, 0);
  assert.deepEqual(p.core.selectionRange(), { start: { x: 2, y: 0 }, end: { x: 6, y: 0 } });
  lines.push("new [a]界");
  assert.equal(p.key("Enter", { shiftKey: true }), true);
  assert.equal(p.count.textContent, "4/4");
  p.buttons[0].onclick();
  assert.equal(p.count.textContent, "3/4");
  lines[3] = "removed";
  p.buttons[1].onclick();
  assert.equal(p.count.textContent, "2/2");
  p.buttons[2].onclick();
  assert.equal(p.inTerminal(), true);
});

test("no cross-wrap matches, folded case/quotes, whitespace and non-overlap; a miss preserves the user's selection", () => {
  const p = page(["abc", "def", "İ “X”   Σς ababa"]);
  p.core.setSelection({ x: 1, y: 1 }, { x: 2, y: 1 });
  const original = p.core.selectionRange();
  p.key("f", { metaKey: true });
  p.query("c d");
  assert.equal(p.count.textContent, "0/0");
  assert.equal(p.buttons[1].disabled, true);
  assert.deepEqual(p.core.selectionRange(), original);
  p.query('i "x" σσ');
  assert.equal(p.count.textContent, "1/1");
  assert.equal(p.core.selectionRange().end.x, 9);
  p.query("aba");
  assert.equal(p.count.textContent, "1/1");
  p.query("");
  assert.equal(p.count.textContent, "");
  assert.equal(p.core.selectionRange(), null);
});

test("the temporary read is bounded by both rows and cells, with correct screen coordinates", () => {
  for (const [cols, length] of [[20, 10000], [1000, 1000]]) {
    const p = page(["hit", "hit", ...Array(length - 1).fill("")], cols);
    p.key("f", { metaKey: true });
    p.query("hit");
    assert.equal(p.count.textContent, "1/1");
    assert.equal(p.core.selectionRange().start.y, 1);
  }
});

test("fallback typing is claimed before the page can answer, late messages after close do nothing", () => {
  const p = page(["<x> <X>"]);
  const pending = [];
  const find = createTerminalFind(message => pending.push(message));
  find.ready(true);
  assert.equal(find.forward("l", "l"), false);
  for (const [key, data] of [["cmd+f", ""], ["shift+,", "<"], ["x", "x"], ["shift+.", ">"], ["ctrl+c", "\x03"], ["enter", "\r"]]) {
    assert.equal(find.forward(key, data), true);
  }
  pending.forEach(p.message);
  assert.equal(p.field.value, "<x>");
  assert.equal(p.count.textContent, "1/2");
  find.close();
  p.message(pending.at(-1));
  p.message({ type: "find", key: "text", text: "x" });
  assert.equal(p.field.value, "");
  assert.equal(find.forward("l", "l"), false);
  assert.equal(p.messages.some(m => m.type === "input"), false);
});

test("blank and over-limit queries never scan the buffer or leave a find selection", () => {
  const p = page(["take this"]);
  p.key("f", { metaKey: true });
  p.query("take");
  assert.ok(p.core.selectionRange());
  let reads = 0;
  p.core.findRows = () => { ++reads; return "take this"; };
  for (const query of [" ", "\t \u00a0", " ".repeat(200), ""]) {
    p.query(query);
    assert.equal(p.count.textContent, "");
    assert.equal(p.buttons[0].disabled, true);
    assert.equal(p.core.selectionRange(), null);
  }
  p.query("a".repeat(201));
  assert.equal(p.buttons[1].disabled, true);
  assert.equal(reads, 0);
});

test("repeated whitespace is literal-normalized and mapped back to whole cells on both hits", () => {
  const p = page(["😀   a\t  界   A   界"]);
  p.key("f", { metaKey: true });
  p.query("a    界");
  assert.equal(p.count.textContent, "2/2");
  assert.deepEqual(p.core.selectionRange(), { start: { x: 13, y: 0 }, end: { x: 18, y: 0 } });
  p.key("Enter");
  assert.deepEqual(p.core.selectionRange(), { start: { x: 4, y: 0 }, end: { x: 9, y: 0 } });
  p.query(" a ");
  assert.deepEqual(p.core.selectionRange(), { start: { x: 10, y: 0 }, end: { x: 16, y: 0 } });
});

test("long whitespace runs and repeated word near-misses do not build a backtracking expression", () => {
  const p = page([" ".repeat(100000) + "x", ("a" + " ".repeat(200)).repeat(1000), "[.*](a+)+$"]);
  p.key("f", { metaKey: true });
  p.query(" ".repeat(199) + "y");
  assert.equal(p.count.textContent, "0/0");
  p.query("a ".repeat(99) + "b");
  assert.equal(p.count.textContent, "0/0");
  p.query("[.*](a+)+$");
  assert.equal(p.count.textContent, "1/1");
});

test("oversized cell text stops the search without destroying an existing selection", () => {
  const p = page(["hello"]);
  p.key("f", { metaKey: true });
  p.core.setSelection({ x: 1, y: 0 }, { x: 3, y: 0 });
  const saved = p.core.selectionRange();
  p.core.findRows = () => "h" + "\u0301".repeat(2 * 1024 * 1024);
  p.query("hi");
  assert.equal(p.count.textContent, "—");
  assert.equal(p.buttons[0].disabled, true);
  assert.deepEqual(p.core.selectionRange(), saved);
});
