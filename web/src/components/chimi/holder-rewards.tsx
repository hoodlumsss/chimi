import { useEffect, useState } from "react";
import type { Address } from "viem";
import { chimiCoinAbi } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import type { CoinFees } from "@/lib/chimi/fee-split";
import { bpsLabel } from "@/lib/chimi/fee-split";
import { amountText, money } from "@/lib/chimi/format";
import { useEthUsd } from "@/lib/chimi/live";
import { nextSweepMs } from "@/lib/chimi/flywheel-rules";
import { IconGift } from "@/components/chimi/icons";
import { useChimi } from "@/components/chimi/provider";
import { toast } from "@/components/chimi/toast";
import { duration, useNow } from "@/components/chimi/rewards-bits";
import { toastSent } from "@/components/chimi/trade-done";
import { short } from "@/lib/chimi/market";
import { NotConfirmed } from "@/lib/chimi/tx";

/*
 * "Rewards to holders" on a coin's page (contracts/src/ChimiCoin.sol, ChimiHolderRewards.sol): the coin's share of its
 * ETH fees for holders, what has been shared so far, what is waiting for the next share (the keeper passes it on once
 * a day, after it sweeps the pools at 00:10 KST), and Claim for this wallet's part. Everything is read from the chain.
 */

type Mine = { owed: bigint; claimed: bigint };

function useMine(token: Address, me: Address | undefined, bump: number) {
  const [mine, setMine] = useState<Mine | null>(null);
  useEffect(() => {
    setMine(null);
    if (!me) return;
    let off = false;
    const read = async () => {
      if (document.visibilityState !== "visible") return;
      const base = { address: token, abi: chimiCoinAbi } as const;
      const [owed, claimed] = await Promise.all([
        publicClient.readContract({ ...base, functionName: "rewardsOf", args: [me] }),
        publicClient.readContract({ ...base, functionName: "rewardsClaimed", args: [me] }),
      ]);
      if (!off) setMine({ owed, claimed });
    };
    void read().catch(() => undefined);
    const timer = setInterval(() => void read().catch(() => undefined), 30_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [token, me, bump]);
  return mine;
}

export function HolderRewardsCard({ coin, fees }: { coin: { token: Address; symbol: string }; fees: CoinFees | null }) {
  const { account, connect, claimRewards } = useChimi();
  const [bump, setBump] = useState(0);
  const [busy, setBusy] = useState(false);
  const mine = useMine(coin.token, account ?? undefined, bump);
  const usd = useEthUsd();
  const now = useNow(30_000);
  const rewards = fees?.rewards;
  if (!fees || !rewards || !fees.split.coinHoldersBps) return null;
  // The keeper shares right after its daily sweep.
  const untilShare = now === null ? null : nextSweepMs(now) - now;
  const eth = (wei: bigint, digits = 6) => `${amountText(wei, digits)} ETH`;
  const usdOf = (wei: bigint) => (usd ? money((Number(wei) / 1e18) * usd) : undefined);

  const claim = async () => {
    setBusy(true);
    try {
      const { amount } = await claimRewards(coin.token);
      toast(amount > 0n ? { kind: "good", title: `Claimed ${eth(amount)}`, body: "It’s in your wallet as ETH." } : { kind: "info", title: "Nothing to claim yet" });
      setBump((n) => n + 1);
    } catch (e) {
      if (e instanceof NotConfirmed) toastSent(e.hash);
      else toast({ kind: "bad", title: "The claim didn’t go through", body: short(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card p-5" aria-label="Holder rewards">
      <h3 className="flex items-center gap-1.5 text-[15px] font-semibold">
        <IconGift size={15} className="text-indigo" />
        Holder rewards
      </h3>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">
        {bpsLabel(fees.split.coinHoldersBps)} of {coin.symbol}’s ETH fees are shared among everyone holding it, by how much they hold. Shared once a day; claim
        any time.
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        <div className="min-w-0 rounded-2xl border border-line/80 bg-raise/40 px-3.5 py-2.5">
          <dt className="text-xs text-muted">Shared so far</dt>
          <dd className="num mt-0.5 truncate text-[15px] font-semibold">{eth(rewards.shared, 5)}</dd>
          {usdOf(rewards.shared) ? <dd className="num truncate text-[11.5px] text-faint">{usdOf(rewards.shared)}</dd> : null}
        </div>
        <div className="min-w-0 rounded-2xl border border-line/80 bg-raise/40 px-3.5 py-2.5">
          <dt className="text-xs text-muted">Next share</dt>
          <dd className="num mt-0.5 truncate text-[15px] font-semibold">{untilShare === null ? "—" : `in ${duration(untilShare)}`}</dd>
          <dd className="num truncate text-[11.5px] text-faint">{rewards.waiting > 0n ? `${eth(rewards.waiting)} waiting` : "plus today’s fees"}</dd>
        </div>
      </dl>
      <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-indigo/30 bg-indigo/8 px-3.5 py-3">
        {account ? (
          <>
            <div className="min-w-0">
              <div className="text-xs text-muted">Yours to claim</div>
              <div className="num truncate text-[17px] font-semibold">{mine ? eth(mine.owed) : "—"}</div>
              {mine && mine.claimed > 0n ? <div className="num truncate text-[11.5px] text-faint">{eth(mine.claimed)} claimed before</div> : null}
            </div>
            <button type="button" className="btn btn-sm btn-primary shrink-0" disabled={busy || !mine || mine.owed === 0n} onClick={() => void claim()}>
              {busy ? "Claiming…" : "Claim"}
            </button>
          </>
        ) : (
          <>
            <span className="text-sm text-muted">Hold {coin.symbol} to earn a share.</span>
            <button type="button" className="btn btn-sm shrink-0" onClick={() => void connect()}>
              Connect
            </button>
          </>
        )}
      </div>
    </section>
  );
}
