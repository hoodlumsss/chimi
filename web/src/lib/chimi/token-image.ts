import { SIGNED_ON } from "@/lib/chimi/signed-on";
import { useEffect, useMemo, useState } from "react";
import { giwaChain } from "@/lib/chimi/chain";
import { readTokenMeta, saveTokenMeta, type TokenMeta } from "@/lib/chimi/meta";
import { explorerPicture } from "@/lib/chimi/picture-rules";
import { cleanProfile, newAuthNonce, tokenRegisterMessage, type StoredProfile } from "@/lib/chimi/profile";

const IPFS_GATEWAY = "https://ipfs.io/ipfs/";
const ARWEAVE_GATEWAY = "https://arweave.net/";

/** Turns a stored image URI (ipfs://, ar://, https://, data:) into something an <img> can load. */
export function resolveImage(uri?: string | null): string | undefined {
  if (!uri) return undefined;
  const value = uri.trim();
  if (!value) return undefined;
  if (value.startsWith("data:image/")) return value;
  if (/^ipfs:\/\//i.test(value)) return IPFS_GATEWAY + value.replace(/^ipfs:\/\/(ipfs\/)?/i, "");
  if (/^ar:\/\//i.test(value)) return ARWEAVE_GATEWAY + value.replace(/^ar:\/\//i, "");
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z2-7]{20,})/.test(value)) return IPFS_GATEWAY + value;
  return undefined;
}

/* Shared profile cache. Every page that shows a token picture reads through here. */
const shared = new Map<string, StoredProfile | null>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let storageOn: boolean | undefined;
/** When a token was last found to have no profile. Those are re-asked after NULL_TTL_MS, so a picture saved
 * after this tab loaded still appears (on navigation or when the tab comes back) without a hard refresh. */
const nullAt = new Map<string, number>();
const NULL_TTL_MS = 15_000;

function needsFetch(t: string) {
  if (inflight.has(t)) return false;
  if (!shared.has(t)) return true;
  return shared.get(t) === null && Date.now() - (nullAt.get(t) ?? 0) > NULL_TTL_MS;
}

function setProfile(t: string, p: StoredProfile | null) {
  shared.set(t, p);
  if (p) nullAt.delete(t);
  else nullAt.set(t, Date.now());
}

function notify() {
  for (const fn of listeners) fn();
}

