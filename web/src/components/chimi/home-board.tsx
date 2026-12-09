import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  DEFAULT_SORT,
  FILTERS,
  PAGE_SIZE,
  SORTS,
  hourTrades,
  inFilter,
  matchesQuery,
  pageCount,
  pageSlots,
  sortBoard,
  type BoardFacts,
  type BoardFilter,
  type BoardSort,
  type BoardSortKey,
  type BoardView,
} from "@/lib/chimi/board-rules";
import { burnedText } from "@/lib/chimi/burned";
import { morphFrom, useWayBackKey, wayBackProps } from "@/lib/chimi/coin-morph";
import { ago, compactUsd, ethText } from "@/lib/chimi/format";
import { coinStats, type CoinStats } from "@/lib/chimi/live";
import type { Coin, PoolSwap } from "@/lib/chimi/market";
import type { Profile } from "@/lib/chimi/points-rules";
import { shortWallet, useProfiles } from "@/lib/chimi/rewards";
import { useLiveTokens } from "@/lib/chimi/streams";
import { xHandleOf } from "@/lib/chimi/x-rules";
import { DevLockedTag } from "@/components/chimi/creator-lock";
import { QuickAmount, QuickBuy } from "@/components/chimi/feed-rows";
import { IconCheck, IconChevronLeft, IconChevronRight, IconClose, IconGlobe, IconGrid, IconList, IconPlus, IconSearch, IconSliders, IconTelegram, IconX } from "@/components/chimi/icons";
import { LiveNumber, reducedMotion, useFlip, useHits } from "@/components/chimi/motion";
import { LivePill } from "@/components/chimi/stream";
import { TokenArt, TokenLogo } from "@/components/chimi/token-logo";
import { Trending } from "@/components/chimi/trending";
import { Change, Seg, Sparkline } from "@/components/chimi/ui";

/*
 * The home page's board: every coin on Chimi. On top, the pad's live trades and the five coins trading most right now
 * (trending.tsx). Under it a bar to filter, search and sort the board, and to show it as a list (the
 * default) or as a grid of coin cards. Each list row is one press from a buy; a card carries the same buy button on
 * its picture.
 *
 * The board comes in pages: ten coins to a page of the list (board-rules.ts PAGE_SIZE), with page buttons under it.
 * Where the board was left (filter, order, search, page) is kept for the visit, so coming back from a coin opened on
 * page 3 lands on page 3, where the page's scroll is put back.
 *
 * The list is a container: its columns come in as the board itself widens (.pairs-card in styles.css). On a phone
 * a row keeps the look it had before the grid came in: a round logo, the name over the ticker, market cap, the day's
 * line and the buy button.
 */

const DAY = 24 * 60 * 60;

const VIEW_KEY = "chimi.board.view";

const EMPTY: CoinStats = { priceEth: 0, capEth: 0, spark: [] };

type Row = BoardFacts & { coin: Coin; stats: CoinStats; image?: string };

type Place = { filter: BoardFilter; sort: BoardSort; query: string; page: number };

/**
 * Where the board was left, for this visit only (in memory, not stored). Only ever set in the browser, so the first
 * page the server draws and the first paint still agree.
 */
let place: Place | undefined;

/** A coin's links, as its creator typed them on the coin page. */
export type CoinLinks = { twitter?: string; telegram?: string; website?: string };

export type PairsBoardProps = {
  /** Newest first, the order the factory lists them in. */
  coins: Coin[];
  stats: Record<string, CoinStats>;
  images: Record<string, string | undefined>;
  /** About a day of each pool's trades, by lowercase pool address. */
  byPool: Record<string, PoolSwap[] | undefined>;
  /** Each coin's burned share of its supply (0..1), by lowercase token. */
  burned?: Record<string, number>;
  /** Each coin's links, by lowercase token. */
  links?: Record<string, CoinLinks | undefined>;
  /** The platform's own coin (CHIMI), lowercase: it carries an Official tag. */
  official?: string;
  /** Coins whose creator's first buy is still in the creator lock, lowercase: they carry a "Dev locked" tag. */
  locked?: Set<string>;
  ethUsd?: number;
  /** When each coin launched, by lowercase token. */
  launched?: Map<string, number>;
  /** Names the page already knows, so the creators' and traders' don't have to be read again. */
  known?: Record<string, Profile>;
  /** Unix seconds. */
  now: number;
  /** True until there is a coin list to show. */
  waiting: boolean;
  /** False while the pools' trades are still being read: volume and the day's move aren't known yet. */
  tradesReady: boolean;
};

