/*
 * Whose trade a swap is. A Swap log names who the pool paid, and that isn't always who traded. This file imports
 * nothing, so the rules can be tested on their own.
 *
 * - A sale paid out in ETH is addressed to the router, which unwraps the pool's wrapped ETH and passes it on, so the
 *   log names the router as both sender and recipient. The seller is the wallet whose coins went into the pool in that
 *   same transaction, which the coin's Transfer log records.
 * - A buy can be paid to any address the sender likes. It is a wallet's own only when that wallet sent the transaction;
 *   otherwise the wallet received the coins, and nobody should read it as that wallet's choice. A wallet app that
 *   sends through a relayer (a smart account) has the relayer as its sender, so its buys read as received too: the
 *   chain gives no cheap way to tell the two apart, and a buy nobody made is worse than one that says less.
 */

type Hex = `0x${string}`;

/** The parts of a trade these rules read. `recipient` is rewritten to the seller once one is found. */
export type Sale = { tx: string; block: bigint; buy: boolean; recipient: Hex; tokenAmount: bigint };

/** A sale whose log names the router, and the pool it happened on. */
export type Unnamed<S extends Sale = Sale> = { swap: S; pool: string };

/** True for a sale whose output the router kept: the Swap log's sender and recipient are the same contract. */
export function routerKept(swap: Pick<Sale, "buy" | "recipient">, sender: string | undefined): boolean {
  return !swap.buy && !!sender && sender.toLowerCase() === swap.recipient.toLowerCase();
}

/** One sale: the transaction, the pool the coins went into, and how many. */
export const sellKey = (tx: string, pool: string, tokens: bigint) => `${tx.toLowerCase()}:${pool.toLowerCase()}:${tokens}`;

/** The first and last block these sales cover, so only that stretch of the chain is read. */
export function blocksOf(unnamed: Unnamed[]): { from: bigint; to: bigint } {
  const blocks = unnamed.map((u) => u.swap.block);
  return { from: blocks.reduce((a, b) => (a < b ? a : b)), to: blocks.reduce((a, b) => (a > b ? a : b)) };
}

/** Sellers from the node's decoded Transfer logs: each transfer into a pool, by transaction and amount. */
export function sellersFromTransfers(logs: { transactionHash: string | null; args: { from?: Hex; to?: Hex; value?: bigint } }[]): Map<string, Hex> {
  const sellers = new Map<string, Hex>();
  for (const log of logs) {
    const { from, to, value } = log.args;
    if (log.transactionHash && from && to && value !== undefined) sellers.set(sellKey(log.transactionHash, to, value), from);
  }
  return sellers;
}

/** The same from the explorer's raw logs for one pool: topic 1 is the sender, the data is the amount. */
export function sellersFromRawTransfers(logs: { transactionHash: string; data: string; topics: (string | null)[] }[], pool: string): Map<string, Hex> {
  const sellers = new Map<string, Hex>();
  for (const log of logs) {
    const from = log.topics[1];
    if (!from || from.length < 42) continue;
    // The explorer writes zero as a bare "0x".
    const value = log.data === "0x" ? 0n : BigInt(log.data);
    sellers.set(sellKey(log.transactionHash, pool, value), `0x${from.slice(-40)}`);
  }
  return sellers;
}

/** Puts each seller's address on their sale. A sale with no matching transfer keeps the router's address. */
export function nameSellers<S extends Sale>(unnamed: Unnamed<S>[], sellers: Map<string, Hex>): void {
  for (const { swap, pool } of unnamed) {
    const seller = sellers.get(sellKey(swap.tx, pool, swap.tokenAmount));
    if (seller) swap.recipient = seller;
  }
}

/**
 * Whose trade this is, lowercase. `passers` are the contracts that take a swap's output only to hand it on (routers,
 * position managers): what they took is the trade of whoever sent the transaction. Undefined when that isn't known.
 */
export function creditOf(
  swap: { recipient: string; buy: boolean },
  sender: string | undefined,
  passers: ReadonlySet<string>,
): { wallet: string; received?: true } | undefined {
  const recipient = swap.recipient.toLowerCase();
  const from = sender?.toLowerCase();
  if (passers.has(recipient)) return from ? { wallet: from } : undefined;
  if (!swap.buy) return { wallet: recipient };
  if (!from) return undefined;
  return from === recipient ? { wallet: recipient } : { wallet: recipient, received: true };
}

/** One trade's name everywhere: its transaction and its place in the block. */
export const tradeKey = (tx: string, index: number | undefined) => `${tx.toLowerCase()}:${index ?? 0}`;

/** The buys someone else sent, as the server's trade record has seen them: every one between the two blocks. */
export type ReceivedList = { from: number; through: number; keys: string[] };

/**
 * What can be said about these buys: which were `received`, and which transactions still have to be looked up (`ask`).
 * The server's list answers for every block it covers; for the rest it takes the transaction's sender, by hash.
 */
export function sortBuys<S extends { tx: string; index?: number; block: bigint; recipient: string }>(
  buys: readonly S[],
  list: ReceivedList | undefined,
  senders: ReadonlyMap<string, string>,
): { received: S[]; ask: S[] } {
  const keys = new Set(list?.keys);
  const received: S[] = [];
  const ask: S[] = [];
  for (const swap of buys) {
    const from = senders.get(swap.tx.toLowerCase());
    if (keys.has(tradeKey(swap.tx, swap.index)) || (from !== undefined && from !== swap.recipient.toLowerCase())) received.push(swap);
    else if (from === undefined && !(list && swap.block >= BigInt(list.from) && swap.block <= BigInt(list.through))) ask.push(swap);
  }
  return { received, ask };
}