async function fetchProfiles(tokens: string[]) {
  const missing = tokens.filter(needsFetch);
  if (missing.length === 0) return;
  const job = (async () => {
    try {
      const res = await fetch(`/api/token-meta?tokens=${missing.join(",")}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { storage?: boolean; profiles?: Record<string, StoredProfile> };
      storageOn = Boolean(body.storage);
      for (const t of missing) setProfile(t, body.profiles?.[t] ?? null);
    } catch {
      for (const t of missing) setProfile(t, null);
    } finally {
      for (const t of missing) inflight.delete(t);
      notify();
    }
  })();
  for (const t of missing) inflight.set(t, job);
  await job;
}

// Mobile browsers keep tabs alive (and restore them from the back/forward cache), so re-check
// empty profiles whenever the page is shown again.
if (typeof window !== "undefined") {
  const recheck = () => {
    if (document.visibilityState === "visible") void fetchProfiles([...shared.keys()].slice(0, 50));
  };
  document.addEventListener("visibilitychange", recheck);
  window.addEventListener("pageshow", recheck);
}

export type ResolvedMeta = TokenMeta & { shared: boolean };

function merge(token: string): ResolvedMeta | null {
  const remote = shared.get(token) ?? null;
  const local = readTokenMeta(token);
  if (!remote && !local) return null;
  return {
    description: remote?.description || local?.description || "",
    image: resolveImage(remote?.image) ?? resolveImage(local?.image),
    twitter: remote?.twitter || local?.twitter,
    telegram: remote?.telegram || local?.telegram,
    website: remote?.website || local?.website,
    shared: remote?.source === "chimi",
  };
}

/** True once the page has hydrated: pages opened after that can show the profiles already read on their first render. */
let hydrated = false;

/**
 * Profiles (picture, description, links) for a list of tokens, keyed by lowercase address.
 * Shared profiles come from /api/token-meta; the launching browser's local copy fills any gaps.
 */
export function useTokenProfiles(tokens: readonly string[]) {
  const key = useMemo(() => [...new Set(tokens.map((t) => t.toLowerCase()))].sort().join(","), [tokens]);
  const [tick, setTick] = useState(0);
  // A page opened from another (a coin from the board) has its pictures on its first frame, so a picture carried in
  // from the board lands on a picture.
  const [mounted, setMounted] = useState(hydrated);
  useEffect(() => {
    hydrated = true;
    setMounted(true);
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  useEffect(() => {
    // Preview coins (0xaaa1…) are layout placeholders and have no profile to fetch.
    const list = key ? key.split(",").filter((t) => !t.startsWith("0xaaa1")) : [];
    if (list.length) void fetchProfiles(list);
  }, [key]);
  return useMemo(() => {
    const out: Record<string, ResolvedMeta> = {};
    // Render nothing on the server and on the hydration pass so markup matches.
    if (!mounted) return out;
    for (const t of key ? key.split(",") : []) {
      const m = merge(t);
      if (m) out[t] = m;
    }
    return out;
  }, [key, tick, mounted]);
}

/** Lowercase address -> resolved picture URL. */
export function useTokenImages(tokens: readonly string[]): Record<string, string> {
  const profiles = useTokenProfiles(tokens);
  return useMemo(() => {
    const out: Record<string, string> = {};
    for (const [t, m] of Object.entries(profiles)) if (m.image) out[t] = m.image;
    return out;
  }, [profiles]);
}

export function useTokenProfile(token?: string) {
  const list = useMemo(() => (token ? [token] : []), [token]);
  const profiles = useTokenProfiles(list);
  return token ? profiles[token.toLowerCase()] ?? null : null;
}

export function sharedStorageEnabled() {
  return storageOn;
}

/** Uploads a picture to POST /api/upload (Vercel Blob) and returns its public https URL. */
export async function uploadImage(file: File): Promise<string> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: fd });
  const body = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!res.ok || !body?.url) throw new Error(body?.error || `upload failed: ${res.status}`);
  return body.url;
}

export async function dataUrlToFile(dataUrl: string, name: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob();
  const ext = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "jpg";
  return new File([blob], `${name}.${ext}`, { type: blob.type || "image/jpeg" });
}

export type ProfileInput = {
  description?: string;
  /** A data: URL from shrinkImage() (uploaded first) or an existing https URL. */
  image?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
};

/**
 * Publishes a token profile for everyone, the eve.fun way: upload the picture to Blob,
 * then the creator signs payload hash + nonce + timestamp and the server stores the record in KV.
 */
export async function publishTokenProfile(
  token: string,
  input: ProfileInput,
  sign: (message: string) => Promise<`0x${string}`>,
): Promise<void> {
  // A picture the explorer has for the coin isn't one of Chimi's to save: the coin goes on showing it without.
  const explorers = explorerPicture(input.image, giwaChain.blockExplorers.default.url);
  let imageUrl = explorers ? "" : (input.image?.trim() ?? "");
  if (imageUrl.startsWith("data:")) imageUrl = await uploadImage(await dataUrlToFile(imageUrl, token.slice(2, 10).toLowerCase()));
  const cleaned = cleanProfile({ ...input, imageUrl });
  if ("error" in cleaned) throw new Error(cleaned.error);
  const timestamp = Date.now();
  const nonce = newAuthNonce();
  const message = tokenRegisterMessage({ token, profile: cleaned.profile, nonce, timestamp, on: SIGNED_ON });
  const signature = await sign(message);
  const res = await fetch("/api/token-meta", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, ...cleaned.profile, signature, timestamp, nonce }),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; profile?: StoredProfile };
  if (!res.ok || !body.profile) throw new Error(body.error || `Could not publish (${res.status}).`);
  setProfile(token.toLowerCase(), body.profile);
  storageOn = true;
  const { imageUrl: savedUrl, ...rest } = cleaned.profile;
  saveTokenMeta(token, { ...rest, image: savedUrl || explorers });
  notify();
}

/** Re-reads localStorage-backed profiles (after a launch saves one). */
export function refreshTokenProfiles() {
  notify();
}
