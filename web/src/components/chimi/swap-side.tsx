import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { giwaChain } from "@/lib/chimi/chain";
import { compactUsd, tokenUsd } from "@/lib/chimi/format";
import { feeLabel, type Coin } from "@/lib/chimi/market";
import type { Popular } from "@/lib/chimi/swap-rules";
import type { CoinStats } from "@/lib/chimi/live";
import { LiveNumber } from "@/components/chimi/motion";
import { TokenLogo } from "@/components/chimi/token-logo";

/*
 * The parts of the Swap page around the ticket: the big serif heading with the seal at work, the panel that tells you
 * about the coin you picked, the most traded coins of the day and the coins you picked last time. The Bridge page
 * shares the heading.
 */

/** The page title: a big serif word in the ridge's gold, a line under it that draws in, and art beside it. */
export function TradeHead({ title, children, art, center }: { title: string; children?: ReactNode; art?: ReactNode; center?: boolean }) {
  return (
    <header className={`trade-head ${center ? "trade-head-center" : ""}`}>
      <div className="relative z-10 min-w-0">
        <h1 className="trade-title">{title}</h1>
        {children ? <p className="trade-sub">{children}</p> : null}
        {center ? null : <span aria-hidden className="trade-rule" />}
      </div>
      {art}
    </header>
  );
}

/** Where the ink specks fly when the seal comes down: an angle in degrees and a distance in px. */
const SPECKS: [number, number][] = [
  [-160, 46],
  [-128, 34],
  [-28, 40],
  [-56, 52],
  [-92, 30],
  [8, 36],
  [182, 38],
];

/**
 * Chimi's seal at work: it hovers over a sheet of hanji, lifts, and presses down onto it every few seconds. Each press
 * leaves a red print that spreads a ring of ink and slowly fades, and throws a few specks of ink. All CSS; it stands
 * still, print showing, for anyone who asked for less motion.
 */
export function SealPress() {
  const id = useId().replace(/:/g, "");
  return (
    <div aria-hidden className="seal-press">
      <i className="sp-glow" />
      <span className="sp-floor">
        <span className="sp-paper" />
        <span className="sp-shadow" />
        <span className="sp-ripple" />
        <svg viewBox="-50 -50 100 100" className="sp-print">
          <defs>
            {/* Grain in the ink, the way a seal never prints a perfectly clean line. */}
            <filter id={`${id}-ink`} x="-10%" y="-10%" width="120%" height="120%">
              <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" />
              <feDisplacementMap in="SourceGraphic" scale="3.2" />
            </filter>
          </defs>
          <g filter={`url(#${id}-ink)`} fill="none" stroke="#d4432b" strokeLinecap="round" strokeLinejoin="round">
            <circle r="43" strokeWidth="5" />
            <circle r="36.5" strokeWidth="1.4" opacity=".8" />
            <path d="M -4 -27 C 12 -31 19 -15 6 -9 C -6 -4 -10 7 -3 17 C 3 25 13 22 15 14" strokeWidth="7" />
            <path d="M -12 -29 C -18 -23 -15 -15 -7 -17" strokeWidth="4.5" />
          </g>
        </svg>
      </span>
      {SPECKS.map(([angle, far], i) => (
        <i key={i} className="sp-speck" style={{ "--a": `${angle}deg`, "--d": `${far}px`, "--k": i } as CSSProperties} />
      ))}
      <span className="sp-seal">
        <img src="/brand/mark.jpg" alt="" width={96} height={96} />
      </span>
    </div>
  );
}

/** Holder counts already read, by lowercase token, so pages opened again in this visit show them at once. */
const holderCounts = new Map<string, { n: number; at: number }>();
const HOLDERS_FRESH_MS = 5 * 60_000;

