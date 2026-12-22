import { env, clientIp } from "@/server/env";
import { rateLimited } from "@/server/kv";
import { MAX_UPLOAD_BYTES, pictureName, pictureType } from "@/lib/chimi/picture-rules";

/**
 * POST /api/upload — store a public token picture or house seal in Vercel Blob, like eve.fun's
 * app/api/upload/route.ts. The browser already shrinks pictures to 256px JPEG
 * (lib/chimi/meta.ts shrinkImage), so files are ~20-40 KB and need no resize on delivery.
 * What a file is comes from its first bytes, never from the name or type it was sent with.
 * Needs BLOB_READ_WRITE_TOKEN (added by Vercel when a Blob store is connected).
 */

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export async function postUpload(request: Request) {
  if (!env("BLOB_READ_WRITE_TOKEN")) {
    return json({ error: "Picture uploads aren't switched on yet. Connect a Vercel Blob store to this project." }, 503);
  }
  // Anyone may upload, so when the uploads can't be counted none is taken.
  if (await rateLimited("upload", clientIp(request), 12, 60, true)) {
    return json({ error: "Too many uploads. Wait a minute and try again." }, 429, { "retry-after": "60" });
  }
  const form = await request.formData().catch(() => null);
  if (!form) return json({ error: "invalid form" }, 400);
  const file = form.get("file");
  if (!(file instanceof File) || file.size <= 0) return json({ error: "no file" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return json({ error: "That picture is too big. The limit is 100 KB." }, 413);
  const type = pictureType(new Uint8Array(await file.arrayBuffer()));
  if (!type) return json({ error: "That file isn't a JPEG, PNG, GIF or WebP picture." }, 415);

  try {
    const { put } = await import("@vercel/blob");
    const blob = await put(`chimi/${pictureName(file.name, type)}`, file, {
      access: "public",
      addRandomSuffix: true,
      contentType: type,
      cacheControlMaxAge: 60 * 60 * 24 * 365,
    });
    if (!blob.url) return json({ error: "upload returned no URL" }, 502);
    return json({ url: blob.url });
  } catch (err) {
    console.error("[upload]", err instanceof Error ? err.message : "failed");
    return json({ error: "upload failed" }, 502);
  }
}
