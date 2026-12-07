import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { morphFrom, wayBackProps } from "@/lib/chimi/coin-morph";
import { ago, compactCount } from "@/lib/chimi/format";
import type { CoinStats } from "@/lib/chimi/live";
import type { Coin, PoolSwap } from "@/lib/chimi/market";
import type { BoardFacts } from "@/lib/chimi/board-rules";
import { newestTrades, trendingRows } from "@/lib/chimi/trending-rules";
import { LiveNumber, reducedMotion, useFlip } from "@/components/chimi/motion";
import { useHolderCount } from "@/components/chimi/swap-side";
import { TokenArt, TokenLogo, hueOf } from "@/components/chimi/token-logo";
import { Change, Sparkline } from "@/components/chimi/ui";

/*
 * At the top of the board: the five coins trading most right now, as tall tiles with their picture, market cap, the
 * day's move and line, next to a first tile with the pad's last ten trades, a new one sliding in on top as it lands.
 *
 * The first time it comes into view in a visit, the tiles open out one after another from the first tile like the
 * panels of a folding screen (byeongpung); each one's rank is then pressed on as a red seal and its line draws in.
 * After that (coming back from a coin, say) it simply stands there. A trade lights its tile, and tiles that change
 * rank slide to their new place. Pressing a tile opens the coin with its picture stamped into the coin page
 * (lib/chimi/coin-morph.ts).
 */

export type TrendRow = BoardFacts & { coin: Coin; stats: CoinStats; image?: string };

const DEALT_KEY = "chimi.trending.dealt";
/** Set once the tiles have opened in this visit, so the board doesn't open them again on every return. */
let dealtThisVisit = false;

type Phase = "wait" | "deal" | "still";

/** Waits for the coins and their trades, then opens the tiles the first time the section is in view. */
function usePhase(ready: boolean, box: RefObject<HTMLElement | null>): Phase {
  const [phase, setPhase] = useState<Phase>("wait");
  useEffect(() => {
    if (!ready || phase !== "wait") return;
    let seen = dealtThisVisit;
    try {
      seen ||= sessionStorage.getItem(DEALT_KEY) === "1";
    } catch {
      /* no storage: open them this once */
    }
    if (seen || reducedMotion() || typeof IntersectionObserver === "undefined") {
      setPhase("still");
      return;
    }
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        dealtThisVisit = true;
        try {
          sessionStorage.setItem(DEALT_KEY, "1");
        } catch {
          /* fine */
        }
        setPhase("deal");
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ready, phase, box]);
  return phase;
}

export function Trending({
  rows,
  byPool,
  usd,
  now,
  waiting,
  ready,
  hits,
  backKey,
}: {
  rows: TrendRow[];
  byPool: Record<string, PoolSwap[] | undefined>;
  usd: (eth: number | undefined) => string;
  now: number;
  waiting: boolean;
  /** True once the pools' trades are read: until then the ranking isn't known. */
  ready: boolean;
  /** Tiles whose coin just traded ("buy" or "sell"), by lowercase token. */
  hits: Record<string, string>;
  /** The link the board is coming back to from its coin ("trend:0x…"), for a moment (coin-morph.ts). */
  backKey?: string;
}) {
  const box = useRef<HTMLElement>(null);
  const cards = useRef<HTMLOListElement>(null);
  const list = useMemo(() => trendingRows(rows.map((r) => ({ ...r, preview: r.coin.preview }))), [rows]);
  const loading = waiting || !ready;
  const phase = usePhase(!loading && list.length > 0, box);
  useFlip(cards, phase === "wait" ? "" : list.map((r) => r.token).join(","));

  if (!waiting && rows.length === 0) return null;

  return (
    <section ref={box} className="trend" data-phase={phase} aria-label="Live trades and trending coins">
      <div className="trend-row">
        <Intro rows={rows} byPool={byPool} usd={usd} now={now} loading={loading} />
        <ol ref={cards} className="trend-cards">
          {loading
            ? Array.from({ length: 5 }, (_, i) => (
                <li key={i} aria-hidden>
                  <span className="trend-card trend-ghost">
                    <span className="skeleton trend-art" />
                    <span className="trend-body">
                      <span className="skeleton block h-4 w-3/5" />
                      <span className="skeleton mt-2 block h-7 w-4/5" />
                      <span className="skeleton mt-auto block h-9 w-full" />
                    </span>
                  </span>
                </li>
              ))
            : list.map((row, i) => (
                <li key={row.token} data-flip={row.token} style={{ "--i": i } as CSSProperties}>
                  <Tile row={row} rank={i + 1} usd={usd} hit={hits[row.token]} phase={phase} back={backKey === `trend:${row.token}`} />
                </li>
              ))}
        </ol>
      </div>
    </section>
  );
}

