import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ART, NAME, morphFrom, useWayBack } from "@/lib/chimi/coin-morph";
import { ago, compactCount } from "@/lib/chimi/format";
import type { CoinStats } from "@/lib/chimi/live";
import type { Coin, PoolSwap } from "@/lib/chimi/market";
import type { BoardFacts } from "@/lib/chimi/board-rules";
import { dayVolume, newestTrades, trendingRows } from "@/lib/chimi/trending-rules";
import { LiveNumber, reducedMotion, useFlip } from "@/components/chimi/motion";
import { useHolderCount } from "@/components/chimi/swap-side";
import { TokenArt, TokenLogo, hueOf } from "@/components/chimi/token-logo";
import { Change, Sparkline } from "@/components/chimi/ui";

/*
 * Spotlight, at the top of the board: the five coins trading most right now, as tall tiles with their picture, market
 * cap, the day's move and line, next to a first tile with the latest trades and what the day's trading came to.
 *
 * The first time it comes into view in a visit, the tiles open out one after another from the first tile like the
 * panels of a folding screen (byeongpung); each one's rank is then pressed on as a red seal and its line draws in.
 * After that (coming back from a coin, say) it simply stands there. A trade lights its tile, and tiles that change
 * rank slide to their new place. Pressing a tile opens the coin with its picture and name carried into the coin page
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
}) {
  const box = useRef<HTMLElement>(null);
  const cards = useRef<HTMLOListElement>(null);
  const list = useMemo(() => trendingRows(rows.map((r) => ({ ...r, preview: r.coin.preview }))), [rows]);
  const total = useMemo(() => dayVolume(rows), [rows]);
  const loading = waiting || !ready;
  const phase = usePhase(!loading && list.length > 0, box);
  useFlip(cards, phase === "wait" ? "" : list.map((r) => r.token).join(","));

  if (!waiting && rows.length === 0) return null;

  return (
    <section ref={box} className="trend" data-phase={phase} aria-labelledby="trend-title">
      <div className="trend-row">
        <Intro rows={rows} list={list} byPool={byPool} usd={usd} now={now} total={total} phase={phase} loading={loading} />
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
                  <Tile row={row} rank={i + 1} usd={usd} hit={hits[row.token]} phase={phase} />
                </li>
              ))}
        </ol>
      </div>
    </section>
  );
}

/** The first tile: what it is, the latest trades sliding in on top, the five coins' pictures and the day's total. */
function Intro({
  rows,
  list,
  byPool,
  usd,
  now,
  total,
  phase,
  loading,
}: {
  rows: TrendRow[];
  list: TrendRow[];
  byPool: Record<string, PoolSwap[] | undefined>;
  usd: (eth: number | undefined) => string;
  now: number;
  total: number;
  phase: Phase;
  loading: boolean;
}) {
  const trades = useMemo(() => {
    const items: { row: TrendRow; swap: PoolSwap }[] = [];
    for (const row of rows) for (const swap of byPool[row.coin.pool.toLowerCase()] ?? []) items.push({ row, swap });
    return newestTrades(items, now, 3);
  }, [rows, byPool, now]);
  const tape = useRef<HTMLOListElement>(null);
  useFlip(tape, trades.map((t) => `${t.swap.tx}:${t.swap.index ?? 0}`).join(","));

  return (
    <div className="trend-intro">
      <p className="trend-kick">
        <span className="live-dot text-ok" />
        <span className="font-serif text-gold">지금 뜨는</span>
        <span>Trending now</span>
      </p>
      <h3 id="trend-title" className="trend-title">
        Spotlight
      </h3>
      {loading ? (
        <span className="trend-tape" aria-hidden>
          <span className="skeleton block h-3.5 w-full" />
          <span className="skeleton block h-3.5 w-4/5" />
        </span>
      ) : trades.length === 0 ? (
        <p className="trend-quiet">No trades in the last day.</p>
      ) : (
        <ol ref={tape} className="trend-tape" aria-label="Latest trades">
          {trades.map(({ row, swap }) => (
            <li key={`${swap.tx}:${swap.index ?? 0}`} data-flip={`${swap.tx}:${swap.index ?? 0}`}>
              <Link to="/coin/$address" params={{ address: row.coin.token }} className="trend-trade">
                <TokenLogo symbol={row.coin.symbol} image={row.image} size={18} shape="rounded" ring={false} />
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
      <div className="trend-foot">
        <span className="trend-deck" aria-hidden>
          {list.map((row, i) => (
            <span key={row.token} style={{ "--i": i, zIndex: list.length - i } as CSSProperties}>
              <TokenLogo symbol={row.coin.symbol} image={row.image} size={24} ring={false} />
            </span>
          ))}
        </span>
        <span className="trend-total">
          <b className="num">{loading ? <span className="skeleton inline-block h-6 w-20 align-middle" /> : phase === "wait" ? usd(total) : <LiveNumber value={total} format={usd} countUp={phase === "deal"} ms={1100} flash={false} />}</b>
          <small>traded in 24h</small>
        </span>
      </div>
    </div>
  );
}

function Tile({ row, rank, usd, hit, phase }: { row: TrendRow; rank: number; usd: (eth: number | undefined) => string; hit?: string; phase: Phase }) {
  const holders = useHolderCount(row.coin.preview ? undefined : row.coin.token);
  const key = `trend:${row.token}`;
  // Back from this coin's page: the picture and name land here again.
  const back = useWayBack(key);
  const named = (name: string) => (back ? { style: { viewTransitionName: name }, "data-morphing": "" } : {});
  const cap: ReactNode = phase === "wait" ? usd(row.capEth) : <LiveNumber value={row.capEth} format={usd} countUp={phase === "deal"} ms={1100} />;

  return (
    <Link
      to="/coin/$address"
      params={{ address: row.coin.token }}
      className="trend-card"
      data-morph=""
      data-hit={hit}
      aria-label={`${row.coin.name} ($${row.coin.symbol}), number ${rank} in Spotlight`}
      onClick={(e) => morphFrom(e, key, row.coin.token)}
    >
      <span className="trend-glow" aria-hidden>
        {row.image ? <img src={row.image} alt="" referrerPolicy="no-referrer" decoding="async" /> : <i style={{ background: `hsl(${hueOf(row.coin.symbol)} 70% 45%)` }} />}
      </span>
      <span className="trend-art" data-morph-art="" {...named(ART)}>
        <TokenArt symbol={row.coin.symbol} image={row.image} />
        <span className="trend-sheen" aria-hidden />
      </span>
      <span className="trend-seal" aria-hidden>
        <span>{rank}</span>
      </span>
      <span className="trend-body">
        <span className="trend-who">
          <b data-morph-name="" {...named(NAME)}>
            {row.coin.name}
          </b>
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
