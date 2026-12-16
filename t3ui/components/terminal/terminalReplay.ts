// Attach/observe and snapshot fields derived from T3 Code (MIT), packages/contracts/src/terminal.ts.
import { createScreenBuffer, createSnapshotGate } from "./terminalMessages";

// Match the server's replay window and restored-history budget. Ghostty accepts raw control prefixes,
// not historySequenceState: deliberately leave supportsSnapshotSequenceState off both requests.
const MAX_HISTORY_BYTES = 512 * 1024;
type Cursor = { sessionGeneration: string; afterSequence: number };
type Message = { type: "reset" | "output"; data: string };

function sequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function snapshotCursor(snapshot: Record<string, unknown>): Cursor | undefined {
  const { sessionGeneration, sequence: afterSequence } = snapshot;
  if (typeof sessionGeneration !== "string" || !sessionGeneration.trim() || sessionGeneration.length > 128 ||
      !sequence(afterSequence) || snapshot.historySequenceState) return undefined;
  return { sessionGeneration, afterSequence };
}

/** One per mounted pane, never shared by two renderers of the same PTY. The cursor describes this
 * buffer, not the fact that some other pane has already opened the terminal (terminalAttachResume). */
export function createTerminalReplay(post: (message: Message) => void, limit?: number) {
  const screen = createScreenBuffer(limit);
  const gate = createSnapshotGate();
  let session: string | undefined;
  let cursor: Cursor | undefined;

  function invalidate() {
    cursor = undefined;
    gate.invalidate();
  }
  function resync() {
    invalidate();
    return "resync" as const;
  }
  function display(type: Message["type"], data: string) {
    if (type === "output") gate.invalidate();
    const message = { type, data };
    screen.note(message);
    post(message);
  }

  return {
    text: screen.text,
    invalidate,
    bind(key: string, restart: boolean) {
      if (session === key && !restart) return;
      invalidate();
      screen.clear();
      if (session !== undefined) post({ type: "reset", data: "" });
      session = key;
    },
    notice(data: string) {
      invalidate();
      display("output", data);
    },
    /** Build at subscribe time, including on reconnect, never when an async open starts. */
    request(fields: Record<string, unknown>, resume: boolean) {
      const payload = { ...fields, maxHistoryBytes: MAX_HISTORY_BYTES, ...(resume && screen.intact() ? cursor : undefined) };
      let answered = false;
      return {
        payload,
        snapshot(value: Record<string, unknown>, restarted: boolean): "applied" | "duplicate" | "resync" {
          // Only the initial reply may be relative to this base. A transport reusing the payload
          // after that must request a full image, not an overlapping delta from the old position.
          const { sessionGeneration, afterSequence } = payload;
          delete payload.sessionGeneration;
          delete payload.afterSequence;
          const next = snapshotCursor(value);
          const { history } = value;
          if (typeof history !== "string") return resync();
          if (value.incremental === true) {
            if (restarted || !next || !cursor || next.sessionGeneration !== cursor.sessionGeneration) return resync();
            if (answered && next.afterSequence <= cursor.afterSequence) return "duplicate";
            if (!screen.intact() || sessionGeneration !== cursor.sessionGeneration || afterSequence !== cursor.afterSequence ||
                next.afterSequence < afterSequence || (next.afterSequence === afterSequence && history)) return resync();
            if (history) display("output", history);
          } else {
            if (restarted || next?.sessionGeneration !== cursor?.sessionGeneration) gate.invalidate();
            if (gate.accept(history)) display("reset", history);
          }
          answered = true;
          cursor = next;
          return "applied";
        },
      };
    },
    /** Activity also consumes a sequence. A clear rotates the generation but doesn't tell us the new one. */
    live(event: Record<string, unknown>): boolean {
      if (event.type === "closed") invalidate();
      else if (event.type === "cleared") {
        invalidate();
        display("reset", typeof event.pendingControlSequence === "string" ? event.pendingControlSequence : "");
      } else {
        if (event.type === "output" && typeof event.data !== "string") {
          invalidate();
          return false;
        }
        if (cursor && sequence(event.sequence)) {
          if (event.sequence <= cursor.afterSequence) return false;
          // Unlike a coalesced snapshot, a live event does not account for missing output.
          if (event.sequence !== cursor.afterSequence + 1) invalidate();
          else cursor.afterSequence = event.sequence;
        } else if (event.type === "output") {
          // Includes unsequenced recovery output. Keep rendering, but don't guess a position.
          invalidate();
        }
        if (event.type === "output" && typeof event.data === "string") display("output", event.data);
      }
      return true;
    },
  };
}
