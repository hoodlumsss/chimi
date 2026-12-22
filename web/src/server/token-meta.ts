import { SIGNED_ON } from "@/lib/chimi/signed-on";
import { createPublicClient, getAddress, http, isAddress, type Address } from "viem";
import { factoryAbi, giwaChain } from "@/lib/chimi/chain";
import { explorerPicture, maySavePicture } from "@/lib/chimi/picture-rules";
import {
  AUTH_NONCE_RE,
  cleanProfile,
  signedTimeProblem,
  tokenRegisterMessage,
  type StoredProfile,
  type TokenProfile,
} from "@/lib/chimi/profile";
import { clientIp, env } from "@/server/env";
import { kv, kvGetJson, kvMGetJson, kvReady, rateLimited } from "@/server/kv";
import { isOwnPicture } from "@/server/own-picture";
import deployment from "../../public/deployments.json";

/**
 * Token profiles, stored the way eve.fun stores them (Arcfun lib/arc-token-meta.ts):
 * one JSON record per token in Upstash Redis under `chimi:token:meta:<lowercase address>`,
 * written by the coin's creator with a signed register, read back in a single MGET.
 * The picture itself is a Vercel Blob URL from POST /api/upload. A coin without one shows the picture GIWA's explorer
 * has for it, if any (lib/chimi/picture-rules.ts says which pictures are shown).
 */

type TokenMetaRecord = {
  description?: string;
  imageUrl?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
  creator?: Address;
  updatedAt?: number;
};

const KEY = (token: string) => `chimi:token:meta:${token.toLowerCase()}`;
const NONCE_KEY = (nonce: string) => `chimi:auth:nonce:${nonce.toLowerCase()}`;
const ICON_KEY = (token: string) => `chimi:token:icon:${token.toLowerCase()}`;
const client = createPublicClient({ chain: giwaChain, transport: http(env("GIWA_RPC") || undefined) });
const factory = deployment.factory as Address;
const explorer = giwaChain.blockExplorers.default.url;
const MAX_TOKENS = 50;
/** Reads per address per minute. A page asks once for all its coins, so nobody browsing comes near it. */
const READS_A_MINUTE = 120;
/** How long the explorer's answer for a coin is kept, "no picture" included; and when to ask again if it didn't answer. */
const ICON_KEEP_S = 60 * 60;
const ICON_RETRY_S = 60;

/** Last good record per warm instance, so a KV blip doesn't blank a picture (same idea as eve.fun). */
const lastGood = new Map<string, TokenMetaRecord>();

function json(body: unknown, status = 200, cache = "no-store") {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });
}

/** The coin's picture as pages get it: the stored one if it's in Chimi's own store. Without a store (local work), any. */
const shownPicture = (rec: TokenMetaRecord | null | undefined) =>
  rec?.imageUrl && (!env("BLOB_READ_WRITE_TOKEN") || isOwnPicture(rec.imageUrl)) ? rec.imageUrl : undefined;

/** The explorer's picture of a coin, "" when it has none. Undefined when it didn't answer. */
async function readExplorerIcon(token: Address): Promise<string | undefined> {
  try {
    const res = await fetch(`${explorer}/api/v2/tokens/${token}`, { signal: AbortSignal.timeout(4000) });
    // The explorer hasn't seen the coin yet.
    if (res.status === 404) return "";
    if (!res.ok) return undefined;
    const body = (await res.json()) as { icon_url?: string | null };
    return explorerPicture(body.icon_url, explorer) ?? "";
  } catch {
    return undefined;
  }
}

/** What the explorer answered, per warm instance; Redis has the same for the other instances. */
const iconKept = new Map<string, { icon: string; until: number }>();

/** The addresses among these that are coins on the Chimi factory. None when the chain can't be read. */
async function onFactory(tokens: Address[]): Promise<Address[]> {
  try {
    const pools = await client.multicall({
      batchSize: 0, // all in one call
      contracts: tokens.map((t) => ({ address: factory, abi: factoryAbi, functionName: "getPool", args: [t] }) as const),
    });
    return tokens.filter((_, i) => {
      const creator = pools[i]?.result?.creator;
      return creator !== undefined && !/^0x0{40}$/i.test(creator);
    });
  } catch {
    return [];
  }
}

