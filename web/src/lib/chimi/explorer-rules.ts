/*
 * Reading a long list of logs from the chain's explorer. It answers with at most 1,000 logs, oldest first, and takes
 * no notice of a page number: page 2 is page 1 over again. So after a full answer it is asked again from the last
 * block that answer reached. The cut can fall inside that block, so the block is read twice and what both answers
 * hold is kept once. Pure, so it's tested on its own (web/test/explorer.test.ts).
 */

/** The most logs the explorer puts in one answer. */
export const LOG_CAP = 1_000;
/** How many times it is asked before giving up, so a very busy address can't keep a page waiting for good. */
export const MAX_ASKS = 30;

/** What tells one log from another, and where it sits. Numbers as the explorer writes them, in hex. */
export type LogPlace = { blockNumber: string; transactionHash: string; logIndex: string };

/** Every log from `fromBlock` on, where `ask` is one request to the explorer. Throws rather than return part of the list. */
export async function everyLog<L extends LogPlace>(ask: (fromBlock: bigint) => Promise<L[]>, fromBlock: bigint): Promise<L[]> {
  const found = new Map<string, L>();
  let from = fromBlock;
  for (let i = 0; i < MAX_ASKS; i++) {
    const rows = await ask(from);
    for (const log of rows) {
      const key = `${log.transactionHash}:${log.logIndex}`;
      if (!found.has(key)) found.set(key, log);
    }
    if (rows.length < LOG_CAP) return [...found.values()];
    const first = BigInt(rows[0]!.blockNumber);
    const last = BigInt(rows[rows.length - 1]!.blockNumber);
    // Asking again only helps when the list runs oldest first and this answer got somewhere.
    if (last <= from || first > last) throw new Error("the explorer can't list these logs any further");
    from = last;
  }
  throw new Error("too many logs for the explorer window");
}
