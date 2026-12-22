/**
 * What a Swap log leaves out: who sent the transaction, and on some nodes when it happened. The points book and the
 * trade record both need the two for the same swaps, and GIWA's node limits how much it can be asked, so every answer is
 * remembered: the second reader, or another try after the node refused something, only asks for what is still missing.
 * (Each server process has its own memory, so another one can ask again.) Both readers stop at GIWA's "safe" head, so
 * nothing remembered here can be undone.
 *
 * Senders are asked for by transaction, many in one request. A GIWA block is some 50 KB with its transactions in it and
 * holds a swap or two, so it is only read whole when it has more than WHOLE_BLOCK_OVER of the transactions wanted.
 */
import type { PublicClient } from "viem";

type Client = Pick<PublicClient, "getBlock" | "getTransaction">;
type SwapLog = { blockNumber: bigint; logIndex: number; transactionHash: string; blockTimestamp?: bigint | null };

const WHOLE_BLOCK_OVER = 5;
/**
 * Questions asked for one stretch of the chain at most, all in one request. GIWA's public node answers some 70 to 95 in
 * one go and refuses the rest for a couple of seconds, and the reader's log reads count too. A busier stretch is cut
 * short there and the reader carries on from that block, so a long gap is worked through in steps the node can answer.
 */
export const ASKS_A_STEP = 60;
/** How many senders, and how many block times, are remembered; past it the ones read first are forgotten. */
const REMEMBERED = 50_000;

const senders = new Map<string, string>(); // by transaction hash, both lowercase
const times = new Map<bigint, number>(); // unix seconds, by block

function remember<K, V>(memory: Map<K, V>, key: K, value: V) {
  memory.set(key, value);
  if (memory.size > REMEMBERED) memory.delete(memory.keys().next().value!);
}

const asked = new Map<string, Promise<void>>();

/** Asks once, however many are waiting for the same answer. */
function once(key: string, ask: () => Promise<void>): Promise<void> {
  let job = asked.get(key);
  if (!job) {
    job = ask().finally(() => asked.delete(key));
    asked.set(key, job);
  }
  return job;
}

const askSender = (client: Client, hash: string) =>
  once(hash, async () => {
    const tx = await client.getTransaction({ hash: hash as `0x${string}` });
    remember(senders, hash, tx.from.toLowerCase());
  });

const askTime = (client: Client, number: bigint) =>
  once(`time:${number}`, async () => {
    const block = await client.getBlock({ blockNumber: number });
    remember(times, number, Number(block.timestamp));
  });

const askWhole = (client: Client, number: bigint, wanted: string[]) =>
  once(`block:${number}`, async () => {
    const block = await client.getBlock({ blockNumber: number, includeTransactions: true });
    remember(times, number, Number(block.timestamp));
    const from = new Map(block.transactions.map((t) => [t.hash.toLowerCase(), t.from.toLowerCase()]));
    for (const hash of wanted) if (!from.has(hash)) throw new Error(`block ${number} came back without ${hash}`);
    // All of them: the other reader can be waiting for this same answer with other swaps in mind.
    for (const [hash, sender] of from) remember(senders, hash, sender);
  });

/** When a block was made, in unix seconds. Null when the node doesn't answer. */
export const blockTime = (client: Client, number: number): Promise<number | null> =>
  times.has(BigInt(number))
    ? Promise.resolve(times.get(BigInt(number))!)
    : askTime(client, BigInt(number)).then(
        () => times.get(BigInt(number)) ?? null,
        () => null,
      );

/**
 * These swaps in chain order, each with its time, and its sender when `wantsSender` picks it. `logs` is every swap up to
 * block `to`; the answer's `to` is the block it got to, which is an earlier one when there was too much to ask in one
 * step, or when the node refused some of it: everything before the first swap without an answer still counts, so every
 * try gets further. Throws when not even the first swap was answered; the caller stops there and the next request
 * carries on.
 */
export async function swapFacts<L extends SwapLog>(client: Client, logs: readonly L[], wantsSender: (log: L) => boolean, to: number) {
  const sorted = [...logs].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
  const byBlock = new Map<bigint, L[]>();
  for (const log of sorted) byBlock.set(log.blockNumber, [...(byBlock.get(log.blockNumber) ?? []), log]);

  const asks: { block: bigint; ask: () => Promise<void> }[] = [];
  let end = to;
  for (const [number, list] of byBlock) {
    const wanted = [...new Set(list.filter(wantsSender).map((l) => l.transactionHash.toLowerCase()))].filter((hash) => !senders.has(hash));
    const whole = wanted.length > WHOLE_BLOCK_OVER;
    const next = whole ? [() => askWhole(client, number, wanted)] : wanted.map((hash) => () => askSender(client, hash));
    if (!whole && !times.has(number) && list.some((l) => l.blockTimestamp == null)) next.push(() => askTime(client, number));
    if (asks.length + next.length > ASKS_A_STEP) {
      end = Number(number) - 1;
      break;
    }
    asks.push(...next.map((ask) => ({ block: number, ask })));
  }
  const answers = await Promise.allSettled(asks.map(({ ask }) => ask()));
  // In chain order, so this is the first swap that can't be counted yet.
  const refused = answers.findIndex((a) => a.status === "rejected");
  if (refused >= 0) {
    if (asks[refused]!.block <= sorted[0]!.blockNumber) throw (answers[refused] as PromiseRejectedResult).reason;
    end = Number(asks[refused]!.block) - 1;
  }

  const swaps = sorted
    .filter((log) => log.blockNumber <= BigInt(end))
    .map((log) => {
      const time = log.blockTimestamp != null ? Number(log.blockTimestamp) : times.get(log.blockNumber);
      const sender = wantsSender(log) ? senders.get(log.transactionHash.toLowerCase()) : undefined;
      // Only if it was forgotten again in this very step. A swap is never passed on half read.
      if (time === undefined || (wantsSender(log) && !sender)) throw new Error(`lost what was read about ${log.transactionHash}`);
      return { log, time, sender };
    });
  return { swaps, to: end };
}
