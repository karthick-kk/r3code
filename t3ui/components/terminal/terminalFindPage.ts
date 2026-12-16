// T3 Code (MIT): ThreadTerminalDrawer, FindBar, ghostty/surface and shared/threadSearch, adapted to the
// Ghostty version in terminalDocument.svg. This is page JavaScript, not host code. Only static source goes
// into the document: neither terminal output nor a query is ever substituted into HTML or JavaScript.
const FIND_BAR = `<style>
#terminal-find:not([hidden]) {
  position:absolute; z-index:2; right:8px; top:8px; display:flex; align-items:center;
  box-sizing:border-box; width:min(352px,calc(100% - 16px)); padding:4px 5px 4px 10px;
  background:inherit; color:white; border:1px solid #8888; border-radius:12px;
  box-shadow:0 3px 12px #0003; font:13px -apple-system,system-ui,sans-serif;
}
#terminal-find:focus-within { border-color:#5995e0; }
#terminal-find input { flex:1; min-width:0; padding:0; border:0; outline:none; appearance:none;
  font:inherit; background:none; color:inherit; }
#terminal-find input::placeholder { color:inherit; opacity:.65; }
#terminal-find output { margin:0 5px; opacity:.8; font-size:12px; font-variant-numeric:tabular-nums; }
#terminal-find output.miss { opacity:1; color:#e55353; }
#terminal-find button { flex:none; border:none; padding:0; width:25px; height:25px; border-radius:7px;
  font:18px/1 system-ui; background:none; color:inherit; cursor:pointer; }
#terminal-find button:enabled:hover { background:#8883; }
#terminal-find button:disabled { opacity:.35; cursor:default; }
#terminal-find button.step::before { content:''; display:inline-block; width:6px; height:6px;
  border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:translateY(-3px) rotate(45deg); }
#terminal-find button:first-of-type::before { transform:rotate(225deg); }
</style>
<div id="terminal-find" role="search" aria-label="Find in terminal" hidden>
  <input type="search" placeholder="Find in terminal" aria-label="Find in terminal" maxlength="200"
    spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off">
  <output aria-live="polite"></output>
  <button type="button" class="step" disabled aria-label="Previous match" title="Previous match (Shift+Enter)"></button>
  <button type="button" class="step" disabled aria-label="Next match" title="Next match (Enter)"></button>
  <button type="button" aria-label="Close find" title="Close find (Escape)">×</button>
</div>`;

