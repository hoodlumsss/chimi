/**
 * Houses (가문): teams of traders. The rules the API enforces (routes/api/houses.ts) and the pages explain. The server
 * and the browser share this one copy, and node can test it directly (so it imports only other plain modules).
 *
 * - Only wallets with a GIWA Dojang (a Verified Address attestation) can found or join a house, so a house is people,
 *   not a pile of fresh wallets. The API checks Dojang at the moment of each action.
 * - A wallet is in at most one house. Founding or joining one keeps it there for LOCK_DAYS: it can leave any time but
 *   can't join another house until the lock ends (going back to the one it left is fine). A wallet the head removes is
 *   free to join elsewhere at once.
 * - A house holds up to MAX_MEMBERS wallets. When the head leaves, the longest-standing member takes over; a house with
 *   nobody left closes.
 * - The head chooses how new members come in: anyone can join, or the head approves each one. In a house that approves,
 *   joining is a request the head accepts or turns down. A wallet has one request out at a time (asking another house
 *   replaces it); a request lapses after REQUEST_DAYS, and is dropped when the wallet joins or founds a house.
 * - A seal is a character stamped in an ink, or a picture the head uploads (it must be in Chimi's own image store).
 * - A day's points go to the house a wallet is in when that KST day ends (scoreHouses adds them up).
 * - Every change is a message the wallet signs (no transaction), good for SIGNATURE_TTL_MS and only once.
 * - Asking for what is already so (joining your own house, leaving when you're in none, the same motto) changes nothing
 *   and isn't an error.
 */
import { DOJANG_UNREAD, type DojangCheck } from "./known-profile-rules.ts";
import { recentActions, type LastAction, type Refusal } from "./last-action-rules.ts";
import { signedOnLines, type SignedOn } from "./signed-on-rules.ts";
import { dayEndMs, today, type Points } from "./points-rules.ts";

export const MAX_MEMBERS = 100;
/** A join request waits this long for the head before it lapses. */
export const REQUEST_DAYS = 14;
/** How many requests one house can have waiting. */
export const MAX_REQUESTS = 200;
export const LOCK_DAYS = 7;
export const SIGNATURE_TTL_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/** The character stamped on a house's seal, with its Korean reading and meaning. */
export const SEALS = {
  龍: "용 · dragon",
  虎: "호 · tiger",
  鳳: "봉 · phoenix",
  月: "월 · moon",
  日: "일 · sun",
  山: "산 · mountain",
  火: "화 · fire",
  水: "수 · water",
  金: "금 · gold",
  雲: "운 · cloud",
  風: "풍 · wind",
  福: "복 · fortune",
} as const;
export type Seal = keyof typeof SEALS;

/** Seal inks: stamp colors that read on rice paper, starting with Chimi's own vermilion. */
export const INKS = {
  seal: "#c4402b",
  ink: "#2a221d",
  indigo: "#2e4b7c",
  jade: "#2c6e66",
  pine: "#41683c",
  plum: "#7b3a63",
  gold: "#a5761c",
  rust: "#9a4a1c",
} as const;
export type Ink = keyof typeof INKS;

/** Whether these name a seal and an ink. */
export const isLook = (seal: string, ink: string) => Object.hasOwn(SEALS, seal) && Object.hasOwn(INKS, ink);

export type House = {
  tag: string;
  name: string;
  seal: Seal;
  ink: Ink;
  motto: string;
  head: string; // lowercase
  createdAt: number;
  closedAt: number | null;
  /** The head approves each new member. Absent in houses from before the choice: anyone can join. */
  approve?: boolean;
  /** A picture shown in place of the stamped character (a Chimi image-store URL). */
  image?: string;
};

/** A wallet asking to join a house that approves its members. */
export type JoinRequest = { wallet: string; tag: string; at: number };

/** One wallet's time in one house. `to` is null while it's still there. */
export type Stint = { wallet: string; tag: string; from: number; to: number | null };

