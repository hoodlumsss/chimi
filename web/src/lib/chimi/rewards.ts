import { SIGNED_ON } from "@/lib/chimi/signed-on";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { publicClient } from "@/lib/chimi/client";
import { readProfiles } from "@/lib/chimi/identity";
import { emptyHouses, houseMessage, requestEnded, requestOf, type HouseAction, type HousesState } from "@/lib/chimi/house-rules";
import { keepKnown } from "@/lib/chimi/known-profile-rules";
import { summarize, type Points, type PointsFile, type Profile } from "@/lib/chimi/points-rules";
import { useChimi } from "@/components/chimi/provider";

/** A value fetched from the server and shared by every component that reads it, refreshed while any of them is open. */
export function shared<T>(load: () => Promise<T>, everyMs: number) {
  let value: { data?: T; error?: string; loading: boolean } = { loading: true };
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let inflight: Promise<void> | undefined;
  const set = (next: typeof value) => {
    value = next;
    for (const l of listeners) l();
  };
  const refresh = () =>
    (inflight ??= load()
      .then((data) => set({ data, loading: false }))
      .catch((e) => set({ ...value, error: e instanceof Error ? e.message : String(e), loading: false }))
      .finally(() => (inflight = undefined)));
  const subscribe = (l: () => void) => {
    listeners.add(l);
    if (listeners.size === 1) {
      void refresh();
      timer = setInterval(() => void refresh(), everyMs);
    }
    return () => {
      listeners.delete(l);
      if (listeners.size === 0) clearInterval(timer);
    };
  };
  const SERVER = { loading: true };
  return {
    use: () => useSyncExternalStore(subscribe, () => value, () => SERVER as typeof value),
    put: (data: T) => set({ data, loading: false }),
    refresh,
  };
}

const points = shared(async (): Promise<Points | null> => {
  const res = await fetch("/api/points");
  const body = (await res.json().catch(() => null)) as { file?: PointsFile | null; writable?: boolean } | null;
  if (!res.ok) throw new Error("Points are unavailable right now.");
  if (!body?.file && body?.writable === false) throw new Error("Points aren’t switched on yet. They need the site’s database.");
  return body?.file ? summarize(body.file) : null;
}, 60_000);

type HousesResponse = { state: HousesState; writable: boolean };

const houses = shared(async (): Promise<HousesResponse> => {
  const res = await fetch("/api/houses");
  const body = (await res.json().catch(() => null)) as HousesResponse | null;
  if (!res.ok || !body?.state) return { state: emptyHouses(), writable: false };
  return body;
}, 30_000);

/** The season's points; `data` is null until the server has read the chain once. */
export const usePoints = points.use;

export const useHouses = houses.use;

/**
 * Up.id names and Dojangs for these wallets. The points book already carries them for traders; anyone else (a house
 * member who hasn't traded, the connected wallet) is read from GIWA here. A wallet whose Dojang couldn't be read is left
 * out, and one whose name couldn't be read has none for now; both are asked about again with the next read.
 */
export function useProfiles(wallets: string[], known?: Record<string, Profile>) {
  const key = [...new Set(wallets.map((w) => w.toLowerCase()))].sort().join(",");
  const [read, setRead] = useState<Record<string, Profile>>({});
  useEffect(() => {
    const missing = key ? key.split(",").filter((w) => !known?.[w] && (!read[w] || read[w].nameUnknown)) : [];
    if (missing.length === 0) return;
    let cancel = false;
    void readProfiles(publicClient, missing)
      .then((got) => !cancel && setRead((had) => withRead(had, got)))
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
    // `read` is left out on purpose: it only grows, and including it would read again after every answer.
  }, [key, known]);
  return { ...read, ...known };
}

/** These profiles with what was just read. Anything GIWA didn't answer about keeps its last known answer. */
function withRead(had: Record<string, Profile>, got: Record<string, Profile>) {
  const out = { ...had };
  for (const [wallet, profile] of Object.entries(got)) {
    const next = keepKnown(had[wallet], profile);
    if (next) out[wallet] = next;
  }
  return out;
}

