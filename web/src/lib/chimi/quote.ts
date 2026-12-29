import { useCallback, useEffect, useState } from "react";
import { encodeAbiParameters, keccak256, numberToHex, type Address, type Hex } from "viem";
import { POOL_FEE, dexOf, hookLauncherAbi, hookRouterAbi, poolAbi, routerAbi, type Deployment } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { amountText } from "@/lib/chimi/format";
import { estimatedOut, hookLauncherOf, isHookCoin, wethPerToken, type Coin } from "@/lib/chimi/market";
import { carried, floorAtPress, isFresh, minimumOut } from "@/lib/chimi/quote-rules";

/*
 * The exact quote for the trade panel. There is no quoter contract on GIWA, so the swap itself is run as a call that
 * changes nothing: the node is asked what the router would pay a stand-in wallet that, for the length of the call,
 * holds what is being spent. The answer accounts for the pool's fee, its depth and every range the price would cross.
 */

/** A wallet nobody holds. During a quote it is given the ETH or the coins to spend; nothing is ever sent from it. */
const STAND_IN: Address = "0x00000000000000000000000000000000c0de0001";

// Where a standard ERC-20 (Chimi's coins are OpenZeppelin's) keeps a balance and an allowance.
const balanceSlot = (holder: Address): Hex => keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [holder, 0n]));
const allowanceSlot = (owner: Address, spender: Address): Hex =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [spender, keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [owner, 1n]))]));

