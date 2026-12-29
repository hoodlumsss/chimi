import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { creatorLockAbi } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import type { CreatorLock } from "@/lib/chimi/creator-lock-rules";
import { useChimi } from "@/components/chimi/provider";

/*
 * Reading creator first-buy locks from the chain (rules and wording in creator-lock-rules.ts). The lock's address is
 * in deployments.json (`creatorLock`); before it's deployed these read nothing.
 */

const EVERY_MS = 30_000;
const PAGE = 200n;

type RawLock = { token: Address; creator: Address; amount: bigint; claimed: bigint; start: bigint; cliffEnd: bigint; vestEnd: bigint };

const toLock = (id: bigint, l: RawLock, lock: Address): CreatorLock => ({
  lock: lock.toLowerCase(),
  id,
  token: l.token.toLowerCase(),
  creator: l.creator.toLowerCase(),
  amount: l.amount,
  claimed: l.claimed,
  start: Number(l.start),
  cliffEnd: Number(l.cliffEnd),
  vestEnd: Number(l.vestEnd),
});

/** Re-reads every EVERY_MS while the page is visible, and on demand. */
function usePolled<T>(key: string | null, read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!key) {
      setData(null);
      return;
    }
    let off = false;
    const run = () => {
      if (document.visibilityState !== "visible") return;
      read()
        .then((d) => !off && setData(d))
        .catch(() => undefined);
    };
    run();
    const timer = setInterval(run, EVERY_MS);
    return () => {
      off = true;
      clearInterval(timer);
    };
    // `read` is keyed by `key`.
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { data, refresh };
}

/** The creator lock's address on this deployment, if it has one. */
export function useCreatorLockAddress(): Address | undefined {
  return useChimi().deployment?.creatorLock?.address;
}

/** Every lock contract on this deployment: the first pad's, and the hook launcher's own (same functions, other address). */
function useLockAddresses(): Address[] {
  const d = useChimi().deployment;
  return [d?.creatorLock?.address, d?.hooks?.firstBuyLock].filter((a): a is Address => !!a);
}

/** A key for a list row: the id alone repeats across lock contracts. */
export const lockKey = (l: CreatorLock) => `${l.lock ?? ""}:${l.id}`;

/** Every lock, oldest first. Null until read; [] on a deployment without the lock. */
export function useAllLocks() {
  const addresses = useLockAddresses();
  const out = usePolled(addresses.length ? addresses.join(":") : null, async () => {
    const all: CreatorLock[] = [];
    for (const address of addresses) {
      const c = { address, abi: creatorLockAbi } as const;
      const n = await publicClient.readContract({ ...c, functionName: "lockCount" });
      for (let i = 0n; i < n; i += PAGE) {
        const page = await publicClient.readContract({ ...c, functionName: "locksPage", args: [i, PAGE] });
        page.forEach((l, k) => all.push(toLock(i + BigInt(k), l as RawLock, address)));
      }
    }
    // Oldest first across both lock contracts.
    return all.sort((a, b) => a.start - b.start);
  });
  return { locks: addresses.length ? out.data : [], refresh: out.refresh, available: addresses.length > 0 };
}

/** The locks on one coin (normally one: its creator's first buy). */
export function useTokenLocks(token: string | undefined) {
  const addresses = useLockAddresses();
  const out = usePolled(addresses.length && token ? `${addresses.join(":")}:${token.toLowerCase()}` : null, async () => {
    const found = await Promise.all(
      addresses.map(async (address) => {
        const c = { address, abi: creatorLockAbi } as const;
        const ids = await publicClient.readContract({ ...c, functionName: "locksOfToken", args: [token as Address] });
        const locks = await Promise.all(ids.map((id) => publicClient.readContract({ ...c, functionName: "getLock", args: [id] })));
        return locks.map((l, k) => toLock(ids[k]!, l as RawLock, address));
      }),
    );
    return found.flat();
  });
  return { locks: out.data, refresh: out.refresh, available: addresses.length > 0 };
}
