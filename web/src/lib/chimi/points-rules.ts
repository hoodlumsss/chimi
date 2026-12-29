/**
 * Chimi points. The server keeps the book (routes/api/points.ts) and the pages read it; nothing here imports anything,
 * so both share one copy and node can test it directly.
 *
 * Every KST day DAILY_POOL points are shared by the wallets that traded that day, by weight: the ETH they bought and
 * sold on Chimi coins, plus CREATOR_SHARE of what other wallets traded on coins they launched. A creator's own trades
 * on their coin don't count. Only wallets with a GIWA Dojang share the pool: when a day closes, wallets without one
 * are left out and the rest split the whole pool. A day closes once the book has read a block from a later KST day and
 * the chain has answered about every wallet in it (CLOSE_WAIT_MS says for how long that is waited for).
 *
 * Leading a buy earns too. When a wallet buys a coin within LEAD_WINDOW_S after a wallet it follows bought the same
 * coin, the followed wallet gets LEAD_SHARE of that buy as weight, up to the size of its own buy, so nobody is paid
 * for leading with dust. If the buyer follows several such wallets, the one that bought most recently leads. A coin's
 * creator never leads on their own coin: they already earn from every trade on it. Nothing is taken from the buyer.
 *
 * Two kinds of trade earn nobody anything: one below MIN_TRADE_ETH, and a buy someone else sent, where the wallet only
 * received the coins (sale-rules.ts). Neither puts an address in the book.
 *
 * The book is one document, so it only keeps the addresses a board shows: who traded in the days still open, and who
 * earned in the days that closed. Those are what it grows by, along with the coins it knows and who has led.
 */
export const POINTS_VERSION = 1;
export const DAILY_POOL = 100_000;
export const CREATOR_SHARE = 0.1;
export const LEAD_SHARE = 0.1;
export const LEAD_WINDOW_S = 24 * 60 * 60;
/** A trade smaller than this doesn't count. Otherwise dust to made-up addresses could fill the book for next to nothing. */
export const MIN_TRADE_ETH = 0.0005;
/**
 * How long a day that has ended waits for Dojangs the chain didn't answer about, from the first time it was tried. After
 * that the last known answer decides (none at all counts as no Dojang), so no one address can hold a day open for good.
 */
export const CLOSE_WAIT_MS = 6 * 60 * 60_000;
/** How many recent buys are remembered per coin when looking for who led. */
const LEAD_MEMORY = 200;

const KST_OFFSET_S = 9 * 3600;
const DAY_MS = 86_400_000;

/** The KST date of a unix time in seconds, as YYYY-MM-DD. */
export const kstDay = (ts: number) => new Date((ts + KST_OFFSET_S) * 1000).toISOString().slice(0, 10);

/** When a KST day ends, in ms. */
export const dayEndMs = (day: string) => Date.parse(`${day}T00:00:00+09:00`) + DAY_MS;

/** Today in KST. */
export const today = (ms = Date.now()) => kstDay(Math.floor(ms / 1000));

/** Milliseconds until today ends in KST. */
export const msToDayEnd = (ms = Date.now()) => dayEndMs(today(ms)) - ms;

