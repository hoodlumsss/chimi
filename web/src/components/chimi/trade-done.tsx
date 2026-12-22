import { useCallback, useEffect, useRef, useState } from "react";
import { IconCheck } from "@/components/chimi/icons";
import { toast } from "@/components/chimi/toast";
import { giwaChain } from "@/lib/chimi/chain";

/*
 * The moment a trade confirms: the trade button turns green with a check ("Bought", "Sold") for a couple of seconds,
 * and what you got ("+8.8M FLYT", "+0.012 ETH") floats up out of it and fades. Used by the coin page and Swap.
 */

export type Done = { side: "buy" | "sell"; got: string; at: number };

export function useTradeDone(ms = 2600): [Done | undefined, (side: "buy" | "sell", got: string) => void] {
  const [done, setDone] = useState<Done>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mark = useCallback(
    (side: "buy" | "sell", got: string) => {
      clearTimeout(timer.current);
      setDone({ side, got, at: Date.now() });
      timer.current = setTimeout(() => setDone(undefined), ms);
    },
    [ms],
  );
  useEffect(() => () => clearTimeout(timer.current), []);
  return [done, mark];
}

/** The button's words while it shows the trade went through. */
export function DoneLabel({ side }: { side: "buy" | "sell" }) {
  return (
    <span className="done-label">
      <span className="done-check">
        <IconCheck size={15} />
      </span>
      {side === "buy" ? "Bought" : "Sold"}
    </span>
  );
}

/** What the trade brought in, rising out of the button. Put it inside a `relative` box around the button. */
export function DoneFloat({ done }: { done?: Done }) {
  if (!done) return null;
  return (
    <span key={done.at} aria-live="polite" className="done-float num">
      {done.got}
    </span>
  );
}

const explorerTx = (hash: string) => `${giwaChain.blockExplorers.default.url}/tx/${hash}`;

/** What a form says about a transaction the wallet sent and the node hasn't confirmed (NotConfirmed in lib/chimi/tx.ts). */
export function SentNote({ hash }: { hash: string }) {
  return (
    <>
      Sent, not confirmed yet.{" "}
      <a href={explorerTx(hash)} target="_blank" rel="noopener noreferrer" className="font-medium text-fg underline underline-offset-2">
        Check it on the explorer
      </a>{" "}
      before you send it again.
    </>
  );
}

/** The same in the corner of the screen. Not green and not red: it may still go through. */
export const toastSent = (hash: string) =>
  toast({ kind: "info", title: "Sent, not confirmed yet", body: "Check it on the explorer before you send it again.", href: explorerTx(hash) });

/** A wei amount as a plain number, and back to wei for amountText (six decimals is plenty to read). */
export const weiToNumber = (wei: bigint) => Number(wei) / 1e18;
export const numberToWei = (n: number) => BigInt(Math.round(n * 1e6)) * 1_000_000_000_000n;
