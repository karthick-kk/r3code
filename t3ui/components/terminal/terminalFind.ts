// The live page owns the query and selection. The host only needs to know whether its fallback drawer
// typing must go there instead of to terminal.write (including on an observe-only or exited terminal).
export function createTerminalFind(
  post: (message: { type: "find"; key: string; text?: string }) => void,
  onChange?: (open: boolean) => void,
) {
  let supported = false;
  let open = false;
  function noteOpen(value: boolean) {
    if (value === open) return;
    open = value;
    onChange?.(value);
  }
  return {
    ready(available: boolean) { supported = available; noteOpen(false); },
    noteOpen,
    close() {
      if (open) post({ type: "find", key: "close" });
      noteOpen(false);
    },
    forward(key: string, data: string): boolean {
      if (key === "cmd+f") {
        if (supported) {
          // Claim typing synchronously: don't wait for focus or an asynchronous page acknowledgement.
          noteOpen(true);
          post({ type: "find", key: "open" });
        }
        return true;
      }
      if (!open) return false;
      // Not all keys have a find equivalent. Consume even the ones we don't handle, never send control bytes.
      if (data.length === 1 && data >= " " && data !== "\x7f") post({ type: "find", key: "text", text: data });
      else if (["escape", "enter", "shift+enter", "backspace", "delete", "left", "right", "home", "end"].includes(key)) {
        post({ type: "find", key });
      }
      return true;
    },
  };
}
