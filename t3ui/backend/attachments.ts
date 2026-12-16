import fs, { type Stats } from "fs/promises";
import { basename, isAbsolute } from "path";
import { platform } from "nsh";
import { isLocalLoopbackHost, isSharedAddressSpaceHost, isTailnetHost } from "../pages/settings/environments/routeLabels";

export type AttachmentKind = "image" | "file";
export type AttachmentStatus = "ready" | "uploading" | "uploaded" | "failed";
export interface DraftAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  status: AttachmentStatus;
  error?: string;
  /** attachmentUploadQueue: upload progress 0..1 while `status` is "uploading". */
  progress?: number;
}
export interface AttachmentCapabilities {
  supported: boolean;
  files: boolean;
  maxCount: number;
  maxImageBytes: number;
  maxFileBytes: number;
  maxTotalImageBytes: number;
}
export const IMAGE_TYPES = ["image/gif", "image/jpeg", "image/png", "image/webp"];
export const MAX_ATTACHMENT_COUNT = 100;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_DIRECT_FILE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_RANGE_BYTES = 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 80 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", txt: "text/plain", md: "text/markdown", json: "application/json", pdf: "application/pdf",
  csv: "text/csv", html: "text/html", css: "text/css", js: "text/javascript", ts: "text/typescript",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo", ogv: "video/ogg", mp3: "audio/mpeg", wav: "audio/wav", zip: "application/zip",
};

const GENERIC_MIME_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);
const VIDEO_EXTENSIONS = ["avi", "m4v", "mkv", "mov", "mp4", "ogv", "webm"];

/** shared/video.ts videoMimeType: a `video/*` type, or (for an unset or generic type) the one the extension names. */
export function videoMimeType(attachment: { name: string; mimeType: string }): string | null {
  const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mimeType.startsWith("video/") && !GENERIC_MIME_TYPES.has(mimeType)) return mimeType;
  if (mimeType !== "" && !GENERIC_MIME_TYPES.has(mimeType)) return null;
  const dot = attachment.name.lastIndexOf(".");
  const extension = dot < 0 ? "" : attachment.name.slice(dot + 1).toLowerCase();
  return VIDEO_EXTENSIONS.includes(extension) ? (MIME_TYPES[extension] ?? null) : null;
}

/** types.ts isVideoAttachment. */
export const isVideoAttachment = (attachment: { name: string; mimeType: string }): boolean => videoMimeType(attachment) !== null;

export function attachmentMimeType(name: string, mime: string): string {
  const normalized = mime.trim().toLowerCase();
  if (normalized) return normalized;
  const extension = name.toLowerCase().split(".").pop() ?? "";
  return MIME_TYPES[extension] ?? "application/octet-stream";
}

/** Read only the path the user selected, after checking its size. */
export function attachmentLocalPath(input: string, os: string | undefined = platform?.os): string {
  let path = input;
  if (input.startsWith("file:")) {
    const url = new URL(input);
    if (url.protocol !== "file:" || (url.hostname && url.hostname !== "localhost")) throw new Error("Choose a local file");
    path = decodeURIComponent(url.pathname);
  }
  // These macOS system aliases are absolute symlinks. The host's confined
  // filesystem refuses to follow them even when the target is permitted.
  if (os === "macos" && (path === "/var" || path.startsWith("/var/") || path === "/tmp" || path.startsWith("/tmp/"))) return `/private${path}`;
  return os === "windows" && /^\/[a-z]:\//i.test(path) ? path.slice(1).replaceAll("/", "\\") : path;
}

type FileInfo = Pick<Stats, "size" | "mtimeMs" | "isFile">;
export interface AttachmentFileSystem {
  stat(path: string): Promise<FileInfo>;
  readFile(path: string): Promise<Uint8Array>;
  readFileRange?(path: string, offset: number, length: number): Promise<Uint8Array>;
}
// Only patched macOS hosts provide the range operation. Stock NSH must stay usable.
const attachmentFs = fs as typeof fs & Pick<AttachmentFileSystem, "readFileRange">;

type SavedRoute = { url: string; alternateUrls?: string[]; relay?: unknown; ssh?: { localPort: number } };