/** Every house, membership, lock and waiting request, as anyone can read them. */
export type HousesState = {
  version: 1;
  houses: Record<string, House>; // by tag
  stints: Stint[];
  locks: Record<string, number>; // wallet → can't join another house before this time
  requests?: JoinRequest[]; // absent in state from before requests
};

/** The stored document: with each wallet's last signed action (last-action-rules.ts), which only the server needs. */
export type HousesDoc = HousesState & { lastAction: LastAction };

export type HouseAction =
  | { type: "found"; tag: string; name: string; seal: Seal; ink: Ink; motto: string; approve?: boolean; image?: string | null }
  /** Straight in, or a request when the house approves its members. */
  | { type: "join"; tag: string }
  /** Take back my request. */
  | { type: "withdraw" }
  /** The head lets a requester in, or turns them down. */
  | { type: "accept"; wallet: string }
  | { type: "reject"; wallet: string }
  | { type: "leave" }
  | { type: "remove"; wallet: string }
  | { type: "motto"; motto: string }
  /** `image` null or absent: the stamped character, no picture. */
  | { type: "seal"; seal: Seal; ink: Ink; image?: string | null }
  | { type: "approve"; approve: boolean };

/**
 * What the API knows that the rules can't: whether the acting wallet holds a Dojang right now, and whether the picture
 * it sent is outside this site's own store (server/own-picture.ts).
 */
export type HouseContext = DojangCheck & { foreignPicture?: boolean };

export const emptyHouses = (): HousesDoc => ({ version: 1, houses: {}, stints: [], locks: {}, lastAction: {}, requests: [] });

/** The document without what only the server needs. */
export function publicHouses(doc: HousesDoc): HousesState {
  const { lastAction: _, ...state } = doc;
  return state;
}

/** The house with this tag. A tag can come from anyone, so one like "constructor" must not find what every object has. */
export const houseByTag = (state: HousesState, tag: string): House | undefined => (Object.hasOwn(state.houses, tag) ? state.houses[tag] : undefined);

const LINK = /(https?:|www\.|\.(com|io|xyz|fun|net|org|gg|app|me|co|so|to|ly|kr|link)\b|@)/i;

export function checkName(name: string): string | null {
  const n = name.trim();
  if (n.length < 2 || n.length > 20) return "Use 2 to 20 characters.";
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '._-]*$/u.test(n)) return "Letters, numbers, spaces and ' . _ - only.";
  if (LINK.test(n)) return "No links.";
  return null;
}

export function checkTag(tag: string): string | null {
  return /^[A-Z0-9]{2,5}$/.test(tag) ? null : "2 to 5 capital letters or digits.";
}

export function checkMotto(motto: string): string | null {
  if (motto.length > 80) return "Keep it under 80 characters.";
  if (LINK.test(motto)) return "No links or handles.";
  return null;
}

/** Pictures come only from Chimi's own image store (POST /api/upload), so a seal can't point anywhere else. */
const IMAGE_RE = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/chimi\/[A-Za-z0-9._-]{1,140}$/;

const NOT_UPLOADED = "Upload the picture to Chimi first.";

export function checkImage(image: string | null | undefined): string | null {
  if (image === null || image === undefined) return null;
  return IMAGE_RE.test(image) ? null : NOT_UPLOADED;
}

/** A tag to start from: the initials of the name, or its first letters. */
export function suggestTag(name: string) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, "").split(/\s+/).filter(Boolean);
  const initials = words.map((w) => w[0]).join("");
  return (initials.length >= 2 ? initials : (words[0] ?? "")).slice(0, 5);
}

/** What the wallet signs. The API rebuilds it from the request, so the two must stay in step. */
const policy = (approve: boolean | undefined) => (approve ? "I approve each one" : "anyone can join");

