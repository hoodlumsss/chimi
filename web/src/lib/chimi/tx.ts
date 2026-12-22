import type { Address, Hash, WalletClient } from "viem";
import { erc20Abi, giwaChain } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { NotConfirmed, waitForTx } from "@/lib/chimi/tx-rules";

export { NotConfirmed } from "@/lib/chimi/tx-rules";

/** Waits for a transaction on GIWA and answers with its receipt; anything but going through is an error (tx-rules.ts). */
export const landed = (hash: Hash, failed: string) => waitForTx(publicClient, hash, failed);

/**
 * Lets `spender` move `amount` of this wallet's `token`, for the step that follows. Only that amount, never without limit,
 * and nothing is sent when an earlier approval still covers it. `then` says what didn't happen if the approval fails.
 */
export async function approveExactly({
  client,
  who,
  token,
  spender,
  amount,
  then,
  onAsk,
}: {
  client: WalletClient;
  who: Address;
  token: Address;
  spender: Address;
  amount: bigint;
  then: string;
  onAsk?: () => void;
}) {
  const allowed = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [who, spender] });
  if (allowed >= amount) return;
  onAsk?.();
  const hash = await client.writeContract({ account: who, chain: giwaChain, address: token, abi: erc20Abi, functionName: "approve", args: [spender, amount] });
  try {
    await landed(hash, `The approval failed on-chain, so ${then}.`);
  } catch (err) {
    // Pressing again is safe here: the approval is read again first, and nothing was traded.
    if (err instanceof NotConfirmed) throw new Error(`The approval isn’t confirmed yet, so ${then}. Try again in a moment.`);
    throw err;
  }
}