/** The first tile: the pad's last ten trades across every coin, newest on top; a trade that just landed slides in. */
function Intro({
  rows,
  byPool,
  usd,
  now,
  loading,
}: {
  rows: TrendRow[];
  byPool: Record<string, PoolSwap[] | undefined>;
  usd: (eth: number | undefined) => string;
  now: number;
  loading: boolean;
}) {
  const trades = useMemo(() => {
    const items: { row: TrendRow; swap: PoolSwap }[] = [];
    for (const row of rows) for (const swap of byPool[row.coin.pool.toLowerCase()] ?? []) items.push({ row, swap });
    return newestTrades(items, 10);
  }, [rows, byPool]);
  const keys = trades.map((t) => `${t.swap.tx}:${t.swap.index ?? 0}`);
  const tape = useRef<HTMLOListElement>(null);
  useFlip(tape, keys.join(","));
  const fresh = useArrivals(trades.map((t, i) => ({ key: keys[i], buy: t.swap.buy })));

  return (
    <div className="trend-intro">
      <h3 id="trend-title" className="trend-kick">
        <span className="live-dot text-ok" />
        <span className="font-serif text-gold">실시간</span>
        <span>Live trades</span>
      </h3>
      {loading ? (
        <span className="trend-tape" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="skeleton block h-3.5" style={{ width: `${92 - (i % 3) * 14}%` }} />
          ))}
        </span>
      ) : trades.length === 0 ? (
        <p className="trend-quiet">No trades in the last day.</p>
      ) : (
        <ol ref={tape} className="trend-tape" aria-labelledby="trend-title">
          {trades.map(({ row, swap }, i) => (
            <li key={keys[i]} data-flip={keys[i]} data-fresh={fresh[keys[i]]}>
              <Link to="/coin/$address" params={{ address: row.coin.token }} className="trend-trade">
                <TokenLogo symbol={row.coin.symbol} image={row.image} size={16} shape="rounded" ring={false} />
                <span className={`num font-semibold ${swap.buy ? "text-ok" : "text-down"}`}>
                  {swap.buy ? "+" : "−"}
                  {usd(Number(swap.ethAmount) / 1e18)}
                </span>
                <span className="min-w-0 truncate text-fg">{row.coin.symbol}</span>
                <span className="num ml-auto shrink-0 text-faint">{ago(Math.max(0, now - swap.time))}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * Trades that turned up after the list was first shown, as "buy" or "sell" by key, for a moment, so they can slide in.
 * The list's first trades don't count. Set before the browser paints, so a new row never shows a frame before it moves.
 */
function useArrivals(trades: { key: string; buy: boolean }[], ms = 1400): Record<string, string> {
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [fresh, setFresh] = useState<Record<string, string>>({});
  const sig = trades.map((t) => t.key).join(",");
  useLayoutEffect(() => {
    if (trades.length === 0) return;
    const before = seen.current;
    seen.current = new Set([...(before ?? []), ...trades.map((t) => t.key)]);
    if (!before || reducedMotion()) return;
    const added = trades.filter((t) => !before.has(t.key));
    if (added.length === 0) return;
    setFresh((f) => ({ ...f, ...Object.fromEntries(added.map((t) => [t.key, t.buy ? "buy" : "sell"])) }));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setFresh((f) => {
        const next = { ...f };
        for (const t of added) delete next[t.key];
        return next;
      });
    }, ms);
    timers.current.add(timer);
    // `trades` is keyed by `sig`.
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => clearTimeout(t));
  }, []);
  return fresh;
}

function Tile({ row, rank, usd, hit, phase, back }: { row: TrendRow; rank: number; usd: (eth: number | undefined) => string; hit?: string; phase: Phase; back: boolean }) {
  const holders = useHolderCount(row.coin.preview ? undefined : row.coin.token);
  const key = `trend:${row.token}`;
  const cap: ReactNode = phase === "wait" ? usd(row.capEth) : <LiveNumber value={row.capEth} format={usd} countUp={phase === "deal"} ms={1100} />;

  return (
    <Link
      to="/coin/$address"
      params={{ address: row.coin.token }}
      className="trend-card"
      data-morph=""
      data-hit={hit}
      aria-label={`${row.coin.name} ($${row.coin.symbol}), number ${rank} trending`}
      onClick={(e) => morphFrom(e, key, row.coin.token)}
    >
      <span className="trend-glow" aria-hidden>
        {row.image ? <img src={row.image} alt="" referrerPolicy="no-referrer" decoding="async" /> : <i style={{ background: `hsl(${hueOf(row.coin.symbol)} 70% 45%)` }} />}
      </span>
      <span className="trend-art" data-morph-art="" {...wayBackProps(back)}>
        <TokenArt symbol={row.coin.symbol} image={row.image} />
        <span className="trend-sheen" aria-hidden />
      </span>
      <span className="trend-seal" aria-hidden>
        <span>{rank}</span>
      </span>
      <span className="trend-body">
        <span className="trend-who">
          <b>{row.coin.name}</b>
          <small>${row.coin.symbol}</small>
        </span>
        <span className="trend-cap">
          <b className="num">{cap}</b>
          <Change value={row.stats.change} />
        </span>
        <span className="trend-facts num">
          Vol {usd(row.volEth ?? 0)} · {holders === undefined ? "…" : `${compactCount(holders)} ${holders === 1 ? "holder" : "holders"}`}
        </span>
        <span className="trend-chart">{row.stats.spark.length > 1 ? <Sparkline values={row.stats.spark} width={200} height={44} fluid /> : null}</span>
      </span>
    </Link>
  );
}
