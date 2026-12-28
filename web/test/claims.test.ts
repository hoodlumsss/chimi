import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Address, type Hex, type Log } from "viem";
import { claimedBy, claimedTotal } from "../src/lib/chimi/claim-rules.ts";

const WETH: Address = "0x4200000000000000000000000000000000000006";
const LOCKER: Address = "0x17f10B74f695e1EA1AA0f4c09B722468F82De6A4";
const OTHER_LOCKER: Address = "0xDCd1fbdc13B1EDa41Bd093b8b8dD14Bc145717F2";
const ME: Address = "0x1111111111111111111111111111111111111111";
const PLATFORM: Address = "0x2222222222222222222222222222222222222222";
const POOL: Address = "0x3333333333333333333333333333333333333333";
const COIN: Address = "0x4444444444444444444444444444444444444444";

const abi = parseAbi([
  "event PaidInEth(address indexed to, uint256 amount)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event FeesCollected(uint256 indexed tokenId, address indexed to, uint256 amount0, uint256 amount1)",
]);

let n = 0;
function log(address: Address, topics: Hex[], data: Hex): Log {
  return {
    address,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockHash: `0x${"0".repeat(64)}`,
    blockNumber: 1n,
    logIndex: n++,
    transactionHash: `0x${"0".repeat(64)}`,
    transactionIndex: 0,
    removed: false,
  };
}
const amount = (wei: bigint) => encodeAbiParameters([{ type: "uint256" }], [wei]);
const paidInEth = (locker: Address, to: Address, wei: bigint) => log(locker, encodeEventTopics({ abi, eventName: "PaidInEth", args: { to } }) as Hex[], amount(wei));
const transfer = (token: Address, from: Address, to: Address, wei: bigint) =>
  log(token, encodeEventTopics({ abi, eventName: "Transfer", args: { from, to } }) as Hex[], amount(wei));
const collected = (locker: Address, wei: bigint) =>
  log(
    locker,
    encodeEventTopics({ abi, eventName: "FeesCollected", args: { tokenId: 1n, to: PLATFORM } }) as Hex[],
    encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [wei, 0n]),
  );

test("a plain wallet's claim arrives as ETH, with nothing left to unwrap", () => {
  // The sweep as an upgraded locker logs it: the pool pays the locker, which unwraps and pays ETH.
  const logs = [transfer(WETH, POOL, LOCKER, 1_000n), paidInEth(LOCKER, ME, 700n), paidInEth(LOCKER, PLATFORM, 300n), collected(LOCKER, 1_000n)];
  const got = claimedBy(logs, ME, WETH, [LOCKER]);
  assert.deepEqual(got, { eth: 700n, wrapped: 0n });
  assert.equal(claimedTotal(got), 700n);
});

test("a locker from before, or a wallet that is a contract, pays wrapped ETH that is still to be unwrapped", () => {
  const logs = [transfer(WETH, POOL, LOCKER, 1_000n), transfer(WETH, LOCKER, ME, 700n), transfer(WETH, LOCKER, PLATFORM, 300n), collected(LOCKER, 1_000n)];
  assert.deepEqual(claimedBy(logs, ME, WETH, [LOCKER]), { eth: 0n, wrapped: 700n });
});

test("a claim that pays other wallets pays this one nothing", () => {
  const logs = [transfer(WETH, POOL, LOCKER, 1_000n), paidInEth(LOCKER, PLATFORM, 300n), transfer(WETH, LOCKER, PLATFORM, 700n)];
  assert.deepEqual(claimedBy(logs, ME, WETH, [LOCKER]), { eth: 0n, wrapped: 0n });
});

test("several coins in one sweep add up, and a wallet that is creator and platform gets both shares", () => {
  const logs = [paidInEth(LOCKER, ME, 700n), paidInEth(LOCKER, ME, 300n), paidInEth(LOCKER, ME, 1_400n), paidInEth(LOCKER, PLATFORM, 600n)];
  assert.deepEqual(claimedBy(logs, ME, WETH, [LOCKER]), { eth: 2_400n, wrapped: 0n });
});

test("only the swept lockers and wrapped ETH count", () => {
  const logs = [
    // An event of the same shape from a contract that isn't one of the lockers swept.
    paidInEth(OTHER_LOCKER, ME, 5_000n),
    paidInEth(COIN, ME, 5_000n),
    // The coin side of the fees, and wrapped ETH that came from somewhere else.
    transfer(COIN, LOCKER, ME, 9_000n),
    transfer(WETH, POOL, ME, 9_000n),
    paidInEth(LOCKER, ME, 700n),
    transfer(WETH, LOCKER, ME, 20n),
  ];
  assert.deepEqual(claimedBy(logs, ME, WETH, [LOCKER]), { eth: 700n, wrapped: 20n });
  assert.deepEqual(claimedBy(logs, ME, WETH, [LOCKER, OTHER_LOCKER]), { eth: 5_700n, wrapped: 20n });
});

test("addresses match whatever their case", () => {
  const logs = [paidInEth(LOCKER, ME, 700n), transfer(WETH, LOCKER, ME, 20n)];
  const lower = (a: Address) => a.toLowerCase() as Address;
  assert.deepEqual(claimedBy(logs, lower(ME), lower(WETH), [lower(LOCKER)]), { eth: 700n, wrapped: 20n });
});

test("logs it doesn't know are passed over", () => {
  assert.deepEqual(claimedBy([collected(LOCKER, 1_000n)], ME, WETH, [LOCKER]), { eth: 0n, wrapped: 0n });
  assert.deepEqual(claimedBy([], ME, WETH, [LOCKER]), { eth: 0n, wrapped: 0n });
});