export function dayLabel(day: string) {
  return new Date(`${day}T12:00:00+09:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "Asia/Seoul" });
}

/** A wallet's GIWA identity: its up.id name, and whether it holds a Dojang. `at` is when it was read (ms). */
export type Profile = {
  name: string | null;
  verified: boolean;
  at: number;
  /** The chain didn't answer about the Dojang: `verified: false` means "couldn't be read" here, not "no". Never kept. */
  unknown?: true;
  /** The same for the up.id name. */
  nameUnknown?: true;
};

export type PointsFile = {
  version: number;
  chainId: number;
  factory: string;
  dailyPool: number;
  creatorShare: number;
  seasonStart: string; // KST date
  updatedAt: number; // ms
  through: number; // every swap up to this block is in the book
  throughTs: number; // that block's time, unix seconds
  tokens: number; // factory coins the book knows
  /** Hook-launched coins the book knows (the hook launcher's own list). They sit in `pools` under their own address. */
  hooked?: number;
  pools: Record<string, { token: string; creator: string; wethIs0: boolean }>; // by pool, lowercase
  /** Closed days: the points each Dojang wallet earned. Days closed a while ago also list who traded without one. */
  days: { day: string; points: Record<string, number>; volume: number; unverified?: string[] }[];
  /** Days still counting. `held` (ms) is when a day that has ended was first left open for want of an answer about a Dojang. */
  open: { day: string; weights: Record<string, number>; volume: number; held?: number }[];
  profiles: Record<string, Profile>;
  /** Buys from about the last day, by coin and oldest first: who, when, and how much ETH. Books from before leads lack it. */
  buys?: Record<string, { w: string; t: number; e: number }[]>;
  /** For each wallet: how many buys it has led this season, and the ETH they came to. */
  led?: Record<string, { n: number; eth: number }>;
};

/** A buy that followed another: `follower` bought `token` after `leader`, whom it follows. `eth` is what counts. */
export type Lead = { leader: string; follower: string; token: string; eth: number; ts: number };

/**
 * One swap as the points see it. `token` and `buy` are what let a buy be led; without them only the trade counts.
 * `received`: someone else sent this buy and had the coins paid to `wallet`.
 */
export type ScoredSwap = { wallet: string; creator: string; eth: number; ts: number; token?: string; buy?: boolean; received?: true };

export type PointsSettings = Pick<PointsFile, "chainId" | "factory" | "dailyPool" | "creatorShare" | "seasonStart">;

export function emptyBook(s: PointsSettings, through: number, throughTs: number): PointsFile {
  return { version: POINTS_VERSION, ...s, updatedAt: 0, through, throughTs, tokens: 0, pools: {}, days: [], open: [], profiles: {} };
}

/** Whether a saved book was kept under these settings; a book under other settings starts over. */
export function sameSettings(f: PointsFile, s: PointsSettings) {
  return (
    f.version === POINTS_VERSION &&
    f.chainId === s.chainId &&
    f.factory.toLowerCase() === s.factory.toLowerCase() &&
    f.dailyPool === s.dailyPool &&
    f.creatorShare === s.creatorShare &&
    f.seasonStart === s.seasonStart
  );
}

/**
 * Adds one swap to its day's weights. Closed days never change. Mutates `book`. Swaps must come in chain order.
 * `following` answers who a wallet follows (lowercase); with it, a buy made after a followed wallet's buy of the same
 * coin also earns that wallet its lead, and the lead is returned so the leader can be told.
 */
export function score(book: PointsFile, swap: ScoredSwap, following?: (wallet: string) => readonly string[]): Lead | undefined {
  const day = kstDay(swap.ts);
  const wallet = swap.wallet.toLowerCase();
  const creator = swap.creator.toLowerCase();
  if (day < book.seasonStart || book.days.some((d) => d.day === day)) return;
  if (swap.received || swap.eth < MIN_TRADE_ETH) return;
  // Creators earn from other wallets' trades on their coin, not from trading it themselves.
  if (wallet === creator) return;
  let open = book.open.find((d) => d.day === day);
  if (!open) book.open.push((open = { day, weights: {}, volume: 0 }));
  open.weights[wallet] = (open.weights[wallet] ?? 0) + swap.eth;
  open.weights[creator] = (open.weights[creator] ?? 0) + swap.eth * book.creatorShare;
  open.volume += swap.eth;

  if (!swap.token || !swap.buy) return;
  const token = swap.token.toLowerCase();
  const buys = (book.buys ??= {});
  const recent = (buys[token] ?? []).filter((b) => swap.ts - b.t <= LEAD_WINDOW_S);
  // The latest earlier buyer this wallet follows led it here.
  const follows = new Set(following?.(wallet) ?? []);
  let leader: (typeof recent)[number] | undefined;
  for (let i = recent.length - 1; i >= 0 && !leader; i--) if (recent[i]!.w !== wallet && follows.has(recent[i]!.w)) leader = recent[i];
  let lead: Lead | undefined;
  if (leader) {
    const eth = Math.min(swap.eth, leader.e);
    open.weights[leader.w] = (open.weights[leader.w] ?? 0) + eth * LEAD_SHARE;
    const led = ((book.led ??= {})[leader.w] ??= { n: 0, eth: 0 });
    led.n++;
    led.eth += eth;
    lead = { leader: leader.w, follower: wallet, token, eth, ts: swap.ts };
  }
  recent.push({ w: wallet, t: swap.ts, e: swap.eth });
  buys[token] = recent.slice(-LEAD_MEMORY);
  return lead;
}

/** Open days the book has read past (their every swap is in), oldest first. */
export const closable = (book: PointsFile) =>
  book.open.filter((d) => d.day < kstDay(book.throughTs)).sort((a, b) => a.day.localeCompare(b.day));

/**
 * The wallets whose Dojang has to be read before this day can close: everyone in it at first, then, while it is held,
 * only those the chain hasn't answered about since.
 */
export const unanswered = (book: PointsFile, d: PointsFile["open"][number]) =>
  Object.keys(d.weights).filter((w) => d.held === undefined || (book.profiles[w]?.at ?? 0) < d.held);

/**
 * Shares out each closable day among its Dojang wallets. `verified` answers undefined for a wallet the chain didn't
 * answer about: its day is held open, for CLOSE_WAIT_MS at most, and the others close. `now` is when the Dojangs were
 * asked for. Mutates `book`.
 */
export function closeDays(book: PointsFile, verified: (wallet: string) => boolean | undefined, now = Date.now()) {
  for (const d of closable(book)) {
    if (Object.keys(d.weights).some((w) => verified(w) === undefined)) {
      d.held ??= now;
      if (now - d.held < CLOSE_WAIT_MS) continue;
    }
    const earning = Object.entries(d.weights).filter(([w, x]) => x > 0 && (verified(w) ?? book.profiles[w]?.verified));
    const total = earning.reduce((s, [, x]) => s + x, 0);
    const points = Object.fromEntries(earning.map(([w, x]) => [w, (book.dailyPool * x) / total]));
    // The empty list is for pages and servers from before days stopped naming wallets without a Dojang: they read it
    // unguarded, so a tab left open (or a rollback) would fail without it. It can go in a later release.
    book.days.push({ day: d.day, points, volume: d.volume, unverified: [] });
    book.open = book.open.filter((o) => o !== d);
  }
  book.days.sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Puts freshly read profiles in the book. What the chain didn't answer stays as it was: a wallet without an answer about
 * its Dojang keeps the old one and its old date, so it is asked about again soon, and one without a name keeps its old
 * name. A wallet never seen before gets no profile until its Dojang is known. Mutates `book`.
 */
export function keepProfiles(book: PointsFile, fresh: Record<string, Profile>) {
  for (const [w, p] of Object.entries(fresh)) {
    const old = book.profiles[w];
    if (p.unknown && !old) continue;
    book.profiles[w] = {
      name: p.nameUnknown ? (old?.name ?? null) : p.name,
      verified: p.unknown ? old!.verified : p.verified,
      at: p.unknown ? old!.at : p.at,
    };
  }
}

/** The wallets a board shows: today's traders and everyone with points. */
export const shownWallets = (book: PointsFile) =>
  new Set([...book.open.flatMap((d) => Object.keys(d.weights)), ...book.days.flatMap((d) => Object.keys(d.points))]);

/** Drops what nothing needs any more: profiles no board shows, and buys too old to lead anyone. Mutates `book`. */
export function trimBook(book: PointsFile) {
  const shown = shownWallets(book);
  for (const w of Object.keys(book.profiles)) if (!shown.has(w)) delete book.profiles[w];
  for (const [token, list] of Object.entries(book.buys ?? {})) {
    const recent = list.filter((b) => book.throughTs - b.t <= LEAD_WINDOW_S);
    if (recent.length > 0) book.buys![token] = recent;
    else delete book.buys![token];
  }
}

export type Standing = { wallet: string; points: number; rank: number; prevRank: number | null };

export type Points = {
  file: PointsFile;
  season: Standing[];
  lastDay: { day: string; standings: Standing[] } | null;
  /** Today, scored as if it ended now: Dojang wallets only. */
  live: { day: string; standings: Standing[]; volume: number } | null;
  /** Points per closed day for one wallet, oldest first. */
  history: (wallet: string) => { day: string; points: number }[];
};

function rank(totals: Map<string, number>, previous?: Map<string, number>): Standing[] {
  const order = (m: Map<string, number>) =>
    [...m.entries()].filter(([, p]) => p > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const prevRanks = new Map(previous ? order(previous).map(([w], i) => [w, i + 1]) : []);
  return order(totals).map(([wallet, points], i) => ({
    wallet,
    points,
    rank: i + 1,
    prevRank: previous ? (prevRanks.get(wallet) ?? null) : null,
  }));
}

export function summarize(file: PointsFile): Points {
  const season = new Map<string, number>();
  const beforeLast = new Map<string, number>();
  file.days.forEach((d, i) => {
    for (const [w, p] of Object.entries(d.points)) {
      season.set(w, (season.get(w) ?? 0) + p);
      if (i < file.days.length - 1) beforeLast.set(w, (beforeLast.get(w) ?? 0) + p);
    }
  });
  const last = file.days[file.days.length - 1];
  // A day held open for an unanswered Dojang (closeDays) is over: it isn't today, even when nobody has traded since.
  const openDay = file.open.filter((d) => d.held === undefined).sort((a, b) => b.day.localeCompare(a.day))[0];
  let live: Points["live"] = null;
  if (openDay) {
    const earning = Object.entries(openDay.weights).filter(([w]) => file.profiles[w]?.verified);
    const total = earning.reduce((s, [, x]) => s + x, 0);
    live = {
      day: openDay.day,
      volume: openDay.volume,
      standings: rank(new Map(earning.map(([w, x]) => [w, total > 0 ? (file.dailyPool * x) / total : 0]))),
    };
  }
  return {
    file,
    season: rank(season, file.days.length > 1 ? beforeLast : undefined),
    lastDay: last ? { day: last.day, standings: rank(new Map(Object.entries(last.points))) } : null,
    live,
    history: (wallet) => {
      const w = wallet.toLowerCase();
      return file.days.map((d) => ({ day: d.day, points: d.points[w] ?? 0 }));
    },
  };
}

/** Season leagues by rank, best first, named for the parts of a hanok roof from the ornament down. */
export type League = { name: string; korean: string; top: number; color: string };

export const LEAGUES: League[] = [
  { name: "Chimi", korean: "치미", top: 0.01, color: "#e0b45a" },
  { name: "Yongmaru", korean: "용마루", top: 0.05, color: "#d24a2e" },
  { name: "Giwa", korean: "기와", top: 0.15, color: "#8fbfae" },
  { name: "Seokkarae", korean: "서까래", top: 0.4, color: "#6f8fc9" },
  { name: "Juchutdol", korean: "주춧돌", top: 1, color: "#9a8f7f" },
];

export function leagueOf(rank: number, total: number): League {
  return LEAGUES.find((l) => rank <= Math.max(1, Math.ceil(total * l.top))) ?? LEAGUES[LEAGUES.length - 1]!;
}