// A standalone function expression so the tests run the same code as the WebView. Keep the surface private
// to the renderer closure. In particular there is no window API to retrieve scrollback or write to the PTY.
export const INSTALL_TERMINAL_FIND = String.raw`function installTerminalFind(terminal) {
  const bar = document.getElementById('terminal-find');
  const field = bar.querySelector('input');
  const count = bar.querySelector('output');
  const [previous, next, close] = bar.querySelectorAll('button');
  const core = terminal.core;
  const post = message => window.nsh.postMessage(JSON.stringify(message));
  let current = null;
  let refresh;

  // Select synchronously, without painting, sending the text to the host, or disturbing a user's selection
  // on a miss. Ghostty already limits scrollback; also cap the temporary read by both cells and physical rows.
  function readRows() {
    const saved = core.selectionRange();
    try {
      const all = core.selectAll();
      if (!all) return null;
      const limit = Math.max(1, Math.min(10000, Math.floor(1000000 / terminal.cols)));
      const first = Math.max(all.start.y, all.end.y - limit + 1);
      if (first > all.start.y) core.setSelection({ x: 0, y: first, tag: 2 }, { ...all.end, tag: 2 });
      // selectAll omits leading blanks on the first row. Cell offsets below include them.
      const pad = first === all.start.y ? ' '.repeat(all.start.x) : '';
      const text = core.findRows();
      // A single cell may contain many combining marks, even within the cell budget.
      if (text.length > 2 * 1024 * 1024) throw new Error('Search text too large');
      return { first, lines: (pad + text).split(/\r?\n/) };
    } finally {
      if (saved) core.setSelection({ ...saved.start, tag: 2 }, { ...saved.end, tag: 2 });
      else core.clearSelection();
    }
  }

  // Preserve UTF-16 offsets while folding case (including the expanding dotted I), final sigma and quotes.
  function fold(text) {
    return text.replace(/İ/g, 'i').toLowerCase().replace(/ς/g, 'σ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  }
  // Use only fixed, single-run whitespace scans. The query is always a literal, even when it
  // consists of many repeated words separated by spaces and fails on the very last word.
  function normalized(text) { return fold(text).replace(/\s+/g, ' '); }

  function reveal(match, query) {
    const view = terminal.readScrollbarState();
    if (view && (match.row < view.offset || match.row >= view.offset + view.len)) {
      terminal.scrollViewport(match.row - view.offset - Math.floor(view.len / 2));
    }
    const point = core.screenPointToViewport(0, match.row);
    if (!point) return false;
    // Scrolling and painting are asynchronous. Get fresh cells and arrange to repaint the rows marked clean.
    terminal.snapshot = core.snapshot();
    terminal.forceFullRender = true;
    terminal.requestRender();
    const cells = terminal.snapshot.rowData[point.y]?.cells;
    if (!cells) return false;
    let text = '';
    const columns = [];
    cells.forEach((cell, x) => {
      if (cell.wide === 2 || cell.wide === 3) return; // Ghostty spacer tail/head
      text += cell.text || ' ';
      while (columns.length < text.length) columns.push(x);
    });
    const row = normalized(text);
    let start = -query.length;
    for (let i = 0; i <= match.index; ++i) {
      start = row.indexOf(query, start + query.length);
      if (start < 0) return false;
    }
    // Map just the selected hit back to the original UTF-16 offsets, including entire runs of spaces.
    let endOffset = start + query.length;
    const spaces = /\s{2,}/g;
    let run;
    while ((run = spaces.exec(text)) && run.index < endOffset) {
      if (run.index < start) start += run[0].length - 1;
      endOffset += run[0].length - 1;
    }
    const x = columns[start];
    let last = columns[endOffset - 1];
    if (cells[last + 1]?.wide === 2) ++last;
    terminal.clearSelection();
    const end = { x: last, y: point.y };
    core.setSelection({ x, y: point.y }, end);
    terminal.selectionAnchorScreen = { x, y: match.row };
    terminal.selectionEnd = end;
    // A top-row hit in a narrow pane would otherwise be hidden behind the bar.
    const below = point.y < 3 && view && view.len >= 6;
    bar.style.top = below ? 'auto' : '';
    bar.style.bottom = below ? '8px' : '';
    return true;
  }

  function clearMatch() {
    if (current) terminal.clearSelection();
    current = null;
    bar.style.top = bar.style.bottom = '';
  }
  function report(label, disabled) {
    count.textContent = label;
    count.className = disabled && label ? 'miss' : '';
    previous.disabled = next.disabled = disabled;
  }
  function search(step = 0, keep = false) {
    clearTimeout(refresh);
    try {
      // Also enforce maxlength on programmatic edits, before folding or touching scrollback.
      if (field.value.length > field.maxLength) throw new Error('Search query too long');
      const query = normalized(field.value);
      if (!query.trim()) {
        clearMatch();
        report('', true);
        return;
      }
      const rows = readRows();
      // Store a count per matching row, not an object per occurrence of a common character.
      const groups = [];
      let total = 0, before = 0, exact = false;
      if (rows) rows.lines.forEach((line, offset) => {
        const row = rows.first + offset;
        const text = normalized(line);
        const base = total;
        for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length)) ++total;
        if (base === total) return;
        groups.push({ row, base });
        if (current && row < current.row) before = total;
        if (current && row === current.row) {
          before = Math.min(total, base + current.index);
          exact = before < total;
        }
      });
      if (!total) {
        clearMatch();
        report('0/0', true);
        return;
      }
      // Start nearest the prompt. Re-scan on every step: output may have moved or removed the old match.
      let active = keep && exact ? before : total - 1;
      if (step) active = (before + (step < 0 ? -1 : exact ? 1 : 0) + total) % total;
      const group = groups.findLast(g => g.base <= active);
      const match = { row: group.row, index: active - group.base };
      if (!reveal(match, query)) throw new Error('Match moved');
      current = match;
      report((active + 1) + '/' + total, false);
    } catch {
      // Never turn a failed search into the page's fatal renderer-error message.
      clearMatch();
      report('—', true);
    }
  }

  function applyTheme() {
    const { r, g, b } = terminal.theme.foreground;
    bar.style.color = 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  function open() {
    if (bar.hidden) {
      bar.hidden = false;
      post({ type: 'find-state', open: true });
    }
    applyTheme();
    field.focus();
    field.select();
  }
  function dismiss(focus) {
    if (bar.hidden) return;
    field.value = '';
    search(); // also clears the match so the next Ctrl+C isn't a copy
    bar.hidden = true;
    post({ type: 'find-state', open: false });
    if (focus) terminal.focus();
  }
  bar.addEventListener('focusin', () => post({ type: 'focus-state', focused: true }));
  bar.addEventListener('focusout', e => {
    if (!bar.contains(e.relatedTarget)) post({ type: 'focus-state', focused: false });
  });
  terminal.input.addEventListener('focus', () => dismiss(false));
  field.addEventListener('input', () => search());
  previous.onclick = () => search(-1);
  next.onclick = () => search(1);
  close.onclick = () => dismiss(true);
  for (const button of [previous, next, close]) button.onmousedown = e => e.preventDefault();

  // The bar is a sibling of the canvas, never the terminal textarea. Catch the shortcut before Ghostty's
  // beforeKey can forward it as an app chord. Ordinary editing, clipboard and IME stay with the search field.
  const mac = /mac|iphone|ipad|ipod/i.test(navigator.platform);
  window.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || (e.target !== terminal.input && !bar.contains(e.target))) return;
    const find = e.key.toLowerCase() === 'f' && !e.altKey && (mac
      ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey);
    const escape = !bar.hidden && e.key === 'Escape';
    if (!find && !escape && !(e.target === field && e.key === 'Enter')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (find) open();
    else if (escape) dismiss(true);
    else search(e.shiftKey ? -1 : 1);
  }, true);

  // A host without WebView.focus can still receive the drawer's typing keys. Only edit a live search;
  // late messages after Escape must never go to the terminal. No string is evaluated as code.
  function forwarded(key, text) {
    if (key === 'open') return open();
    if (bar.hidden) return;
    if (key === 'close' || key === 'escape') return dismiss(key === 'escape');
    if (key === 'enter' || key === 'shift+enter') return search(key === 'enter' ? 1 : -1);
    let start = field.selectionStart, end = field.selectionEnd;
    if (key === 'left' || key === 'right' || key === 'home' || key === 'end') {
      const to = key === 'home' ? 0 : key === 'end' ? field.value.length : key === 'left'
        ? Math.max(0, start - (start === end ? 1 : 0)) : Math.min(field.value.length, end + (start === end ? 1 : 0));
      return field.setSelectionRange(to, to);
    }
    if (key === 'backspace' || key === 'delete') {
      if (start === end && key === 'backspace') start = Math.max(0, start - 1);
      if (start === end && key === 'delete') end = Math.min(field.value.length, end + 1);
      text = '';
    } else if (typeof text !== 'string' || text.length !== 1 || field.value.length - end + start >= field.maxLength) return;
    field.setRangeText(text, start, end, 'end');
    search();
  }
  window.addEventListener('message', e => {
    const data = e.data;
    const is = type => typeof data === 'string' ? data.startsWith('{"type":"' + type + '"') : data?.type === type;
    if (is('find')) {
      let message;
      try { message = typeof data === 'string' ? JSON.parse(data) : data; } catch { return; }
      forwarded(message.key, message.text);
    } else if (!bar.hidden) {
      if (is('focus')) { e.stopImmediatePropagation(); field.focus(); }
      if (is('theme')) setTimeout(applyTheme, 0); // the renderer applies it after this capture listener
      if (field.value && (is('output') || is('reset') || is('grid'))) {
        clearTimeout(refresh);
        refresh = setTimeout(() => search(0, true), 180);
      }
    }
  }, true);
  return true;
}`;

