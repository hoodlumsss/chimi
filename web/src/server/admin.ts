/**
 * The operator's token (CHIMI_ADMIN_TOKEN), checked the same way everywhere: a few tries a minute per address, refused
 * outright when the tries can't be counted, and compared without giving away how much of it was right.
 */
import { clientIp, env } from "@/server/env";
import { kvReady, rateLimited } from "@/server/kv";
import { json } from "@/server/store";

const TRIES_A_MINUTE = 20;

function same(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) diff |= (x[i] ?? 0) ^ y[i]!;
  return diff === 0;
}

/** Null when the request carries the operator's token; otherwise the answer to send back. */
export async function refuseUnlessAdmin(request: Request): Promise<Response | null> {
  if (kvReady() && (await rateLimited("admin", clientIp(request), TRIES_A_MINUTE, 60, true))) {
    return json({ error: "Too many tries. Try again in a minute." }, 429, { "retry-after": "60", "cache-control": "no-store" });
  }
  const token = env("CHIMI_ADMIN_TOKEN");
  const given = request.headers.get("authorization") ?? "";
  return token && same(given, `Bearer ${token}`) ? null : json({ error: "forbidden" }, 403, { "cache-control": "no-store" });
}
