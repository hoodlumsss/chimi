# The Earn page

`/earn` lets a wallet put USDC into Mulle's vault on GIWA and take it out again. Mulle runs the vault. Chimi holds no money, has no key in it and adds no fee.

The vault has two parts. **Senior** is paid a fixed rate first. **Junior** gets what is left and takes every loss first.

## Chimi's share tokens

People deposit through Chimi's own share tokens, one for each part. Mulle made them, and they are what counts a deposit as Chimi's. They are listed in `web/src/lib/chimi/network-rules.ts`, under GIWA Sepolia's `earn`:

| Part | Token | Address |
| --- | --- | --- |
| Senior | cMBS | `0x5D5e05b1fE0D5FA11E4C6Adf51C2B28478F213A1` |
| Junior | cMBJ | `0xF63386506cB3bed68959BfEf58460b5E328101aD` |

Having both opens deposits and adds the Earn tab under DEX, the footer link, the search entry and the docs section. To close the page again, take both `token`s out: `/earn` then shows the vault's live numbers with deposits off, and nothing links to it. With only one it stays closed, and a test fails.

People who already have money in the vault can't withdraw from a closed page, so don't close it while anyone holds these shares.

Before any deposit, withdrawal or claim, the page asks the token which vault it belongs to. If it isn't the one listed next to it, the page stays closed, so a swapped or mistyped address can't take money.

## Test USDC

The vault takes one test USDC, listed as `asset` in the same place. Other test USDC tokens don't work with it. Mulle's faucet (`asset.faucet`) gives a wallet a set amount of it once every 24 hours, and the page offers that to a wallet holding less. Leave `faucet` out on mainnet.

The faucet's amount and the vault's smallest request are Mulle's to set, and the page reads both from Mulle's contracts each time it loads, so a change needs no new build. On 2026-12-29 Mulle raised the smallest request from 10 to 25 USDC and cut the faucet from 1,000 to 50.

## How a deposit works

1. **Request.** The wallet approves the exact amount, then calls `requestDeposit` on Chimi's token. A request can't be cancelled.
2. **Settlement.** About once an hour Mulle sets the price and fills requests.
3. **Claim.** The wallet calls `deposit` on the token to get its shares.

Taking money out is the same with `requestRedeem` and `redeem`, usually ready at the second settlement. No approval is needed, since the token burns the caller's own shares.

The vault only lets in wallets with a Dojang from the issuer it accepts (on GIWA Sepolia, GIWA's testnet faucet Dojang), to deposit and to withdraw.

## What it doesn't do

- **Refunds.** If Mulle refunds a request instead of filling it, the money is claimed from Mulle's own contract. The page doesn't show that yet.
- **Region checks.** Mulle checks a visitor's region when its API approves a deposit. Wallets with a Dojang don't need that approval on GIWA Sepolia, so the check doesn't apply here. Mainnet's rules aren't set yet: agree them with Mulle first.
- **Deposits made elsewhere.** A request made on Mulle's site shows up here too. Claimed here, its shares arrive as Chimi's token, so they are withdrawn from here as well.

## Trying it on a local copy

```bash
anvil --fork-url https://sepolia-rpc.giwa.io --port 8660 --chain-id 91342 --auto-impersonate --retries 12
```

```bash
cd web && VITE_GIWA_RPC=http://127.0.0.1:8660 npm run dev
```

`VITE_EARN_TOKENS` is optional: `0xSenior,0xJunior` stands in for the two addresses, so any partner's tokens for the same vault will do. Settlement is done by Mulle, so on a copy it has to be imitated by marking the request filled in the Manager's storage.

GIWA's public node searches at most 10,000 blocks for events in one call and turns calls away when they arrive in a burst; the page looks for the last settlement in steps and retries a failed read within seconds.
