/**
 * The inbox: what other wallets did that concerns yours. Someone answered or liked your comment, commented on a coin
 * you launched, followed you, bought a coin after you did, tipped you, asked to join the house you head, or let you
 * into theirs. The server adds an item when the thing happens
 * (routes/api/comments.ts, follows.ts and server/points.ts); the page only reads the list. The server and the
 * browser share this one copy, and node can test it directly, so it imports nothing.
 *
 * - Everything in an inbox is already public: comments, likes, follows and trades are. So an inbox can be read by
 *   anyone who knows the wallet, like the wallet's trades can.
 * - Nothing you do yourself lands in your own inbox.
 * - An inbox keeps its latest MAX_INBOX items, and at most MAX_FROM_ONE from any one wallet; older ones fall away.
 * - What a comment says is never kept here, only which comment it is. The words are read from the coin's comments when
 *   the inbox is, so a deleted comment is gone from every inbox at once (withComments below).
 * - What you have seen is remembered in the browser, not on the server: reading takes no signature.
 */
export const INBOX_VERSION = 1;
export const MAX_INBOX = 100;
/** So one busy wallet can't push everyone else's items out. */
export const MAX_FROM_ONE = 20;
/** A quoted comment is cut to this many characters. */
export const SNIPPET = 120;

type Base = { key: string; /** Milliseconds, by the server's clock. */ time: number; /** Who did it, lowercase. */ from: string };

/** An item about a comment. `text` is what that comment says: added when the inbox is read, never kept. */
type AboutComment = Base & { token: string; comment: string; text?: string };

export type InboxItem =
  /** `from` answered your comment on `token`. `comment` is their answer. With `thread`, they answered someone else under a comment of yours. */
  | (AboutComment & { kind: "reply"; thread?: true })
  /** `from` likes your comment `comment` on `token`. */
  | (AboutComment & { kind: "like" })
  /** `from` commented on `token`, a coin you launched. */
  | (AboutComment & { kind: "comment" })
  /** `from` follows you now. */
  | (Base & { kind: "follow" })
  /** `from` follows you and bought `token` after you did. `eth` is what counts toward your lead. */
  | (Base & { kind: "led"; token: string; eth: number })
  /** `from` tipped you `eth` on `token`, a coin you launched; `text` is their message (may be empty). */
  | (Base & { kind: "tip"; token: string; eth: number; text: string })
  /**
   * Houses: `from` asked to join [tag], the house you head ("asked"); or `from`, its head, let you in ("accepted").
   * A request that was turned down is not told here, where anyone can read it: the house's page tells the wallet that asked.
   */
  | (Base & { kind: "house"; tag: string; what: "asked" | "accepted" });

export type InboxDoc = {
  version: 1;
  /** Whose inbox, lowercase. */
  wallet: string;
  /** Oldest first, at most MAX_INBOX. */
  items: InboxItem[];
};

export const emptyInbox = (wallet: string): InboxDoc => ({ version: INBOX_VERSION, wallet: wallet.toLowerCase(), items: [] });

/** The start of a comment, for quoting in a line of the inbox. */
export function snippet(text: string, max = SNIPPET): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

type CommentItem = Extract<InboxItem, { kind: "reply" | "like" | "comment" }>;
const isAboutComment = (item: InboxItem): item is CommentItem => item.kind === "reply" || item.kind === "like" || item.kind === "comment";

/** An item as it is kept: without the words of a comment. Inboxes from before still hold some, until they are next written. */
function bare(item: InboxItem): InboxItem {
  if (!isAboutComment(item)) return item;
  const { text: _, ...rest } = item;
  return rest;
}

/** The items there is room for, oldest first: the newest MAX_FROM_ONE of each wallet's, and the newest MAX_INBOX of those. */
function newestOf(items: readonly InboxItem[]): InboxItem[] {
  const from = new Map<string, number>();
  return [...items]
    .sort((a, b) => a.time - b.time)
    .reverse()
    .filter((i) => {
      const n = (from.get(i.from) ?? 0) + 1;
      from.set(i.from, n);
      return n <= MAX_FROM_ONE;
    })
    .slice(0, MAX_INBOX)
    .reverse();
}

/**
 * The inbox with these items added, or null when there is nothing to write: an item about your own doing, one already
 * there, or one older than everything a full inbox keeps. A house notice takes the place of the one with the same key,
 * so asking again weeks later is news and asking over and over is still one line.
 */
export function addToInbox(doc: InboxDoc, add: readonly InboxItem[]): InboxDoc | null {
  const again = new Set(add.filter((i) => i.kind === "house" && i.from.toLowerCase() !== doc.wallet).map((i) => i.key));
  const kept = doc.items.filter((i) => !again.has(i.key));
  const have = new Set(kept.map((i) => i.key));
  const fresh: InboxItem[] = [];
  for (const item of add) {
    const from = item.from.toLowerCase();
    if (from === doc.wallet || have.has(item.key)) continue;
    have.add(item.key);
    fresh.push({ ...item, from });
  }
  const items = newestOf([...kept, ...fresh]);
  if (!fresh.some((i) => items.includes(i))) return null;
  return { ...doc, items: items.filter(isShown).map(bare) };
}

/** The inbox without the items that have these keys, or null when none of them is there. */
export function dropFromInbox(doc: InboxDoc, keys: readonly string[]): InboxDoc | null {
  const gone = new Set(keys);
  const items = doc.items.filter((i) => !gone.has(i.key));
  return items.length === doc.items.length ? null : { ...doc, items: items.filter(isShown).map(bare) };
}

/** Whether an item may be shown. Inboxes from before still hold requests that were turned down ("declined"). */
export const isShown = (item: InboxItem) => item.kind !== "house" || item.what === "asked" || item.what === "accepted";

