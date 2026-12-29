import type { Address, Hex } from "viem";
import { giwaChain } from "@/lib/chimi/chain";
import { everyLog } from "@/lib/chimi/explorer-rules";

/** A log as the chain's Blockscout explorer writes it. */
export type ExplorerLog = {
  blockNumber: Hex;
  timeStamp: Hex;
  data: Hex;
  topics: (Hex | null)[];
  transactionHash: Hex;
  logIndex: Hex;
};

/** Every log for one event on one address between two blocks, from the chain's explorer. `topic2` or `topic1` narrows it further. */
export function readExplorerLogs(address: Address, topic0: Hex, fromBlock: bigint, toBlock: bigint | "latest", topic2?: Hex, topic1?: Hex): Promise<ExplorerLog[]> {
  const narrowed = `${topic1 ? `&topic1=${topic1}&topic0_1_opr=and` : ""}${topic2 ? `&topic2=${topic2}&topic0_2_opr=and` : ""}${topic1 && topic2 ? "&topic1_2_opr=and" : ""}`;
  return everyLog(async (from) => {
    const url = `${giwaChain.blockExplorers.default.url}/api?module=logs&action=getLogs&address=${address}&topic0=${topic0}${narrowed}&fromBlock=${from}&toBlock=${toBlock}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`explorer ${res.status}`);
    const body = (await res.json()) as { message?: string; result?: ExplorerLog[] | string };
    if (Array.isArray(body.result)) return body.result;
    if (body.message && /no (records|logs) found/i.test(body.message)) return [];
    throw new Error(body.message || "explorer error");
  }, fromBlock);
}
