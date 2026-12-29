import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatEther, parseEther, type Address } from "viem";
import { POOL_FEE, erc20Abi, giwaChain, hookLauncherAbi } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { buildCandles, INTERVALS, intervalSeconds, pickBubbles, pickInterval, valueAt, type BubbleMode, type IntervalKey, type Tick } from "@/lib/chimi/chart-rules";
import { followingOf } from "@/lib/chimi/follow-rules";
import { useFollows } from "@/lib/chimi/follows";
import { ago, amountText, compactCount, compactUsd, ethText, money, tokenUsd } from "@/lib/chimi/format";
import { useSwapHistory } from "@/lib/chimi/history";
import { SUPPLY, capBefore, coinStats, fetchSwaps, useEthUsd } from "@/lib/chimi/live";
import { splitLine, useCoinFees } from "@/lib/chimi/fee-split";
import { estimatedOut, feeLabel, isHookCoin, loadCoin, loadHolders, poolHolder, short, shortAddr, wethPerToken, type Coin, type Holder, type PoolSwap } from "@/lib/chimi/market";
import { saveTokenMeta, shrinkImage } from "@/lib/chimi/meta";
import { buyToCopy, linkEth } from "@/lib/chimi/copy-rules";
import { priceAtPress, useQuote } from "@/lib/chimi/quote";
import { impactLevel, impactText, minimumOut, priceImpact } from "@/lib/chimi/quote-rules";
import { NotConfirmed } from "@/lib/chimi/tx";
import { publishTokenProfile, refreshTokenProfiles, sharedStorageEnabled, useTokenProfile } from "@/lib/chimi/token-image";
import { CandleChart, type ChartBubble, type ChartCallout } from "@/components/chimi/candle-chart";
import {
  IconArrowDown,
  IconBroadcast,
  IconCandles,
  IconChevronRight,
  IconExternal,
  IconGlobe,
  IconImage,
  IconLine,
  IconLock,
  IconSliders,
  IconTelegram,
  IconX,
} from "@/components/chimi/icons";
import { useChimi } from "@/components/chimi/provider";
import { Comments } from "@/components/chimi/comments";
import { useComments } from "@/lib/chimi/comments";
import { CopyNotice, copySize } from "@/components/chimi/copy";
import { CreatorFeesCard } from "@/components/chimi/creator-fees";
import { CreatorLockCard, DevLockedTag } from "@/components/chimi/creator-lock";
import { stillLockedFor } from "@/lib/chimi/creator-lock-rules";
import { useTokenLocks } from "@/lib/chimi/creator-lock";
import { StreamIdle, StreamSheet, StreamStage } from "@/components/chimi/stream";
import { platformName } from "@/lib/chimi/stream-rules";
import { useStream } from "@/lib/chimi/streams";
import { useCoinXPosts } from "@/lib/chimi/x";
import { calloutsOf, xHandleOf } from "@/lib/chimi/x-rules";
import { XPostCard } from "@/components/chimi/x-post";
import { FlywheelCard } from "@/components/chimi/flywheel-card";
import { BurnCard } from "@/components/chimi/burn-card";
import { HolderRewardsCard } from "@/components/chimi/holder-rewards";
import { AntiSnipeFact, AntiSnipeNotice } from "@/components/chimi/anti-snipe";
import { antiSnipeNow, hookGuard, useAntiSnipe } from "@/lib/chimi/anti-snipe";
import { afterCut, cutLabel, keptLabel } from "@/lib/chimi/launch-rules";
import { toast } from "@/components/chimi/toast";
import { EthLogo, TokenLogo } from "@/components/chimi/token-logo";
import { Blockie, Change, CopyButton, Empty, Modal, Note, Seg, TraderLink } from "@/components/chimi/ui";
import { LiveNumber, useFlip } from "@/components/chimi/motion";
import { DoneFloat, DoneLabel, SentNote, numberToWei, toastSent, useTradeDone, weiToNumber } from "@/components/chimi/trade-done";
import { createServerFn } from "@tanstack/react-start";
import { NETWORK } from "@/lib/chimi/network";
import { coinMeta } from "@/lib/chimi/share-rules";
import { useLanding } from "@/lib/chimi/coin-morph";
import { useTabTitle } from "@/lib/chimi/tab-title";

export const Route = createFileRoute("/coin/$address")({
  // ?copy=<wallet>&eth=<their size> opens the page ready to copy that wallet's buy (the Copy button in the feed). Anyone
  // can write such a link, so the page looks that buy up itself; `eth` only says which one (lib/chimi/copy-rules.ts).
  // ?tab=comments|trades|holders|x opens it on that list, and ?c=<comment id> brings one comment into view (a comment
  // card in the feed, a line of the inbox).
  validateSearch: (search: Record<string, unknown>): { copy?: string; eth?: number; tab?: "comments" | "trades" | "holders" | "x"; c?: string } => ({
    copy: typeof search.copy === "string" && /^0x[0-9a-fA-F]{40}$/.test(search.copy) ? search.copy.toLowerCase() : undefined,
    eth: linkEth(search.eth),
    tab: search.tab === "comments" || search.tab === "trades" || search.tab === "holders" || search.tab === "x" ? search.tab : undefined,
    c: typeof search.c === "string" && /^[0-9a-z-]{1,40}$/.test(search.c) ? search.c : undefined,
  }),
  // The link's preview card names the coin. It's read only when the page is sent from the server, which is what an app
  // fetching a pasted link gets; moving between pages in the app doesn't wait on it (the tab's title follows the coin
  // once the page has it).
  loader: async ({ params }) => ({ share: typeof window === "undefined" ? await readCoinShare({ data: params.address }) : undefined }),
  head: ({ params, loaderData }) => ({ meta: coinMeta(params.address, loaderData?.share, NETWORK.name) }),
  component: CoinPage,
});

const readCoinShare = createServerFn({ method: "GET" })
  .validator((address: string) => address)
  .handler(async ({ data }) => {
    const { coinCardQuick } = await import("@/server/card/coin");
    return coinCardQuick(data);
  });

const SLIPPAGE = [100, 200, 500];

/** Chart values to four figures, so a candle's open and close don't read the same: $2.245K, $5.812M. */
function fineUsd(v: number) {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const [size, suffix] = abs >= 1e9 ? ([1e9, "B"] as const) : abs >= 1e6 ? ([1e6, "M"] as const) : abs >= 1e3 ? ([1e3, "K"] as const) : ([1, ""] as const);
  const scaled = v / size;
  return "$" + scaled.toFixed(Math.abs(scaled) >= 100 ? 1 : Math.abs(scaled) >= 10 ? 2 : 3) + suffix;
}

/** Left in the wallet when buying with everything, so the swap can still pay for gas. */
const GAS_RESERVE = 200_000_000_000_000n;

function tinyEth(wei: bigint) {
  const s = formatEther(wei);
  const hit = s.search(/[1-9]/);
  if (hit < 0) return "0";
  return s.slice(0, Math.min(s.length, hit + 4));
}

