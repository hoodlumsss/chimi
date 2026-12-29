/*
 * How a coin's ETH trading fees are shared, as plain numbers (no app imports, so tests can run it directly).
 *
 * Each coin's split is written into its lock when it launches and can't change afterwards:
 *  - coins on the first DEX: 70% creator, 30% platform;
 *  - coins launched on the 2% DEX before the fee choice: 70% creator, 15% platform, 15% to the CHIMI flywheel (half
 *    burned CHIMI, half paid to holders; that 15% now goes to the CHIMI burn);
 *  - coins launched with the fee choice: 70% creator, 10% buys the coin itself and burns it, 5% CHIMI burn, 15%
 *    platform when the creator ticked "burn my coin"; 80% creator, 5% CHIMI burn, 15% platform when they didn't;
 *  - coins launched with "Rewards to holders" too (ChimiPadV4): that box takes another 10% from the creator and shares
 *    it among the coin's holders in ETH: 60/10/10/5/15 with both boxes, 70% creator, 10% holders, 5% CHIMI burn and 15%
 *    platform with holders alone.
 *  - coins launched since the creator picks the holders' share (ChimiPadV5): the platform's 15% and the CHIMI burn's
 *    5% as ever, 10% for the coin's own burn if ticked, and of the rest (70%, or 80% without the burn) whatever
 *    whole percent the creator gave the coin's holders; the creator keeps what is left, down to nothing.
 * The coin side of every fee is burned in the locker.
 */

export type FeeSplit = {
  /** The pool's fee, in hundredths of a bip (20000 = 2%). */
  fee: number;
  creatorBps: number;
  platformBps: number;
  /** Buys the coin itself and burns it. */
  ownBurnBps: number;
  /** Buys CHIMI and burns it. */
  chimiBurnBps: number;
  /** Paid in ETH to wallets holding 10,000+ CHIMI (the flywheel's half, coins from before the fee choice). */
  holdersBps: number;
  /** Shared in ETH among the coin's own holders, by how much they hold ("Rewards to holders"). */
  coinHoldersBps: number;
};

type Shares = Omit<FeeSplit, "fee">;

export const FIRST_DEX: Shares = { creatorBps: 7_000, platformBps: 3_000, ownBurnBps: 0, chimiBurnBps: 0, holdersBps: 0, coinHoldersBps: 0 };
export const WITH_FLYWHEEL: Shares = { creatorBps: 7_000, platformBps: 1_500, ownBurnBps: 0, chimiBurnBps: 750, holdersBps: 750, coinHoldersBps: 0 };
/** "Burn my coin" ticked alone. */
export const BURNS_ITSELF: Shares = { creatorBps: 7_000, platformBps: 1_500, ownBurnBps: 1_000, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 0 };
export const PLAIN: Shares = { creatorBps: 8_000, platformBps: 1_500, ownBurnBps: 0, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 0 };
/** "Rewards to holders" ticked alone. */
export const REWARDS_HOLDERS: Shares = { creatorBps: 7_000, platformBps: 1_500, ownBurnBps: 0, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 1_000 };
/** Both boxes ticked: the default on the launch form where the pad offers both. */
export const BURNS_AND_REWARDS: Shares = { creatorBps: 6_000, platformBps: 1_500, ownBurnBps: 1_000, chimiBurnBps: 500, holdersBps: 0, coinHoldersBps: 1_000 };

/** The split for a launch's two choices (where the pad offers holder rewards). */
export const choiceShares = (burnOwnCoin: boolean, holderRewards: boolean): Shares =>
  holderRewards ? (burnOwnCoin ? BURNS_AND_REWARDS : REWARDS_HOLDERS) : burnOwnCoin ? BURNS_ITSELF : PLAIN;

/** The platform's share and the CHIMI burn: the same on every launch since the fee choice. */
export const PLATFORM_BPS = 1_500;
export const CHIMI_BURN_BPS = 500;
/** The coin's own burn, where the creator ticks it. */
export const OWN_BURN_BPS = 1_000;

