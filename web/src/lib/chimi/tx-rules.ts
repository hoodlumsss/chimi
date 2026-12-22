import type { Hash, PublicClient, ReplacementReason, TransactionReceipt } from "viem";

/*
 * Waiting for a transaction. Every button that sends one on GIWA waits here (through `landed` in tx.ts), so the four
 * ways it can end are told apart the same way everywhere: it went through, it failed on-chain, the person cancelled it in
 * their wallet, or the node hasn't said. It takes the client to ask, so web/test/tx.test.ts can give it a small fake node.
 */

/**
 * The wallet sent it, but the node wouldn't say what became of it. It may still go through, so it is not a failure: the
 * page says so, links to the explorer, and clears what was typed so a second press isn't a second trade.
 */
export class NotConfirmed extends Error {
  hash: Hash;
  constructor(hash: Hash) {
    super("Sent, not confirmed yet. Check it on the explorer before you send it again.");
    this.name = "NotConfirmed";
    this.hash = hash;
  }
}

export const CANCELLED = "You cancelled it in your wallet.";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * The receipt of a transaction that went through. `failed` is what to say when it landed but reverted.
 *
 * The hash to show or send on afterwards is the receipt's: a transaction sped up in the wallet lands under a new one.
 */
export async function waitForTx(
  client: Pick<PublicClient, "waitForTransactionReceipt">,
  hash: Hash,
  failed: string,
  { giveUpMs = 90_000, pollMs = 1_000 }: { giveUpMs?: number; pollMs?: number } = {},
): Promise<TransactionReceipt> {
  const until = Date.now() + giveUpMs;
  let replaced: ReplacementReason | undefined;
  let receipt: TransactionReceipt | undefined;
  while (!receipt) {
    const left = until - Date.now();
    if (left <= 0) throw new NotConfirmed(hash);
    receipt = await client
      .waitForTransactionReceipt({
        hash,
        timeout: left,
        // GIWA makes a block a second; asking that often, with short retries, is what makes a trade feel instant.
        pollingInterval: pollMs,
        retryCount: 3,
        retryDelay: Math.min(pollMs, 400),
        onReplaced: (by) => {
          replaced = by.reason;
        },
      })
      // A node that refuses to answer says nothing about the transaction, so it is asked again until time runs out.
      .catch(() => pause(Math.min(pollMs, Math.max(0, until - Date.now()))).then(() => undefined));
  }
  // Another transaction took this one's place. Sped up ("repriced") it is still the same trade; anything else isn't.
  if (replaced === "cancelled" || replaced === "replaced") throw new Error(CANCELLED);
  if (receipt.status !== "success") throw new Error(failed);
  return receipt;
}
