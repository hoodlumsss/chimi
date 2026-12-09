/*
 * The mainnet waitlist (routes/mainnet.tsx, routes/api/waitlist.ts). You join by typing an email or a wallet address:
 * nothing to sign, no transaction, no gas. Joining is first come, first served and for good: a place in the line never
 * changes, and joining again answers with the place already taken. The perks go to wallets; an email is told when
 * mainnet opens. The list is kept until GIWA mainnet opens, when it is read out (docs/MAINNET.md). Nothing here
 * imports anything, so node can test it directly.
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

/** One row of the admin list (GET /api/waitlist?export=json). */
export type WaitlistRow = { contact: string; kind: ContactKind; position: number; at: number };

/** A place on the waitlist: 1 is the first to join. */
export type WaitlistEntry = { position: number; at: number };

export type WaitlistStatus = {
  count: number;
  /** The asking wallet's place, when it has joined. */
  entry: WaitlistEntry | null;
  /** False while the waitlist can't take new names (no storage on this deployment). */
  open: boolean;
};

/** "1st", "2nd", "23rd", "111th". */
export function ordinal(n: number) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** What someone on the waitlist shares on X. */
export function shareText(position: number) {
  return `I'm ${ordinal(position)} through the gate: on the Chimi mainnet waitlist.\n\nCoins on @GIWA_by_Upbit that open in a locked pool, trading from block one.`;
}

/** What wallets on the waitlist get once GIWA mainnet opens. The page lists them; keep them true. */
export const PERKS = [
  { title: "An OG seal", body: "Your profile carries the OG seal from mainnet's first day, for good." },
  { title: "A first-week points boost", body: "Your mainnet points count for more in Season 1's first week." },
] as const;

/** One row of the list read out at mainnet: the email or wallet, which it is, its place and when it joined. */
export function csvRow(contact: string, position: number, at: number) {
  const value = contact.toLowerCase();
  return `${value},${contactKind(value)},${position},${new Date(at).toISOString()}`;
}

/** The CSV's first line. */
export const CSV_HEADER = "contact,kind,position,joined_at";
