import { useEffect, useState } from "react";

const EVERY_MS = 5 * 60_000;

/**
 * The ETH Chimi has paid its creators from trading fees (server/creator-rewards.ts): undefined while it loads or when
 * it can't be read. Sweeps come about once a day, so a read every few minutes is plenty.
 */
export function useCreatorRewardsPaid(): number | undefined {
  const [eth, setEth] = useState<number>();
  useEffect(() => {
    let off = false;
    const read = () =>
      void fetch("/api/creator-rewards")
        .then((res) => (res.ok ? (res.json() as Promise<{ paidWei?: string }>) : undefined))
        .then((body) => {
          if (!off && body?.paidWei) setEth(Number(BigInt(body.paidWei)) / 1e18);
        })
        .catch(() => undefined);
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, []);
  return eth;
}