export function houseMessage(action: HouseAction, wallet: string, time: number, on: SignedOn) {
  const what =
    action.type === "found"
      ? `found [${action.tag}] ${action.name}\nSeal: ${action.seal} in ${action.ink}\nPicture: ${action.image ?? "none"}\nMotto: ${action.motto}\nNew members: ${policy(action.approve)}`
      : action.type === "join"
        ? `join [${action.tag}]`
        : action.type === "withdraw"
          ? "withdraw my request to join a house"
          : action.type === "accept"
            ? `accept ${action.wallet.toLowerCase()} into my house`
            : action.type === "reject"
              ? `turn down ${action.wallet.toLowerCase()}'s request to join my house`
              : action.type === "remove"
                ? `remove ${action.wallet.toLowerCase()} from my house`
                : action.type === "motto"
                  ? `set my house's motto to: ${action.motto}`
                  : action.type === "seal"
                    ? `change my house's seal to ${action.seal} in ${action.ink}\nPicture: ${action.image ?? "none"}`
                    : action.type === "approve"
                      ? `set my house's new members to: ${policy(action.approve)}`
                      : "leave my house";
  return `Chimi houses: ${what}\n\n${signedOnLines(on)}\nWallet: ${wallet.toLowerCase()}\nTime: ${new Date(time).toISOString()}`;
}

export const currentStint = (state: HousesState, wallet: string) =>
  state.stints.find((s) => s.wallet === wallet.toLowerCase() && s.to === null);

export const membersOf = (state: HousesState, tag: string) => state.stints.filter((s) => s.tag === tag && s.to === null);

/** Requests still waiting on a house, oldest first. */
export const requestsFor = (state: HousesState, tag: string, now: number) =>
  (state.requests ?? []).filter((r) => r.tag === tag && live(state, r, now)).sort((a, b) => a.at - b.at);

/** The wallet's request still waiting, if any. */
export const requestOf = (state: HousesState, wallet: string, now: number) =>
  (state.requests ?? []).find((r) => r.wallet === wallet.toLowerCase() && live(state, r, now));

const live = (state: HousesState, r: JoinRequest, now: number) => now - r.at < REQUEST_DAYS * DAY_MS && !!state.houses[r.tag] && !state.houses[r.tag]!.closedAt;

/** When the wallet may join a house, or 0 when it can now. */
export function lockedUntil(state: HousesState, wallet: string, now: number) {
  const until = state.locks[wallet.toLowerCase()] ?? 0;
  return until > now ? until : 0;
}

type Result = { state: HousesDoc } | Refusal;

const fail = (error: string, status = 400): Refusal => ({ error, status });

/** Whether a KST day ended while the wallet was in the house: only then can its points count there (scoreHouses). */
const heldAtDayEnd = (s: Stint) => s.to === null || dayEndMs(today(s.from - 1)) < s.to;

/**
 * The stints worth keeping. A stay that was over before the day was never counts for the house, so joining and leaving
 * over and over keeps at most one stint a day. A wallet's latest stays however short it was: the lock lets it go back
 * to the house it just left.
 */
function keptStints(stints: Stint[]): Stint[] {
  const latest = new Map<string, Stint>();
  for (const s of stints) if (s.from > (latest.get(s.wallet)?.from ?? -Infinity)) latest.set(s.wallet, s);
  return stints.filter((s) => heldAtDayEnd(s) || latest.get(s.wallet) === s);
}

/** Closes the wallet's stint; hands the house on, or closes an empty one. Mutates `s`. */
function depart(s: HousesState, stint: Stint, now: number) {
  stint.to = now;
  const house = s.houses[stint.tag]!;
  if (house.head !== stint.wallet) return;
  const next = membersOf(s, stint.tag).sort((a, b) => a.from - b.from)[0];
  if (next) house.head = next.wallet;
  else house.closedAt = now;
}

const NEED_DOJANG = "Get a Dojang on GIWA first: houses are for verified wallets.";

const needDojang = (ctx: HouseContext) => (ctx.unknown ? fail(DOJANG_UNREAD, 503) : fail(NEED_DOJANG, 403));

