import { useEffect, useState } from "react";
import type { Address } from "viem";
import { readAntiSnipeBurned, readHookSnipeHeld, type HookGuard, type useAntiSnipe } from "@/lib/chimi/anti-snipe";
import { amountText, compactCount } from "@/lib/chimi/format";
import { clockText, cutLabel, fallLabel, keptLabel } from "@/lib/chimi/launch-rules";

/*
 * Anti-snipe on the pages people trade from (contracts/src/ChimiCoinV2.sol). While a coin's fall runs, a buy keeps
 * only part of its coins and the rest is burned; the pool and the router still report the whole amount, so the
 * minimum received can't protect anyone and the page has to say it before the buy is made.
 *
 * On a hook coin (../hooks) the fall is a fee instead: a buy pays part of its ETH to the coin's holders and gets coins
 * for the rest. The amount the page shows already has that in, and so does the minimum received.
 */

type Guard = NonNullable<ReturnType<typeof useAntiSnipe>>;

/** The warning over the Buy button while the fall runs: what a buy keeps right now, and when it keeps everything. */
export function AntiSnipeNotice({ guard, symbol }: { guard: Guard | null; symbol: string }) {
  if (!guard?.on) return null;
  return (
    <div role="status" aria-live="off" className="snipe-notice">
      <p className="snipe-notice-top">
        <span>Anti-snipe is on</span>
        <span className="num" aria-label={`${guard.left} seconds left`}>
          {clockText(guard.left)}
        </span>
      </p>
      <span className="snipe-notice-bar" aria-hidden>
        <i style={{ width: `${guard.keptBps / 100}%` }} />
      </span>
      {guard.hook ? (
        <p className="snipe-notice-body">
          Right now <b className="num">{cutLabel(guard.keptBps)}</b> of the ETH a buy spends is an early-buy fee, paid to {symbol} holders. The amount above already counts it. The fee falls every second and
          is gone in <span className="num">{clockText(guard.left)}</span>. Selling is not affected.
        </p>
      ) : (
      <p className="snipe-notice-body">
        A buy right now keeps <b className="num">{keptLabel(guard.keptBps)}</b> of its {symbol}; the other <b className="num">{cutLabel(guard.keptBps)}</b> is burned. It gets better every second. In{" "}
        <span className="num">{clockText(guard.left)}</span> a buy keeps everything. Selling is not affected.
      </p>
      )}
    </div>
  );
}

/** For a coin's facts: the anti-snipe it launched with, and what it burned from early buys. */
export function AntiSnipeFact({ token, guard, symbol, from }: { token: Address; guard: Guard; symbol: string; from?: HookGuard }) {
  const [burned, setBurned] = useState<bigint>();
  const [held, setHeld] = useState<bigint>();
  // Read again when the fall ends: nothing is burned (or charged) after that.
  useEffect(() => {
    let off = false;
    if (guard.hook) {
      if (from) {
        void readHookSnipeHeld(from)
          .then((h) => {
            if (!off) setHeld(h);
          })
          .catch(() => undefined);
      }
    } else {
      void readAntiSnipeBurned(token)
        .then((b) => {
          if (!off) setBurned(b);
        })
        .catch(() => undefined);
    }
    return () => {
      off = true;
    };
  }, [token, guard.on, guard.hook, from?.hook, from?.poolId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="block text-right leading-snug">
      First {fallLabel(guard.seconds)}
      {guard.on ? <span className="text-seal-hi"> · {clockText(guard.left)} left</span> : null}
      {guard.hook ? <span className="block text-xs text-faint">{held !== undefined && held > 0n ? `${amountText(held, 5)} ETH of early-buy fees held for holders` : "Early-buy fees go to holders"}</span> : null}
      {burned !== undefined ? <span className="block text-xs text-faint">{burned > 0n ? `${compactCount(Number(burned / 10n ** 18n))} ${symbol} burned from early buys` : "Nothing was cut"}</span> : null}
    </span>
  );
}
