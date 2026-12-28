import { isAddressEqual, parseAbi, parseEventLogs, type Address, type Log } from "viem";

/*
 * What a fee claim paid the wallet that sent it, read from the claim's own receipt so nothing has to be read after the
 * claim has gone through. A locker pays a creator's share of the ETH side in one of two ways:
 *
 * - as ETH, when the wallet is a plain one. The locker logs PaidInEth for it, and the money is already spendable.
 * - as wrapped ETH, when the wallet is a contract, or on a locker from before it paid ETH. That shows as wrapped ETH's own
 *   Transfer from the locker, and it takes a second confirmation to turn into ETH.
 */

const paidAbi = parseAbi([
  "event PaidInEth(address indexed to, uint256 amount)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export type Claimed = {
  /** Arrived as ETH. */
  eth: bigint;
  /** Arrived as wrapped ETH, still to be unwrapped. */
  wrapped: bigint;
};

/** What `who` received from these lockers in one receipt's logs. */
export function claimedBy(logs: Log[], who: Address, weth: Address, lockers: readonly Address[]): Claimed {
  const fromLocker = (a: Address) => lockers.some((l) => isAddressEqual(l, a));
  let eth = 0n;
  let wrapped = 0n;
  for (const log of parseEventLogs({ abi: paidAbi, logs })) {
    if (log.eventName === "PaidInEth") {
      if (fromLocker(log.address) && isAddressEqual(log.args.to, who)) eth += log.args.amount;
    } else if (isAddressEqual(log.address, weth) && fromLocker(log.args.from) && isAddressEqual(log.args.to, who)) {
      wrapped += log.args.value;
    }
  }
  return { eth, wrapped };
}

/** The two together: what the claim was worth to the wallet. */
export const claimedTotal = (c: Claimed) => c.eth + c.wrapped;