/** A relay or SSH forward can itself have a loopback address. Check route metadata before its host. */
function directUploadEndpoint(endpoint: string, tailscalePeer: boolean, routes: readonly SavedRoute[]): boolean {
  try {
    const url = new URL(endpoint);
    if (!["ws:", "wss:", "http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        (url.pathname !== "/" && url.pathname !== "/ws")) return false;
    const host = url.hostname;
    const loopback = isLocalLoopbackHost(host);
    for (const route of routes) {
      if (!route.ssh && !route.relay) continue;
      if (loopback && route.ssh?.localPort === Number(url.port)) return false;
      if ([route.url, ...(route.alternateUrls ?? [])].some((address) => new URL(address).host === url.host)) return false;
    }
    // A short MagicDNS name, unlike a .ts.net name, requires confirmation from this socket's peer.
    return loopback || isTailnetHost(host) || isSharedAddressSpaceHost(host) || tailscalePeer;
  } catch { return false; }
}

export function attachmentUploadLimit(endpoint: string, advertised: { maxUploadBytes?: unknown; tailscalePeer?: unknown } | null,
  routes: readonly SavedRoute[], files: AttachmentFileSystem = attachmentFs): number {
  const bytes = advertised?.maxUploadBytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) return 0;
  const direct = bytes > MAX_FILE_BYTES && typeof files.readFileRange === "function" && directUploadEndpoint(endpoint, advertised?.tailscalePeer === true, routes);
  return Math.min(bytes, direct ? MAX_DIRECT_FILE_BYTES : MAX_FILE_BYTES);
}

export function fileAttachmentTooLargeMessage(name: string, maxUploadBytes: number): string {
  const maxUploadSize = maxUploadBytes >= 1024 * 1024 && maxUploadBytes % (1024 * 1024) === 0
    ? `${maxUploadBytes / (1024 * 1024)} MB`
    : maxUploadBytes >= 1024 && maxUploadBytes % 1024 === 0
      ? `${maxUploadBytes / 1024} KB`
      : `${maxUploadBytes} ${maxUploadBytes === 1 ? "byte" : "bytes"}`;
  return `'${name}' exceeds the ${maxUploadSize} attachment limit.`;
}

/** Only the reader closes over the selected path. No Blob is exposed to thumbnail or clipboard code. */
export interface RangedAttachment {
  name: string;
  type: string;
  size: number;
  readRange(offset: number, length: number, cancelled: () => boolean): Promise<Uint8Array>;
}

export const FILE_CHANGED = "The file changed while it was being read; choose it again";
const CANCELLED = "Attachment upload cancelled";

export async function attachmentFileFromPath(input: string, maxFileBytes = MAX_FILE_BYTES, files: AttachmentFileSystem = attachmentFs): Promise<File | RangedAttachment> {
  const path = attachmentLocalPath(input);
  if (!isAbsolute(path)) throw new Error("Enter an absolute local file path");
  const info = await files.stat(path);
  if (!info.isFile()) throw new Error("Choose a regular file");
  const { size, mtimeMs } = info;
  const name = basename(path) || "attachment";
  const type = attachmentMimeType(name.trim(), "");
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("Choose a non-empty file");
  if (IMAGE_TYPES.includes(type) && size > MAX_IMAGE_BYTES) throw new Error("Images must be between 1 byte and 10 MiB");
  // Images treated as generic files by the composer (no re-encode here) keep the old file limit too.
  const imageFile = type.startsWith("image/") || /\.(avif|bmp|dng|hei[cf]|ico|jfif|tiff?)$/i.test(name.trim());
  const range = typeof files.readFileRange === "function" ? files.readFileRange.bind(files) : null;
  const limit = Math.min(Number.isSafeInteger(maxFileBytes) ? maxFileBytes : MAX_FILE_BYTES, range && !imageFile ? MAX_DIRECT_FILE_BYTES : MAX_FILE_BYTES);
  if (!IMAGE_TYPES.includes(type) && size > limit) throw new Error(fileAttachmentTooLargeMessage(name, limit));
  const checkFile = async () => {
    const current = await files.stat(path);
    if (!current.isFile() || current.size !== size || current.mtimeMs !== mtimeMs) throw new Error(FILE_CHANGED);
  };
  if (size > MAX_FILE_BYTES) {
    if (!range || !Number.isFinite(mtimeMs)) throw new Error("Cannot stream this file");
    return {
      name, type, size,
      async readRange(offset, length, cancelled) {
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > MAX_RANGE_BYTES || offset + length > size) {
          throw new Error("Invalid attachment range");
        }
        // Revalidate at upload/retry and before releasing each chunk, including the final one.
        if (offset === 0) await checkFile();
        if (cancelled()) throw new Error(CANCELLED);
        const bytes = await range(path, offset, length);
        if (cancelled()) throw new Error(CANCELLED);
        if (bytes.byteLength !== length) throw new Error(FILE_CHANGED);
        await checkFile();
        return bytes;
      },
    };
  }
  const bytes = await files.readFile(path);
  if (bytes.length !== size) throw new Error(FILE_CHANGED);
  await checkFile();
  return new File([bytes], name, { type });
}