/** List or grid, remembered in this browser. The list until the page has read it, so the server's page and the first paint agree. */
function useBoardView(): [BoardView, (view: BoardView) => void] {
  const [view, setView] = useState<BoardView>("list");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (saved === "grid" || saved === "list") setView(saved);
    } catch {
      /* no storage: the list it is */
    }
  }, []);
  const choose = (next: BoardView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* remembered for this visit only */
    }
  };
  return [view, choose];
}

export function PairsBoard({ coins, stats, images, byPool, burned, links, official, locked, ethUsd, launched, known, now, waiting, tradesReady }: PairsBoardProps) {
  const [filter, setFilter] = useState<BoardFilter>(() => place?.filter ?? "all");
  const [sort, setSort] = useState<BoardSort>(() => place?.sort ?? DEFAULT_SORT);
  const [query, setQuery] = useState(() => place?.query ?? "");
  const [view, setView] = useBoardView();
  const [page, setPage] = useState(() => place?.page ?? 1);
  useEffect(() => {
    place = { filter, sort, query, page };
  }, [filter, sort, query, page]);
  const top = useRef<HTMLDivElement>(null);
  const live = useLiveTokens();
  // Coming back from a coin opened here: the link it was opened from takes its picture back (coin-morph.ts).
  const backKey = useWayBackKey();

  const rows = useMemo<Row[]>(
    () =>
      coins.map((coin, order) => {
        const token = coin.token.toLowerCase();
        const st = stats[token] ?? (coin.preview ? coinStats(coin, []) : EMPTY);
        const swaps = byPool[coin.pool.toLowerCase()];
        let last: PoolSwap | undefined;
        for (const s of swaps ?? []) if (!last || s.time > last.time || (s.time === last.time && (s.block > last.block || (s.block === last.block && (s.index ?? 0) > (last.index ?? 0))))) last = s;
        return {
          coin,
          stats: st,
          image: images[token],
          token,
          name: coin.name,
          symbol: coin.symbol,
          order,
          capEth: st.capEth,
          change: st.change,
          volEth: st.volEth,
          trades: st.trades,
          born: launched?.get(token),
          burned: burned?.[token],
          last: last ? { buy: last.buy, eth: Number(last.ethAmount) / 1e18, time: last.time } : undefined,
          hour: swaps ? hourTrades(swaps, now) : 0,
        };
      }),
    [coins, stats, images, byPool, launched, burned, now],
  );
  const listed = useMemo(() => sortBoard(rows.filter((r) => inFilter(r, filter, { now, live, locked }) && matchesQuery(r, query)), sort, official), [rows, filter, query, sort, now, live, locked, official]);
  const size = PAGE_SIZE[view];
  const pages = pageCount(listed.length, size);
  // Fewer coins than the page needs (a coin left the filter): the last page there is.
  const at = Math.min(page, pages);
  const shown = useMemo(() => listed.slice((at - 1) * size, at * size), [listed, at, size]);
  // A row whose coin just traded lights up green or red; rows that change places glide there.
  const hits = useHits(
    useMemo(() => rows.map((r) => ({ id: r.token, stamp: r.last ? `${r.last.time}:${r.last.eth}:${r.last.buy}` : undefined, tone: r.last?.buy ? "buy" : "sell" })), [rows]),
    !waiting && tradesReady,
  );
  const listBox = useRef<HTMLUListElement>(null);
  const gridBox = useRef<HTMLUListElement>(null);
  const order = shown.map((r) => r.token).join(",");
  useFlip(listBox, view === "list" ? order : "");
  useFlip(gridBox, view === "grid" ? order : "");
  const creators = useMemo(() => [...new Set(shown.map((r) => r.coin.creator.toLowerCase()))], [shown]);
  const profiles = useProfiles(creators, known);
  const byOf = (row: Row) => {
    const creator = row.coin.creator.toLowerCase();
    return profiles[creator]?.name?.replace(/\.up\.id$/, "") ?? shortWallet(creator);
  };
  const usd = (eth: number | undefined) => (eth === undefined ? "—" : ethUsd ? compactUsd(eth * ethUsd) : `${ethText(eth)} ETH`);

  // A new filter, search, order or layout starts again on the first page.
  const fresh = () => setPage(1);
  // Another page: from its top. When the board's top has gone up off the screen (the buttons are under the list), it
  // comes back into view.
  const turn = (next: number) => {
    setPage(Math.max(1, Math.min(pages, next)));
    const el = top.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
  };
  const pickFilter = (next: BoardFilter) => {
    setFilter(next);
    fresh();
  };
  const pickSort = (key: BoardSortKey) => {
    setSort({ key, dir: "desc" });
    fresh();
  };
  // A heading's first press sorts by it, biggest first; the next flips it.
  const pressColumn = (key: BoardSortKey) => {
    setSort((was) => (was.key === key ? { key, dir: was.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
    fresh();
  };
  const pickView = (next: BoardView) => {
    setView(next);
    fresh();
  };
  const showAll = () => {
    setFilter("all");
    setQuery("");
    fresh();
  };

  // On a phone: filter, order and layout on one line, then search and the quick-buy amount. Wider, the two groups open
  // into one line (styles.css .board-tools).
  const tools = (
    <div ref={top} className="board-tools">
      <div className="board-filter-tabs min-w-0">
        <Seg label="Show" value={filter} onChange={pickFilter} options={FILTERS} />
      </div>
      <div className="board-tools-a">
        <label className="chip board-select board-filter-pick">
          <span className="text-faint">Filter:</span>
          <select value={filter} onChange={(e) => pickFilter(e.target.value as BoardFilter)} aria-label="Filter the board">
            {FILTERS.map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className="chip board-select board-sort" title={sort.dir === "asc" ? "Smallest first" : "Biggest first"}>
          <IconSliders size={14} className="board-sort-icon shrink-0 text-faint" />
          <select value={sort.key} onChange={(e) => pickSort(e.target.value as BoardSortKey)} aria-label="Sort the board">
            {SORTS.map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <ViewToggle view={view} onChange={pickView} />
      </div>
      <div className="board-tools-b">
        <label className="board-search">
          <IconSearch size={15} className="shrink-0 text-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              fresh();
            }}
            placeholder="Search coins…"
            aria-label="Search coins on the board"
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                fresh();
              }}
              aria-label="Clear search" className="grid size-6 shrink-0 place-items-center rounded-full text-muted hover:bg-raise2 hover:text-fg">
              <IconClose size={13} />
            </button>
          ) : null}
        </label>
        <QuickAmount className="board-quick" />
      </div>
    </div>
  );

  const heading = (key: BoardSortKey, label: ReactNode, className: string) => {
    const on = sort.key === key ? sort.dir : null;
    return (
      <span className={className} aria-sort={on === "desc" ? "descending" : on === "asc" ? "ascending" : "none"}>
        <button type="button" onClick={() => pressColumn(key)} className={`pg-sort justify-end ${on ? "text-fg" : ""}`} title={on ? (on === "desc" ? "Biggest first. Press to flip." : "Smallest first. Press to flip.") : "Sort by this"}>
          <SortMark dir={on} />
          {label}
        </button>
      </span>
    );
  };

  const nothingYet = !waiting && rows.length === 0;
  const noMatch = !waiting && rows.length > 0 && listed.length === 0;
  const invite = !waiting && rows.length > 0 && rows.length < 6 && filter === "all" && !query && pages === 1;
  const pager = <Pager at={at} pages={pages} count={listed.length} size={size} onPick={turn} />;

  const list = (
    <div className="card pairs-card overflow-hidden">
      <div className="pairs-grid th border-b border-line/70 py-3">
        <span>Coin</span>
        {heading("cap", "Market cap", "text-right")}
        {heading("chg", "24h", "pg-chg text-right")}
        {heading(
          "burned",
          <>
            Burned <span aria-hidden>🔥</span>
          </>,
          "pg-burn text-right",
        )}
        {heading("vol", "Volume 24h", "pg-vol text-right")}
        {heading("activity", "Last trade", "pg-last text-right")}
        <span className="pg-spark text-right">Last 24h</span>
        <span className="text-right">Buy</span>
      </div>
      {waiting ? (
        <ul aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="flex min-h-[4.25rem] items-center gap-3 border-b border-line/60 px-4 last:border-0 sm:px-5">
              <span className="skeleton size-10 shrink-0 rounded-full" />
              <span className="flex-1 space-y-1.5">
                <span className="skeleton block h-3.5 w-2/5" />
                <span className="skeleton block h-3 w-1/4" />
              </span>
              <span className="skeleton h-4 w-16" />
              <span className="skeleton h-7 w-16 rounded-full" />
            </li>
          ))}
        </ul>
      ) : (
        <ul ref={listBox}>
          {shown.map((row) => {
            const pending = !row.coin.preview && !tradesReady && row.stats.volEth === undefined;
            const token = row.token;
            const isNew = row.born !== undefined && now - row.born < DAY;
            return (
              <li key={row.coin.token} data-flip={token} data-hit={hits[token]} data-morph="" className="pair-item border-b border-line/60 last:border-0">
                <div className="pairs-grid">
                  <span className="pg-pair">
                    <Link
                      to="/coin/$address"
                      params={{ address: row.coin.token }}
                      className="pair-name"
                      aria-label={`${row.coin.name} ($${row.coin.symbol})`}
                      onClick={(e) => morphFrom(e, `list:${token}`, row.coin.token)}
                    >
                      <span className="pg-logo-wrap">
                        <span className="block rounded-full" data-morph-art="" {...wayBackProps(backKey === `list:${token}`)}>
                          <TokenLogo symbol={row.coin.symbol} image={row.image} size={40} className="pg-logo" style={LOGO_BOX} />
                        </span>
                        {official === token ? (
                          <span aria-hidden title="Official" className="pg-official-badge">
                            <IconCheck size={9} />
                          </span>
                        ) : null}
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          <span className="pg-title truncate">
                            <span className="pg-t-phone">{row.coin.name}</span>
                            <span className="pg-t-wide">{row.coin.symbol}</span>
                          </span>
                          {official === token ? <span className="official-tag official-top shrink-0">Official</span> : null}
                          {locked?.has(token) ? <DevLockedTag className="shrink-0" /> : null}
                          {row.coin.preview ? <span className="chip h-[18px] shrink-0 px-1.5 text-[10.5px]">preview</span> : null}
                          {live.has(token) ? <LivePill small /> : null}
                        </span>
                        <span className="pg-sub num">
                          <span className="pg-t-phone shrink-0">${row.coin.symbol}</span>
                          <span className="pg-t-wide min-w-0 truncate">{row.coin.name}</span>
                          {row.born !== undefined ? <span className={`pg-age shrink-0 ${isNew ? "text-ok" : ""}`}>{ago(Math.max(0, now - row.born))}</span> : null}
                          <span className="pg-by truncate text-faint">by {byOf(row)}</span>
                        </span>
                      </span>
                    </Link>
                    <Socials links={links?.[token]} name={row.coin.name} />
                  </span>
                  <span className="text-right">
                    <LiveNumber value={row.stats.capEth} format={usd} className="num block text-[15px] font-semibold" />
                    <span className="pg-chg-inline text-[12.5px]">{pending ? null : <Change value={row.stats.change} />}</span>
                  </span>
                  <span className="pg-chg text-right text-[14px]">{pending ? <Dots /> : <Change value={row.stats.change} />}</span>
                  <span className={`pg-burn num text-right text-[14px] ${row.burned ? "text-fg" : "text-muted"}`}>{row.coin.preview ? "—" : burnedText(row.burned)}</span>
                  <span className="pg-vol num text-right text-[14px] text-muted">{row.coin.preview ? "—" : pending ? <Dots /> : <LiveNumber value={row.stats.volEth} format={usd} />}</span>
                  <span className="pg-last num text-right text-[13px] text-muted">
                    {row.last ? (
                      <>
                        <span className={row.last.buy ? "text-ok" : "text-down"}>
                          {row.last.buy ? "Buy" : "Sell"} {usd(row.last.eth)}
                        </span>
                        <span className="text-faint"> · {ago(Math.max(0, now - row.last.time))}</span>
                      </>
                    ) : pending ? (
                      <Dots />
                    ) : (
                      <span className="text-faint" title="No trade in the last day">
                        —
                      </span>
                    )}
                  </span>
                  <span className="pg-spark flex justify-end">
                    {row.stats.spark.length > 1 ? <Sparkline values={row.stats.spark} width={112} height={30} fluid /> : <span className="block h-[30px] w-[112px]" />}
                  </span>
                  <span className="flex justify-end">
                    <QuickBuy coin={row.coin} compact />
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!waiting && pages > 1 ? (
        <div className="border-t border-line/70">{pager}</div>
      ) : invite ? (
        <Link to="/launch" className="pair-invite border-t border-line/60">
          <span className="grid size-10 shrink-0 place-items-center rounded-full border border-dashed border-edge text-muted">
            <IconPlus size={16} />
          </span>
          <span className="min-w-0">
            <span className="block text-[14.5px] font-semibold text-fg">Your pair here</span>
            <span className="block truncate text-[12.5px]">Launch a coin in one transaction</span>
          </span>
        </Link>
      ) : null}
    </div>
  );

  const grid = (
    <>
      <ul ref={gridBox} className="coin-grid">
        {waiting
          ? Array.from({ length: 10 }, (_, i) => (
              <li key={i} className="coin-card" aria-hidden>
                <span className="skeleton block aspect-square rounded-none" />
                <span className="block space-y-2 p-3">
                  <span className="skeleton block h-4 w-1/2" />
                  <span className="skeleton block h-3 w-3/4" />
                  <span className="skeleton block h-3 w-2/3" />
                </span>
              </li>
            ))
          : shown.map((row) => {
              const token = row.token;
              const pending = !row.coin.preview && !tradesReady && row.stats.volEth === undefined;
              const isNew = row.born !== undefined && now - row.born < DAY;
              return (
                <li key={row.coin.token} data-flip={token} data-hit={hits[token]} data-morph="" className="coin-card">
                  <div className="coin-card-art">
                    <span className="absolute inset-0 block" data-morph-art="" {...wayBackProps(backKey === `grid:${token}`)}>
                      <TokenArt symbol={row.coin.symbol} image={row.image} />
                    </span>
                    <span className="coin-card-tags">
                      {official === token ? <span className="official-tag">Official</span> : null}
                      {locked?.has(token) ? <DevLockedTag /> : null}
                      {live.has(token) ? <LivePill small /> : null}
                    </span>
                    <span className="coin-card-buy">
                      <QuickBuy coin={row.coin} compact />
                    </span>
                  </div>
                  <div className="coin-card-body">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        to="/coin/$address"
                        params={{ address: row.coin.token }}
                        className="coin-card-link"
                        aria-label={`${row.coin.name} ($${row.coin.symbol})`}
                        onClick={(e) => morphFrom(e, `grid:${token}`, row.coin.token)}
                      >
                        {row.coin.symbol}
                      </Link>
                      {row.stats.spark.length > 1 ? <Sparkline values={row.stats.spark} width={64} height={20} className="shrink-0" /> : null}
                    </div>
                    <div className="coin-card-line">
                      <span className="min-w-0 truncate text-muted">{row.coin.name}</span>
                      {pending ? <Dots /> : <Change value={row.stats.change} className="shrink-0" />}
                    </div>
                    <div className="coin-card-line num">
                      <span className="min-w-0 truncate">
                        <span className="text-faint">MC </span>
                        <LiveNumber value={row.stats.capEth} format={usd} className="font-semibold text-fg" />
                      </span>
                      <span className={`shrink-0 ${row.burned ? "text-fg" : "text-muted"}`} title="Share of the supply burned">
                        🔥 {row.coin.preview ? "—" : burnedText(row.burned)}
                      </span>
                    </div>
                    <div className="coin-card-line text-[12px] text-faint">
                      <span className="num min-w-0 truncate">by {byOf(row)}</span>
                      {row.born !== undefined ? <span className={`num shrink-0 ${isNew ? "text-ok" : ""}`}>{ago(Math.max(0, now - row.born))}</span> : null}
                    </div>
                  </div>
                </li>
              );
            })}
        {invite ? (
          <li className="coin-card coin-card-invite">
            <Link to="/launch" className="coin-card-link-invite">
              <span className="grid size-11 place-items-center rounded-full border border-dashed border-edge text-muted">
                <IconPlus size={18} />
              </span>
              <span className="mt-3 block text-[14.5px] font-semibold text-fg">Your coin here</span>
              <span className="mt-0.5 block text-[12.5px] text-muted">Launch in one transaction</span>
            </Link>
          </li>
        ) : null}
      </ul>
      {!waiting && pages > 1 ? <div className="mt-4">{pager}</div> : null}
    </>
  );

  return (
    <section id="board" aria-labelledby="board-title" className="scroll-mt-24">
      <h2 id="board-title" className="sr-only">
        Board
      </h2>
      <Trending rows={rows} byPool={byPool} usd={usd} now={now} waiting={waiting} ready={tradesReady} hits={hits} backKey={backKey} />
      {tools}
      {nothingYet ? (
        <div className="card px-4 py-12 text-center">
          <p className="font-serif text-xl text-gold">첫 코인</p>
          <p className="mt-3 text-[15px] font-semibold">Nothing has launched yet</p>
          <p className="mt-1 text-sm text-muted">Coins show up here as soon as one launches.</p>
          <Link to="/launch" className="btn btn-primary mt-4">
            <IconPlus size={16} />
            Launch the first coin
          </Link>
        </div>
      ) : noMatch ? (
        <div className="card px-4 py-12 text-center">
          <p className="text-[15px] font-semibold">{emptyTitle(filter, query)}</p>
          <p className="mt-1 text-sm text-muted">{query ? "Try a name, a ticker or the start of an address." : emptyBody(filter)}</p>
          <button type="button" onClick={showAll} className="btn btn-sm btn-secondary mt-4">
            Show every coin
          </button>
        </div>
      ) : view === "grid" ? (
        grid
      ) : (
        list
      )}
    </section>
  );
}

const LOGO_BOX: CSSProperties = { width: "var(--pg-logo)", height: "var(--pg-logo)" };

function emptyTitle(filter: BoardFilter, query: string) {
  if (query.trim()) return `No coin matches “${query.trim()}”`;
  switch (filter) {
    case "new":
      return "Nothing launched this week";
    case "trending":
      return "No coin has traded in the last day";
    case "live":
      return "Nobody is streaming right now";
    case "locked":
      return "No creator lock is running";
    default:
      return "No coins";
  }
}

function emptyBody(filter: BoardFilter) {
  switch (filter) {
    case "new":
      return "New shows coins launched in the last 7 days.";
    case "trending":
      return "Trending shows coins with a trade in the last 24 hours.";
    case "live":
      return "Live shows coins whose creator is streaming on the coin’s page.";
    case "locked":
      return "Dev locked shows coins whose creator’s first buy is still in the creator lock.";
    default:
      return "";
  }
}

function ViewToggle({ view, onChange }: { view: BoardView; onChange: (view: BoardView) => void }) {
  return (
    <div className="view-toggle" role="group" aria-label="Show the board as">
      <button type="button" aria-pressed={view === "grid"} onClick={() => onChange("grid")} title="Grid">
        <IconGrid size={16} />
        <span className="sr-only">Grid</span>
      </button>
      <button type="button" aria-pressed={view === "list"} onClick={() => onChange("list")} title="List">
        <IconList size={16} />
        <span className="sr-only">List</span>
      </button>
    </div>
  );
}

/** Page buttons under the board: back, the pages (pageSlots in board-rules.ts), on; and which coins these are. */
function Pager({ at, pages, count, size, onPick }: { at: number; pages: number; count: number; size: number; onPick: (page: number) => void }) {
  return (
    <nav className="board-pager" aria-label="Board pages">
      <span className="board-pager-range num">
        {(at - 1) * size + 1}–{Math.min(count, at * size)} of {count}
      </span>
      <span className="board-pager-pages">
        <button type="button" onClick={() => onPick(at - 1)} disabled={at <= 1} aria-label="Previous page" title="Previous page">
          <IconChevronLeft size={15} />
        </button>
        {pageSlots(at, pages).map((slot, i) =>
          slot === "gap" ? (
            <span key={`gap${i}`} aria-hidden className="board-pager-gap">
              …
            </span>
          ) : (
            <button key={slot} type="button" onClick={() => onPick(slot)} aria-current={slot === at ? "page" : undefined} aria-label={`Page ${slot}`} className="num">
              {slot}
            </button>
          ),
        )}
        <button type="button" onClick={() => onPick(at + 1)} disabled={at >= pages} aria-label="Next page" title="Next page">
          <IconChevronRight size={15} />
        </button>
      </span>
    </nav>
  );
}

function SortMark({ dir }: { dir: "desc" | "asc" | null }) {
  return (
    <span aria-hidden className={`pg-sort-mark ${dir ? "is-on" : ""}`}>
      {dir === "asc" ? "▲" : "▼"}
    </span>
  );
}

/** Where a coin's links go, made safe: an X handle or link, a Telegram name or link, a website. */
function socialHrefs(links: CoinLinks | undefined) {
  if (!links) return [];
  const out: { key: string; href: string; label: string; icon: ReactNode }[] = [];
  const x = xHandleOf(links.twitter);
  if (x) out.push({ key: "x", href: `https://x.com/${x}`, label: `@${x} on X`, icon: <IconX size={12} /> });
  const tg = links.telegram?.trim();
  if (tg) {
    const name = tg.replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "").replace(/^@/, "");
    if (/^[A-Za-z0-9_+/-]{3,64}$/.test(name)) out.push({ key: "tg", href: `https://t.me/${name}`, label: "Telegram", icon: <IconTelegram size={13} /> });
  }
  const web = links.website?.trim();
  if (web) {
    const href = /^https?:\/\//i.test(web) ? web : `https://${web}`;
    try {
      const url = new URL(href);
      if (url.protocol === "https:" || url.protocol === "http:") out.push({ key: "web", href: url.href, label: url.hostname, icon: <IconGlobe size={13} /> });
    } catch {
      /* not a link */
    }
  }
  return out;
}

/** The coin's X, Telegram and website, as small icons after its name. Above the row's link, so they open on their own. */
function Socials({ links, name }: { links?: CoinLinks; name: string }) {
  const list = socialHrefs(links);
  if (list.length === 0) return null;
  return (
    <span className="pair-socials">
      {list.map((s) => (
        <a key={s.key} href={s.href} target="_blank" rel="noopener noreferrer" title={s.label} aria-label={`${name}: ${s.label}`} className="pair-social">
          {s.icon}
        </a>
      ))}
    </span>
  );
}

function Dots() {
  return <span className="skeleton ml-auto inline-block h-3.5 w-10" />;
}
