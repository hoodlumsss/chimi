import { useCallback, useEffect, useState } from "react";
import { leadName, readContact, readSaved, withJoined, type JoinAnswer, type Joined, type WaitlistStatus } from "@/lib/chimi/waitlist-rules";
import { useChimi } from "@/components/chimi/provider";

/** How often an open page reads the count again. */
const EVERY_MS = 30_000;

/**
 * What this browser joined with, so a returning visitor sees it. A wallet's place is told only once, so this is also
 * the only copy of it (readSaved and withJoined in waitlist-rules.ts).
 */
const MINE_KEY = "chimi.waitlist.mine";

async function read(wallet?: string): Promise<WaitlistStatus> {
  const res = await fetch(`/api/waitlist${wallet ? `?wallet=${wallet.toLowerCase()}` : ""}`);
  if (!res.ok) throw new Error(`waitlist ${res.status}`);
  return (await res.json()) as WaitlistStatus;
}

function loadMine(): Joined[] {
  try {
    return readSaved(JSON.parse(localStorage.getItem(MINE_KEY) ?? "null"));
  } catch {
    return [];
  }
}

function saveMine(mine: Joined[]) {
  try {
    if (mine.length > 0) localStorage.setItem(MINE_KEY, JSON.stringify(mine));
    else localStorage.removeItem(MINE_KEY);
  } catch {
    /* private mode: it shows until the page closes */
  }
}

/**
 * The mainnet waitlist as a page sees it: the count, and joining with an email or a wallet address (nothing to sign).
 * `joined` is what this visitor is on the list with (leadName), with its place when this browser was told one, and
 * `email` the email this browser joined with, which forgetEmail clears from it. `status` is null until the first read.
 */
export function useWaitlist() {
  const { account } = useChimi();
  const [status, setStatus] = useState<Omit<WaitlistStatus, "listed"> | null>(null);
  // The connected wallet, once it was read as on the list.
  const [listed, setListed] = useState<string | null>(null);
  const [mine, setMine] = useState<Joined[]>([]);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read once the page is up, so the server's HTML and the first paint agree.
  useEffect(() => setMine(loadMine()), []);

  useEffect(() => {
    let off = false;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      read(account)
        .then((s) => {
          if (off) return;
          setStatus(s);
          setListed(account && s.listed ? account.toLowerCase() : null);
        })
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
      const body = (await res.json().catch(() => ({}))) as JoinAnswer | { error?: string };
      if (!res.ok || !("ok" in body)) throw new Error(("error" in body && body.error) || "Something went wrong. Try again.");
      const next = withJoined(mine, { contact: contact.value, kind: contact.kind, entry: body.kind === "wallet" ? (body.entry ?? null) : null });
      saveMine(next);
      setMine(next);
      if (body.kind === "wallet") setStatus({ count: body.count, open: body.open });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setJoining(false);
    }
  }, [mine]);

  /** Clears the email from this browser. It stays on the list. */
  const forgetEmail = useCallback(() => {
    const next = mine.filter((j) => j.kind !== "email");
    saveMine(next);
    setMine(next);
  }, [mine]);

  // Only while that wallet is still the one connected.
  const connected = account && listed === account.toLowerCase() ? listed : null;
  const joined = leadName(mine, connected);
  const email = mine.find((j) => j.kind === "email")?.contact ?? null;
  /** Whether a wallet of this visitor's is on the list, so the perks have somewhere to go. */
  const hasWallet = !!connected || mine.some((j) => j.kind === "wallet");

  return { status, joined, email, hasWallet, joining, error, join, forgetEmail, account };
}

/** Whether a wallet is on the waitlist, for its profile; false while unknown. */
export function useOnWaitlist(wallet: string | undefined) {
  const [listed, setListed] = useState(false);
  useEffect(() => {
    setListed(false);
    if (!wallet) return;
    let off = false;
    read(wallet)
      .then((s) => !off && setListed(s.listed))
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [wallet]);
  return listed;
}

/** How long the waitlist's line is, for the home banner; null until read. */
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
