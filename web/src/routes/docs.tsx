import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useTabTitle } from "@/lib/chimi/tab-title";
import type { Address } from "viem";
import bundledDeployment from "../../public/deployments.json";
import { giwaChain, launchDex, type Deployment } from "@/lib/chimi/chain";
import { EARN, EARN_OPEN } from "@/lib/chimi/earn";
import { bpsLabel, hasFeeChoice, hasHolderRewards, hasHookLaunches, hasLaunchOptions, splitFor, type FeeSplit } from "@/lib/chimi/fee-split";
import { maxHolderBps } from "@/lib/chimi/fee-rules";
import { ANTI_SNIPE_MAX, ANTI_SNIPE_START_BPS, fallLabel, keptLabel } from "@/lib/chimi/launch-rules";
import { HOOK_FEE_BPS, HOOK_SNIPE_START_BPS } from "@/lib/chimi/hook-rules";
import { DOJANG_URL } from "@/lib/chimi/identity";
import { feeLabel, shortAddr } from "@/lib/chimi/market";
import { DAILY_POOL, LEAD_SHARE, LEAGUES, MIN_TRADE_ETH } from "@/lib/chimi/points-rules";
import { MAX_MEMBERS, REQUEST_DAYS } from "@/lib/chimi/house-rules";
import { MAX_LENGTH } from "@/lib/chimi/comment-rules";
import { IconExternal } from "@/components/chimi/icons";
import { useChimi } from "@/components/chimi/provider";
import { CopyButton, PageHead } from "@/components/chimi/ui";
import { NETWORK } from "@/lib/chimi/network";
import { pageMeta } from "@/lib/chimi/share-rules";

/**
 * How Chimi works, on one page: a short section per part of the app, with the numbers read from the same rules and
 * deployment the app runs on, so the page can't drift from what the contracts and the app do.
 */
export const Route = createFileRoute("/docs")({
  head: () => ({ meta: pageMeta("docs", NETWORK.name, NETWORK.l1?.name) }),
  component: Docs,
});

const explorer = giwaChain.blockExplorers.default.url;

const SECTIONS: [id: string, title: string][] = [
  ["start", "What Chimi is"],
  ["launch", "Launching a coin"],
  ["trade", "Trading"],
  ["anti-snipe", "Anti-snipe"],
  ["fees", "Fees"],
  ["burns", "Burns"],
  ["holder-rewards", "Rewards to holders"],
  ["creators", "Creator rewards"],
  ["streams", "Live streams"],
  ["points", "Points and leagues"],
  ["houses", "Houses"],
  ["social", "Following and posts"],
  ["dojang", "Dojang and up.id"],
  ["liquidity", "Liquidity"],
  ["earn", "Earn"],
  ["contracts", "Contracts"],
  ["risks", "Risks"],
];

/** The sections on this deployment's page: "Rewards to holders" and "Anti-snipe" only once the pad offers them, "Earn"
 *  once it's open. */
const sectionsFor = (d: Deployment | null | undefined) =>
  SECTIONS.filter(([id]) => (id !== "holder-rewards" || (!!d && hasHolderRewards(d))) && (id !== "anti-snipe" || (!!d && hasLaunchOptions(d))) && (id !== "earn" || EARN_OPEN));