/** Applies one signed action. Returns a new state, the same one when nothing changes, or why the action is refused. */
export function applyAction(state: HousesDoc, walletIn: string, action: HouseAction, now: number, ctx: HouseContext): Result {
  const wallet = walletIn.toLowerCase();
  const s: HousesDoc = structuredClone(state);
  // Lapsed requests, requests to houses that have closed, and stints that can't count go with every change.
  s.requests = (s.requests ?? []).filter((r) => live(s, r, now));
  s.stints = keptStints(s.stints);
  const dropRequest = (w: string) => {
    s.requests = s.requests!.filter((r) => r.wallet !== w);
  };
  const mine = currentStint(s, wallet);
  const lock = lockedUntil(s, wallet, now);
  const lockError = () => fail(`You can switch houses from ${new Date(lock).toUTCString().slice(5, 22)} UTC.`, 409);
  const head = mine ? s.houses[mine.tag]!.head === wallet : false;

  switch (action.type) {
    case "found": {
      const tag = action.tag.toUpperCase();
      const problem = checkName(action.name) ?? checkTag(tag) ?? checkMotto(action.motto.trim());
      if (problem) return fail(problem);
      if (!isLook(action.seal, action.ink)) return fail("Pick a seal and an ink.");
      const imageProblem = checkImage(action.image);
      if (imageProblem) return fail(imageProblem);
      if (action.image && ctx.foreignPicture) return fail(NOT_UPLOADED);
      if (!ctx.verified) return needDojang(ctx);
      if (houseByTag(s, tag)) return fail(`[${tag}] is taken.`, 409);
      const name = action.name.trim().replace(/\s+/g, " ");
      if (Object.values(s.houses).some((h) => !h.closedAt && h.name.toLowerCase() === name.toLowerCase())) {
        return fail(`A house called ${name} already exists.`, 409);
      }
      if (lock) return lockError();
      if (mine) depart(s, mine, now);
      s.houses[tag] = { tag, name, seal: action.seal, ink: action.ink, motto: action.motto.trim(), head: wallet, createdAt: now, closedAt: null, approve: !!action.approve };
      if (action.image) s.houses[tag]!.image = action.image;
      s.stints.push({ wallet, tag, from: now, to: null });
      s.locks[wallet] = now + LOCK_DAYS * DAY_MS;
      dropRequest(wallet);
      return { state: s };
    }
    case "join": {
      const house = houseByTag(s, action.tag);
      if (!house || house.closedAt) return fail("That house doesn't exist.", 404);
      if (mine?.tag === house.tag || (house.approve && requestOf(s, wallet, now)?.tag === house.tag)) return { state };
      if (!ctx.verified) return needDojang(ctx);
      // The lock keeps a wallet from hopping between houses; going back to the one it just left is fine.
      const lastHouse = s.stints.filter((x) => x.wallet === wallet).sort((a, b) => b.from - a.from)[0]?.tag;
      if (lock && lastHouse !== house.tag) return lockError();
      if (membersOf(s, house.tag).length >= MAX_MEMBERS) return fail(`[${house.tag}] is full (${MAX_MEMBERS} members).`, 409);
      if (house.approve) {
        // A request: the head lets the wallet in (accept). One request at a time; asking here replaces any other.
        if (requestsFor(s, house.tag, now).length >= MAX_REQUESTS) return fail(`[${house.tag}] has too many requests waiting. Try again later.`, 409);
        dropRequest(wallet);
        s.requests!.push({ wallet, tag: house.tag, at: now });
        return { state: s };
      }
      if (mine) depart(s, mine, now);
      s.stints.push({ wallet, tag: house.tag, from: now, to: null });
      s.locks[wallet] = now + LOCK_DAYS * DAY_MS;
      dropRequest(wallet);
      return { state: s };
    }
    case "withdraw": {
      if (!requestOf(s, wallet, now)) return { state };
      dropRequest(wallet);
      return { state: s };
    }
    case "accept":
    case "reject": {
      const target = action.wallet.toLowerCase();
      if (!head) return fail("Only the head of the house can answer requests.", 403);
      const request = requestOf(s, target, now);
      if (!request || request.tag !== mine!.tag) return fail("That wallet has no request waiting for your house.", 404);
      dropRequest(target);
      if (action.type === "reject") return { state: s };
      if (membersOf(s, mine!.tag).length >= MAX_MEMBERS) return fail(`Your house is full (${MAX_MEMBERS} members).`, 409);
      // The same rules as joining, for the wallet that asked: it may have joined another house since.
      const theirLock = lockedUntil(s, target, now);
      const theirLast = s.stints.filter((x) => x.wallet === target).sort((a, b) => b.from - a.from)[0]?.tag;
      if (theirLock && theirLast !== mine!.tag) return fail(`That wallet can't switch houses until ${new Date(theirLock).toUTCString().slice(5, 22)} UTC.`, 409);
      const theirs = currentStint(s, target);
      if (theirs) depart(s, theirs, now);
      s.stints.push({ wallet: target, tag: mine!.tag, from: now, to: null });
      s.locks[target] = now + LOCK_DAYS * DAY_MS;
      return { state: s };
    }
    case "approve": {
      if (!head) return fail("Only the head of the house can choose how members join.", 403);
      const house = s.houses[mine!.tag]!;
      if (!!house.approve === action.approve) return { state };
      house.approve = action.approve;
      return { state: s };
    }
    case "leave": {
      if (!mine) return { state };
      depart(s, mine, now);
      return { state: s };
    }
    case "remove": {
      const target = action.wallet.toLowerCase();
      if (!head) return fail("Only the head of the house can remove members.", 403);
      if (target === wallet) return fail("Leave the house instead.");
      const theirs = currentStint(s, target);
      if (!theirs || theirs.tag !== mine!.tag) return fail("That wallet isn't in your house.", 404);
      theirs.to = now;
      delete s.locks[target];
      return { state: s };
    }
    case "motto": {
      if (!head) return fail("Only the head of the house can change the motto.", 403);
      const problem = checkMotto(action.motto.trim());
      if (problem) return fail(problem);
      const house = s.houses[mine!.tag]!;
      if (house.motto === action.motto.trim()) return { state };
      house.motto = action.motto.trim();
      return { state: s };
    }
    case "seal": {
      if (!head) return fail("Only the head of the house can change the seal.", 403);
      if (!isLook(action.seal, action.ink)) return fail("Pick a seal and an ink.");
      const imageProblem = checkImage(action.image);
      if (imageProblem) return fail(imageProblem);
      const house = s.houses[mine!.tag]!;
      const samePicture = (action.image || null) === (house.image ?? null);
      // The picture a house already has can stay, wherever it was uploaded.
      if (action.image && !samePicture && ctx.foreignPicture) return fail(NOT_UPLOADED);
      if (samePicture && house.seal === action.seal && house.ink === action.ink) return { state };
      Object.assign(house, { seal: action.seal, ink: action.ink });
      if (action.image) house.image = action.image;
      else delete house.image;
      return { state: s };
    }
  }
}

