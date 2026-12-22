/**
 * Where inboxes live: one small document per wallet (rules in lib/chimi/inbox-rules.ts). Adding to an inbox is a
 * courtesy on top of the action that caused it, so it never fails that action: a write that can't be made is logged
 * and dropped.
 */
import { addToInbox, coinsIn, dropFromInbox, emptyInbox, isShown, withComments, type InboxDoc, type InboxItem } from "@/lib/chimi/inbox-rules";
import { commentsOn } from "@/server/comments";
import { WRITE_TRIES, docStore, writePause } from "@/server/store";

const store = (wallet: string) => docStore<InboxDoc>(`chimi:inbox:v1:${wallet.toLowerCase()}`);

/**
 * A wallet's inbox, oldest first, and whether there is anywhere to keep one. What a comment says comes from its coin's
 * comments as they are now, all the coins in one read.
 */
export async function readInbox(wallet: string): Promise<{ items: InboxItem[]; writable: boolean }> {
  const s = store(wallet);
  const { doc } = await s.load();
  const items = (doc?.items ?? []).filter(isShown);
  return { items: withComments(items, await commentsOn(coinsIn(items))), writable: s.writable };
}

/** Reads one inbox, changes it and writes it back, again if another change landed in between. Never throws. */
async function change(wallet: string, make: (doc: InboxDoc) => InboxDoc | null): Promise<void> {
  try {
    const s = store(wallet);
    if (!s.writable) return;
    for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
      await writePause(attempt);
      const { doc, rev } = await s.load();
      const next = make(doc ?? emptyInbox(wallet));
      if (!next || (await s.save(next, rev))) return;
    }
    console.error("[inbox]", `gave up on ${wallet}: busy`);
  } catch (e) {
    console.error("[inbox]", e instanceof Error ? e.message : e);
  }
}

/** Takes notices back out of a wallet's inbox when what they say no longer holds. Never throws. */
export const untell = (wallet: string, keys: readonly string[]) => change(wallet.toLowerCase(), (doc) => dropFromInbox(doc, keys));

/** Adds items to the inboxes they are for. Never throws. */
export async function tell(notes: readonly { wallet: string; item: InboxItem }[]): Promise<void> {
  const byWallet = new Map<string, InboxItem[]>();
  for (const { wallet, item } of notes) {
    const key = wallet.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(key)) continue;
    byWallet.set(key, [...(byWallet.get(key) ?? []), item]);
  }
  await Promise.all([...byWallet].map(([wallet, items]) => change(wallet, (doc) => addToInbox(doc, items))));
}