function Docs() {
  // The deployment the app fetches at runtime, or until it has come (and on the server, so the page is sent whole) the
  // copy bundled with this build: the same file.
  const deployment = useChimi().deployment ?? (bundledDeployment as Deployment);
  const active = useActiveSection();
  const now: FeeSplit | null = deployment ? splitFor(deployment) : null;
  // With the fee choice a creator picks one of two splits at launch: burning their coin (the default) or not.
  const choice = !!deployment && hasFeeChoice(deployment);
  const plain: FeeSplit | null = deployment && choice ? splitFor(deployment, false, false) : null;
  // With holder rewards (ChimiPadV4) there are two boxes, so four splits; both boxes are the default.
  const rewards = !!deployment && hasHolderRewards(deployment);
  // Where the creator picks the holders' share (ChimiPadV5), any whole percent of their side: a few examples.
  const options = !!deployment && hasLaunchOptions(deployment);
  // Where new coins launch through Chimi's hook (Uniswap v4), the pool, the lock and anti-snipe work differently.
  const hooked = !!deployment && hasHookLaunches(deployment);
  const splits: [string, FeeSplit][] =
    deployment && options
      ? [
          ["10% to holders and the burn (where the form starts)", splitFor(deployment, true, 1_000)],
          ["25% to holders and the burn", splitFor(deployment, true, 2_500)],
          ["Everything to holders, with the burn", splitFor(deployment, true, maxHolderBps(true))],
          ["Everything to holders, no burn", splitFor(deployment, false, maxHolderBps(false))],
          ["No holder rewards, with the burn", splitFor(deployment, true, 0)],
          ["No holder rewards, no burn", splitFor(deployment, false, 0)],
        ]
      : deployment && rewards
      ? [
          ["Both boxes (the default)", splitFor(deployment, true, true)],
          ["Rewards to holders only", splitFor(deployment, false, true)],
          ["Burn only", splitFor(deployment, true, false)],
          ["Neither", splitFor(deployment, false, false)],
        ]
      : deployment && choice && now && plain
        ? [
            ["Burns itself (the default)", now],
            ["Doesn't burn itself", plain],
          ]
        : [];
  const flywheel = !!deployment?.flywheel;
  const dex = deployment ? launchDex(deployment) : null;
  const fee = now ? feeLabel(now.fee) : "";

  useTabTitle("Docs · Chimi");

  return (
    <main className="page pt-4 pb-16">
      <PageHead eyebrow="Docs" title="How Chimi works">
        Chimi is a launchpad on GIWA. Every coin goes straight into a locked Uniswap pool, so it trades from the first block, with no bonding curve to fill.
      </PageHead>

      {/* A phone gets the sections as a row of chips that scrolls sideways. */}
      <nav aria-label="Sections" className="docs-chips mt-6 lg:hidden">
        {sectionsFor(deployment).map(([id, title]) => (
          <a key={id} href={`#${id}`} className={`chip h-8 shrink-0 px-3 text-[13px] ${active === id ? "text-fg" : "text-muted"}`} aria-current={active === id ? "true" : undefined}>
            {title}
          </a>
        ))}
      </nav>

      <div className="mt-6 grid grid-cols-1 gap-8 lg:mt-10 lg:grid-cols-[210px_minmax(0,1fr)]">
        <nav aria-label="Sections" className="hidden lg:block">
          <ul className="sticky top-24 grid gap-0.5">
            {sectionsFor(deployment).map(([id, title]) => (
              <li key={id}>
                <a href={`#${id}`} aria-current={active === id ? "true" : undefined} className="docs-toc">
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="grid min-w-0 gap-5">
          <Section id="start" title="What Chimi is">
            <P>
              A launch is one transaction. It mints a billion coins and puts all of them into a {hooked ? "Uniswap v4 pool run by Chimi's hook" : "Uniswap v3 pool"}{" "}
              against wrapped ETH, then locks that liquidity.
              From then on the pool is the market: buys and sales go straight through it, at its price, and there is no curve to graduate from or migration
              later.
            </P>
            <Facts
              rows={[
                ["Network", `${NETWORK.name} (${NETWORK.testnet ? "testnet, " : ""}chain ${NETWORK.id})`],
                ["Quote", "Wrapped ETH"],
                ["Supply", "1,000,000,000 per coin"],
                ["Trading fee", now ? `${fee} on every buy and sell, paid to the pool` : "Paid to the pool on every trade"],
                ["Transfer tax", "None. Sending coins between wallets is free"],
              ]}
            />
            {NETWORK.testnet ? (
              <P>
                Test ETH for {NETWORK.name} comes from GIWA's faucets. Everything here runs on the testnet, so nothing on it has real-money value.
              </P>
            ) : null}
            {NETWORK.l1 ? (
              <P>
                ETH on {NETWORK.l1.name} comes over on the{" "}
                <Link to="/bridge" className="docs-link">
                  Bridge
                </Link>{" "}
                page: one transaction through GIWA's own bridge, to the same address, usually there within a few minutes. Chimi adds no fee to it. Going back to{" "}
                {NETWORK.l1.name} takes about 7 days on any native bridge, so that way goes through GIWA's bridge app.
              </P>
            ) : null}
          </Section>

          <Section id="launch" title="Launching a coin">
            <List
              items={[
                <>Pick a name, a ticker and a picture, and optionally a first buy that goes through in the same transaction.</>,
                ...(deployment?.creatorLock
                  ? [
                      <>
                        You can <b>lock your first buy</b>: it goes straight from the pool into a public lock in the launch transaction, so you never hold it
                        unlocked. Nothing unlocks before the cliff you pick, then it releases evenly over the vesting period (four years at most in all). Only you
                        can claim it, and you can push a lock later but never shorten it. The coin shows a "Dev locked" tag, and every lock is on the{" "}
                        <Link to="/locks" className="docs-link">
                          Locks
                        </Link>{" "}
                        page.
                      </>,
                    ]
                  : []),
                <>The coin opens at about a $2,000 market cap (it moves with the ETH price). There is no launch fee today, only gas.</>,
                ...(choice && now && plain
                  ? [
                      <>
                        Choose whether the coin burns itself: <b>10% of its ETH fees buy it back and burn it</b>. It's ticked to start with. Ticked, the creator's
                        share is {bpsLabel(now.creatorBps)}; unticked, {bpsLabel(plain.creatorBps)}. The choice is written into the coin's lock and can't be
                        changed later.
                      </>,
                    ]
                  : []),
                ...(options
                  ? [
                      <>
                        Set <b>how much of the fees the coin's holders earn</b>: drag the fee bar from nothing up to everything that would be yours (
                        {bpsLabel(maxHolderBps(true))} with the burn, {bpsLabel(maxHolderBps(false))} without). The platform's share and the CHIMI burn don't move.
                      </>,
                      <>
                        Optionally switch on <b>anti-snipe</b> for up to {fallLabel(ANTI_SNIPE_MAX)}, so bots can't take the supply in the first seconds. See{" "}
                        <a href="#anti-snipe" className="docs-link">
                          Anti-snipe
                        </a>
                        .
                      </>,
                    ]
                  : []),
                <>
                  Its pool charges {now ? fee : "a fee"} on every buy and sell. That is the whole cost of a trade: the coin itself has no tax.
                </>,
                hooked ? (
                  <>
                    The launch liquidity is locked for good: nobody, the platform included, can ever pull it. Anyone may add liquidity of their own beside
                    it and take that out again. Coins launched before the hook sit in Uniswap v3 pools locked for 100 years.
                  </>
                ) : (
                  <>The liquidity is locked for 100 years. Nobody can pull it during the lock; after it, the platform could reclaim it.</>
                ),
                ...(hooked
                  ? [
                      <>
                        For a new coin's first minute no wallet can hold more than a small share of the supply (1% today), so one buyer can't take the launch.
                        The creator's first buy is not counted.
                      </>,
                    ]
                  : []),
              ]}
            />
            <P>
              <Link to="/launch" className="docs-link">
                Launch a coin
              </Link>
            </P>
          </Section>

          <Section id="trade" title="Trading">
            <List
              items={[
                <>
                  <b>Buy and sell</b> on any coin's page or on Swap. The panel shows the exact amount the pool would pay, worked out by running the swap as a
                  call first, and a minimum received that your slippage setting protects.
                </>,
                <>
                  <b>Sales pay ETH</b> in one transaction: the pool's wrapped ETH is unwrapped on the way out. A sale asks for an
                  approval first, for just the amount you sell, and the minimum you receive is fixed before that approval is sent.
                </>,
                <>
                  <b>Quick buy</b> spends one amount, chosen once above the board or the feed, with a single confirmation in your wallet. It sets the minimum
                  received 2% under the pool's answer, so a big price move makes it fail rather than overpay.
                </>,
                <>A trade that would move a small pool a lot says so before you send it.</>,
                <>
                  If the network can't confirm a transaction within about a minute and a half, the page says "Sent, not confirmed yet" with a link to the
                  explorer. Check it there before you send it again.
                </>,
              ]}
            />
          </Section>

          {options ? (
            <Section id="anti-snipe" title="Anti-snipe">
              {hooked ? (
                <>
                  <P>
                    A creator can switch on anti-snipe at launch, for anything up to {fallLabel(ANTI_SNIPE_MAX)}. While it runs, part of the ETH a buy spends is an
                    early-buy fee that never reaches the pool. It starts at {bpsLabel(HOOK_SNIPE_START_BPS - HOOK_FEE_BPS)} the moment the coin launches
                    and falls in a straight line to nothing, so a bot that buys in the first second gets coins for about 1% of its ETH.
                  </P>
                  <List
                    items={[
                      <>
                        <b>Check before you buy a new coin.</b> The coin's page and Swap show a countdown, the fee right now, and the amount you receive with
                        the fee already taken off. Quick buy won't buy a coin while its anti-snipe runs.
                      </>,
                      <>
                        The fee is taken inside the pool's hook, so every quote and the minimum received already count it, on Chimi and anywhere else the coin is
                        traded.
                      </>,
                      <>The creator's first buy happens in the launch transaction, before the fall starts, and pays no early-buy fee.</>,
                      <>Selling and sending coins between wallets never pay it, during the fall or after it.</>,
                      <>
                        Early-buy fees are ETH, and all of it goes to the coin's holders: it is shared out with the holder rewards once the fall is over, so
                        everyone holding the coin gains from a sniped launch.
                      </>,
                      <>The time is written into the pool when the coin launches and can't be changed or switched back on. A coin's page shows it under About.</>,
                    ]}
                  />
                </>
              ) : (
                <>
                  <P>
                    A creator can switch on anti-snipe at launch, for anything up to {fallLabel(ANTI_SNIPE_MAX)}. While it runs, a buy keeps only part of the coins
                    the pool sends it, and the rest is burned on the way. The cut starts at {keptLabel(ANTI_SNIPE_START_BPS)} the moment the coin launches and falls
                    in a straight line to nothing, so a bot that buys in the first second pays full price for 1% of the coins.
                  </P>
                  <List
                    items={[
                      <>
                        <b>Check before you buy a new coin.</b> The coin's page and Swap show a countdown, what a buy keeps right now, and the amount you receive
                        after the cut. Quick buy won't buy a coin while its anti-snipe runs.
                      </>,
                      <>
                        The minimum received does not protect you here: the pool reports the whole amount and the coin burns the cut afterwards. A bot, a wallet's
                        own swap or another site may show nothing.
                      </>,
                      <>The creator's first buy happens in the launch transaction, before the fall starts, and is never cut.</>,
                      <>Selling and sending coins between wallets are never cut, during the fall or after it.</>,
                      <>
                        The cut coins go to the burn address and leave the supply for good. The buyer's ETH stays in the coin's locked pool, so everyone holding
                        the coin gains from a sniped launch.
                      </>,
                      <>The time is written into the coin when it launches and can't be changed or switched back on. A coin's page shows it under About.</>,
                    ]}
                  />
                </>
              )}
            </Section>
          ) : null}

          <Section id="fees" title="Fees">
            <P>
              Every buy and sell pays {hooked ? (now ? fee : "a fee") : <>the pool {now ? fee : "its fee"}</>}
              {hooked ? ": half is taken in ETH by Chimi's hook and half by the pool" : ""}. That fee is how Chimi earns, not a tax built into the coin, so
              sending coins between wallets costs nothing. The part of the fee paid in ETH is shared out; the part paid in the coin is burned, which takes it
              out of the supply.
            </P>
            {choice && now && plain ? (
              <div className="overflow-x-auto">
                <table className="docs-table">
                  <thead>
                    <tr>
                      <th>The coin</th>
                      <th>Creator</th>
                      <th>Platform</th>
                      {rewards ? <th>Holders</th> : null}
                      <th>Coin burn</th>
                      <th>CHIMI burn</th>
                    </tr>
                  </thead>
                  <tbody>
                    {splits.map(([label, sp]) => (
                      <tr key={label}>
                        <td>{label}</td>
                        <td className="num">{bpsLabel(sp.creatorBps)}</td>
                        <td className="num">{bpsLabel(sp.platformBps)}</td>
                        {rewards ? <td className="num">{sp.coinHoldersBps ? bpsLabel(sp.coinHoldersBps) : "—"}</td> : null}
                        <td className="num">{sp.ownBurnBps ? bpsLabel(sp.ownBurnBps) : "—"}</td>
                        <td className="num">{bpsLabel(sp.chimiBurnBps)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : now ? (
              <div className="overflow-x-auto">
                <table className="docs-table">
                  <thead>
                    <tr>
                      <th>Pool fee</th>
                      <th>Creator</th>
                      <th>Platform</th>
                      <th>CHIMI burn</th>
                      <th>CHIMI holders</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="num">{fee}</td>
                      <td className="num">{bpsLabel(now.creatorBps)}</td>
                      <td className="num">{bpsLabel(now.platformBps)}</td>
                      <td className="num">{now.chimiBurnBps ? bpsLabel(now.chimiBurnBps) : "—"}</td>
                      <td className="num">{now.holdersBps ? bpsLabel(now.holdersBps) : "—"}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : null}
            <P>
              Shares are of the ETH side of the {fee} fee. A coin's split is written into its lock when it launches and can't be changed later; its page shows
              it under About.{choice ? " Coins launched before the choice keep the split they launched with." : ""}
            </P>
          </Section>

          <Section id="burns" title="Burns">
            {choice ? (
              <>
                <P>Part of every coin's fees buys coins back and sends them to the burn address, where nobody can ever move them. The fees come in once a day at 00:10 in Seoul, and both burns spend them a little at a time, once an hour.</P>
                <List
                  items={[
                    <>
                      <b>CHIMI burn.</b> {now ? bpsLabel(now.chimiBurnBps) : "5%"} of the ETH fees of every coin buys CHIMI in CHIMI's own pool and burns it. It applies
                      to every coin, whatever the creator chose. Coins launched on the {fee} pools before the choice send their 15% here too.
                    </>,
                    <>
                      <b>Coin burn.</b> A coin whose creator left the box ticked has its own burner contract. {now ? bpsLabel(now.ownBurnBps) : "10%"} of its ETH
                      fees collects there, and it buys the coin in its own pool and burns every coin it gets. The coin's page shows how much it has burned.
                    </>,
                    <>
                      Each coin's burn spends at most 0.25 ETH a day, and never more than a 200th of the ETH side of its pool at once, so it moves the price about
                      1%. It waits for a later hour when the price is more than 2% above its average of the last two and a half hours, and never takes less than
                      98% of the price checked just before it. What it doesn't spend stays in the burner for the next hour.
                    </>,
                    <>
                      The burn contracts' owner can only change the wallet that runs the job. That wallet can buy and burn, and nothing else: the ETH can't
                      go anywhere but into a buy that burns.
                    </>,
                  ]}
                />
                <P>
                  <Link to="/points" className="docs-link">
                    See the CHIMI burn
                  </Link>
                </P>
              </>
            ) : flywheel ? (
              <>
                <P>
                  15% of the ETH fees on every {fee} pool goes to the flywheel, a contract that splits each arrival in half. The more Chimi trades, the harder
                  it spins.
                </P>
                <List
                  items={[
                    <>
                      <b>Half buys CHIMI and burns it.</b> The buy goes through CHIMI's own pool and every coin it gets is sent to the burn address, at most 0.25
                      ETH a day, a little at a time, and never below 98% of the price checked just before.
                    </>,
                    <>
                      <b>Half is paid to CHIMI holders, in ETH.</b> Every wallet that held 10,000 CHIMI or more on average over a day gets a share of that day's
                      pot in proportion to its average balance. It is paid at 00:10 in Seoul, straight to the wallet, with nothing to claim.
                    </>,
                    <>
                      It is an average over the whole day, so buying just before the payout and selling just after earns next to nothing. Pools, contracts, the
                      burn address and Chimi's own wallets are left out.
                    </>,
                    <>The contract's owner can only change the wallet that runs the job. That wallet can burn and pay holders, and nothing else.</>,
                  ]}
                />
                <P>
                  <Link to="/points" className="docs-link">
                    See the flywheel and your share
                  </Link>
                </P>
              </>
            ) : (
              <P>The flywheel isn't running yet.</P>
            )}
          </Section>

          {rewards ? (
          <Section id="holder-rewards" title="Rewards to holders">
              <>
                {options ? (
                  <P>
                    A creator sets the holders' share at launch: any whole percent of the coin's ETH fees, from nothing up to everything that would be the
                    creator's ({bpsLabel(maxHolderBps(true))} when the coin also burns itself, {bpsLabel(maxHolderBps(false))} when it doesn't). It is shared
                    among everyone holding the coin, by how much they hold, paid in ETH. Like every choice at launch, it can't be changed later.
                  </P>
                ) : (
                  <P>
                    A creator can tick "Rewards to holders" at launch. Then 10% of the coin's ETH fees is shared among everyone holding it, by how much they
                    hold, paid in ETH. Unticked, that 10% goes to the creator. Like every choice at launch, it can't be changed later.
                  </P>
                )}
                <List
                  items={[
                    <>
                      Once a day, after the 00:10 sweep in Seoul, the coin's rewards contract passes the day's share into the coin. Your part of each share follows
                      the coins you hold at that moment: coins bought after a share don't earn from it, and coins you sell keep what they had already earned.
                    </>,
                    <>Claim on the coin's page whenever you like. Your rewards wait in the coin until you do; claiming pays ETH straight to your wallet.</>,
                    <>
                      The pool (which holds the unsold supply), the locker, the burn address and the creator lock never earn. A creator's locked first buy starts
                      earning once it's claimed out of the lock.
                    </>,
                    options ? (
                      <>
                        When the coin also burns itself, one leg of its fees carries both: the holders' share and the burn's 10%. Its rewards contract splits
                        them to the nearest hundredth of a percent. Nobody can send the money anywhere else; the rewards contracts
                        have no owner.
                      </>
                    ) : (
                      <>
                        With both boxes ticked the coin's leg carries 20%: half goes to its holders, half to its burner. Nobody can send the money anywhere else;
                        the rewards contracts have no owner.
                      </>
                    ),
                    <>Only coins launched with a holders' share get holder rewards. Coins launched before keep the split they launched with.</>,
                  ]}
                />
              </>
          </Section>
          ) : null}

          <Section id="creators" title="Creator rewards">
            <List
              items={[
                choice && now && plain ? (
                  <>
                    {rewards ? (
                      <>
                        The wallet that launches a coin earns {bpsLabel(now.creatorBps)} of the ETH side of every fee its pool takes with both launch boxes ticked,
                        and 10% more for each box it leaves unticked (up to {bpsLabel(plain.creatorBps)}), for as long as the coin trades.
                      </>
                    ) : (
                      <>
                        The wallet that launches a coin earns {bpsLabel(now.creatorBps)} of the ETH side of every fee its pool takes, or {bpsLabel(plain.creatorBps)} if
                        it unticked the coin burn at launch, for as long as the coin trades.
                      </>
                    )}
                  </>
                ) : (
                  <>The wallet that launches a coin earns {now ? bpsLabel(now.creatorBps) : "its share"} of the ETH side of every fee its pool takes, for as long as the coin trades.</>
                ),
                <>
                  Fees build up in the locked position until it is swept. Anyone can sweep a coin's fees, and the money still goes to the wallets on its lock.
                  {flywheel || choice ? " Every coin's fees are swept once a day automatically, so they arrive without anyone claiming." : ""}
                </>,
                deployment?.ethPayouts ? (
                  <>
                    The creator sees a card on the coin's page with what is waiting and a Claim button. Fees arrive as ETH, whether a claim or the daily
                    sweep sends them. A wallet that is a smart contract gets wrapped ETH instead, and a claim from it takes a second confirmation to turn
                    that into ETH.
                  </>
                ) : (
                  <>
                    The creator sees a card on the coin's page with what is waiting and a Claim button. The fees arrive as wrapped ETH, so claiming is
                    two confirmations: the sweep, then turning it into ETH.
                  </>
                ),
              ]}
            />
          </Section>

          <Section id="streams" title="Live streams">
            <List
              items={[
                <>
                  The creator can link a YouTube or SOOP channel to their coin with one signature, no gas. Whenever that channel is live, the stream plays at
                  the top of the coin's page and the coin shows LIVE on the board.
                </>,
                <>The stream plays in YouTube's or SOOP's own player. Chimi doesn't record or host it.</>,
                ...(deployment?.tips
                  ? [
                      <>
                        Viewers can tip the creator in ETH from the stream, with a short message. 90% goes to the creator and 10% to Chimi, in the same
                        transaction. A tip can't be undone, and its message stays on the chain.
                      </>,
                      <>The creator can add a tip-alerts link to OBS, so each tip pops up on their broadcast with the name, amount and message.</>,
                    ]
                  : []),
                <>A SOOP stream marked 19+ or behind a password shows a button to watch it on SOOP instead.</>,
                <>Chimi can take down a link that breaks the rules.</>,
              ]}
            />
          </Section>

          <Section id="points" title="Points and leagues">
            <List
              items={[
                <>
                  Every day in Seoul, {DAILY_POOL.toLocaleString("en-US")} points are shared by the wallets with a Dojang that traded Chimi coins that day, by
                  how much ETH they bought and sold. Trades under {MIN_TRADE_ETH} ETH don't count.
                </>,
                <>
                  A buy counts for the wallet that sent it. If someone else buys coins and has them paid to your wallet, they show as received on your page: they
                  earn no points, and nobody sees them as your trade. Some smart wallets send through a relayer, so their buys read as received too.
                </>,
                <>Creators also earn on what others trade in the coins they launched. Their own trades in their own coins don't count.</>,
                <>
                  Leading counts too: when someone who follows you buys a coin within a day after you did, {Math.round(LEAD_SHARE * 100)}% of their buy counts
                  for you, up to the size of your own buy. Nothing is taken from them.
                </>,
                <>
                  A wallet without a Dojang still trades, but its days are left out when they close, and they aren't paid back later.
                </>,
                <>
                  The season's board is split into leagues by rank: {LEAGUES.map((l) => `${l.name} (${l.top >= 1 ? "everyone else" : `top ${Math.round(l.top * 100)}%`})`).join(", ")}.
                </>,
              ]}
            />
            <P>
              <Link to="/points" className="docs-link">
                Points
              </Link>
            </P>
          </Section>

          <Section id="houses" title="Houses">
            <List
              items={[
                <>A house is a team of up to {MAX_MEMBERS} traders whose points add up. Founding or joining one needs a Dojang.</>,
                <>A wallet is in one house at a time. After joining, it can leave whenever it likes, but it has to wait a week before joining a different one.</>,
                <>
                  The head chooses how new members come in: anyone can join, or the head approves each one. In a house that approves, joining sends a request
                  the head accepts or turns down; a wallet has one request out at a time, and it lapses after {REQUEST_DAYS} days.
                  If the head turns it down, the house's page tells the wallet that asked. It isn't put in the inbox, because inboxes are public.
                </>,
                <>A house's seal is a stamped character in the house's ink, or a picture the head uploads.</>,
                <>A day's points go to the house a wallet is in when that day ends in Seoul.</>,
              ]}
            />
            <P>
              <Link to="/houses" className="docs-link">
                Houses
              </Link>
            </P>
          </Section>

          <Section id="social" title="Following and posts">
            <List
              items={[
                <>Follow a wallet and its buys, sales, launches and posts show up in your Following feed. Following is a signature, not a transaction.</>,
                <>
                  Posts are comments on a coin. Write one on the coin's page or in the box at the top of the Clubhouse feed: up to {MAX_LENGTH} characters, text
                  only, no links, one every 15 seconds per coin, signed with your wallet and no gas.
                </>,
                <>Delete a post and it is gone everywhere: the coin's page, the feed, and the inbox of whoever was told about it.</>,
                <>Following, liking and posting need a Dojang, so a follower count or a like is a count of people.</>,
              ]}
            />
          </Section>

          <Section id="dojang" title="Dojang and up.id">
            <P>
              A Dojang is GIWA's proof that a wallet belongs to a verified person, written on the chain.{" "}
              {NETWORK.testnet
                ? "On the testnet, anyone can get one from the GIWA Sepolia Playground: connect, then Issue Dojang, for 0.001 test ETH plus gas."
                : "Issuers such as Upbit give one to their verified users."}
            </P>
            <List
              items={[
                <>
                  <b>You don't need one to trade.</b> Buying, selling, launching and liquidity work for any wallet.
                </>,
                <>
                  <b>It unlocks</b> points, lead points, following, likes, posts and houses, and puts the Dojang mark next to your name.
                </>,
                <>
                  <b>An up.id name</b> (Upbit's names on GIWA) shows in place of your 0x address. It unlocks nothing else.
                </>,
              ]}
            />
            <P>
              <a href={DOJANG_URL} target="_blank" rel="noreferrer" className="docs-link">
                Get a Dojang <IconExternal size={12} />
              </a>
            </P>
          </Section>

          <Section id="liquidity" title="Liquidity">
            <P>
              Anyone can add liquidity to a coin's pool on the Pools page, across the whole price range or a band of it, and earn a share of the pool's fee
              while the price is inside the band. That is separate from the launch liquidity, which stays locked. Liquidity you add, you can remove or collect
              from at any time.
            </P>
            {hooked ? (
              deployment.hooks?.liquidity ? (
                <P>
                  A coin launched through Chimi's hook sits in a Uniswap v4 pool, and the Pools page works on it the same way. Liquidity there earns the
                  pool's 1% of each trade; the hook's 1% goes to the coin's fee split. A position is your wallet and its price band, not a token you can
                  send: adding to a band you already have liquidity in grows that position, and pays out the fees it had earned.
                </P>
              ) : (
                <P>
                  The Pools page lists the coins in Uniswap v3 pools. A coin launched through Chimi's hook sits in a Uniswap v4 pool: that pool takes
                  outside liquidity too, and pays it the pool's half of the fee, but the Pools page can't add to it yet.
                </P>
              )
            ) : null}
            <P>
              ETH goes in with the deposit itself, so only the coin needs an approval, and only for the amount you add. If the price moves past the slippage you
              picked (2% unless you change it) before the deposit lands, a full-range or wide deposit doesn't go through and nothing is added. A narrow band, or
              one entirely above or below the price, can still go in, but only as one of the two tokens.
            </P>
            <P>
              <Link to="/pools" className="docs-link">
                Liquidity
              </Link>
            </P>
          </Section>

          {EARN && EARN_OPEN ? (
            <Section id="earn" title="Earn">
              <P>
                The{" "}
                <Link to="/earn" className="docs-link">
                  Earn
                </Link>{" "}
                page puts {EARN.asset.symbol} into {EARN.provider.name}’s {EARN.name} vault. {EARN.provider.name} runs the vault; Chimi never holds the money. The vault has two
                parts. Senior is paid a fixed rate first and loses money only after Junior is wiped out. Junior gets what is left and takes every loss first. Neither
                guarantees your money back.
              </P>
              <List
                items={[
                  <>A deposit is a request. The next settlement, about once an hour, prices it, and then you claim your shares on the same page.</>,
                  <>A withdrawal works the same way and is usually ready at the second settlement. Requests can’t be cancelled.</>,
                  <>
                    A deposit made on {EARN.provider.name}’s own site shows up here too. If you claim it here, its shares come as Chimi’s, so withdraw them from here as well.
                  </>,
                  <>
                    Only wallets with a {EARN.dojang} Dojang can use the vault, to deposit <b>and</b> to withdraw.
                  </>,
                  <>
                    {EARN.provider.name} pays Chimi a share of its own fee on what people deposit here. Chimi adds no fee of its own.
                  </>,
                ]}
              />
            </Section>
          ) : null}

          <Section id="contracts" title="Contracts">
            {deployment ? (
              <div className="grid gap-1.5">
                <AddressRow label="Launch factory (the pad)" address={deployment.factory} />
                {deployment.launchOptions ? <AddressRow label="Coin code (what the pad launches)" address={deployment.launchOptions.coinCode} /> : null}
                {dex ? (
                  <div className="mt-2 grid gap-1.5">
                    <p className="th uppercase">DEX</p>
                    <AddressRow label="Uniswap v3 factory" address={dex.uniFactory} />
                    <AddressRow label="Position manager" address={dex.positionManager} />
                    <AddressRow label="Router" address={dex.swapRouter} />
                    <AddressRow label="Liquidity locker" address={dex.locker} />
                  </div>
                ) : null}
                {deployment.burner ? (
                  <div className="mt-2 grid gap-1.5">
                    <p className="th uppercase">CHIMI</p>
                    <AddressRow label="CHIMI" address={deployment.burner.chimi} />
                    <AddressRow label="Burns (CHIMI and each coin's burner)" address={deployment.burner.address} />
                  </div>
                ) : deployment.flywheel ? (
                  <div className="mt-2 grid gap-1.5">
                    <p className="th uppercase">CHIMI</p>
                    <AddressRow label="CHIMI" address={deployment.flywheel.chimi} />
                    <AddressRow label="Flywheel" address={deployment.flywheel.address} />
                  </div>
                ) : null}
                {deployment.holderRewards ? (
                  <div className="mt-2 grid gap-1.5">
                    <p className="th uppercase">Holder rewards</p>
                    <AddressRow label="Holder rewards (each coin's rewards contract)" address={deployment.holderRewards.address} />
                  </div>
                ) : null}
                {deployment.tips ? (
                  <div className="mt-2 grid gap-1.5">
                    <p className="th uppercase">Streams</p>
                    <AddressRow label="Tips" address={deployment.tips.address} />
                  </div>
                ) : null}
                <div className="mt-2 grid gap-1.5">
                  <p className="th uppercase">Network</p>
                  <AddressRow label="Wrapped ETH" address={deployment.weth} />
                </div>
              </div>
            ) : (
              <P>Reading the deployment…</P>
            )}
            <P>
              Chimi's DEX is a copy of Uniswap v3 from its published code, with its owner given up, so nobody can switch on a protocol fee or change its fees.
            </P>
          </Section>

          <Section id="risks" title="Risks">
            <List
              items={[
                ...(NETWORK.testnet ? [<>This is a testnet. Coins, ETH and points here have no real-money value.</>] : []),
                <>Anyone can launch a coin, and a coin can go to zero. Trade what you can lose.</>,
                ...(options
                  ? [
                      <>
                        A coin launched with anti-snipe burns part of every buy for its first minutes (up to {fallLabel(ANTI_SNIPE_MAX)}). Buying it through
                        anything other than this site gives no warning.
                      </>,
                    ]
                  : []),
                <>
                  The liquidity locker is an upgradeable contract. Its admin, the platform, could replace it; the lock is only as strong as that key.
                </>,
                <>The contracts have been reviewed and tested by the team but not audited by an outside firm.</>,
              ]}
            />
          </Section>
        </div>
      </div>
    </main>
  );
}

/** The section in view, for the index: the last whose heading has scrolled past the top third of the screen. */
function useActiveSection() {
  const [active, setActive] = useState(SECTIONS[0]![0]);
  useEffect(() => {
    const onScroll = () => {
      let current = SECTIONS[0]![0];
      for (const [id] of SECTIONS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < window.innerHeight * 0.33) current = id;
      }
      setActive(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return active;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="reveal card scroll-mt-24 p-5 sm:p-6" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-[19px] font-semibold tracking-[-0.015em]">
        {title}
      </h2>
      <div className="mt-3 grid gap-3">{children}</div>
    </section>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="text-[14.5px] leading-relaxed text-muted [&_b]:font-semibold [&_b]:text-fg">{children}</p>;
}

function List({ items }: { items: ReactNode[] }) {
  return (
    <ul className="docs-list">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid gap-x-8 gap-y-2.5 text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 border-b border-line/70 pb-2.5">
          <dt className="text-muted">{label}</dt>
          <dd className="text-right">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AddressRow({ label, address }: { label: string; address: Address }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-line/70 px-3.5 py-2">
      <span className="min-w-0 truncate text-sm text-muted">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        <a href={`${explorer}/address/${address}`} target="_blank" rel="noreferrer" title={address} className="num inline-flex items-center gap-1 text-sm hover:text-gold">
          {shortAddr(address)}
          <IconExternal size={12} />
        </a>
        <CopyButton text={address} label={`Copy the ${label} address`} />
      </span>
    </div>
  );
}