/** The operator closes a house (abuse, impersonation): everyone in it leaves, and requests to it go. */
export function closeHouse(state: HousesDoc, tag: string, now: number): Result {
  const house = houseByTag(state, tag);
  if (!house || house.closedAt) return fail("no such house", 404);
  return {
    state: {
      ...state,
      houses: { ...state.houses, [tag]: { ...house, closedAt: now } },
      stints: state.stints.map((x) => (x.tag === tag && x.to === null ? { ...x, to: now } : x)),
      requests: (state.requests ?? []).filter((r) => r.tag !== tag),
      lastAction: recentActions(state.lastAction, now, SIGNATURE_TTL_MS),
    },
  };
}

/** The key of the notice a head gets about a request: one per house and wallet, so asking again replaces it. */
export const askedKey = (tag: string, wallet: string) => `house:ask:${tag}:${wallet}`;

/**
 * The "asked" notices a change has settled, by the head who got them: the request was accepted, turned down, withdrawn
 * or dropped, its house closed, or someone else heads the house now. Notices from before askedKey end in the time of
 * the request.
 */
export function settledAsks(before: HousesState, after: HousesState): { head: string; keys: string[] }[] {
  const waiting = new Set((after.requests ?? []).map((r) => `${houseByTag(after, r.tag)?.head}:${askedKey(r.tag, r.wallet)}`));
  const byHead = new Map<string, string[]>();
  for (const r of before.requests ?? []) {
    const head = houseByTag(before, r.tag)?.head;
    const key = askedKey(r.tag, r.wallet);
    if (!head || waiting.has(`${head}:${key}`)) continue;
    byHead.set(head, [...(byHead.get(head) ?? []), key, `${key}:${r.at}`]);
  }
  return [...byHead].map(([head, keys]) => ({ head, keys }));
}

