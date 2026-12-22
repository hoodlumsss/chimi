/**
 * A signature that changed something works once. Each shared document (follows, houses, streams) keeps the time of every
 * wallet's last change, and only a signature from after that time counts, so a wallet's changes come in time order and
 * none can be sent again. A signature that changed nothing (following a wallet you already follow) isn't written down: it
 * can still count until it expires or the wallet changes something else.
 *
 * A signature is good for a few minutes either side of its time (`ttlMs`), so a wallet's entry stops mattering once
 * nothing that old would be accepted. Entries go at twice that age, on every write: the second `ttlMs` is room for
 * servers whose clocks differ. It imports nothing, so node can test it directly.
 */
export type LastAction = Record<string, number>;

export type Refusal = { error: string; status: number };

/** The entries that can still stop a signature from being used again. */
export const recentActions = (last: LastAction, now: number, ttlMs: number): LastAction =>
  Object.fromEntries(Object.entries(last).filter(([, time]) => time >= now - 2 * ttlMs));

/**
 * Makes one signed change to a document and writes down that its signature was used. `change` returns the document it
 * was given when there is nothing to change, and so does this: then there is nothing to save, and nothing written down.
 */
export function signedOnce<D extends { lastAction: LastAction }>(
  doc: D,
  signed: { wallet: string; time: number },
  now: number,
  ttlMs: number,
  change: (doc: D) => D | Refusal,
): D | Refusal {
  if (Math.abs(now - signed.time) > ttlMs) return { error: "That signature has expired. Try again.", status: 401 };
  if ((doc.lastAction[signed.wallet] ?? 0) >= signed.time) return { error: "That signature was already used.", status: 409 };
  const next = change(doc);
  if ("error" in next || next === doc) return next;
  return { ...next, lastAction: { ...recentActions(next.lastAction, now, ttlMs), [signed.wallet]: signed.time } };
}
