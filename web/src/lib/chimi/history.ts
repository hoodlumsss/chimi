import { useEffect, useMemo, useState } from "react";
import { loadSwapWindow, loadTradesOf, type Coin, type PoolSwap } from "@/lib/chimi/market";

/*
 * A coin's trades as far back as they can be read. The page already follows about a day of them from the node;
 * the rest come once from the chain's explorer, which keeps the whole history. On a fork or when the explorer
 * can't be reached, the day is all there is, and the chart simply starts there.
 */

/** How far back to ask for: longer than any coin here has lived. */
const REACH_S = 400 * 86_400;
const KEEP_MS = 5 * 60_000;

type Old = { swaps: PoolSwap[]; coveredFrom: number };
const cache = new Map<string, { at: number; job: Promise<Old> }>();

function loadHistory(coin: Pick<Coin, "pool" | "tokenIs0"> & Partial<Pick<Coin, "token">>): Promise<Old> {
  const key = coin.pool.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.job;
  const job = loadSwapWindow(coin.pool, coin.tokenIs0, REACH_S, coin.token).then(({ swaps, coveredFrom }) => ({ swaps, coveredFrom }));
  cache.set(key, { at: Date.now(), job });
  job.catch(() => cache.delete(key));
  return job;
}

const inOrder = (a: PoolSwap, b: PoolSwap) => (a.block === b.block ? (a.index ?? 0) - (b.index ?? 0) : a.block < b.block ? -1 : 1);

/**
 * Every trade of this coin that can be read, oldest first: the long history joined with `recent`, the day of
 * trades the page keeps fresh. Undefined until the first of the two has arrived.
 */
export function useSwapHistory(coin: (Pick<Coin, "pool" | "tokenIs0" | "preview"> & Partial<Pick<Coin, "token">>) | undefined, recent: PoolSwap[] | undefined): PoolSwap[] | undefined {
  const pool = coin && !coin.preview ? coin.pool.toLowerCase() : undefined;
  const tokenIs0 = coin?.tokenIs0;
  const token = coin?.token;
  const [old, setOld] = useState<{ pool: string; swaps: PoolSwap[] }>();

  useEffect(() => {
    if (!pool || tokenIs0 === undefined) return;
    let off = false;
    loadHistory({ pool: pool as Coin["pool"], tokenIs0, token })
      .then((found) => !off && setOld({ pool, swaps: found.swaps }))
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [pool, tokenIs0, token]);

  return useMemo(() => {
    const older = old && old.pool === pool ? old.swaps : undefined;
    if (!older && !recent) return undefined;
    // The explorer's times are exact and the node's are worked out from block numbers, so the explorer's copy wins. It
    // can't say who sent a buy, though, so what the recent copy knows about that stays.
    const byKey = new Map<string, PoolSwap>();
    for (const s of recent ?? []) byKey.set(`${s.tx}:${s.index ?? 0}`, s);
    for (const s of older ?? []) {
      const key = `${s.tx}:${s.index ?? 0}`;
      byKey.set(key, byKey.get(key)?.received ? { ...s, received: true } : s);
    }
    return [...byKey.values()].sort(inOrder);
  }, [old, recent, pool]);
}

/* Thirty days of many pools, for their volume -------------------------------------------------- */

const MONTH_S = 30 * 86_400;
/** What has traded since is in the day the page keeps fresh, so this copy stays good for a while. */
const MONTH_KEEP_MS = 30 * 60_000;
const month = new Map<string, { at: number; swaps: PoolSwap[] }>();

/**
 * The last 30 days of trades for each of these coins' pools, keyed by lowercase pool address and filled in as the
 * explorer answers for each. A pool that isn't there yet is still being read; null means the explorer couldn't
 * answer for it, and it is asked again every minute.
 */
export function useMonthOfTrades(coins: Coin[]): Record<string, PoolSwap[] | null> {
  const key = coins
    .filter((c) => !c.preview)
    .map((c) => `${c.pool.toLowerCase()}:${c.tokenIs0 ? 1 : 0}:${c.token.toLowerCase()}`)
    .join(",");
  const [found, setFound] = useState<Record<string, PoolSwap[] | null>>({});

  useEffect(() => {
    if (!key) return;
    const pools = key.split(",").map((item) => {
      const [pool, is0, token] = item.split(":");
      // The coin's address goes along: a hook coin's trades are read by it (market.ts).
      return { pool: pool as Coin["pool"], tokenIs0: is0 === "1", token: token as Coin["token"] };
    });
    let off = false;
    let reading = false;
    const read = async () => {
      const due = pools.filter(({ pool }) => Date.now() - (month.get(pool)?.at ?? 0) > MONTH_KEEP_MS);
      if (reading || due.length === 0) return;
      reading = true;
      await loadTradesOf(due, MONTH_S, (pool, swaps) => {
        if (swaps) month.set(pool, { at: Date.now(), swaps });
        // An older copy is better than none when a later read fails.
        if (!off) setFound((was) => ({ ...was, [pool]: swaps ?? was[pool] ?? null }));
      });
      reading = false;
    };
    // What an earlier visit read shows straight away.
    setFound(Object.fromEntries(pools.flatMap(({ pool }) => (month.has(pool) ? [[pool, month.get(pool)!.swaps]] : []))));
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, 60_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [key]);

  return found;
}