/**
 * The connected wallet's own profile, read fresh (it may have just got a Dojang). null until its Dojang has been read,
 * so nobody is told they have none because GIWA didn't answer.
 */
export function useMyProfile() {
  const { account } = useChimi();
  const [read, setRead] = useState<Record<string, Profile>>({});
  const [checking, setChecking] = useState(false);
  const check = useCallback(async () => {
    if (!account) return;
    setChecking(true);
    try {
      const got = await readProfiles(publicClient, [account]);
      setRead((had) => withRead(had, got));
    } finally {
      setChecking(false);
    }
  }, [account]);
  useEffect(() => {
    void check().catch(() => undefined);
  }, [check]);
  return { profile: (account && read[account.toLowerCase()]) || null, checking, check };
}

const askedKey = (wallet: string) => `chimi.house.asked.${wallet}`;

/** The request this browser last saw the wallet waiting on. */
function savedAsk(wallet: string): { tag: string; at: number } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(askedKey(wallet)) ?? "null") as { tag?: unknown; at?: unknown } | null;
    return typeof saved?.tag === "string" && typeof saved.at === "number" ? { tag: saved.tag, at: saved.at } : null;
  } catch {
    return null;
  }
}

function saveAsk(wallet: string, ask: { tag: string; at: number } | null) {
  try {
    if (ask) localStorage.setItem(askedKey(wallet), JSON.stringify({ tag: ask.tag, at: ask.at }));
    else localStorage.removeItem(askedKey(wallet));
  } catch {
    /* private mode: the page just goes back to "Ask to join" */
  }
}

/**
 * The house whose head turned the connected wallet's request down, or let it lapse. Only the wallet that asked should
 * hear this and inboxes are public, so its own browser remembers the request and notices when it stops waiting.
 */
export function useEndedRequest(): string | null {
  const { account } = useChimi();
  const { data } = useHouses();
  const me = account?.toLowerCase();
  const [ended, setEnded] = useState<string | null>(null);
  useEffect(() => {
    // Houses that couldn't be read look empty, which says nothing about the request.
    if (!me || !data?.writable) return setEnded(null);
    const now = Date.now();
    const waiting = requestOf(data.state, me, now);
    if (waiting) saveAsk(me, waiting);
    const asked = savedAsk(me);
    const over = !!asked && requestEnded(data.state, me, asked, now);
    if (asked && !waiting && !over) saveAsk(me, null);
    setEnded(over ? asked.tag : null);
  }, [me, data]);
  return ended;
}

/** Signs one house action with the connected wallet (connecting first if needed) and sends it. */
export function useHouseAction() {
  const { account, connect, signMessage } = useChimi();
  const [pending, setPending] = useState<HouseAction["type"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (action: HouseAction) => {
      setPending(action.type);
      setError(null);
      try {
        const time = Date.now();
        let who: string | undefined;
        let signature: string;
        try {
          who = account ?? (await connect())?.who;
          if (!who) throw new Error("Connect a wallet first.");
          signature = await signMessage(houseMessage(action, who, time, SIGNED_ON));
        } catch (e) {
          const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
          if (/reject|denied|cancel/i.test(text)) throw new Error("You cancelled the signature.");
          throw e instanceof Error && /No wallet|Connect/.test(e.message) ? e : new Error("Your wallet couldn't sign the message.");
        }
        const res = await fetch("/api/houses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ wallet: who, action, time, signature }),
        });
        const body = (await res.json().catch(() => ({}))) as Partial<HousesResponse> & { error?: string };
        if (!res.ok || !body.state) {
          // The page may have offered something that is no longer so, such as a request already withdrawn.
          if (res.status < 500) void houses.refresh();
          throw new Error(body.error ?? "Something went wrong. Try again.");
        }
        // Taking a request back is no news to the wallet that did it.
        if (action.type === "withdraw") saveAsk(who.toLowerCase(), null);
        houses.put(body as HousesResponse);
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      } finally {
        setPending(null);
      }
    },
    [account, connect, signMessage],
  );
  return { run, pending, error, clearError: () => setError(null) };
}

export const fmtPoints = (p: number) => (p > 0 && p < 1 ? "<1" : Math.round(p).toLocaleString("en-US"));

export const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`;
