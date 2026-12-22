// npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import type { EIP1193Provider } from "viem";
import { moveToChain, saidNo, type ChainToAdd } from "../src/lib/chimi/wallets.ts";

const GIWA: ChainToAdd = { chainId: "0x164ce", chainName: "GIWA Sepolia", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://rpc.example"] };

/** A wallet that answers each method with what is thrown here, or with null. */
function wallet(errors: Record<string, unknown>) {
  const asked: string[] = [];
  const provider = {
    request: async ({ method }: { method: string }) => {
      asked.push(method);
      if (method in errors) throw errors[method];
      return null;
    },
  } as unknown as EIP1193Provider;
  return { provider, asked };
}

test("a No is found however deep it was wrapped", () => {
  assert.equal(saidNo({ code: 4001 }), true);
  assert.equal(saidNo(new Error("outer", { cause: { code: 4001 } })), true);
  assert.equal(saidNo({ code: 4902 }), false);
  assert.equal(saidNo(new Error("User rejected")), false, "only the wallet's own code counts");
  assert.equal(saidNo(undefined), false);
});

test("saying No to the network switch ends there", async () => {
  const { provider, asked } = wallet({ wallet_switchEthereumChain: { code: 4001, message: "User rejected the request." } });
  await assert.rejects(moveToChain(provider, GIWA), { message: "You cancelled the network switch in your wallet." });
  assert.deepEqual(asked, ["wallet_switchEthereumChain"], "no second box asking to add the network");
});

test("any other error offers to add the network, since wallets report an unknown one with different codes", async () => {
  for (const code of [4902, -32603, undefined]) {
    const { provider, asked } = wallet({ wallet_switchEthereumChain: { code, message: "Unrecognized chain ID." } });
    await moveToChain(provider, GIWA);
    assert.deepEqual(asked, ["wallet_switchEthereumChain", "wallet_addEthereumChain"]);
  }
});

test("a No to adding it ends there too", async () => {
  const { provider } = wallet({ wallet_switchEthereumChain: { code: 4902 }, wallet_addEthereumChain: { code: 4001 } });
  await assert.rejects(moveToChain(provider, GIWA), { message: "You cancelled the network switch in your wallet." });
});
