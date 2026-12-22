/*
 * The mainnet waitlist (routes/mainnet.tsx, routes/api/waitlist.ts). You join by typing an email or a wallet address:
 * nothing to sign, no transaction, no gas. Wallets stand in a line, first come, first served: a wallet is told its
 * place once, when it joins, and that place never changes, even when someone ahead of it is taken off. The perks go to
 * wallets; an email is told when mainnet opens. Emails have no place: they are kept apart from the line (those that
 * joined while they still stood in it stay there), and joining with one gets the same answer whether or not it was on
 * the list, so nobody can find out by trying. The list is kept until GIWA mainnet opens, when it is read out
 * (docs/MAINNET.md). Nothing here imports anything, so node can test it directly.
 */

/** What joined: a wallet address or an email. */
export type ContactKind = "wallet" | "email";
export type Contact = { kind: ContactKind; value: string };

const WALLET = /^0x[0-9a-f]{40}$/;
// Plain addresses only: a letter or digit first, no quotes, commas or spaces, so a row of the CSV can't break or be
// read as a formula, and a real domain with a top-level name of letters.
const EMAIL = /^[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** What someone typed to join, as it's kept (lowercase, trimmed); null when it's neither a wallet nor an email. */
export function readContact(input: string): Contact | null {
  const value = input.trim().toLowerCase();
  if (WALLET.test(value)) return { kind: "wallet", value };
  if (value.length <= 254 && EMAIL.test(value)) return { kind: "email", value };
  return null;
}

/** Whether a name on the list is a wallet or an email. */
export function contactKind(value: string): ContactKind {
  return value.includes("@") ? "email" : "wallet";
}

/** One row of the admin list (GET /api/waitlist?export=json). An email kept apart from the line has no place. */
export type WaitlistRow = { contact: string; kind: ContactKind; position: number | null; at: number };

/** A place in the line: 1 is the first to join. */
export type WaitlistEntry = { position: number; at: number };

export type WaitlistStatus = {
  /** How long the line is. New emails stay outside it, so one joining never moves this. */
  count: number;
  /** Whether the asking wallet is on the list. Not its place: that is only told to the join that got it. */
  listed: boolean;
  /** False while the waitlist can't take new names (no storage on this deployment). */
  open: boolean;
};

/**
 * What a join is answered with. `entry` comes with a wallet's first join only (and its repeats in the next PLACE_AGAIN_MS);
 * an email's answer never varies. `error` is not one: a page opened before answers could come without a place takes those
 * for a failure and shows this instead of "Something went wrong". It can go in a later release.
 */
export type JoinAnswer = ({ ok: true; kind: "email" } | ({ ok: true; kind: "wallet"; entry?: WaitlistEntry } & WaitlistStatus)) & { error?: string };

export const ALREADY_ON = "You're on the list. There's no need to join again.";

/** How long after joining a wallet is told its place again: the first answer can get lost on the way. */
export const PLACE_AGAIN_MS = 2 * 60_000;

/** What a wallet hears that joins again at `at`: its place while the join is fresh, then nothing. JOIN in server/waitlist.ts does the same. */
export function placeAgain(list: readonly Kept[], contact: string, at: number): WaitlistEntry | null {
  const i = list.findIndex(([name]) => name === contact);
  return i < 0 || at - list[i]![1] > PLACE_AGAIN_MS ? null : { position: i + 1, at: list[i]![1] };
}

/** A name as the server keeps it, with when it joined (milliseconds). */
export type Kept = [contact: string, at: number];

/**
 * The list with this name at its end, or null when it was on it already. The list is kept by time, and two joins at
 * once can be written in the other order than they were timed, so a name joins no earlier than just after the last
 * one: nobody slips in ahead of someone who was already told their place. JOIN in server/waitlist.ts does the same.
 */
export function withName(list: readonly Kept[], contact: string, at: number): Kept[] | null {
  if (list.some(([name]) => name === contact)) return null;
  const last = list.at(-1);
  return [...list, [contact, last ? Math.max(at, last[1] + 1) : at]];
}

/**
 * What stands in for a name taken off the line, so nobody behind it moves up. It takes over the name's time, and it
 * has to sort where the name did. "!" comes before anything a name can hold, so that alone does it, unless the name
 * just ahead joined in the same millisecond: then the few first letters that set the two apart stay in front.
 * `line` is the whole line, or just the name and the one ahead of it. `id` is random, so it says nothing of who left.
 */
export function goneName(line: readonly Kept[], contact: string, id: string) {
  const i = line.findIndex(([name]) => name === contact);
  const ahead = line[i - 1];
  let letters = 0;
  if (ahead && ahead[1] === line[i]![1]) while (letters < contact.length && ahead[0].startsWith(contact.slice(0, letters))) letters++;
  return `${contact.slice(0, letters)}!removed:${id}`;
}

const isGone = (name: string) => name.includes("!");

/** The line with this name taken off and everyone else where they were, or null when it isn't in it. */
export function withoutName(line: readonly Kept[], contact: string, id: string): Kept[] | null {
  if (!line.some(([name]) => name === contact)) return null;
  return line.map(([name, at]): Kept => [name === contact ? goneName(line, contact, id) : name, at]);
}

/**
 * Everyone on the list, first to join first, for the export and the admin page: the line with each place, and the
 * emails kept apart from it, which have none. An email in both is one row, the one in the line. Those taken off are
 * left out, and still count toward the places behind them.
 */
export function listRows(line: readonly Kept[], emails: readonly Kept[]): WaitlistRow[] {
  const inLine = new Set(line.map(([name]) => name));
  const row = ([contact, at]: Kept, position: number | null): WaitlistRow => ({ contact, kind: contactKind(contact), position, at });
  return [
    ...line.map((kept, i) => row(kept, i + 1)).filter((r) => !isGone(r.contact)),
    ...emails.filter(([contact]) => !inLine.has(contact)).map((kept) => row(kept, null)),
  ].sort((a, b) => a.at - b.at);
}

/** A name this browser joined with, and its place when it was told one. */
export type Joined = { contact: string; kind: ContactKind; entry: WaitlistEntry | null };

/** What the browser saved, read back: a list now, one name with its place in browsers that joined before. */
export function readSaved(saved: unknown): Joined[] {
  const out: Joined[] = [];
  for (const raw of (Array.isArray(saved) ? saved : [saved]) as (Partial<Joined> | null)[]) {
    const contact = typeof raw?.contact === "string" ? readContact(raw.contact) : null;
    if (!contact || out.some((j) => j.kind === contact.kind)) continue;
    const { position, at } = raw?.entry ?? {};
    out.push({ contact: contact.value, kind: contact.kind, entry: typeof position === "number" && typeof at === "number" ? { position, at } : null });
  }
  return out;
}

/**
 * What to remember after joining: the last wallet and the last email, so adding an email doesn't lose the wallet's
 * place, which is told only once. A name that joins again is answered without a place, so the one saved stays.
 */
export function withJoined(mine: readonly Joined[], joined: Joined): Joined[] {
  const before = mine.find((j) => j.contact === joined.contact);
  return [...mine.filter((j) => j.kind !== joined.kind), { ...joined, entry: joined.entry ?? before?.entry ?? null }];
}

/**
 * Which name the page leads with: the wallet joined from this browser, or else the connected one when it is on the
 * list (`listed`), or else the email. An email that still has a place in the line leads a wallet without one.
 */
export function leadName(mine: readonly Joined[], listed: string | null): Joined | null {
  const wallet = mine.find((j) => j.kind === "wallet") ?? (listed ? { contact: listed, kind: "wallet" as const, entry: null } : null);
  const email = mine.find((j) => j.kind === "email") ?? null;
  return email?.entry && !wallet?.entry ? email : (wallet ?? email);
}

/** An email as the page shows it, so the next person at this screen can't read it: "p•••@example.com". */
export function shortEmail(email: string) {
  return `${email.slice(0, 1)}•••${email.slice(email.lastIndexOf("@"))}`;
}

/** "1st", "2nd", "23rd", "111th". */
export function ordinal(n: number) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/**
 * What someone on the waitlist shares on X. The exact place would tie the post to one wallet in the line, so it is
 * rounded up to the next hundred; without a place there is no number.
 */
export function shareText(position: number | null) {
  const first = position === null ? "I'm" : `I'm one of the first ${(Math.ceil(position / 100) * 100).toLocaleString("en-US")} through the gate:`;
  return `${first} on the Chimi mainnet waitlist.\n\nCoins on @GIWA_by_Upbit that open in a locked pool, trading from block one.`;
}

/** What wallets on the waitlist get once GIWA mainnet opens. The page lists them; keep them true. */
export const PERKS = [
  { title: "An OG seal", body: "Your profile carries the OG seal from mainnet's first day, for good." },
  { title: "A first-week points boost", body: "Your mainnet points count for more in Season 1's first week." },
] as const;

/** One row of the list read out at mainnet: the email or wallet, which it is, its place (empty when it has none) and when it joined. */
export function csvRow({ contact, kind, position, at }: WaitlistRow) {
  return `${contact},${kind},${position ?? ""},${new Date(at).toISOString()}`;
}

/** The CSV's first line. */
export const CSV_HEADER = "contact,kind,position,joined_at";