/**
 * Whether a request a wallet made (`asked`, as its browser remembers it) stopped waiting without getting it into a
 * house since: the head turned it down, or it lapsed.
 */
export const requestEnded = (state: HousesState, wallet: string, asked: { at: number }, now: number) =>
  !requestOf(state, wallet, now) && !state.stints.some((s) => s.wallet === wallet.toLowerCase() && s.from >= asked.at);

export type HouseMember = { wallet: string; since: number; season: number; live: number };

export type HouseScore = {
  house: House;
  members: HouseMember[]; // best season first
  season: number;
  live: number;
  daily: { day: string; points: number }[]; // closed days, oldest first
  rank: number; // by season points
};

/**
 * Adds up each open house's points: a closed day's points go to the house each wallet was in when that KST day ended,
 * and today's estimate to the house it's in now.
 */
export function scoreHouses(state: HousesState, points: Points | null | undefined): HouseScore[] {
  const byWallet = new Map<string, Stint[]>();
  for (const s of state.stints) {
    const list = byWallet.get(s.wallet);
    if (list) list.push(s);
    else byWallet.set(s.wallet, [s]);
  }
  const houseAt = (wallet: string, t: number) => byWallet.get(wallet)?.find((s) => s.from <= t && (s.to === null || s.to > t))?.tag;

  const open = Object.values(state.houses).filter((h) => !h.closedAt);
  const tally = new Map(open.map((h) => [h.tag, { season: 0, live: 0, daily: new Map<string, number>(), members: new Map<string, { season: number; live: number }>() }]));
  const member = (tag: string, wallet: string) => {
    const t = tally.get(tag)!;
    let m = t.members.get(wallet);
    if (!m) t.members.set(wallet, (m = { season: 0, live: 0 }));
    return m;
  };

  for (const d of points?.file.days ?? []) {
    const end = dayEndMs(d.day);
    for (const [wallet, p] of Object.entries(d.points)) {
      const tag = houseAt(wallet, end);
      const t = tag ? tally.get(tag) : undefined;
      if (!t) continue;
      t.season += p;
      t.daily.set(d.day, (t.daily.get(d.day) ?? 0) + p);
      member(tag!, wallet).season += p;
    }
  }
  for (const s of points?.live?.standings ?? []) {
    const tag = currentStint(state, s.wallet)?.tag;
    const t = tag ? tally.get(tag) : undefined;
    if (!t) continue;
    t.live += s.points;
    member(tag!, s.wallet).live += s.points;
  }

  const days = (points?.file.days ?? []).map((d) => d.day);
  return open
    .map((house) => {
      const t = tally.get(house.tag)!;
      const members = membersOf(state, house.tag)
        .map((s) => ({ wallet: s.wallet, since: s.from, ...(t.members.get(s.wallet) ?? { season: 0, live: 0 }) }))
        .sort((a, b) => b.season - a.season || b.live - a.live || a.since - b.since);
      return { house, members, season: t.season, live: t.live, daily: days.map((day) => ({ day, points: t.daily.get(day) ?? 0 })), rank: 0 };
    })
    .sort((a, b) => b.season - a.season || b.live - a.live || a.house.createdAt - b.house.createdAt)
    .map((h, i) => ({ ...h, rank: i + 1 }));
}

/** Each wallet's current house, for seals next to names. */
export function houseOfWallet(state: HousesState | undefined) {
  const map = new Map<string, House>();
  if (!state) return map;
  for (const s of state.stints) if (s.to === null && state.houses[s.tag]) map.set(s.wallet, state.houses[s.tag]!);
  return map;
}