/** The explorer's pictures for coins without one on Chimi, by lowercase address. It is only asked about Chimi's coins. */
async function explorerIcons(tokens: Address[]): Promise<Map<string, string>> {
  const icons = new Map<string, string>();
  const now = Date.now();
  let left = tokens.filter((t) => {
    const kept = iconKept.get(t.toLowerCase());
    if (!kept || kept.until <= now) return true;
    icons.set(t.toLowerCase(), kept.icon);
    return false;
  });
  if (left.length && kvReady()) {
    const saved = await kv<(string | null)[]>("MGET", ...left.map(ICON_KEY)).catch(() => []);
    left = left.filter((t, i) => {
      const icon = saved[i];
      if (typeof icon !== "string") return true;
      icons.set(t.toLowerCase(), icon);
      return false;
    });
  }
  if (!left.length) return icons;
  await Promise.all(
    (await onFactory(left)).map(async (token) => {
      const answer = await readExplorerIcon(token);
      const icon = answer ?? "";
      const keep = answer === undefined ? ICON_RETRY_S : ICON_KEEP_S;
      icons.set(token.toLowerCase(), icon);
      iconKept.set(token.toLowerCase(), { icon, until: Date.now() + keep * 1000 });
      if (kvReady()) await kv("SET", ICON_KEY(token), icon, "EX", keep).catch(() => undefined);
    }),
  );
  return icons;
}

/** One coin's picture: the one its creator set on Chimi, else the explorer's. For the coin's preview card. */
export async function tokenImage(token: Address): Promise<string | undefined> {
  let rec: TokenMetaRecord | null = lastGood.get(token.toLowerCase()) ?? null;
  if (kvReady()) {
    try {
      rec = (await kvGetJson<TokenMetaRecord>(KEY(token))) ?? rec;
      if (rec) lastGood.set(token.toLowerCase(), rec);
    } catch {
      /* the last good record, if this instance has one */
    }
  }
  return shownPicture(rec) || (await explorerIcons([token])).get(token.toLowerCase()) || undefined;
}

