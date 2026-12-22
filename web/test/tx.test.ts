// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicClient, http, type Hash } from "viem";
import { CANCELLED, NotConfirmed, waitForTx } from "../src/lib/chimi/tx-rules.ts";

const ME = "0x1111111111111111111111111111111111111111";
const POOL = "0x2222222222222222222222222222222222222222";
const SENT = `0x${"a1".repeat(32)}` as Hash;
const OTHER = `0x${"b2".repeat(32)}` as Hash;
const FAILED = "The buy failed on-chain, so nothing was bought.";

type Tx = { hash: Hash; to: string; value: string; input: string };
const buy: Tx = { hash: SENT, to: POOL, value: "0xde0b6b3a7640000", input: "0x04e45aaf" };

/**
 * A small GIWA node for viem's own client: a chain that makes a block at every question about its height. `lands` says
 * which transaction gets into which block and whether it went through; `refuse` answers the first so many reads with an
 * error, as a rate-limited node does.
 */
async function node({ lands, block = 3, status = "0x1", refuse = 0 }: { lands?: Tx; block?: number; status?: "0x1" | "0x0"; refuse?: number }) {
  let head = 0;
  let refused = 0;
  const hex = (n: number) => `0x${n.toString(16)}`;
  const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  const full = (tx: Tx, at: number | null) => ({
    ...tx,
    from: ME,
    nonce: "0x7",
    gas: "0x5208",
    gasPrice: "0x1",
    maxFeePerGas: "0x1",
    maxPriorityFeePerGas: "0x1",
    type: "0x2",
    chainId: "0x1",
    accessList: [],
    v: "0x0",
    r: hash(1),
    s: hash(1),
    blockNumber: at === null ? null : hex(at),
    blockHash: at === null ? null : hash(at),
    transactionIndex: at === null ? null : "0x0",
  });
  const landed = () => lands !== undefined && head >= block;
  const answer = (method: string, params: unknown[]): unknown => {
    if (method === "eth_blockNumber") return hex(++head);
    if (method === "eth_getTransactionByHash") {
      if (landed() && params[0] === lands!.hash) return full(lands!, block);
      // The one that was sent waits in the pool until something with its nonce lands.
      return params[0] === SENT && !landed() ? full(buy, null) : null;
    }
    if (method === "eth_getTransactionReceipt") {
      if (!landed() || params[0] !== lands!.hash) return null;
      return {
        transactionHash: lands!.hash,
        from: ME,
        to: lands!.to,
        status,
        blockNumber: hex(block),
        blockHash: hash(block),
        transactionIndex: "0x0",
        gasUsed: "0x5208",
        cumulativeGasUsed: "0x5208",
        effectiveGasPrice: "0x1",
        contractAddress: null,
        logs: [],
        logsBloom: `0x${"0".repeat(512)}`,
        type: "0x2",
      };
    }
    if (method === "eth_getBlockByNumber") {
      const at = Number(params[0]);
      return { number: hex(at), hash: hash(at), timestamp: "0x1", gasLimit: "0x1", gasUsed: "0x1", size: "0x1", difficulty: "0x0", transactions: lands && at >= block ? [full(lands, block)] : [] };
    }
    throw new Error(`the fake node doesn't know ${method}`);
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      if (refused < refuse) {
        refused++;
        res.writeHead(429).end("Too many requests");
        return;
      }
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result: answer(method, params) }));
    });
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const { port } = server.address() as AddressInfo;
  return {
    client: createPublicClient({ transport: http(`http://127.0.0.1:${port}`, { retryCount: 0 }) }),
    refused: () => refused,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

const quick = { giveUpMs: 5_000, pollMs: 20 };

test("a transaction that lands answers with its receipt", async (t) => {
  const { client, close } = await node({ lands: buy });
  t.after(close);
  const receipt = await waitForTx(client, SENT, FAILED, quick);
  assert.equal(receipt.transactionHash, SENT);
  assert.equal(receipt.status, "success");
});

test("one that lands but reverts is an error, in the words of the button that sent it", async (t) => {
  const { client, close } = await node({ lands: buy, status: "0x0" });
  t.after(close);
  await assert.rejects(waitForTx(client, SENT, FAILED, quick), { message: FAILED });
});

test("one cancelled in the wallet is not a success, though the empty transaction in its place is", async (t) => {
  const { client, close } = await node({ lands: { hash: OTHER, to: ME, value: "0x0", input: "0x" } });
  t.after(close);
  await assert.rejects(waitForTx(client, SENT, FAILED, quick), { message: CANCELLED });
});

test("nor is one that lost its place to something else", async (t) => {
  const { client, close } = await node({ lands: { hash: OTHER, to: ME, value: "0x5", input: "0x1234" } });
  t.after(close);
  await assert.rejects(waitForTx(client, SENT, FAILED, quick), { message: CANCELLED });
});

test("one sped up in the wallet goes on under its new hash", async (t) => {
  const { client, close } = await node({ lands: { ...buy, hash: OTHER } });
  t.after(close);
  const receipt = await waitForTx(client, SENT, FAILED, quick);
  assert.equal(receipt.transactionHash, OTHER);
});

test("sped up and then reverted is still a failure", async (t) => {
  const { client, close } = await node({ lands: { ...buy, hash: OTHER }, status: "0x0" });
  t.after(close);
  await assert.rejects(waitForTx(client, SENT, FAILED, quick), { message: FAILED });
});

test("a node that refuses to answer for a while is asked again, not read as a failure", async (t) => {
  const { client, close, refused } = await node({ lands: buy, block: 1, refuse: 12 });
  t.after(close);
  const receipt = await waitForTx(client, SENT, FAILED, quick);
  assert.equal(receipt.transactionHash, SENT);
  assert.equal(refused(), 12, "it had to get past every refusal");
});

test("with no answer in time it is sent but not confirmed, and says which transaction to look up", async (t) => {
  const waiting = await node({});
  const silent = await node({ lands: buy, refuse: Infinity });
  t.after(waiting.close);
  t.after(silent.close);
  for (const { client } of [waiting, silent]) {
    await assert.rejects(waitForTx(client, SENT, FAILED, { giveUpMs: 300, pollMs: 20 }), (err: unknown) => {
      assert.ok(err instanceof NotConfirmed);
      assert.equal(err.hash, SENT);
      assert.match(err.message, /^Sent, not confirmed yet/);
      return true;
    });
  }
});
