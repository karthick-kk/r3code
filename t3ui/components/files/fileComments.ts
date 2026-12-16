// Files selections use the same review-comment wire record as comments (reviewCommentContext.ts,
// composerContextRecords.ts and shared/reviewCommentFormat.ts). A quote has no note, not a made-up comment.
import type { EditorSelection } from "nsh/base";
import { contextMarker, sanitizeContextLabel, toComposerContextId } from "../composer/contextChips";
import type { LargeText } from "./largeText";

export interface FileLineRange { startLine: number; endLine: number }
export interface FileComment extends FileLineRange { id: string; text: string }
export type FileSource = string | Pick<LargeText, "count" | "record">;

let sequence = 0;
/** nextFileCommentId. */
export function nextFileCommentId(): string {
  sequence += 1;
  return `file-comment-${Date.now()}-${sequence}`;
}

export function fileLineRange(anchor: number, line: number): FileLineRange {
  const startLine = Math.max(1, Math.min(anchor, line));
  return { startLine, endLine: Math.max(startLine, anchor, line) };
}

/** FileSelectionToolbar's resolveEditorSelectedLineRange, with NSH's zero-based, half-open anchor/head pairs. */
export function selectedEditorLines(selections: readonly EditorSelection[], lineCount: number): FileLineRange | null {
  let startLine = Infinity;
  let endLine = 0;
  for (const { anchor, head } of selections) {
    if (anchor.line === head.line && anchor.column === head.column) continue;
    const [first, last] = anchor.line > head.line ? [head, anchor] : [anchor, head];
    // A selection ending at the start of the next line includes the break, not that line.
    const end = last.line > first.line && last.column === 0 ? last.line : last.line + 1;
    startLine = Math.min(startLine, Math.max(1, Math.min(lineCount, first.line + 1)));
    endLine = Math.max(endLine, Math.min(lineCount, end));
  }
  return startLine <= endLine ? { startLine, endLine } : null;
}

/** formatFileCommentRange: "L12" or "L12 to L15". */
export function formatFileCommentRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine} to L${endLine}`;
}

// The contracts count UTF-16 units. Cutting between surrogate halves produces invalid wire text.
function bounded(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const MAX_DIFF = 32_000;
const TRUNCATED = "\n… truncated …";
function reviewText(value: string, max: number): string {
  return value.length <= max ? value : bounded(value, max - TRUNCATED.length) + TRUNCATED;
}

/** inferReviewCommentFenceLanguage: the file's extension, a dotfile's name, else "text". */
export function inferFenceLanguage(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  const language = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : name.startsWith(".") ? name.slice(1) : "";
  return !language || /[\s`]/.test(language) ? "text" : bounded(language, 64);
}

function selectedText(contents: FileSource, start: number, end: number): string {
  if (typeof contents === "string") return contents.split(/\r\n|\r|\n/).slice(start, end + 1).join("\n");
  // A full-file view may index hundreds of MB. Decode only the selected rows through the wire limit.
  const lines: string[] = [];
  let length = 0;
  for (let index = start; index <= end && index < contents.count && length <= MAX_DIFF; index++) {
    const line = contents.record(index);
    lines.push(line);
    length += line.length + (index === start ? 0 : 1);
  }
  return lines.join("\n");
}

/** buildFileReviewComment as the composer's context record. */
export function fileReviewCommentRecord(comment: FileComment, filePath: string, contents: FileSource) {
  const { startLine, endLine } = fileLineRange(comment.startLine, comment.endLine);
  const rangeLabel = formatFileCommentRange(startLine, endLine);
  const name = filePath.split(/[\\/]/).at(-1) ?? filePath;
  const text = reviewText(comment.text.trim(), 16_000);
  return {
    version: 1 as const,
    contextId: toComposerContextId(`review-comment_${comment.id}`),
    kind: "review-comment" as const,
    label: sanitizeContextLabel(`${name} ${rangeLabel}`, "review-comment").replace(/[\ud800-\udbff]$/, "").trimEnd(),
    // v0.1.16's web producer still clamps to 255; the wire accepts 4096 from other producers.
    sectionId: bounded(`file:${filePath}`, 255),
    sectionTitle: text ? "File comment" : "File excerpt",
    filePath: bounded(filePath, 2_048),
    startIndex: startLine - 1,
    endIndex: endLine - 1,
    rangeLabel,
    text,
    diff: reviewText(selectedText(contents, startLine - 1, endLine - 1), MAX_DIFF),
    fenceLanguage: inferFenceLanguage(filePath),
  };
}

export const fileReviewCommentMarker = (record: ReturnType<typeof fileReviewCommentRecord>) => contextMarker("review-comment", record.contextId, record.label);