/** The most a creator can give the coin's holders: everything that would otherwise be the creator's. */
export const maxHolderBps = (burnOwnCoin: boolean) => 10_000 - PLATFORM_BPS - CHIMI_BURN_BPS - (burnOwnCoin ? OWN_BURN_BPS : 0);

/** A whole number of basis points within what the creator may give. */
export const clampHolderBps = (bps: number, burnOwnCoin: boolean) => Math.min(maxHolderBps(burnOwnCoin), Math.max(0, Math.round(Number.isFinite(bps) ? bps : 0)));

/** The split of a launch where the creator picks the holders' share (ChimiPadV5). */
export function launchShares(burnOwnCoin: boolean, holderBps: number): Shares {
  const coinHoldersBps = clampHolderBps(holderBps, burnOwnCoin);
  const ownBurnBps = burnOwnCoin ? OWN_BURN_BPS : 0;
  return { creatorBps: maxHolderBps(burnOwnCoin) - coinHoldersBps, platformBps: PLATFORM_BPS, ownBurnBps, chimiBurnBps: CHIMI_BURN_BPS, holdersBps: 0, coinHoldersBps };
}

/** What a coin's lock says, as read from its locker. */
export type LockShares = {
  creatorBps: number;
  stakerWallet: string;
  stakerBps: number;
  backingWallet: string;
  backingBps: number;
};

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The split a lock pays. The staker leg goes to the flywheel (half burn, half holders) or the CHIMI burn; the backing
 * leg is a coin's own burner, or its CoinRewards (`rewards`: its address, and the share of the leg it passes on to the
 * coin's burner) for a coin with holder rewards; the platform gets what's left.
 */
export function splitFromLock(lock: LockShares, fee: number, sinks: { flywheel?: string; rewards?: { address: string; burnBps: number } }): FeeSplit {
  const toFlywheel = same(lock.stakerWallet, sinks.flywheel);
  const staker = lock.stakerBps;
  const holdersBps = toFlywheel ? staker - Math.floor(staker / 2) : 0;
  const toRewards = !!sinks.rewards && same(lock.backingWallet, sinks.rewards.address);
  // The burn's part of the leg is kept to the nearest basis point of the leg (10 of 35 is 2,857), so the nearest
  // basis point of the whole fee is the share the creator chose.
  const ownBurnBps = toRewards ? Math.round((lock.backingBps * sinks.rewards!.burnBps) / 10_000) : lock.backingBps;
  return {
    fee,
    creatorBps: lock.creatorBps,
    ownBurnBps,
    chimiBurnBps: staker - holdersBps,
    holdersBps,
    coinHoldersBps: lock.backingBps - ownBurnBps,
    platformBps: Math.max(0, 10_000 - lock.creatorBps - staker - lock.backingBps),
  };
}

/** "7.5%" from 750. */
export const bpsLabel = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/** One line: "60% creator · 15% platform · 10% FLYT burn · 5% CHIMI burn · 10% FLYT holders". */
export function splitLine(split: FeeSplit, symbol?: string): string {
  const parts = [`${bpsLabel(split.creatorBps)} creator`, `${bpsLabel(split.platformBps)} platform`];
  if (split.ownBurnBps) parts.push(`${bpsLabel(split.ownBurnBps)} ${symbol ? symbol : "coin"} burn`);
  if (split.chimiBurnBps) parts.push(`${bpsLabel(split.chimiBurnBps)} CHIMI burn`);
  if (split.holdersBps) parts.push(`${bpsLabel(split.holdersBps)} CHIMI holders`);
  if (split.coinHoldersBps) parts.push(`${bpsLabel(split.coinHoldersBps)} ${symbol ? symbol : "coin"} holders`);
  return parts.join(" · ");
}