export async function getTokenMeta(request: Request) {
  if (await rateLimited("token-meta", clientIp(request), READS_A_MINUTE, 60)) {
    return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  }
  const url = new URL(request.url);
  const tokens = [
    ...new Set(
      (url.searchParams.get("tokens") ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter((t) => isAddress(t, { strict: false })),
    ),
  ]
    .slice(0, MAX_TOKENS)
    .map((t) => getAddress(t));

  let records: (TokenMetaRecord | null)[] = tokens.map(() => null);
  if (kvReady() && tokens.length) {
    try {
      records = await kvMGetJson<TokenMetaRecord>(tokens.map(KEY));
      records.forEach((r, i) => r && lastGood.set(tokens[i].toLowerCase(), r));
    } catch (err) {
      console.error("token-meta read failed", err instanceof Error ? err.message : err);
      records = tokens.map((t) => lastGood.get(t.toLowerCase()) ?? null);
    }
  }

  const icons = await explorerIcons(tokens.filter((_, i) => !shownPicture(records[i])));
  const entries = tokens.map((token, i): [string, StoredProfile | null] => {
    const rec = records[i];
    const image = shownPicture(rec) || icons.get(token.toLowerCase()) || undefined;
    if (!rec && !image) return [token.toLowerCase(), null];
    return [
      token.toLowerCase(),
      {
        token,
        image,
        description: rec?.description,
        twitter: rec?.twitter,
        telegram: rec?.telegram,
        website: rec?.website,
        creator: rec?.creator,
        source: rec ? "chimi" : "explorer",
      },
    ];
  });
  const profiles = Object.fromEntries(entries.filter(([, v]) => v));
  // Browsers always ask the CDN (max-age=0). If any requested token has no Chimi profile yet, keep the
  // CDN copy short so a creator's new picture shows up within seconds instead of after a long stale window.
  const complete = tokens.every((t) => profiles[t.toLowerCase()]?.source === "chimi");
  const cache = complete
    ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
    : "public, max-age=0, s-maxage=10, stale-while-revalidate=20";
  return json({ storage: kvReady() && Boolean(env("BLOB_READ_WRITE_TOKEN")), profiles }, 200, cache);
}

type PostBody = TokenProfile & {
  token?: string;
  signature?: `0x${string}`;
  timestamp?: number;
  nonce?: string;
};

export async function postTokenMeta(request: Request) {
  if (!kvReady()) {
    return json({ error: "Shared token profiles aren't switched on yet. Connect an Upstash Redis (KV) store to this project." }, 503);
  }
  if (await rateLimited("register", clientIp(request), 10, 60, true)) {
    return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  }
  const body = (await request.json().catch(() => ({}))) as PostBody;
  if (!body.token || !isAddress(body.token, { strict: false })) return json({ error: "invalid token" }, 400);
  if (!body.signature || !/^0x[0-9a-f]+$/i.test(body.signature)) return json({ error: "missing signature" }, 400);
  if (!body.nonce || !AUTH_NONCE_RE.test(body.nonce)) return json({ error: "invalid nonce" }, 400);
  const timeProblem = signedTimeProblem(body.timestamp, Date.now());
  if (timeProblem) return json({ error: timeProblem }, 400);
  const token = getAddress(body.token);
  const cleaned = cleanProfile(body);
  if ("error" in cleaned) return json({ error: cleaned.error }, 400);

  let creator: Address;
  try {
    const pool = await client.readContract({ address: factory, abi: factoryAbi, functionName: "getPool", args: [token] });
    creator = pool.creator;
  } catch {
    return json({ error: "Token is not on the Chimi factory." }, 404);
  }
  if (!creator || /^0x0{40}$/i.test(creator)) return json({ error: "Token is not on the Chimi factory." }, 404);

  const message = tokenRegisterMessage({
    token,
    profile: cleaned.profile,
    nonce: body.nonce,
    timestamp: body.timestamp!,
    on: SIGNED_ON,
  });
  const valid = await client.verifyMessage({ address: creator, message, signature: body.signature }).catch(() => false);
  if (!valid) return json({ error: "Only the coin's creator can change this. If that's you, reload the page and sign again." }, 401);

  // Same merge rule as eve.fun: if the read fails, write nothing rather than wiping fields.
  let prev: TokenMetaRecord;
  try {
    prev = (await kvGetJson<TokenMetaRecord>(KEY(token))) ?? {};
  } catch {
    return json({ error: "could not save token" }, 503);
  }
  const { imageUrl } = cleaned.profile;
  if (!maySavePicture(imageUrl, { hasStore: Boolean(env("BLOB_READ_WRITE_TOKEN")), own: isOwnPicture(imageUrl), stored: prev.imageUrl })) {
    return json({ error: "Upload the picture to Chimi first." }, 400);
  }

  // Single-use nonce so a captured signature can't be replayed.
  const fresh = await kv<string | null>("SET", NONCE_KEY(body.nonce), "1", "NX", "EX", 60 * 60);
  if (fresh !== "OK") return json({ error: "signature already used — sign again" }, 401);
  const next: TokenMetaRecord = { ...prev, creator, updatedAt: Date.now() };
  for (const [k, v] of Object.entries(cleaned.profile) as [keyof TokenProfile, string][]) {
    if (v) next[k] = v;
    else delete next[k];
  }
  try {
    await kv("SET", KEY(token), JSON.stringify(next));
  } catch {
    return json({ error: "could not save token" }, 503);
  }
  lastGood.set(token.toLowerCase(), next);
  const profile: StoredProfile = {
    token,
    image: shownPicture(next),
    description: next.description,
    twitter: next.twitter,
    telegram: next.telegram,
    website: next.website,
    creator,
    source: "chimi",
  };
  return json({ ok: true, profile });
}
