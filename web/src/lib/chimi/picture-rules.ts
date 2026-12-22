/**
 * What a picture may be and where it may come from. The server's routes, the preview cards and node's tests share this
 * copy, so it imports nothing.
 *
 * A coin's picture is shown from two places only: Chimi's own store (server/own-picture.ts), and GIWA's explorer when
 * the explorer serves the file itself. Any other address, the explorer's records included, may be a host the coin's
 * creator picked: it would see everyone who looks at the coin, and could swap the picture later.
 */

/** The page sends a JPEG of at most 256 px (lib/chimi/meta.ts shrinkImage), which stays well under this. */
export const MAX_UPLOAD_BYTES = 100 * 1024;

export type PictureType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

const EXTENSION: Record<PictureType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

/** What a file is by its first bytes, whatever its name or its sender says. Undefined for anything but a picture we take. */
export function pictureType(bytes: Uint8Array): PictureType | undefined {
  const starts = (at: number, ...want: number[]) => bytes.length >= at + want.length && want.every((b, i) => bytes[at + i] === b);
  const says = (at: number, text: string) => starts(at, ...[...text].map((c) => c.charCodeAt(0)));
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (says(0, "GIF87a") || says(0, "GIF89a")) return "image/gif";
  if (says(0, "RIFF") && says(8, "WEBP")) return "image/webp";
  return undefined;
}

/** A safe file name for the store: the sender's, without its path or odd characters, ending in what the file really is. */
export function pictureName(claimed: string, type: PictureType): string {
  const base = (claimed.split(/[/\\]/).pop() ?? "").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 76);
  return `${base || "image"}.${EXTENSION[type]}`;
}

/**
 * Whether a coin's profile may be saved with this picture: one in Chimi's own store, or the one the coin already has,
 * so an older coin can still change its links. Without a store (local work) there is nowhere to upload to, so any does.
 */
export function maySavePicture(url: string, at: { hasStore: boolean; own: boolean; stored?: string }): boolean {
  return !url || !at.hasStore || at.own || url === at.stored;
}

/** The picture GIWA's explorer has for a coin, if it is a file on the explorer's own host. */
export function explorerPicture(icon: unknown, explorer: string): string | undefined {
  try {
    const url = new URL(String(icon));
    const home = new URL(explorer);
    return url.protocol === "https:" && url.host === home.host && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A response's body, or undefined as soon as more than `max` bytes of it have arrived; the rest is never read. */
export async function readUpTo(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | undefined> {
  if (!body) return undefined;
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