/** How many wallets hold a coin, from GIWA's explorer; undefined until read, or if the explorer didn't answer. */
export function useHolderCount(token: string | undefined): number | undefined {
  const key = token?.toLowerCase();
  const [count, setCount] = useState<{ token: string; n: number } | undefined>(() => {
    const seen = key ? holderCounts.get(key) : undefined;
    return key && seen ? { token: key, n: seen.n } : undefined;
  });
  useEffect(() => {
    if (!key) return;
    const seen = holderCounts.get(key);
    if (seen) setCount({ token: key, n: seen.n });
    if (seen && Date.now() - seen.at < HOLDERS_FRESH_MS) return;
    let off = false;
    void fetch(`${giwaChain.blockExplorers.default.url}/api/v2/tokens/${key}/counters`)
      .then((res) => (res.ok ? (res.json() as Promise<{ token_holders_count?: string }>) : undefined))
      .then((body) => {
        const n = Number(body?.token_holders_count);
        if (!Number.isFinite(n)) return;
        holderCounts.set(key, { n, at: Date.now() });
        if (!off) setCount({ token: key, n });
      })
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [key]);
  return count && count.token === key ? count.n : undefined;
}

/** "+12.4% 24h" in green, "−8.1% 24h" in red. */
export function DayChange({ change, known = true }: { change?: number; known?: boolean }) {
  if (!known) return <span className="text-faint">…</span>;
  if (change === undefined || !Number.isFinite(change)) return <span className="text-faint">No trades 24h</span>;
  const up = change >= 0;
  const abs = Math.abs(change);
  return (
    <span className={`num ${up ? "text-ok" : "text-down"}`}>
      {up ? "+" : "−"}
      {abs >= 1000 ? Math.round(abs).toLocaleString("en-US") : abs.toFixed(1)}% 24h
    </span>
  );
}

/** What you'd want to know about the coin you picked, before you buy it. */
export function CoinPanel({ coin, image, stats, ethUsd }: { coin: Coin; image?: string; stats?: CoinStats; ethUsd?: number }) {
  const holders = useHolderCount(coin.preview ? undefined : coin.token);
  const usd = (eth: number | undefined) => (eth === undefined ? "—" : ethUsd ? compactUsd(eth * ethUsd) : `${eth.toPrecision(3)} ETH`);
  const price = stats && ethUsd ? <LiveNumber value={stats.priceEth} format={(eth) => tokenUsd(eth * ethUsd)} /> : "—";
  const rows: [string, ReactNode][] = [
    ["Market cap", <LiveNumber key="cap" value={stats?.capEth} format={usd} />],
    ["24h volume", stats?.volEth === undefined ? "—" : <LiveNumber key="vol" value={stats.volEth} format={usd} />],
    ["Holders", holders === undefined ? "—" : holders.toLocaleString("en-US")],
    ["Bought with", "ETH"],
    ["Coin fee", feeLabel(coin.fee)],
  ];
  return (
    <section key={coin.token} className="card trade-arrive p-5" aria-label={`About ${coin.name}`}>
      <div className="flex items-center gap-3.5">
        <TokenLogo symbol={coin.symbol} image={image} size={48} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[17px] font-semibold">{coin.name}</p>
          <p className="truncate text-[13px] text-muted">${coin.symbol} · launched on Chimi</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="num text-[17px] font-semibold">{price}</p>
          <p className="text-[12px]">
            <DayChange change={stats?.change} known={stats?.volEth !== undefined} />
          </p>
        </div>
      </div>
      <dl className="mt-4 divide-y divide-line/80 border-t border-line/80 text-[14px]">
        {rows.map(([label, value], i) => (
          <div key={label} className="trade-row flex items-center justify-between gap-3 py-3" style={{ ["--i" as string]: i }}>
            <dt className="text-muted">{label}</dt>
            <dd className="num font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <Link to="/coin/$address" params={{ address: coin.token }} className="btn btn-secondary mt-3 h-11 w-full text-[14px]">
        View ${coin.symbol}
      </Link>
    </section>
  );
}

/** The most traded coins of the day; a click puts one in the ticket. */
export function PopularCoins({ list, images, ethUsd, picked, onPick }: { list: Popular<Coin>[]; images: Record<string, string>; ethUsd?: number; picked?: string; onPick: (coin: Coin) => void }) {
  return (
    <section className="card trade-arrive overflow-hidden" style={{ animationDelay: "80ms" }} aria-label="Popular right now">
      <div className="flex items-baseline justify-between gap-3 border-b border-line/80 px-5 py-4">
        <h2 className="text-[16px] font-semibold">Popular right now</h2>
        <span className="text-[12px] text-muted">Most traded today</span>
      </div>
      {list.length === 0 ? (
        <div className="space-y-3 p-5" aria-hidden>
          <span className="skeleton block h-10" />
          <span className="skeleton block h-10" />
          <span className="skeleton block h-10" />
        </div>
      ) : (
        <ol className="p-2">
          {list.map(({ coin, volEth, capEth, change, known }, i) => (
            <li key={coin.token} className="trade-row" style={{ ["--i" as string]: i }}>
              <button
                type="button"
                onClick={() => onPick(coin)}
                aria-pressed={picked?.toLowerCase() === coin.token.toLowerCase()}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-raise2 ${picked?.toLowerCase() === coin.token.toLowerCase() ? "bg-raise" : ""}`}
              >
                <span className={`num w-4 shrink-0 text-center text-[13px] font-semibold ${i < 3 ? "text-gold" : "text-faint"}`}>{i + 1}</span>
                <TokenLogo symbol={coin.symbol} image={images[coin.token.toLowerCase()]} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">${coin.symbol}</span>
                  <span className="block truncate text-[13px] text-muted">{coin.name}</span>
                </span>
                <span className="shrink-0 text-right">
                  {volEth > 0 ? (
                    <span className="block text-[14px]">
                      <span className="num font-semibold">{ethUsd ? compactUsd(volEth * ethUsd) : `${volEth.toPrecision(3)} ETH`}</span> <span className="text-muted">traded</span>
                    </span>
                  ) : (
                    <span className="block text-[14px]">
                      <span className="num font-semibold">{ethUsd ? compactUsd(capEth * ethUsd) : `${capEth.toPrecision(3)} ETH`}</span> <span className="text-muted">mcap</span>
                    </span>
                  )}
                  <span className="block text-[12px]">
                    <DayChange change={change} known={known} />
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Coins picked on this device before, newest first. */
export function RecentCoins({ coins, images, onPick }: { coins: Coin[]; images: Record<string, string>; onPick: (coin: Coin) => void }) {
  if (coins.length === 0) return null;
  return (
    <section className="card trade-arrive p-5" style={{ animationDelay: "160ms" }} aria-label="Your recent coins">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[16px] font-semibold">Your recent coins</h2>
        <span className="text-[12px] text-muted">On this device</span>
      </div>
      <div className="mt-3.5 flex flex-wrap gap-2">
        {coins.map((coin, i) => (
          <button
            key={coin.token}
            type="button"
            onClick={() => onPick(coin)}
            className="trade-row flex items-center gap-2 rounded-full border border-line bg-raise py-1.5 pr-3.5 pl-1.5 text-[14px] font-semibold transition-colors hover:border-edge hover:bg-raise2"
            style={{ ["--i" as string]: i }}
          >
            <TokenLogo symbol={coin.symbol} image={images[coin.token.toLowerCase()]} size={26} />${coin.symbol}
          </button>
        ))}
      </div>
    </section>
  );
}