function CoinPage() {
  const { address } = Route.useParams();
  const search = Route.useSearch();
  const { coins, deployment, account, connect, trade, unwrap, signMessage, loading } = useChimi();
  /** The wallet whose buy is being copied, until it is dismissed or the page moves on. */
  const [copying, setCopying] = useState<string | undefined>(search.copy);
  const listed = coins.find((c) => c.token.toLowerCase() === address.toLowerCase());
  const [coin, setCoin] = useState<Coin | null>(listed ?? null);
  const [phase, setPhase] = useState<"loading" | "ready" | "missing">(listed ? "ready" : "loading");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(200);
  const [adjust, setAdjust] = useState(false);
  const [tradeNote, setTradeNote] = useState<ReactNode>("");
  const [kind, setKind] = useState<"" | "bad" | "good">("");
  const [busy, setBusy] = useState(false);
  const meta = useTokenProfile(address);
  // Opened from the board: the coin's picture is stamped into the logo here, a ring of seal ink spreads from it and
  // the title is brushed in (lib/chimi/coin-morph.ts).
  const landed = useLanding(address);
  // The creator's first buy, if they locked it at launch: the header says so while any of it is still locked.
  const { locks: tokenLocks } = useTokenLocks(address);
  const devLocked = !!tokenLocks && stillLockedFor(tokenLocks, address, Math.floor(Date.now() / 1000));
  const [editing, setEditing] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const stream = useStream(address);
  const ethUsd = useEthUsd();
  const [payBal, setPayBal] = useState<bigint>();
  const [wethBal, setWethBal] = useState<bigint>();
  // Each with the pool it was read from: after a link to another coin, the last coin's stay out of the new one's page.
  const [poolEthRead, setPoolEth] = useState<{ of: string; wei: bigint }>();
  const [swapsRead, setSwaps] = useState<{ of: string; rows: PoolSwap[] }>();
  const [holdersRead, setHolders] = useState<{ of: string; rows: Holder[] }>();
  const poolEth = poolEthRead?.of === coin?.pool ? poolEthRead?.wei : undefined;
  const swaps = swapsRead?.of === coin?.pool ? swapsRead?.rows : undefined;
  const holders = holdersRead?.of === coin?.pool ? holdersRead?.rows : undefined;
  // The chart: candle size (chosen for the coin's age until the visitor picks one), what is charted, and how.
  const [picked, setPicked] = useState<IntervalKey | null>(null);
  const [unit, setUnit] = useState<"mcap" | "price">("mcap");
  const [chartKind, setChartKind] = useState<"candles" | "line">("candles");
  const [traders, setTraders] = useState<BubbleMode>("callouts");
  // What is said about the coin leads, with the day's trades between the threads; the full lists are a tab away.
  const [panel, setPanel] = useState<"comments" | "trades" | "holders" | "x">(search.tab ?? "comments");
  const thread = useComments(coin && !coin.preview ? coin.token : undefined);
  // Posts on X from the coin's own account or linking to it (server/x-posts.ts).
  const xPosts = useCoinXPosts(coin && !coin.preview ? coin.token : undefined);
  const xHandle = xHandleOf(meta?.twitter);
  // The coin's split as its lock has it, and its own burn if it has one.
  const fees = useCoinFees(deployment, coin);
  const [shown, setShown] = useState(25);
  const [reload, setReload] = useState(0);
  const [done, markDone] = useTradeDone();

  useEffect(() => {
    if (listed) {
      setCoin(listed);
      setPhase("ready");
      return;
    }
    if (!deployment || loading) return;
    let cancel = false;
    setPhase("loading");
    // A coin launched a moment ago (the launch sheet comes straight here) may not be on the node this read reached yet,
    // so an empty answer is tried again for a few seconds before the page says the coin isn't on Chimi.
    const attempt = async (tries: number): Promise<void> => {
      const found = await loadCoin(deployment, address as Address).catch(() => null);
      if (cancel) return;
      if (!found && tries > 1) {
        await new Promise((r) => setTimeout(r, 1500));
        if (!cancel) return attempt(tries - 1);
        return;
      }
      setCoin(found);
      setPhase(found ? "ready" : "missing");
    };
    void attempt(5);
    return () => {
      cancel = true;
    };
  }, [address, deployment, listed, loading]);

  const tradable = !!coin && !coin.preview;

  // Opened from a Copy button: start on the buy side with this browser's usual copy size, ready to confirm.
  useEffect(() => {
    setCopying(search.copy);
    if (!search.copy) return;
    setSide("buy");
    setAmount(copySize());
    setTradeNote("");
  }, [search.copy, address]);

  // A link to a list or to one comment (from the feed or the inbox) opens that list, also when the page is already up.
  useEffect(() => {
    if (search.c) setPanel("comments");
    else if (search.tab) setPanel(search.tab);
    if (search.tab && !search.c) requestAnimationFrame(() => document.getElementById("activity")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [search.tab, search.c, address]);

  // The tab's title follows the coin, so several coins open at once can be told apart.
  useTabTitle(coin ? `${coin.name} ($${coin.symbol}) · Chimi` : undefined);

  // The wallet's balance of whatever it would pay with, and any wrapped ETH it holds (from a fee claim, or an older sale).
  useEffect(() => {
    if (!coin || !deployment || !account || coin.preview) {
      setPayBal(undefined);
      setWethBal(undefined);
      return;
    }
    let cancel = false;
    setPayBal(undefined);
    const read =
      side === "buy"
        ? publicClient.getBalance({ address: account })
        : publicClient.readContract({ address: coin.token, abi: erc20Abi, functionName: "balanceOf", args: [account] });
    void read
      .then((wei) => {
        if (!cancel) setPayBal(wei);
      })
      .catch(() => undefined);
    void publicClient
      .readContract({ address: deployment.weth, abi: erc20Abi, functionName: "balanceOf", args: [account] })
      .then((wei) => {
        if (!cancel) setWethBal(wei);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [account, coin, deployment, side, reload]);

  useEffect(() => {
    if (!coin || !deployment || coin.preview) {
      if (coin?.preview) {
        setSwaps({ of: coin.pool, rows: [] });
        setHolders({ of: coin.pool, rows: [] });
      }
      return;
    }
    let cancel = false;
    // The ETH side of the coin's liquidity: what its pool holds, or for a hook coin what the launcher works out.
    void (isHookCoin(coin) && deployment.hooks
      ? publicClient.readContract({ address: deployment.hooks.launcher, abi: hookLauncherAbi, functionName: "reservesOf", args: [coin.token] }).then(([eth]) => eth)
      : publicClient.readContract({ address: deployment.weth, abi: erc20Abi, functionName: "balanceOf", args: [coin.pool] })
    )
      .then((wei) => {
        if (!cancel) setPoolEth({ of: coin.pool, wei });
      })
      .catch(() => undefined);
    void fetchSwaps(coin, reload > 0)
      .then(async (rows) => {
        if (cancel) return;
        setSwaps({ of: coin.pool, rows });
        const found = await loadHolders(coin.token, poolHolder(deployment, coin), [coin.creator, ...rows.map((row) => row.recipient)]);
        if (!cancel) setHolders({ of: coin.pool, rows: found });
      })
      .catch(() => {
        if (!cancel) {
          setSwaps((prev) => (prev?.of === coin.pool ? prev : { of: coin.pool, rows: [] }));
          setHolders((prev) => (prev?.of === coin.pool ? prev : { of: coin.pool, rows: [] }));
        }
      });
    return () => {
      cancel = true;
    };
    // Reads again when the pool or its price changes, and after each trade made here.
  }, [coin?.pool, coin?.sqrtPriceX96, deployment, reload]);

  const explorer = giwaChain.blockExplorers.default.url;
  const price = coin ? wethPerToken(coin.sqrtPriceX96, coin.tokenIs0) : 0n;
  const priceEth = Number(price) / 1e18;
  const capEth = priceEth * SUPPLY;
  const now = Math.floor(Date.now() / 1000);

  const market = useMemo(() => {
    const day = (swaps ?? []).filter((s) => now - s.time <= 86_400);
    return {
      change: coin && swaps ? coinStats(coin, swaps, now).change : undefined,
      volEth: day.reduce((sum, s) => sum + Number(s.ethAmount) / 1e18, 0),
      trades: day.length,
    };
    // `now` moves every render; the numbers only need to follow the trades and the price.
  }, [swaps, capEth, coin]);

  // Every trade that can be read, for the chart: candles, and the traders marked on them.
  const history = useSwapHistory(coin ?? undefined, swaps);
  // The buy a copy link is about, found on the chain. Without it the page says nothing about anyone's trade.
  const toCopy = useMemo(() => buyToCopy(history ?? swaps, copying, search.copy === copying ? search.eth : undefined), [history, swaps, copying, search.copy, search.eth]);
  const { data: follows } = useFollows();
  const following = useMemo(() => followingOf(follows?.state, account ?? undefined), [follows, account]);
  const chart = useMemo(() => {
    const all = (history ?? []).filter((s) => s.sqrtPriceX96 > 0n);
    const at = Math.floor(Date.now() / 1000);
    const interval = picked ?? pickInterval(all[0]?.time, at);
    const seconds = intervalSeconds(interval);
    const is0 = coin?.tokenIs0 ?? true;
    const priceOf = (sqrt: bigint) => Number(wethPerToken(sqrt, is0)) / 1e18;
    // One ETH price for the whole history, like every other dollar figure here.
    const usd = ethUsd ?? 1;
    const per = (unit === "mcap" ? SUPPLY : 1) * usd;
    const ticks: Tick[] = all.map((s, i) => {
      const started = i === 0 && coin ? capBefore(s, coin) : undefined;
      return {
        time: s.time,
        after: priceOf(s.sqrtPriceX96) * per,
        before: started === undefined ? undefined : (started / SUPPLY) * per,
        volume: (Number(s.ethAmount) / 1e18) * usd,
        buy: s.buy,
      };
    });
    const candles = buildCandles(ticks, seconds, at);
    const from = candles[0]?.time ?? 0;
    const keyOf = (s: PoolSwap) => s.tx + ":" + (s.index ?? 0);
    const byKey = new Map(all.map((s) => [keyOf(s), s]));
    // The marks say who bought and sold, so coins someone else sent a wallet aren't one of its buys here.
    const marks = all.filter((s) => s.time >= from && !s.received).map((s) => ({ key: keyOf(s), time: s.time, wallet: s.recipient, buy: s.buy, eth: Number(s.ethAmount) / 1e18 }));
    const bubbles: ChartBubble[] = pickBubbles(marks, { me: account ?? undefined, creator: coin?.creator, following }, traders).map((b) => {
      const s = byKey.get(b.key)!;
      return { ...b, candle: Math.floor(b.time / seconds) * seconds, value: priceOf(s.sqrtPriceX96) * per, tokens: Number(s.tokenAmount) / 1e18 };
    });
    // Who shared the coin on X, marked where the coin stood when they posted.
    const last = candles[candles.length - 1]?.time ?? 0;
    const callouts: ChartCallout[] =
      traders === "callouts" && coin
        ? calloutsOf(xPosts ?? [], coin.token).flatMap((post) => {
            const candle = Math.floor(post.time / seconds) * seconds;
            const value = valueAt(ticks, post.time);
            return candle >= from && candle <= last && value !== undefined ? [{ key: `x:${post.id}`, candle, value, post }] : [];
          })
        : [];
    const athEth = all.reduce((max, s) => Math.max(max, priceOf(s.sqrtPriceX96) * SUPPLY), capEth);
    return { interval, candles, bubbles, callouts, athEth };
  }, [history, picked, unit, traders, ethUsd, coin, account, following, capEth, xPosts]);

  let parsed = 0n;
  let badAmount = false;
  try {
    parsed = amount.trim() ? parseEther(amount.trim()) : 0n;
  } catch {
    badAmount = true;
  }
  // What the pool would really pay: the swap run as a call that changes nothing. Until that answer comes the panel shows
  // the price on the screen less the fee, which ignores the trade's own weight. If the node can't give one, the pool's
  // price is read again for that; the one on the screen may be old (lib/chimi/quote.ts).
  const estimate = coin && !badAmount ? estimatedOut(parsed, price, side === "buy", coin.fee ?? POOL_FEE) : 0n;
  const live = useQuote(deployment, coin, side, badAmount ? 0n : parsed, reload);
  const exact = live.exact === true;
  const quote = live.out ?? (live.failed ? 0n : estimate);
  const minOut = minimumOut(quote, slippageBps);
  // While a coin's anti-snipe runs, a buy keeps only part of what the pool sends (the rest is burned on the way). The
  // pool and the router still report the whole amount, so what the panel shows is cut here; the swap's own minimum
  // stays as it is, or every buy would revert.
  // A hook coin's anti-snipe works the other way: the buy pays an extra fee in ETH (to the coin's holders), and the
  // router's quote already has it in, so nothing is cut here and the minimum received is true.
  const guard = useAntiSnipe(coin?.token, !coin || !!coin.preview, hookGuard(deployment, coin));
  const falling = side === "buy" && !!guard?.on;
  const cutBps = falling && !guard?.hook ? guard!.cutBps : 0;
  const earlyFeeBps = falling && guard?.hook ? guard.cutBps : 0;
  // Against the price that came with the quote: the one on the screen doesn't follow what others trade meanwhile.
  const quoted = live.sqrt !== undefined && coin ? wethPerToken(live.sqrt, coin.tokenIs0) : price;
  // While a hook coin's early-buy fee is on, the fee is nearly all of the difference between the quote and the price,
  // and it changes every second, so no figure for the pool's own move could be trusted: none is shown.
  const impact = exact && coin && earlyFeeBps === 0 ? priceImpact(parsed, quote, quoted, side === "buy", coin.fee ?? POOL_FEE) : undefined;
  const impactIs = impact === undefined ? "fine" : impactLevel(impact);
  const short_ = account && payBal !== undefined && parsed > payBal;

  async function go() {
    if (!coin || !deployment) return;
    if (!amount.trim() || badAmount || parsed === 0n) {
      setKind("bad");
      setTradeNote("Enter an amount.");
      return;
    }
    if (!account) {
      try {
        await connect();
      } catch (err) {
        setKind("bad");
        setTradeNote(short(err));
      }
      return;
    }
    try {
      setBusy(true);
      setKind("");
      setTradeNote("Pricing the trade…");
      // Priced at the press and before the wallet is asked for anything, so the minimum can't come from an old number.
      const now = await priceAtPress({ deployment, coin, side, amountIn: parsed, slippageBps, live });
      setTradeNote(side === "sell" ? "Approve, then confirm the sale in your wallet." : "Confirm in your wallet.");
      // What the trade brings in, about (the quote), for the number that floats up when it lands.
      // A buy during the coin's anti-snipe brings in what is left after the cut at this moment (a little more by the
      // time it lands).
      const cutNow = side === "buy" && guard && !guard.hook ? antiSnipeNow(guard).cutBps : 0;
      const got = side === "buy" ? `+${compactCount(Number(afterCut(now.out, cutNow)) / 1e18)} ${coin.symbol}` : `+${ethText(Number(now.out) / 1e18)} ETH`;
      const hash = await trade(coin, side, amount.trim(), now.minOut);
      markDone(side, got);
      setKind("good");
      setTradeNote(side === "buy" ? "Bought." : "Sold. The ETH is in your wallet.");
      toast({
        kind: "good",
        title: side === "buy" ? `Bought ${coin.symbol}` : `Sold ${coin.symbol}`,
        body: side === "buy" ? `${amount.trim()} ETH in.${copying && toCopy ? ` Copied from ${shortAddr(copying)}.` : ""}` : `${amount.trim()} ${coin.symbol} sold for ETH.`,
        href: `${explorer}/tx/${hash}`,
      });
      afterTrade();
    } catch (err) {
      if (err instanceof NotConfirmed) {
        setKind("");
        setTradeNote(<SentNote hash={err.hash} />);
        toastSent(err.hash);
        afterTrade();
      } else {
        setKind("bad");
        setTradeNote(short(err));
      }
    } finally {
      setBusy(false);
    }
  }

  /** The trade is sent: empties the box and reads the coin again, on its own, so a node that won't answer changes nothing here. */
  function afterTrade() {
    if (!coin || !deployment) return;
    if (side === "buy") setCopying(undefined);
    setAmount("");
    setReload((n) => n + 1);
    void loadCoin(deployment, coin.token)
      .then((fresh) => fresh && setCoin((prev) => (prev?.token === fresh.token ? fresh : prev)))
      .catch(() => undefined);
  }

  async function doUnwrap() {
    try {
      setBusy(true);
      setKind("");
      setTradeNote("Confirm the unwrap in your wallet.");
      const hash = await unwrap();
      setKind("good");
      setTradeNote("Unwrapped.");
      toast({ kind: "good", title: "Unwrapped to ETH", href: `${explorer}/tx/${hash}` });
      setReload((n) => n + 1);
    } catch (err) {
      if (err instanceof NotConfirmed) {
        setKind("");
        setTradeNote(<SentNote hash={err.hash} />);
        toastSent(err.hash);
        setReload((n) => n + 1);
      } else {
        setKind("bad");
        setTradeNote(short(err));
      }
    } finally {
      setBusy(false);
    }
  }

  if (!coin) {
    return (
      <main className="page pt-2 pb-16">
        {phase === "missing" ? (
          <div className="card mt-6">
            <Empty
              mark="없음"
              title="This coin isn’t on Chimi’s factory"
              action={
                <Link to="/" className="btn btn-secondary">
                  Back to the board
                </Link>
              }
            >
              <span className="num">{shortAddr(address)}</span> wasn’t launched here, so there is no pool to show.
            </Empty>
          </div>
        ) : (
          <div className="space-y-5" aria-busy>
            <span className="skeleton h-[280px] w-full rounded-2xl" />
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <span className="skeleton h-[420px] rounded-2xl" />
              <span className="skeleton h-[420px] rounded-2xl" />
            </div>
          </div>
        )}
      </main>
    );
  }

  const paySymbol = side === "buy" ? "ETH" : coin.symbol;
  const recvSymbol = side === "buy" ? coin.symbol : "ETH";
  const coinLogo = (size: number) => <TokenLogo symbol={coin.symbol} image={meta?.image} size={size} />;
  const isCreator = Boolean(account && coin.creator && account.toLowerCase() === coin.creator.toLowerCase() && !coin.preview);
  const cash = (eth: number | undefined) => (eth === undefined ? "—" : ethUsd ? money(eth * ethUsd) : `${ethText(eth)} ETH`);
  const liqEth = poolEth === undefined ? undefined : Number(poolEth) / 1e18;
  const chartValue = (v: number) => (unit === "mcap" ? (ethUsd ? fineUsd(v) : ethText(v) + " ETH") : ethUsd ? tokenUsd(v) : v.toPrecision(3) + " ETH");
  const chartAxis = (v: number) => (unit === "mcap" && ethUsd ? compactUsd(v) : chartValue(v));
  const chartVolume = (v: number) => (ethUsd ? compactUsd(v) : ethText(v) + " ETH");
  const list = swaps ? [...swaps].reverse() : [];
  const supplyWei = BigInt(SUPPLY) * 10n ** 18n;

  return (
    <main className="page pt-2 pb-16">
      <nav className="flex items-center gap-1.5 text-sm text-muted" aria-label="Breadcrumb">
        <Link to="/" className="hover:text-fg">
          Board
        </Link>
        <IconChevronRight size={13} className="text-faint" />
        <span className="truncate text-fg">{coin.name}</span>
      </nav>

      <header className="card relative mt-3 overflow-hidden">
        <div className="relative h-[112px] overflow-hidden sm:h-[152px]">
          <img src="/banner-960.webp" alt="" decoding="async" className="absolute inset-0 size-full object-cover object-[center_40%]" />
          {meta?.image ? <img src={meta.image} alt="" referrerPolicy="no-referrer" className="absolute inset-0 size-full scale-125 object-cover opacity-55 blur-3xl saturate-150" /> : null}
          <div className="absolute inset-0 bg-gradient-to-t from-chip via-chip/35 to-transparent" />
        </div>
        <div className="relative px-4 pb-5 sm:px-7 sm:pb-6">
          <div className="-mt-11 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 sm:-mt-12">
            <div className="flex min-w-0 items-end gap-4">
              <span className={`relative rounded-[20px] bg-chip p-1 ${landed ? "coin-land" : ""}`}>
                <TokenLogo symbol={coin.symbol} image={meta?.image} size={88} shape="rounded" className="vt-coin-art" />
              </span>
              <div className="min-w-0 pb-1">
                <h1 className={`truncate text-[28px] leading-tight font-semibold tracking-[-0.03em] sm:text-[34px] ${landed ? "coin-land-title" : ""}`}>{coin.name}</h1>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="chip text-fg">${coin.symbol}</span>
                  {coin.preview ? (
                    <span className="chip border-gold/30 bg-gold/10 text-gold">Preview</span>
                  ) : (
                    <span className="chip" title={isHookCoin(coin) ? "The launch liquidity is locked for good" : "The launch liquidity is locked for 100 years"}>
                      <IconLock size={12} />
                      Locked pool
                    </span>
                  )}
                  {devLocked ? <DevLockedTag /> : null}
                  <Link to="/u/$address" params={{ address: coin.creator }} className="chip hover:text-fg" title="The wallet that launched this coin">
                    <Blockie address={coin.creator} size={14} />
                    <span className="num">{shortAddr(coin.creator)}</span>
                  </Link>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="chip h-9 gap-1 rounded-xl pr-1 pl-3">
                <span className="num text-[13px]">{shortAddr(coin.token)}</span>
                <CopyButton text={coin.token} label="Copy contract address" className="btn btn-icon btn-sm btn-ghost size-7" size={14} />
              </span>
              <IconLink href={`${explorer}/address/${coin.token}`} label="Contract on the explorer">
                <IconExternal size={16} />
              </IconLink>
              {meta?.twitter ? (
                <IconLink href={`https://x.com/${xHandle ?? meta.twitter}`} label="X">
                  <IconX size={15} />
                </IconLink>
              ) : null}
              {meta?.telegram ? (
                <IconLink href={`https://t.me/${meta.telegram}`} label="Telegram">
                  <IconTelegram size={16} />
                </IconLink>
              ) : null}
              {meta?.website ? (
                <IconLink href={meta.website} label="Website">
                  <IconGlobe size={16} />
                </IconLink>
              ) : null}
              {stream ? (
                <IconLink href={stream.url} label={`${platformName(stream.link.platform)} channel`}>
                  <IconBroadcast size={16} />
                </IconLink>
              ) : null}
              <CopyButton text={typeof window === "undefined" ? "" : window.location.href} label="Copy link to this coin" className="btn btn-icon btn-sm btn-secondary size-9 rounded-xl" size={16} />
              {isCreator ? (
                <button type="button" onClick={() => setStreaming(true)} className="btn btn-sm btn-secondary h-9 rounded-xl">
                  <IconBroadcast size={15} />
                  {stream ? "Stream" : "Go live"}
                </button>
              ) : null}
              {isCreator ? (
                <button type="button" onClick={() => setEditing(true)} className="btn btn-sm h-9 rounded-xl border-gold/35 bg-gold/10 text-gold hover:bg-gold/15">
                  <IconImage size={15} />
                  {meta?.shared ? "Edit profile" : "Set picture"}
                </button>
              ) : null}
            </div>
          </div>

          {meta?.description ? <p className="mt-4 max-w-3xl text-[15px] leading-relaxed text-muted">{meta.description}</p> : null}

          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-line pt-5 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Market cap" value={<LiveNumber value={capEth} format={cash} />} />
            <Stat label="Price" value={<LiveNumber value={priceEth} format={(eth) => (ethUsd ? tokenUsd(eth * ethUsd) : `${ethText(eth)} ETH`)} />} />
            <Stat label="24h" value={<Change value={swaps ? coinStats(coin, swaps, now).change : undefined} />} wait={!swaps} />
            <Stat label="24h volume" value={<LiveNumber value={market.volEth} format={cash} />} wait={!swaps} />
            <Stat label="Liquidity" value={coin.preview ? "—" : cash(liqEth)} wait={!coin.preview && liqEth === undefined} />
            <Stat label="Holders" value={holders ? holders.length.toLocaleString("en-US") : "—"} wait={!holders} />
          </dl>
        </div>
      </header>

      <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid min-w-0 gap-5 lg:col-start-1">
        {stream?.status.live ? (
          <StreamStage view={stream} symbol={coin.symbol} creator={coin.creator} />
        ) : stream && isCreator ? (
          <StreamIdle view={stream} symbol={coin.symbol} onManage={() => setStreaming(true)} />
        ) : null}
        <section className="card min-w-0 p-4 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
            <div>
              <p className="text-[13px] text-muted">Market cap</p>
              <p className="num mt-1 text-[34px] leading-none font-semibold tracking-[-0.035em] sm:text-[40px]">
                <LiveNumber value={capEth} format={cash} />
              </p>
              <p className="mt-2 flex items-center gap-2 text-sm">
                <Change value={market.change} className="font-medium" />
                <span className="text-muted">past day</span>
              </p>
            </div>
            <Seg
              label="What the chart marks"
              value={traders}
              onChange={setTraders}
              options={[
                ["callouts", "Callouts"],
                ["following", "Following"],
                ["off", "Hide"],
              ]}
            />
          </div>
          <div className="no-scrollbar -mx-1 mt-4 flex items-center gap-2 overflow-x-auto px-1 pb-1">
            <Seg label="Candle size" value={chart.interval} onChange={setPicked} options={INTERVALS.map(([key]) => [key, key] as const)} />
            <Seg
              label="What the chart shows"
              value={unit}
              onChange={setUnit}
              options={[
                ["price", "Price"],
                ["mcap", "MCap"],
              ]}
            />
            <div className="seg shrink-0" role="group" aria-label="Chart type">
              <button type="button" aria-pressed={chartKind === "candles"} aria-label="Candles" title="Candles" onClick={() => setChartKind("candles")} className="!px-2">
                <IconCandles size={16} />
              </button>
              <button type="button" aria-pressed={chartKind === "line"} aria-label="Line" title="Line" onClick={() => setChartKind("line")} className="!px-2">
                <IconLine size={16} />
              </button>
            </div>
          </div>
          <div className="mt-3">
            {history ? (
              <CandleChart
                candles={chart.candles}
                bubbles={chart.bubbles}
                callouts={chart.callouts}
                kind={chartKind}
                view={coin.token + ":" + chart.interval + ":" + unit}
                label={coin.symbol + " · " + chart.interval}
                symbol={coin.symbol}
                format={chartValue}
                axis={chartAxis}
                volumeText={chartVolume}
                ethUsd={ethUsd}
                now={now}
              />
            ) : (
              <span className="skeleton chart-frame w-full rounded-xl" />
            )}
          </div>
        </section>
        </div>

        <aside className="grid min-w-0 grid-cols-1 gap-5 lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <section className="card p-3 shadow-[0_30px_60px_-30px_rgba(0,0,0,.8)]">
            <div className="flex items-center gap-2">
              <div className="grid flex-1 grid-cols-2 gap-1 rounded-xl bg-bg p-1">
                {(["buy", "sell"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={side === key}
                    onClick={() => {
                      setSide(key);
                      setAmount("");
                      setTradeNote("");
                    }}
                    className={`h-9 rounded-lg text-sm font-semibold capitalize transition-colors ${
                      side === key ? (key === "buy" ? "bg-ok/15 text-ok" : "bg-down/15 text-down") : "text-muted hover:text-fg"
                    }`}
                  >
                    {key}
                  </button>
                ))}
              </div>
              <button type="button" aria-expanded={adjust} aria-label="Slippage" onClick={() => setAdjust((v) => !v)} className={`btn btn-secondary h-11 gap-1.5 px-3 ${adjust ? "border-edge bg-raise2" : ""}`}>
                <IconSliders size={16} />
                <span className="num text-[13px]">{slippageBps / 100}%</span>
              </button>
            </div>
            {adjust ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-bg px-3.5 py-3">
                <span className="text-sm text-muted">Max slippage</span>
                <div className="flex gap-1.5">
                  {SLIPPAGE.map((bps) => (
                    <button
                      key={bps}
                      type="button"
                      aria-pressed={slippageBps === bps}
                      onClick={() => setSlippageBps(bps)}
                      className={`num h-8 rounded-lg border px-3 text-[13px] font-medium ${slippageBps === bps ? "border-fg bg-fg text-bg" : "border-line text-muted hover:text-fg"}`}
                    >
                      {bps / 100}%
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {copying && side === "buy" && tradable ? (
              <CopyNotice leader={copying} theirs={toCopy?.ethAmount} symbol={coin.symbol} amount={amount} onAmount={setAmount} onDismiss={() => setCopying(undefined)} />
            ) : null}

            <div className="relative mt-2 flex flex-col gap-1">
              <TradeField
                label={side === "buy" ? "You pay" : "You sell"}
                symbol={paySymbol}
                logo={side === "buy" ? <EthLogo size={24} /> : coinLogo(24)}
                value={amount}
                onChange={setAmount}
                balance={payBal}
                onBalance={payBal !== undefined ? () => setAmount(formatEther(side === "buy" ? (payBal > GAS_RESERVE ? payBal - GAS_RESERVE : 0n) : payBal)) : undefined}
                usd={ethUsd && parsed > 0n ? money((Number(parsed) / 1e18) * (side === "buy" ? 1 : priceEth) * ethUsd) : undefined}
                bad={!!short_}
              />
              <button
                type="button"
                aria-label="Flip direction"
                onClick={() => {
                  setSide((v) => (v === "buy" ? "sell" : "buy"));
                  setAmount("");
                  setTradeNote("");
                }}
                className="absolute top-1/2 left-1/2 z-10 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl border-[3px] border-chip bg-raise2 text-fg transition-transform hover:rotate-180"
              >
                <IconArrowDown size={15} />
              </button>
              <TradeField
                label="You receive"
                symbol={recvSymbol}
                logo={side === "buy" ? coinLogo(24) : <EthLogo size={24} />}
                value={quote === 0n ? "0" : amountText(afterCut(quote, cutBps), 6)}
                readOnly
                pending={parsed > 0n && live.loading}
                usd={ethUsd && quote > 0n ? money((Number(afterCut(quote, cutBps)) / 1e18) * (side === "buy" ? priceEth : 1) * ethUsd) : undefined}
              />
            </div>

            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={payBal === undefined}
                  onClick={() => {
                    if (payBal === undefined) return;
                    const part = (payBal * BigInt(pct)) / 100n;
                    // A share of the balance is rounded to six decimals so it reads cleanly; Max stays exact.
                    const all = pct === 100 ? (side === "buy" ? (payBal > GAS_RESERVE ? payBal - GAS_RESERVE : 0n) : payBal) : part - (part % 10n ** 12n);
                    setAmount(formatEther(all));
                  }}
                  className="btn btn-sm btn-secondary w-full disabled:opacity-40"
                >
                  {pct === 100 ? "Max" : `${pct}%`}
                </button>
              ))}
            </div>

            <dl className="mt-3 space-y-2 px-1.5 text-[13px]">
              <Line label="Rate" value={`1 ${coin.symbol} = ${tinyEth(price)} ETH`} />
              <Line
                label="Price impact"
                value={
                  parsed === 0n || (quote === 0n && !live.failed) ? (
                    "—"
                  ) : earlyFeeBps > 0 ? (
                    <span className="text-faint">Hidden by the early fee</span>
                  ) : impact === undefined ? (
                    <span className="text-faint">{live.failed ? "Couldn’t be read" : "Pricing…"}</span>
                  ) : (
                    <span className={impactIs === "warning" ? "font-semibold text-down" : impactIs === "caution" ? "text-gold" : ""}>{impactText(impact)}</span>
                  )
                }
              />
              <Line label={exact || quote === 0n ? "Minimum received" : "Minimum received, about"} value={quote === 0n ? "—" : `${amountText(afterCut(minOut, cutBps), 6)} ${recvSymbol}`} />
              {earlyFeeBps > 0 ? <Line label="Early-buy fee, to holders" value={<span className="text-seal-hi">{parsed === 0n ? cutLabel(10_000 - earlyFeeBps) : `${amountText((parsed * BigInt(earlyFeeBps)) / 10_000n, 6)} ETH`}</span>} /> : null}
              {cutBps > 0 ? <Line label="Burned by anti-snipe" value={<span className="text-seal-hi">{quote === 0n ? keptLabel(cutBps) : `${amountText(quote - afterCut(quote, cutBps), 6)} ${coin.symbol}`}</span>} /> : null}
              <Line label={isHookCoin(coin) ? "Trading fee" : "Pool fee"} value={feeLabel(coin.fee ?? POOL_FEE)} />
            </dl>
            {impact !== undefined && impactIs === "warning" ? (
              <p role="status" className="mt-2.5 rounded-xl border border-down/30 bg-down/10 px-3.5 py-2.5 text-[13px] leading-relaxed text-fg/90">
                This trade is large for the pool and moves the price <span className="num font-semibold text-down">{impactText(impact)}</span> against you. A smaller amount gets a better price.
              </p>
            ) : null}

            {side === "buy" ? <AntiSnipeNotice guard={guard} symbol={coin.symbol} /> : null}

            <div className="relative mt-3">
              <button type="button" disabled={busy || !tradable || !!short_} onClick={() => void go()} className={`btn btn-xl w-full ${done ? "btn-done" : side === "sell" ? "btn-light" : "btn-primary"}`}>
                {done ? (
                  <DoneLabel side={done.side} />
                ) : !tradable ? (
                  "Preview coin"
                ) : busy ? (
                  <>
                    <span className="spinner" aria-hidden />
                    Confirming…
                  </>
                ) : !account ? (
                  "Connect wallet"
                ) : short_ ? (
                  `Not enough ${paySymbol}`
                ) : side === "buy" ? (
                  cutBps > 0 ? (
                    `Buy and keep ${keptLabel(10_000 - cutBps)}`
                  ) : earlyFeeBps > 0 ? (
                    `Buy with a ${cutLabel(10_000 - earlyFeeBps)} early fee`
                  ) : (
                    `Buy ${coin.symbol}`
                  )
                ) : (
                  `Sell ${coin.symbol}`
                )}
              </button>
              <DoneFloat done={done} />
            </div>
            {wethBal !== undefined && wethBal > 0n ? (
              <button type="button" disabled={busy} onClick={() => void doUnwrap()} className="mt-2 flex w-full items-center justify-between rounded-xl bg-raise px-3.5 py-2.5 text-[13px] hover:bg-raise2">
                <span className="text-muted">
                  You hold <span className="num text-fg">{amountText(wethBal, 5)} WETH</span> (wrapped ETH)
                </span>
                <span className="font-semibold text-gold">Unwrap</span>
              </button>
            ) : null}
            <Note kind={kind} className="mt-2.5 px-1 text-center">
              {tradeNote}
            </Note>
          </section>

          <CreatorLockCard token={coin.token} symbol={coin.symbol} />

          <CreatorFeesCard coin={coin} bump={reload} />

          <HolderRewardsCard coin={coin} fees={fees} />

          {deployment?.burner && coin.token.toLowerCase() === deployment.burner.chimi.toLowerCase() ? (
            <BurnCard compact />
          ) : deployment?.flywheel && coin.token.toLowerCase() === deployment.flywheel.chimi.toLowerCase() ? (
            <FlywheelCard compact />
          ) : null}

          <section className="card p-5">
            <h2 className="text-[15px] font-semibold">About {coin.symbol}</h2>
            {meta?.description ? null : <p className="mt-2 text-sm leading-relaxed text-muted">The full supply sits in a locked pool. There is no bonding curve.</p>}
            <dl className="mt-3 space-y-2.5 text-sm">
              <Line label="Supply" value="1,000,000,000" />
              <Line label="Pool" value={isHookCoin(coin) ? `${coin.symbol}/ETH · v4 hook · ${feeLabel(coin.fee)}` : `${coin.symbol}/ETH · v3 · ${feeLabel(coin.fee ?? POOL_FEE)}`} />
              {deployment ? (
                <Line
                  label="ETH fees go"
                  value={<span className="block max-w-[15rem] text-right leading-snug">{fees ? splitLine(fees.split, coin.symbol) : <span className="skeleton inline-block h-3.5 w-40 align-middle" />}</span>}
                />
              ) : null}
              {fees?.burn ? (
                <Line
                  label="Bought back and burned"
                  value={
                    <span className="block text-right leading-snug">
                      {fees.burn.burned > 0n ? `${compactCount(Number(fees.burn.burned / 10n ** 18n))} ${coin.symbol}` : "None yet"}
                      {fees.burn.pending > 0n ? <span className="block text-xs text-faint">{amountText(fees.burn.pending, 6)} ETH waiting to burn</span> : null}
                    </span>
                  }
                />
              ) : null}
              {guard ? <Line label="Anti-snipe" value={<AntiSnipeFact token={coin.token} guard={guard} symbol={coin.symbol} from={hookGuard(deployment, coin)} />} /> : null}
              <Line label="Launch liquidity" value={isHookCoin(coin) ? "Locked for good" : "Locked 100 years"} />
              <Line label="All-time high" value={history ? cash(chart.athEth) : "—"} />
              {isHookCoin(coin) && !deployment?.hooks ? null : (
                <Line
                  label={isHookCoin(coin) ? "Hook contract" : "Pool contract"}
                  value={
                    <a href={`${explorer}/address/${isHookCoin(coin) ? deployment!.hooks!.hook : coin.pool}`} target="_blank" rel="noreferrer" className="num inline-flex items-center gap-1 hover:text-gold">
                      {shortAddr(isHookCoin(coin) ? deployment!.hooks!.hook : coin.pool)}
                      <IconExternal size={12} />
                    </a>
                  }
                />
              )}
            </dl>
          </section>
        </aside>

        <section id="activity" className="card min-w-0 scroll-mt-20 overflow-hidden lg:col-start-1">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <Seg
              label="Activity"
              value={panel}
              onChange={setPanel}
              options={[
                ["comments", `Comments${thread.view ? ` · ${thread.view.total}` : ""}`],
                ["trades", `Trades${swaps ? ` · ${swaps.length}` : ""}`],
                ["holders", `Holders${holders ? ` · ${holders.length}` : ""}`],
                // Only for a coin with an X account, or one people have posted about.
                ...(xHandle || xPosts?.length || panel === "x" ? ([["x", `On X${xPosts?.length ? ` · ${xPosts.length}` : ""}`]] as const) : []),
              ]}
            />
            <span className="hidden truncate text-xs text-faint sm:block lg:hidden xl:block">
              {panel === "trades"
                ? "About the last day of trades"
                : panel === "holders"
                  ? "The pool, the creator and recent traders"
                  : panel === "x"
                    ? "Posts from its account and posts that link to it"
                    : "With the day’s trades in between"}
            </span>
          </div>
          {panel === "comments" ? (
            <Comments coin={coin} thread={thread} holders={holders} swaps={swaps} focus={search.c} withTrades onAllTrades={() => setPanel("trades")} />
          ) : panel === "trades" ? (
            !swaps ? (
              <RowsSkeleton />
            ) : list.length === 0 ? (
              <Empty mark="첫 거래" title="No trades in the last day">
                {coin.preview ? "Preview coins can’t be traded." : `Be the first to trade ${coin.symbol} today.`}
              </Empty>
            ) : (
              <>
                <div className={`${TRADE_GRID} th border-b border-line py-2.5`}>
                  <span>Time</span>
                  <span>Type</span>
                  <span className="text-right">{coin.symbol}</span>
                  <span className="text-right">ETH</span>
                  <span className="text-right">Trader</span>
                  <span />
                </div>
                <TradeRows order={list.slice(0, shown).map((swap) => `${swap.tx}:${swap.index ?? 0}`).join(",")}>
                {list.slice(0, shown).map((swap) => (
                  <div key={`${swap.tx}:${swap.index ?? 0}`} data-flip={`${swap.tx}:${swap.index ?? 0}`} className={`${TRADE_GRID} row-hover num border-b border-line/70 py-3 text-sm last:border-0`}>
                    <span className="text-muted">{ago(now - swap.time)}</span>
                    {/* Coins someone else bought and had paid to this wallet: it received them, it didn't buy. */}
                    <span className={`font-semibold ${swap.received ? "text-muted max-sm:text-[11px]" : swap.buy ? "text-ok" : "text-down"}`}>{swap.received ? "Received" : swap.buy ? "Buy" : "Sell"}</span>
                    <span className="truncate text-right">{compactCount(Number(swap.tokenAmount) / 1e18)}</span>
                    <span className="text-right">
                      {ethText(Number(swap.ethAmount) / 1e18)}
                      {ethUsd ? <span className="block text-xs text-muted">{money((Number(swap.ethAmount) / 1e18) * ethUsd)}</span> : null}
                    </span>
                    <span className="flex min-w-0 justify-end text-muted">
                      <TraderLink address={swap.recipient} />
                    </span>
                    <a href={`${explorer}/tx/${swap.tx}`} target="_blank" rel="noreferrer" aria-label="Transaction on the explorer" title="Transaction on the explorer" className="flex justify-end text-faint hover:text-fg">
                      <IconExternal size={14} />
                    </a>
                  </div>
                ))}
                </TradeRows>
                {list.length > shown ? (
                  <button type="button" onClick={() => setShown((n) => n + 50)} className="w-full border-t border-line py-3 text-sm font-medium text-muted hover:text-fg">
                    Show more ({list.length - shown} left)
                  </button>
                ) : null}
              </>
            )
          ) : panel === "x" ? (
            !xPosts ? (
              <RowsSkeleton />
            ) : xPosts.length === 0 ? (
              <Empty mark="조용함" title="No posts on X yet">
                {xHandle
                  ? `Posts from @${xHandle}, and posts that link to ${coin.symbol} on Chimi or name its contract address, show up here.`
                  : `Posts that link to ${coin.symbol} on Chimi or name its contract address show up here.`}
              </Empty>
            ) : (
              <ul>
                {xPosts.map((post) => (
                  <XPostCard key={`${post.id}:${post.token}`} post={post} now={now} symbol={coin.symbol} />
                ))}
              </ul>
            )
          ) : !holders ? (
            <RowsSkeleton />
          ) : holders.length === 0 ? (
            <Empty mark="없음" title="No holder balances yet" />
          ) : (
            <>
              <div className={`${HOLDER_GRID} th border-b border-line py-2.5`}>
                <span>#</span>
                <span>Wallet</span>
                <span className="text-right">{coin.symbol}</span>
                <span className="text-right">Share</span>
              </div>
              {holders.map((holder, i) => {
                const share = Number((holder.balance * 10_000n) / supplyWei) / 100;
                const isPool = holder.address.toLowerCase() === (deployment ? poolHolder(deployment, coin) : coin.pool).toLowerCase();
                const isDev = holder.address.toLowerCase() === coin.creator.toLowerCase();
                const rowClass = `${HOLDER_GRID} row-hover num border-b border-line/70 py-3 text-sm last:border-0`;
                const cells = (
                  <>
                    <span className="text-faint">{i + 1}</span>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Blockie address={holder.address} size={22} />
                      <span className="truncate">{shortAddr(holder.address)}</span>
                      {isPool ? <span className="chip h-5 px-1.5 text-[11px]">Pool</span> : null}
                      {isDev ? <span className="chip h-5 border-gold/30 bg-gold/10 px-1.5 text-[11px] text-gold">Creator</span> : null}
                    </span>
                    <span className="text-right">{compactCount(Number(holder.balance) / 1e18)}</span>
                    <span className="flex items-center justify-end gap-2.5">
                      <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-raise2 sm:block">
                        <span className="block h-full rounded-full bg-gold" style={{ width: `${Math.min(100, share)}%` }} />
                      </span>
                      <span className="w-14 text-right">{share.toFixed(2)}%</span>
                    </span>
                  </>
                );
                // The pool is a contract, so it opens on the explorer; every other holder has a trader page.
                return isPool ? (
                  <a key={holder.address} href={`${explorer}/address/${holder.address}`} target="_blank" rel="noreferrer" className={rowClass}>
                    {cells}
                  </a>
                ) : (
                  <Link key={holder.address} to="/u/$address" params={{ address: holder.address }} className={rowClass}>
                    {cells}
                  </Link>
                );
              })}
              <p className="border-t border-line px-5 py-3 text-xs text-faint">Shows the pool, the creator and wallets that traded in about the last day. Older holders appear on the explorer.</p>
            </>
          )}
        </section>
      </div>

      {isCreator && streaming ? <StreamSheet token={coin.token} symbol={coin.symbol} current={stream} onClose={() => setStreaming(false)} /> : null}
      {isCreator && editing ? <ProfileEditor token={coin.token} symbol={coin.symbol} initial={meta} sign={signMessage} onDone={() => setEditing(false)} /> : null}
    </main>
  );
}

const TRADE_GRID = "grid items-center gap-2.5 sm:gap-3 px-4 sm:px-5 grid-cols-[2rem_3rem_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.3fr)_0.875rem] sm:grid-cols-[3.5rem_4rem_minmax(0,1fr)_minmax(0,1fr)_9rem_1rem]";
const HOLDER_GRID = "grid items-center gap-3 px-4 sm:px-5 grid-cols-[1.5rem_minmax(0,1fr)_5rem_4rem] sm:grid-cols-[2rem_minmax(0,1fr)_7rem_9.5rem]";

function IconLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label={label} title={label} className="btn btn-icon btn-sm btn-secondary size-9 rounded-xl">
      {children}
    </a>
  );
}

/** The trades list: a new trade slides in at the top and the others glide down to make room. */
function TradeRows({ order, children }: { order: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useFlip(box, order);
  return <div ref={box}>{children}</div>;
}

function Stat({ label, value, wait }: { label: string; value: ReactNode; wait?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num mt-1 truncate text-[19px] font-semibold tracking-[-0.02em]">{wait ? (
          <span className="skeleton mt-1.5 h-5 w-20" />
        ) : (
          <span key={typeof value === "string" ? value : undefined} className="settle">
            {value}
          </span>
        )}
      </dd>
    </div>
  );
}

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="num text-right">{value}</dd>
    </div>
  );
}

function RowsSkeleton() {
  return (
    <div className="divide-y divide-line/70">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <span className="skeleton h-4 w-8" />
          <span className="skeleton h-4 w-10" />
          <span className="skeleton h-4 flex-1" />
          <span className="skeleton h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

function TradeField({
  label,
  symbol,
  logo,
  value,
  onChange,
  balance,
  onBalance,
  readOnly,
  pending,
  usd,
  bad,
}: {
  label: string;
  symbol: string;
  logo: ReactNode;
  value: string;
  onChange?: (value: string) => void;
  balance?: bigint;
  onBalance?: () => void;
  readOnly?: boolean;
  /** The number shown is about to be replaced by the pool's own answer. */
  pending?: boolean;
  usd?: string;
  bad?: boolean;
}) {
  return (
    <div className={`rounded-xl border px-4 py-3.5 transition-colors ${bad ? "border-down/60" : "border-transparent focus-within:border-edge"} ${readOnly ? "bg-bg/60" : "bg-bg"}`}>
      <div className="flex items-center justify-between gap-3 text-[13px] text-muted">
        <span>{label}</span>
        {balance === undefined ? null : onBalance ? (
          <button type="button" onClick={onBalance} className="num hover:text-fg">
            Balance <LiveNumber value={weiToNumber(balance)} format={(n) => amountText(numberToWei(n))} />
          </button>
        ) : (
          <span className="num">
            Balance <LiveNumber value={weiToNumber(balance)} format={(n) => amountText(numberToWei(n))} />
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-3">
        {readOnly ? (
          <p aria-busy={pending || undefined} className={`num min-w-0 flex-1 truncate text-[30px] leading-[1.15] font-medium tracking-[-0.03em] transition-opacity duration-150 ${value === "0" ? "text-faint" : ""} ${pending ? "opacity-50" : ""}`}>
            {value}
          </p>
        ) : (
          <input
            inputMode="decimal"
            value={value}
            placeholder="0"
            aria-label={label}
            autoComplete="off"
            onChange={(e) => onChange?.(e.target.value.replace(",", "."))}
            className="num min-w-0 flex-1 bg-transparent text-[30px] leading-[1.15] font-medium tracking-[-0.03em] outline-none placeholder:text-faint"
          />
        )}
        <span className="flex shrink-0 items-center gap-2 rounded-full bg-raise2 py-1 pr-3 pl-1 text-[15px] font-semibold">
          {logo}
          {symbol}
        </span>
      </div>
      <p className="num mt-1 h-[18px] text-[13px] text-muted">{usd ?? ""}</p>
    </div>
  );
}

function ProfileEditor({
  token,
  symbol,
  initial,
  sign,
  onDone,
}: {
  token: Address;
  symbol: string;
  initial: { description?: string; image?: string; twitter?: string; telegram?: string; website?: string } | null;
  sign: (message: string) => Promise<`0x${string}`>;
  onDone: () => void;
}) {
  const [image, setImage] = useState(initial?.image);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [twitter, setTwitter] = useState(initial?.twitter ?? "");
  const [telegram, setTelegram] = useState(initial?.telegram ?? "");
  const [website, setWebsite] = useState(initial?.website ?? "");
  const [note, setNote] = useState("");
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);

  async function publish() {
    const profile = { description, image, twitter, telegram, website };
    try {
      setBusy(true);
      setBad(false);
      setNote("Sign the message in your wallet. It costs no gas.");
      await publishTokenProfile(token, profile, sign);
      setNote("Published. Everyone now sees this picture.");
      toast({ kind: "good", title: "Profile published", body: `Everyone now sees ${symbol}’s picture and links.` });
      setTimeout(onDone, 900);
    } catch (err) {
      saveTokenMeta(token, { ...profile, description });
      refreshTokenProfiles();
      setBad(true);
      setNote(`${short(err)} Saved in this browser only.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal kicker={`$${symbol}`} title="Token profile" onClose={onDone} width={600}>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        You launched {symbol}. Sign once with your wallet to share its picture, description and links with everyone.
        {sharedStorageEnabled() === false ? " Shared pictures aren’t switched on for this site yet, so this will only save in this browser." : ""}
      </p>
      <div className="mt-5 grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)]">
        <label className="group flex cursor-pointer flex-col items-center gap-2.5">
          <TokenLogo symbol={symbol} image={image} size={104} shape="rounded" />
          <span className="btn btn-sm btn-secondary">
            <IconImage size={14} />
            Choose image
          </span>
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void shrinkImage(file)
                .then(setImage)
                .catch((err) => {
                  setBad(true);
                  setNote(short(err));
                });
            }}
          />
        </label>
        <div className="grid gap-3.5">
          <label>
            <span className="label">Description</span>
            <textarea value={description} maxLength={280} rows={3} onChange={(e) => setDescription(e.target.value)} className="field resize-none" />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>
              <span className="label">X handle</span>
              <input value={twitter} placeholder="handle" onChange={(e) => setTwitter(e.target.value.replace(/^@/, ""))} className="field" />
            </label>
            <label>
              <span className="label">Telegram</span>
              <input value={telegram} onChange={(e) => setTelegram(e.target.value)} className="field" />
            </label>
            <label>
              <span className="label">Website</span>
              <input value={website} placeholder="https://" onChange={(e) => setWebsite(e.target.value)} className="field" />
            </label>
          </div>
          <p className="text-[12.5px] text-faint">Posts from this X account show on the coin’s page and in the Clubhouse.</p>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <Note kind={bad ? "bad" : ""} className="min-w-0 flex-1">
          {note}
        </Note>
        <div className="ml-auto flex gap-2">
          <button type="button" onClick={onDone} className="btn btn-ghost">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void publish()} className="btn btn-primary">
            {busy ? "Publishing…" : "Sign and publish"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
