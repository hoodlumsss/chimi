# The Earn page

`/earn` lets a wallet put USDC into Mulle's vault on GIWA and take it out again. Mulle runs the vault. Chimi holds no money, has no key in it and adds no fee.

The vault has two parts. **Senior** is paid a fixed rate first. **Junior** gets what is left and takes every loss first.

## Switching it on

The page is closed until Mulle has made Chimi's own share tokens. Until then `/earn` shows the vault's live numbers with deposits off, and nothing on the site links to it.

When Mulle sends the two token addresses, add them in `web/src/lib/chimi/network-rules.ts`, under GIWA Sepolia's `earn`:

```ts
tranches: [
  { key: "senior", …, token: "0x…" },
  { key: "junior", …, token: "0x…" },
],
```

That opens deposits and adds the Earn tab under DEX, the footer link, the search entry and the docs section. Both are needed: with only one, the page stays closed, and a test fails.

Before any deposit, withdrawal or claim, the page asks the token which vault it belongs to. If it isn't the one listed next to it, the page stays closed, so a swapped or mistyped address can't take money.

If there is a faucet for the vault's USDC, put it in `asset.getUrl` and the page offers it to a wallet with none.

## How a deposit works

1. **Request.** The wallet approves the exact amount, then calls `requestDeposit` on Chimi's token. A request can't be cancelled.
2. **Settlement.** About once an hour Mulle sets the price and fills requests.
3. **Claim.** The wallet calls `deposit` on the token to get its shares.

Taking money out is the same with `requestRedeem` and `redeem`, usually ready at the second settlement. No approval is needed, since the token burns the caller's own shares.

The vault only lets in wallets with a Dojang from the issuer it accepts (on GIWA Sepolia, GIWA's testnet faucet Dojang), to deposit and to withdraw.

## What it doesn't do

- **Refunds.** If Mulle refunds a request instead of filling it, the money is claimed from Mulle's own contract. The page doesn't show that yet.
- **Region checks.** Mulle's own site and API check a visitor's region. This page calls the contracts directly, so that check doesn't run here. Agree with Mulle what it needs before mainnet.
- **Deposits made elsewhere.** A request made on Mulle's site shows up here too. Claimed here, its shares arrive as Chimi's token, so they are withdrawn from here as well.

## Trying it on a local copy

```bash
anvil --fork-url https://sepolia-rpc.giwa.io --port 8660 --chain-id 91342 --auto-impersonate --retries 12
```

```bash
cd web && VITE_GIWA_RPC=http://127.0.0.1:8660 VITE_EARN_TOKENS=0xSenior,0xJunior npm run dev
```

`VITE_EARN_TOKENS` stands in for the two addresses, so any partner's tokens for the same vault will do. Settlement is done by Mulle, so on a copy it has to be imitated by marking the request filled in the Manager's storage.

GIWA's public node searches at most 10,000 blocks for events in one call and turns calls away when they arrive in a burst; the page looks for the last settlement in steps and retries a failed read within seconds.