/** What the pool would pay out right now for `amountIn`: coins for ETH when buying, ETH for coins when selling. */
export async function quoteTrade(deployment: Deployment, coin: Coin, side: "buy" | "sell", amountIn: bigint): Promise<bigint> {
  const buying = side === "buy";
  if (isHookCoin(coin)) {
    // A hook coin's router has its own quote: it runs the swap and undoes it, so the answer has every fee in it,
    // anti-snipe included, and nobody has to hold anything.
    if (!deployment.hooks) throw new Error("Hook launches aren't on this deployment.");
    const { result } = await publicClient.simulateContract({
      account: STAND_IN,
      address: deployment.hooks.router,
      abi: hookRouterAbi,
      functionName: buying ? "quoteBuyExactIn" : "quoteSellExactIn",
      args: [coin.token, amountIn],
    });
    return result;
  }
  const word = numberToHex(amountIn, { size: 32 });
  const router = dexOf(deployment, coin).swapRouter;
  const { result } = await publicClient.simulateContract({
    account: STAND_IN,
    address: router,
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [{ tokenIn: buying ? deployment.weth : coin.token, tokenOut: buying ? coin.token : deployment.weth, fee: coin.fee ?? POOL_FEE, recipient: STAND_IN, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
    value: buying ? amountIn : 0n,
    stateOverride: buying
      ? [{ address: STAND_IN, balance: amountIn + 10n ** 18n }]
      : [
          {
            address: coin.token,
            stateDiff: [
              { slot: balanceSlot(STAND_IN), value: word },
              { slot: allowanceSlot(STAND_IN, router), value: word },
            ],
          },
        ],
  });
  return result;
}

const DEBOUNCE_MS = 220;
const AGAIN_MS = 12_000;

/** The pool's price right now (sqrtPriceX96), straight from the pool (for a hook coin, from the launcher). */
export async function poolPriceNow(pool: Address): Promise<bigint> {
  const launcher = hookLauncherOf(pool);
  const slot0 = launcher
    ? await publicClient.readContract({ address: launcher, abi: hookLauncherAbi, functionName: "slot0Of", args: [pool] })
    : await publicClient.readContract({ address: pool, abi: poolAbi, functionName: "slot0" });
  return slot0[0];
}

/**
 * A pool's price while its page is open: read at once and again every few seconds while the page is on screen, since the
 * coin list is read only when the site loads. Undefined until the first answer; a read that fails changes nothing.
 * `take` shows a price that was just read for something else, and `bump` reads again at once (after a trade).
 */
export function usePoolPrice(pool: Address | undefined, bump = 0): { sqrt?: bigint; take: (sqrt: bigint) => void } {
  const [state, setState] = useState<{ of: string; sqrt: bigint }>();
  useEffect(() => {
    if (!pool) return;
    let cancel = false;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      void poolPriceNow(pool)
        .then((sqrt) => !cancel && setState({ of: pool, sqrt }))
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, AGAIN_MS);
    document.addEventListener("visibilitychange", read);
    return () => {
      cancel = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [pool, bump]);
  const take = useCallback((sqrt: bigint) => pool && setState({ of: pool, sqrt }), [pool]);
  return { sqrt: state && state.of === pool ? state.sqrt : undefined, take };
}

/**
 * What a trade pays, about. `exact` when the pool ran the swap itself, false when it's worked out from its price.
 * `sqrt` is the pool's price when it was read, if that could be read too.
 */
export type Payout = { out: bigint; exact: boolean; sqrt?: bigint };

export type LiveQuote = Partial<Payout> & {
  /** When `out` was read. */
  at: number;
  /** True while the answer for what is typed now is on its way, or the one showing is too old to trust. */
  loading: boolean;
  /** True when the node couldn't run the swap. `out` is then an estimate, or missing if the price couldn't be read either. */
  failed: boolean;
  /** Shows what was read at the press, so the page and the minimum sent say the same. */
  take: (now: Payout) => void;
};

/** What a price alone promises for a trade, less the pool's fee. It ignores the trade's own weight. */
const estimateAt = (sqrt: bigint, coin: Coin, side: "buy" | "sell", amountIn: bigint) =>
  estimatedOut(amountIn, wethPerToken(sqrt, coin.tokenIs0), side === "buy", coin.fee ?? POOL_FEE);

/** The pool's own answer, with its price at about the same moment. */
async function readPayout(deployment: Deployment, coin: Coin, side: "buy" | "sell", amountIn: bigint): Promise<Payout> {
  const [out, sqrt] = await Promise.all([quoteTrade(deployment, coin, side, amountIn), poolPriceNow(coin.pool).catch(() => undefined)]);
  return { out, exact: true, sqrt };
}

/** The fallback when the node can't run the swap and never did for this amount: the pool's price, read now, less its fee. */
async function estimateNow(coin: Coin, side: "buy" | "sell", amountIn: bigint): Promise<Payout> {
  const sqrt = await poolPriceNow(coin.pool);
  return { out: estimateAt(sqrt, coin, side, amountIn), exact: false, sqrt };
}

/** The fallback when the page has the pool's own answer, but an old one: that answer, moved as far as the price has since. */
async function carryNow(shown: bigint, then: bigint | undefined, coin: Coin, side: "buy" | "sell", amountIn: bigint): Promise<Payout> {
  const sqrt = await poolPriceNow(coin.pool);
  const out = then === undefined ? undefined : carried(shown, estimateAt(then, coin, side, amountIn), estimateAt(sqrt, coin, side, amountIn));
  if (out === undefined) throw new Error("no price to go by");
  return { out, exact: true, sqrt };
}

/**
 * What the trade being pressed pays, and the minimum to send with it. The pool is asked again, since the number on the
 * page can be seconds old, or hours old in a tab that was hidden. If it can't run the swap now, the page's answer does
 * while it's only seconds old, and after that as far as the pool's price has moved it. With no answer on the page, what
 * the price read now promises does. When the price can't be read either, nothing is sent.
 *
 * Call it before anything goes to the wallet. A sale starts with an approval anyone can see, so a price read after that
 * could already have been moved against the person. When the pool now pays less than the minimum on the page, this stops
 * and the page shows the new number.
 */
export async function priceAtPress(args: {
  deployment: Deployment;
  coin: Coin;
  side: "buy" | "sell";
  amountIn: bigint;
  slippageBps: number;
  live: LiveQuote;
}): Promise<Payout & { minOut: bigint }> {
  const { deployment, coin, side, amountIn, slippageBps, live } = args;
  const shown = live.exact ? live.out : undefined;
  const now: Payout = await readPayout(deployment, coin, side, amountIn)
    .catch(() => {
      if (shown === undefined) return estimateNow(coin, side, amountIn);
      return isFresh(live.at, Date.now()) ? { out: shown, exact: true, sqrt: live.sqrt } : carryNow(shown, live.sqrt, coin, side, amountIn);
    })
    .catch(() => {
      throw new Error("The price couldn’t be read, so nothing was sent. Try again in a moment.");
    });
  if (now.out === 0n) throw new Error("That amount is too small to trade.");
  const minOut = floorAtPress(now.out, slippageBps, shown === undefined ? undefined : minimumOut(shown, slippageBps));
  live.take(now);
  if (minOut === undefined) throw new Error(`The price moved: this now pays about ${amountText(now.out, 6)} ${side === "buy" ? coin.symbol : "ETH"}. Press again to take it.`);
  return { ...now, minOut };
}

type Answer = Partial<Payout> & { of: string; at: number; failed?: boolean; old?: boolean };

/**
 * The exact quote for what is typed in the trade panel, asked for a moment after typing stops and again every few
 * seconds while it sits there, since every trade by anyone moves it. `bump` asks again at once (after a trade).
 */
export function useQuote(deployment: Deployment | null | undefined, coin: Coin | null | undefined, side: "buy" | "sell", amountIn: bigint, bump = 0): LiveQuote {
  const key = coin && !coin.preview && deployment && amountIn > 0n ? `${coin.token}:${side}:${amountIn}` : "";
  const [state, setState] = useState<Answer>({ of: "", at: 0 });

  useEffect(() => {
    if (!key || !coin || !deployment) return;
    let cancel = false;
    const ask = async () => {
      const run = await readPayout(deployment, coin, side, amountIn).catch(() => undefined);
      if (cancel) return;
      if (run) {
        setState({ of: key, at: Date.now(), ...run });
        return;
      }
      const about = await estimateNow(coin, side, amountIn).catch(() => undefined);
      if (cancel) return;
      setState((prev) => {
        const estimate = { of: key, at: Date.now(), ...about, failed: true };
        // An exact answer already showing for this amount stays; only a first failure falls back to the estimate.
        if (prev.of !== key || !prev.exact || prev.out === undefined) return estimate;
        if (!prev.old || !about) return prev;
        // Back in a tab that was hidden: the old answer is brought to the price now, or the trade's own weight would be lost.
        const out = prev.sqrt === undefined ? undefined : carried(prev.out, estimateAt(prev.sqrt, coin, side, amountIn), about.out);
        return out === undefined ? estimate : { of: key, at: Date.now(), out, exact: true, sqrt: about.sqrt };
      });
    };
    const first = setTimeout(() => void ask(), DEBOUNCE_MS);
    const again = setInterval(() => document.visibilityState === "visible" && void ask(), AGAIN_MS);
    // Nothing is asked while the tab is hidden, so what it comes back to may be long out of date: it greys out until the
    // pool has answered again.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      setState((prev) => (prev.of === key && prev.out !== undefined && !isFresh(prev.at, Date.now()) ? { ...prev, old: true } : prev));
      void ask();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      cancel = true;
      clearTimeout(first);
      clearInterval(again);
      document.removeEventListener("visibilitychange", back);
    };
    // The pool's price changing means the quote has too.
  }, [key, coin?.sqrtPriceX96, bump]);

  const take = useCallback((now: Payout) => setState((prev) => (prev.of === key ? { of: key, at: Date.now(), ...now, failed: !now.exact } : prev)), [key]);

  if (!key) return { at: 0, loading: false, failed: false, take };
  const mine = state.of === key ? state : undefined;
  return { out: mine?.out, exact: mine?.exact, sqrt: mine?.sqrt, at: mine?.at ?? 0, loading: !mine || !!mine.old, failed: !!mine?.failed, take };
}
