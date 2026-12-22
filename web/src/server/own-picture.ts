/**
 * Whether a picture is in Chimi's own Blob store. A store's public host starts with its id, which is part of the
 * read-write token (vercel_blob_rw_<store id>_<secret>), so nothing extra has to be set. Any other host could swap the
 * picture later or see who looks at it.
 */
import { env } from "@/server/env";

export function ownPictureHost(): string | null {
  const id = /^vercel_blob_rw_([a-z0-9]+)_/i.exec(env("BLOB_READ_WRITE_TOKEN") ?? "")?.[1];
  return id ? `${id.toLowerCase()}.public.blob.vercel-storage.com` : null;
}

/** False for every picture when there is no store: nothing can have been uploaded to it. */
export function isOwnPicture(url: string): boolean {
  const host = ownPictureHost();
  try {
    const u = new URL(url);
    return !!host && u.protocol === "https:" && u.host === host && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}