/** The coins whose comments these items are about: what withComments needs read. */
export const coinsIn = (items: readonly InboxItem[]) => [...new Set(items.filter(isAboutComment).map((i) => i.token))];

/**
 * The inbox as it is shown: every item about a comment says what that comment says now. `comments` holds the comments
 * of each coin in coinsIn. An item is left out when its comment is gone (deleted, taken out by the operator, or too old
 * to be kept) or its like was taken back, so what is counted as unread is only what can be read.
 */
export function withComments(
  items: readonly InboxItem[],
  comments: ReadonlyMap<string, { items: readonly { id: string; text: string }[]; likes?: Record<string, readonly string[]> } | null>,
): InboxItem[] {
  return items.flatMap((item): InboxItem[] => {
    if (!isAboutComment(item)) return [item];
    const coin = comments.get(item.token);
    const said = Array.isArray(coin?.items) ? coin.items.find((c) => c.id === item.comment) : undefined;
    if (!said || (item.kind === "like" && !coin?.likes?.[said.id]?.includes(item.from))) return [];
    return [{ ...item, text: snippet(said.text) }];
  });
}

/** How many items arrived after `seen` (milliseconds). */
export const unreadCount = (items: readonly InboxItem[], seen: number) => items.filter((i) => i.time > seen).length;

/** One line of the inbox as it is shown. Likes of one comment are one line, however many wallets gave them. */
export type InboxRow = {
  key: string;
  kind: InboxItem["kind"];
  /** The newest of what the line stands for. */
  time: number;
  /** Who did it, newest first. More than one only for likes. */
  from: string[];
  token?: string;
  comment?: string;
  text?: string;
  eth?: number;
  /** A reply to someone else, in a thread you started. */
  thread?: boolean;
  /** A house item: which house, and what happened. */
  tag?: string;
  what?: "asked" | "accepted";
};

/** The inbox as lines, newest first. */
export function rowsOf(items: readonly InboxItem[]): InboxRow[] {
  const rows: InboxRow[] = [];
  const likes = new Map<string, InboxRow>();
  for (const item of [...items].sort((a, b) => b.time - a.time || (a.key < b.key ? -1 : 1))) {
    if (item.kind === "like") {
      const id = `${item.token}:${item.comment}`;
      const row = likes.get(id);
      if (row) {
        if (!row.from.includes(item.from)) row.from.push(item.from);
        continue;
      }
      const made: InboxRow = { key: `likes:${id}`, kind: "like", time: item.time, from: [item.from], token: item.token, comment: item.comment, text: item.text };
      likes.set(id, made);
      rows.push(made);
      continue;
    }
    rows.push({
      key: item.key,
      kind: item.kind,
      time: item.time,
      from: [item.from],
      token: "token" in item ? item.token : undefined,
      comment: "comment" in item ? item.comment : undefined,
      text: "text" in item ? item.text : undefined,
      eth: item.kind === "led" || item.kind === "tip" ? item.eth : undefined,
      thread: item.kind === "reply" ? item.thread : undefined,
      tag: item.kind === "house" ? item.tag : undefined,
      what: item.kind === "house" ? item.what : undefined,
    });
  }
  return rows;
}

/** The key of a like's notice, so taking the like back can take the notice back too. */
export const likeKey = (token: string, comment: string, by: string) => `like:${token.toLowerCase()}:${comment}:${by.toLowerCase()}`;

/**
 * A tip as an inbox item. Its key is the transaction and the log in it, and its time is the block's, so a tip announced
 * twice is one line and an old one announced late is not news. `text` is the message as it may be shown.
 */
export function tipItem(tip: { tx: string; logIndex: number; blockTime: bigint; from: string; token: string; wei: bigint; text: string }): InboxItem {
  return {
    kind: "tip",
    key: `tip:${tip.tx.toLowerCase()}:${tip.logIndex}`,
    time: Number(tip.blockTime) * 1000,
    from: tip.from.toLowerCase(),
    token: tip.token.toLowerCase(),
    eth: Number(tip.wei) / 1e18,
    text: snippet(tip.text),
  };
}

/** Who gets told about a comment action, and what. `creator` is the wallet that launched the coin. */
export function inboxFor(
  effect:
    | { type: "comment"; comment: { id: string; wallet: string } }
    | { type: "reply"; comment: { id: string; wallet: string }; parent: { wallet: string }; root: { wallet: string } }
    | { type: "like"; comment: { id: string; wallet: string }; by: string },
  token: string,
  creator: string | undefined,
  time: number,
): { wallet: string; item: InboxItem }[] {
  const coin = token.toLowerCase();
  if (effect.type === "like") {
    return [{ wallet: effect.comment.wallet, item: { kind: "like", key: likeKey(coin, effect.comment.id, effect.by), time, from: effect.by, token: coin, comment: effect.comment.id } }];
  }
  const { comment } = effect;
  if (effect.type === "reply") {
    // The wallet answered hears of it, and so does whoever started the thread.
    const item = { kind: "reply" as const, key: `reply:${coin}:${comment.id}`, time, from: comment.wallet, token: coin, comment: comment.id };
    const answered = effect.parent.wallet.toLowerCase();
    const starter = effect.root.wallet.toLowerCase();
    return starter === answered ? [{ wallet: answered, item }] : [{ wallet: answered, item }, { wallet: starter, item: { ...item, thread: true as const } }];
  }
  if (!creator) return [];
  return [{ wallet: creator.toLowerCase(), item: { kind: "comment", key: `comment:${coin}:${comment.id}`, time, from: comment.wallet, token: coin, comment: comment.id } }];
}