/**
 * The pinned renderer predates surface.findMatches. Its core has the same selection and viewport operations,
 * but hardcodes unwrap=true in the Ghostty selection formatter (byte 8). Give find a private, row-preserving
 * copy of that method; leave normal clipboard/selection formatting alone. Install once entry.ts has created the surface,
 * before it begins accepting host messages. Match only this asset; a replacement still boots unmodified if
 * the anchors change (the bundled-document test catches that). Slice once, never run a regex over the bundle.
 */
export function withTerminalFind(html: string): string {
  if (html.includes('id="terminal-find"')) return html;
  const mount = html.indexOf('<div id="terminal"></div><script>');
  const start = html.indexOf('selectionText(){');
  const end = html.indexOf('viewportPointToScreen(', start);
  const listen = html.lastIndexOf(',window.addEventListener("message",');
  const ready = 'v({type:"ready",cols:c.cols,rows:c.rows';
  const at = html.lastIndexOf(ready + '})');
  if (mount < 0 || start < mount || end <= start || end - start > 1500 || listen < end || at < listen) return html;
  const method = html.slice(start, end);
  if (!method.endsWith('}') || !method.includes('"ghostty_terminal_selection_format_buf"') || !method.includes('.setUint8(8,1)')) return html;
  const formatted = method.replace('selectionText()', 'findRows()').replace('.setUint8(8,1)', '.setUint8(8,0)');
  // Register first, not just in capture: a message targeted at window can otherwise focus the terminal
  // textarea before the find field has a chance to keep the keyboard.
  const insert = at + ready.length;
  return html.slice(0, mount) + FIND_BAR + html.slice(mount, start) + formatted + html.slice(start, listen) +
    ',(' + INSTALL_TERMINAL_FIND + ')(c)' + html.slice(listen, insert) + ',find:true' + html.slice(insert);
}
