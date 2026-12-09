import { useCallback, useEffect, useState } from "react";
import { readContact, type ContactKind, type WaitlistEntry, type WaitlistStatus } from "@/lib/chimi/waitlist-rules";
import { useChimi } from "@/components/chimi/provider";

/** How often an open page reads the count again. */
const EVERY_MS = 30_000;

/** What this browser joined with, so a returning visitor sees their place (an email's place can't be looked up). */
const MINE_KEY = "chimi.waitlist.mine";

/** A name this browser put on the waitlist and the place it got. */
export type Joined = { contact: string; kind: ContactKind; entry: WaitlistEntry };

async function read(wallet?: string): Promise<WaitlistStatus> {
  const res = await fetch(`/api/waitlist${wallet ? `?wallet=${wallet.toLowerCase()}` : ""}`);
  if (!res.ok) throw new Error(`waitlist ${res.status}`);
  return (await res.json()) as WaitlistStatus;
}

function loadMine(): Joined | null {
  try {
    const raw = JSON.parse(localStorage.getItem(MINE_KEY) ?? "null") as Joined | null;
    const contact = raw && typeof raw.contact === "string" ? readContact(raw.contact) : null;
    if (!contact || typeof raw?.entry?.position !== "number" || typeof raw.entry.at !== "number") return null;
    return { contact: contact.value, kind: contact.kind, entry: { position: raw.entry.position, at: raw.entry.at } };
  } catch {
    return null;
  }
}

function saveMine(mine: Joined) {
  try {
    localStorage.setItem(MINE_KEY, JSON.stringify(mine));
  } catch {
    /* private mode: the place shows until the page closes */
  }
}

/**
 * The mainnet waitlist as a page sees it: the count, and joining with an email or a wallet address (nothing to sign).
 * `joined` is this browser's place: what it last joined with, else the connected wallet's place when that wallet is
 * on the list. `status` is null until the first read.
 */
export function useWaitlist() {
  const { account } = useChimi();
  const [status, setStatus] = useState<WaitlistStatus | null>(null);
  const [mine, setMine] = useState<Joined | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read once the page is up, so the server's HTML and the first paint agree.
  useEffect(() => setMine(loadMine()), []);

  useEffect(() => {
    let off = false;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      read(account)
        .then((s) => !off && setStatus(s))
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, EVERY_MS);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [account]);

  /** `website` is the form's hidden field: people leave it empty, bots fill it. */
  const join = useCallback(async (input: string, website = "") => {
    setError(null);
    const contact = readContact(input);
    if (!contact) {
      setError("Enter an email or a 0x wallet address.");
      return false;
    }
    setJoining(true);
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contact: contact.value, website }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<WaitlistStatus> & { error?: string };
      if (!res.ok || !body.entry) throw new Error(body.error ?? "Something went wrong. Try again.");
      const joined: Joined = { contact: contact.value, kind: contact.kind, entry: body.entry };
      saveMine(joined);
      setMine(joined);
      setStatus((s) => ({ count: body.count ?? s?.count ?? 0, open: true, entry: contact.value === account?.toLowerCase() ? body.entry! : (s?.entry ?? null) }));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setJoining(false);
    }
  }, [account]);

  const walletJoined: Joined | null = account && status?.entry ? { contact: account.toLowerCase(), kind: "wallet", entry: status.entry } : null;
  const joined = mine ?? walletJoined;
  /** Whether a wallet of this visitor's is on the list, so the perks have somewhere to go. */
  const hasWallet = mine?.kind === "wallet" || !!walletJoined;

  return { status, joined, hasWallet, joining, error, join, account };
}

/** A wallet's place on the waitlist, for its profile; null when it hasn't joined or while unknown. */
export function useWaitlistPlace(wallet: string | undefined) {
  const [position, setPosition] = useState<number | null>(null);
  useEffect(() => {
    setPosition(null);
    if (!wallet) return;
    let off = false;
    read(wallet)
      .then((s) => !off && setPosition(s.entry?.position ?? null))
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [wallet]);
  return position;
}

/** How many wallets are on the waitlist, for the home banner; null until read. */
export function useWaitlistCount() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let off = false;
    read()
      .then((s) => !off && setCount(s.open ? s.count : null))
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, []);
  return count;
}