/** Only server-issued relative upload URLs on the current environment are allowed. */
export function attachmentUploadUrl(endpoint: string, relativeUrl: string): string {
  if (!relativeUrl.startsWith("/api/attachments/upload/") || relativeUrl.startsWith("//")) throw new Error("Environment returned an invalid upload URL");
  const base = new URL(endpoint);
  base.protocol = base.protocol === "wss:" || base.protocol === "https:" ? "https:" : "http:";
  base.pathname = "/";
  base.search = "";
  base.hash = "";
  const target = new URL(relativeUrl, base);
  if (target.origin !== base.origin || !target.pathname.startsWith("/api/attachments/upload/")) throw new Error("Environment returned an invalid upload URL");
  return target.toString();
}

/** attachmentUploadState.formatAttachmentUploadProgress: "NN%" from a 0..1 progress, clamped. */
export function formatAttachmentUploadProgress(progress: number): string {
  const bounded = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  return `${Math.floor(bounded * 100)}%`;
}

/**
 * attachmentUploadQueue.uploadBytes progress without XMLHttpRequest: the file is sent as a streamed
 * body (fetch sends a ReadableStream chunked as it is read) and progress counts the bytes handed to
 * the transport, reported in 5% steps like the reference (Math.floor(progress * 20)).
 */
export function progressUploadBody(file: Blob | RangedAttachment, onProgress: (progress: number) => void,
  options: number | { signal?: AbortSignal; live?: () => boolean; onReadError?: (message: string) => void } = {}): ReadableStream<Uint8Array> {
  const chunkBytes = typeof options === "number" ? options : "readRange" in file ? MAX_RANGE_BYTES : 64 * 1024;
  const { signal, live, onReadError } = typeof options === "number" ? {} : options;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new Error("Invalid attachment chunk size");
  const total = file.size;
  let sent = 0;
  let lastStep = -1;
  let stopped = false;
  let abort: () => void;
  const stop = () => {
    stopped = true;
    signal?.removeEventListener("abort", abort);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => { stop(); controller.error(new Error(CANCELLED)); };
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort);
    },
    cancel: stop,
    async pull(controller) {
      if (stopped) return;
      if (live && !live()) { abort(); return; }
      if (sent >= total) { stop(); controller.close(); return; }
      const length = Math.min(total - sent, chunkBytes, MAX_RANGE_BYTES);
      try {
        const chunk = "readRange" in file
          ? await file.readRange(sent, length, () => stopped)
          : new Uint8Array(await file.slice(sent, sent + length).arrayBuffer());
        if (stopped) return;
        if (live && !live()) { abort(); return; }
        if (chunk.byteLength !== length) throw new Error(FILE_CHANGED);
        controller.enqueue(chunk);
        sent += length;
        const progress = sent / total;
        const step = Math.floor(progress * 20);
        if (step !== lastStep) { lastStep = step; onProgress(progress); }
        if (!stopped && sent >= total) { stop(); controller.close(); }
      } catch (error) {
        if (stopped) return;
        stop();
        // Host errors may include the selected path. Only safe copy crosses into fetch or the draft.
        const message = error instanceof Error && error.message === FILE_CHANGED ? FILE_CHANGED : "Could not read the attachment";
        onReadError?.(message);
        throw new Error(message);
      }
    },
  }, { highWaterMark: 0 });
}
