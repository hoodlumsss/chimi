import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  createWalletClient,
  custom,
  encodeFunctionData,
  formatEther,
  parseEther,
  type Address,
  type WalletClient,
} from "viem";
import {
  HOOK_LP_FEE,
  HOOK_TICK_SPACING,
  dexOf,
  erc20Abi,
  giwaChain,
  hookLiquidityAbi,
  positionManagerAbi,
  type Deployment,
} from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { feeLabel, fmt, isHookCoin, short, type Coin, type PoolSwap } from "@/lib/chimi/market";
import { poolPriceNow } from "@/lib/chimi/quote";
import { useTokenProfile } from "@/lib/chimi/token-image";
import { NotConfirmed, approveExactly, landed } from "@/lib/chimi/tx";
import { activeProvider } from "@/lib/chimi/wallets";
import { IconArrowLeft, IconChevronRight } from "@/components/chimi/icons";
import { EthLogo, TokenLogo } from "@/components/chimi/token-logo";
import { PairMark } from "@/components/chimi/pair-mark";
import { useChimi } from "@/components/chimi/provider";
import { toast } from "@/components/chimi/toast";
import { SentNote, toastSent } from "@/components/chimi/trade-done";
import {
  bandPercents,
  depositMinimums,
  depositSide,
  formatTokenPrice,
  fullRange,
  isFullRange,
  pairAmount,
  parseTokenPrice,
  presetRange,
  priceMove,
  shortTokenPrice,
  ticksFromTokenPrices,
  tickFromSqrtPriceX96,
  tokenPriceBounds,
  tokensPerEthFromTick,
  type DepositSide,
  type RangePreset,
  type TickRange,
} from "@/lib/chimi/range";

const MAX128 = 2n ** 128n - 1n;

const SLIPPAGE = [100, 200, 500];

const GAS_RESERVE = 50_000_000_000_000n;

type Held = {
  /** The position manager's id for it. A position in a hook coin's pool has none: it is its coin and its band, and this is just its place in the list. */
  id: bigint;
  liquidity: bigint;
  tickLower: number;
  tickUpper: number;
};

const PRESETS: { id: RangePreset; title: string; blurb: string }[] = [
  { id: "tight", title: "Tight", blurb: "The smallest band the pool allows." },
  { id: "wide", title: "Wide", blurb: "Around the current price." },
  { id: "lower", title: "Below price", blurb: "Earns fees if the price falls." },
  { id: "upper", title: "Above price", blurb: "Earns fees if the price rises." },
];

function clientFor(account: Address): WalletClient {
  const ethereum = activeProvider();
  if (!ethereum) throw new Error("No wallet found in this browser.");
  return createWalletClient({ account, chain: giwaChain, transport: custom(ethereum) });
}

function readAmount(value: string): bigint | null {
  const trimmed = value.trim();
  if (!trimmed) return 0n;
  try {
    return parseEther(trimmed);
  } catch {
    return null;
  }
}

function trimWei(wei: bigint): string {
  if (wei <= 0n) return "";
  const [whole, frac = ""] = formatEther(wei).split(".");
  const places = whole.replace("-", "").length > 3 ? 2 : whole === "0" ? 8 : 4;
  const cut = frac.slice(0, places).replace(/0+$/, "");
  return cut ? `${whole}.${cut}` : whole;
}

function signed(n: number): string {
  if (!Number.isFinite(n)) return "";
  const body = Math.abs(n) < 10 ? Math.abs(n).toFixed(1) : String(Math.round(Math.abs(n)));
  return n < 0 ? `−${body}%` : `+${body}%`;
}

function presetLabel(preset: RangePreset, sqrtPriceX96: bigint, tokenIs0: boolean, spacing: number): string {
  if (preset === "wide") return "−50% to +100%";
  if (preset === "lower") return "−50%";
  if (preset === "upper") return "+100%";
  const band = bandPercents(presetRange(preset, sqrtPriceX96, tokenIs0, spacing), sqrtPriceX96, tokenIs0);
  return `${signed(band.down)} to ${signed(band.up)}`;
}

function sideCopy(side: DepositSide, symbol: string): string {
  if (side === "eth") return "Only ETH goes in. It converts once the price trades inside this range.";
  if (side === "token") return `Only ${symbol} goes in. It converts once the price trades inside this range.`;
  return "Both tokens are used at the current price. Anything that does not fit is returned.";
}

function rangeLabel(range: TickRange, tokenIs0: boolean, symbol: string, spacing: number): string {
  if (isFullRange(range, spacing)) return "Full range";
  const bounds = tokenPriceBounds(range.tickLower, range.tickUpper, tokenIs0);
  return `${formatTokenPrice(bounds.min)} – ${formatTokenPrice(bounds.max)} ${symbol} per ETH`;
}

/** The band in a few characters, for a list of them: "189.3M – 783.3M". The pair it is priced in is said once, beside the list. */
function shortRange(range: TickRange, tokenIs0: boolean, spacing: number): string {
  if (isFullRange(range, spacing)) return "Full range";
  const bounds = tokenPriceBounds(range.tickLower, range.tickUpper, tokenIs0);
  return `${shortTokenPrice(bounds.min)} – ${shortTokenPrice(bounds.max)}`;
}

function AmountField({
  label,
  value,
  onChange,
  balance,
  onMax,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  balance: string;
  onMax?: () => void;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="label flex items-center justify-between">
        <span>{label}</span>
        <span className="num text-xs font-normal">{balance}</span>
      </span>
      <span className={`field flex items-center gap-2 py-0 ${disabled ? "opacity-50" : ""}`}>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value.replace(",", "."))}
          inputMode="decimal"
          placeholder="0"
          disabled={disabled}
          className="num h-[42px] w-full min-w-0 bg-transparent outline-none"
        />
        {onMax && !disabled ? (
          <button type="button" onClick={onMax} className="text-xs font-semibold text-gold hover:underline">Max</button>
        ) : null}
      </span>
    </label>
  );
}

export function PositionDesk({
  coin,
  deployment,
  account,
  connect,
  swaps,
  onChanged,
  onPrice,
  ethUsd,
  stats,
  onBack,
}: {
  coin: Coin;
  deployment: Deployment;
  account?: Address;
  connect: () => Promise<unknown>;
  swaps: PoolSwap[];
  onChanged: () => void;
  /** Hands the page a price read here, when it isn't the one on the screen any more. */
  onPrice: (sqrtPriceX96: bigint) => void;
  ethUsd?: number;
  stats?: { tvl: string; vol: string; fees: string; apr: string };
  onBack?: () => void;
}) {
  const { ensureChain } = useChimi();
  // The coin's own DEX: its position manager, its pool's fee and price step. A hook coin's pool is a Uniswap v4 one
  // with no position manager: Chimi's liquidity contract stands in its place (`hookLiq`), one call per action.
  const dex = dexOf(deployment, coin);
  const hookLiq = isHookCoin(coin) ? deployment.hooks?.liquidity : undefined;
  const npm = hookLiq ?? dex.positionManager;
  const spacing = hookLiq ? HOOK_TICK_SPACING : dex.tickSpacing;
  const fee = hookLiq ? HOOK_LP_FEE : (coin.fee ?? dex.fee);
  // What tells one held position from another: its id, or in a hook coin's pool (no ids) its band.
  const heldKey = (position: Held) => (hookLiq ? `${position.tickLower}:${position.tickUpper}` : position.id.toString());
  const [positions, setPositions] = useState<Held[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [reload, setReload] = useState(0);
  const [rangeMode, setRangeMode] = useState<"full" | "custom">("full");
  const [preset, setPreset] = useState<RangePreset | null>("wide");
  const [ticks, setTicks] = useState<TickRange>(() => fullRange(spacing));
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");
  const [createEth, setCreateEth] = useState("");
  const [createToken, setCreateToken] = useState("");
  const [createAsEth, setCreateAsEth] = useState(true);
  const [incEth, setIncEth] = useState("");
  const [incToken, setIncToken] = useState("");
  const [incAsEth, setIncAsEth] = useState(true);
  const [receiveEth, setReceiveEth] = useState(true);
  const [ethBal, setEthBal] = useState(0n);
  const [wethBal, setWethBal] = useState(0n);
  const [tokenBal, setTokenBal] = useState(0n);
  const [note, setNote] = useState<ReactNode>("");
  // Which card the note belongs under: the new position's, or the one being changed.
  const [noteAt, setNoteAt] = useState<"new" | "held">("new");
  const [slippageBps, setSlippageBps] = useState(200);
  // The amount typed last in each form, so the other side can follow when the price moves.
  const typedRef = useRef<{ create?: ["eth" | "token", string]; increase?: ["eth" | "token", string] }>({});
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [tf, setTf] = useState<"1D" | "1W" | "1M" | "1Y" | "All">("1D");
  const image = useTokenProfile(coin.token)?.image;
  const chartRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<"min" | "max" | null>(null);

  const selected = positions.find((position) => heldKey(position) === selectedId) ?? positions[0];
  const createRange: TickRange = rangeMode === "full" ? fullRange(spacing) : ticks;

  const createSide = depositSide(coin.sqrtPriceX96, createRange, coin.tokenIs0);
  const currentTokens = coin.sqrtPriceX96 > 0n
    ? tokensPerEthFromTick(tickFromSqrtPriceX96(coin.sqrtPriceX96), coin.tokenIs0)
    : 0;

  useEffect(() => {
    if (!account) {
      setPositions([]);
      return;
    }
    let cancel = false;
    void (async () => {
      const next: Held[] = [];
      if (hookLiq) {
        const list = await publicClient.readContract({ address: hookLiq, abi: hookLiquidityAbi, functionName: "positionsOf", args: [account] });
        list.forEach((pos, i) => {
          if (pos.token.toLowerCase() === coin.token.toLowerCase()) next.push({ id: BigInt(i), liquidity: pos.liquidity, tickLower: pos.tickLower, tickUpper: pos.tickUpper });
        });
      }
      const count = hookLiq
        ? 0n
        : await publicClient.readContract({
            address: npm,
            abi: positionManagerAbi,
            functionName: "balanceOf",
            args: [account],
          });
      for (let i = 0n; i < count; i++) {
        const id = await publicClient.readContract({
          address: npm,
          abi: positionManagerAbi,
          functionName: "tokenOfOwnerByIndex",
          args: [account, i],
        });
        const pos = await publicClient.readContract({
          address: npm,
          abi: positionManagerAbi,
          functionName: "positions",
          args: [id],
        });
        const tokens = [pos[2].toLowerCase(), pos[3].toLowerCase()];
        if (pos[4] !== fee) continue;
        if (!tokens.includes(coin.token.toLowerCase()) || !tokens.includes(deployment.weth.toLowerCase())) continue;
        next.push({ id, liquidity: pos[7], tickLower: Number(pos[5]), tickUpper: Number(pos[6]) });
      }
      if (cancel) return;
      setPositions(next);
      setSelectedId((current) => (next.some((position) => heldKey(position) === current) ? current : next[0] && heldKey(next[0])));
    })().catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [account, coin.token, deployment, reload]);

  useEffect(() => {
    if (!account) return;
    let cancel = false;
    void Promise.all([
      publicClient.getBalance({ address: account }),
      publicClient.readContract({ address: deployment.weth, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
      publicClient.readContract({ address: coin.token, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    ]).then(([native, wrapped, token]) => {
      if (cancel) return;
      setEthBal(native);
      setWethBal(wrapped);
      setTokenBal(token);
    }).catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [account, coin.token, deployment, reload]);

  // Both forms are paired at the price on the screen, so when that moves the side that wasn't typed is worked out again.
  useEffect(() => {
    if (busy) return;
    const { create, increase } = typedRef.current;
    if (create) fillCreate(...create);
    if (increase) fillIncrease(...increase);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin.sqrtPriceX96, busy]);

  /** Empties a form, once what it held has been sent. */
  function clearForm(kind: "new" | "increase") {
    if (kind === "new") {
      typedRef.current.create = undefined;
      setCreateEth("");
      setCreateToken("");
    } else {
      typedRef.current.increase = undefined;
      setIncEth("");
      setIncToken("");
    }
  }

  /** What went wrong, or that the node hasn't said yet what became of it. */
  function noteError(err: unknown) {
    if (err instanceof NotConfirmed) toastSent(err.hash);
    setNote(err instanceof NotConfirmed ? <SentNote hash={err.hash} /> : short(err));
  }

  function applyPreset(next: RangePreset) {
    const range = presetRange(next, coin.sqrtPriceX96, coin.tokenIs0, spacing);
    const bounds = tokenPriceBounds(range.tickLower, range.tickUpper, coin.tokenIs0);
    setPreset(next);
    setRangeMode("custom");
    setTicks(range);
    setMinText(formatTokenPrice(bounds.min));
    setMaxText(formatTokenPrice(bounds.max));
    clearForm("new");
    setNote("");
  }

  function pricesToRange(min: number, max: number): TickRange {
    return ticksFromTokenPrices(min, max, coin.tokenIs0, spacing);
  }

  function commitPrices() {
    const min = parseTokenPrice(minText);
    const max = parseTokenPrice(maxText);
    if (!(min > 0) || !(max > 0) || min === max) {
      setNoteAt("new");
      setNote("Enter a min and a max price.");
      return;
    }
    const range = pricesToRange(min, max);
    const bounds = tokenPriceBounds(range.tickLower, range.tickUpper, coin.tokenIs0);
    setTicks(range);
    setMinText(formatTokenPrice(bounds.min));
    setMaxText(formatTokenPrice(bounds.max));
    setNote("");
  }

  function fillCreate(edited: "eth" | "token", value: string) {
    typedRef.current.create = [edited, value];
    if (edited === "eth") setCreateEth(value);
    else setCreateToken(value);
    const amount = readAmount(value);
    if (amount === null) return;
    const paired = pairAmount({
      sqrtPriceX96: coin.sqrtPriceX96,
      range: createRange,
      tokenIs0: coin.tokenIs0,
      amount,
      edited,
    });
    if (edited === "eth") setCreateToken(createSide === "eth" ? "" : trimWei(paired.tokenAmount));
    else setCreateEth(createSide === "token" ? "" : trimWei(paired.ethAmount));
  }

  function fillIncrease(edited: "eth" | "token", value: string) {
    if (!selected) return;
    typedRef.current.increase = [edited, value];
    if (edited === "eth") setIncEth(value);
    else setIncToken(value);
    const amount = readAmount(value);
    if (amount === null) return;
    const range = { tickLower: selected.tickLower, tickUpper: selected.tickUpper };
    const side = depositSide(coin.sqrtPriceX96, range, coin.tokenIs0);
    const paired = pairAmount({
      sqrtPriceX96: coin.sqrtPriceX96,
      range,
      tokenIs0: coin.tokenIs0,
      amount,
      edited,
    });
    if (edited === "eth") setIncToken(side === "eth" ? "" : trimWei(paired.tokenAmount));
    else setIncEth(side === "token" ? "" : trimWei(paired.ethAmount));
  }

  /**
   * Sends a deposit that can't land at a price the person didn't agree to. Its minimums come from the pool's price now,
   * before anything is approved: an approval tells anyone watching that a deposit is coming, so a price read after it
   * could already have been pushed away from the real one.
   */
  async function deposit(eth: bigint, tokens: bigint, asEth: boolean, range: TickRange, position?: Held) {
    if (!account) return;
    await ensureChain();
    setNote("Checking the price.");
    const now = await poolPriceNow(coin.pool).catch(() => undefined);
    if (!now) throw new Error("The price couldn’t be read, so nothing was sent. Try again in a moment.");
    const side = depositSide(now, range, coin.tokenIs0);
    if (priceMove(coin.sqrtPriceX96, now) > slippageBps / 10_000 || side !== depositSide(coin.sqrtPriceX96, range, coin.tokenIs0)) {
      onPrice(now);
      throw new Error("The price moved, so nothing was sent. The amounts now follow the new price: check them and press again.");
    }
    const wallet = clientFor(account);
    const weth = deployment.weth;
    const wethIs0 = !coin.tokenIs0;
    const [token0, token1] = wethIs0 ? [weth, coin.token] : [coin.token, weth];
    const [amount0, amount1] = wethIs0 ? [eth, tokens] : [tokens, eth];
    const minimums = depositMinimums({ sqrtPriceX96: now, range, amount0, amount1, slippageBps });
    if (!minimums) throw new Error("Those amounts are too small for this range.");
    // ETH goes in with the deposit itself, so only the coin needs an approval, and only for what goes in.
    for (const [token, amount] of [[weth, asEth ? 0n : eth], [coin.token, tokens]] as const) {
      if (amount === 0n) continue;
      await approveExactly({ client: wallet, who: account, token, spender: npm, amount, then: "nothing was added", onAsk: () => setNote("Approve the deposit in your wallet.") });
    }
    setNote(position ? "Increasing this position." : "Creating a position.");
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
    if (hookLiq) {
      // One call adds to the wallet's position in this band, or makes it. The ETH sent that the deposit doesn't take
      // comes straight back, and so do the fees a position already there has earned.
      const [ethMin, tokensMin] = wethIs0 ? [minimums.amount0Min, minimums.amount1Min] : [minimums.amount1Min, minimums.amount0Min];
      const hash = await wallet.writeContract({
        account,
        chain: giwaChain,
        address: hookLiq,
        abi: hookLiquidityAbi,
        functionName: "add",
        args: [coin.token, range.tickLower, range.tickUpper, eth, tokens, ethMin, tokensMin, deadline],
        value: asEth ? eth : 0n,
      });
      await landed(hash, `${position ? "Adding liquidity" : "Creating the position"} failed on-chain, so nothing was added. If the price moved past your slippage, try again.`);
      setNote(position ? "Liquidity added. What wasn’t used is back in your wallet." : "Position created. What wasn’t used is back in your wallet.");
      toast(position ? { kind: "good", title: "Liquidity added" } : { kind: "good", title: "Position created", body: `Your ${coin.symbol}/ETH position is earning fees.` });
      return;
    }
    const amounts = { amount0Desired: amount0, amount1Desired: amount1, ...minimums, deadline };
    const call = position
      ? encodeFunctionData({ abi: positionManagerAbi, functionName: "increaseLiquidity", args: [{ tokenId: position.id, ...amounts }] })
      : encodeFunctionData({
          abi: positionManagerAbi,
          functionName: "mint",
          args: [{ token0, token1, fee, tickLower: range.tickLower, tickUpper: range.tickUpper, recipient: account, ...amounts }],
        });
    const value = asEth ? eth : 0n;
    const hash = await wallet.writeContract({
      account,
      chain: giwaChain,
      address: npm,
      abi: positionManagerAbi,
      functionName: "multicall",
      // The position manager wraps the ETH sent with a deposit itself; refundETH hands back what the deposit didn't take.
      args: [value > 0n ? [call, encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" })] : [call]],
      value,
    });
    await landed(hash, `${position ? "Adding liquidity" : "Creating the position"} failed on-chain, so nothing was added. If the price moved past your slippage, try again.`);
    setNote(position ? "Liquidity added. Unused tokens were returned." : "Position created. Unused tokens were returned.");
    toast(position ? { kind: "good", title: "Liquidity added" } : { kind: "good", title: "Position created", body: `Your ${coin.symbol}/ETH position is earning fees.` });
  }

  async function submit(kind: "new" | "increase") {
    if (!account) {
      await connect().catch((err: unknown) => setNote(short(err)));
      return;
    }
    setNoteAt(kind === "new" ? "new" : "held");
    const position = kind === "increase" ? selected : undefined;
    if (kind === "increase" && !position) return;
    let range = createRange;
    if (kind === "new" && rangeMode === "custom") {
      const min = parseTokenPrice(minText);
      const max = parseTokenPrice(maxText);
      if (!(min > 0) || !(max > 0) || min === max) {
        setNote("Enter a min and a max price.");
        return;
      }
      range = pricesToRange(min, max);
      setTicks(range);
    }
    if (kind === "increase" && position) {
      range = { tickLower: position.tickLower, tickUpper: position.tickUpper };
    }
    const ethText = kind === "new" ? createEth : incEth;
    const tokenText = kind === "new" ? createToken : incToken;
    let eth = readAmount(ethText);
    let tokens = readAmount(tokenText);
    if (eth === null || tokens === null) {
      setNote("Enter a valid amount.");
      return;
    }
    const side = depositSide(coin.sqrtPriceX96, range, coin.tokenIs0);
    if (side === "eth") tokens = 0n;
    if (side === "token") eth = 0n;
    if (eth === 0n && tokens === 0n) {
      setNote("Enter an amount.");
      return;
    }
    if (side === "both" && (eth === 0n || tokens === 0n)) {
      setNote("This range needs both tokens.");
      return;
    }
    // The deposit is on its way or done: the form is emptied, and balances and positions are read again on their own.
    const sent = () => {
      clearForm(kind);
      setReload((n) => n + 1);
      onChanged();
    };
    try {
      setBusy(true);
      await deposit(eth, tokens, kind === "new" ? createAsEth : incAsEth, range, position);
      sent();
    } catch (err) {
      noteError(err);
      if (err instanceof NotConfirmed) sent();
    } finally {
      setBusy(false);
    }
  }

  async function remove(pct: number) {
    if (!account || !selected || selected.liquidity === 0n) return;
    setNoteAt("held");
    const liquidity = (selected.liquidity * BigInt(pct)) / 100n;
    if (liquidity === 0n) {
      setNote("That share is too small to remove.");
      return;
    }
    try {
      setBusy(true);
      setNote(pct === 100 ? "Removing all liquidity." : `Removing ${pct}%.`);
      await ensureChain();
      const wallet = clientFor(account);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      if (hookLiq) {
        // Its fees come out with it, and taking all of it closes the position. No minimums, as below.
        const hash = await wallet.writeContract({
          account,
          chain: giwaChain,
          address: hookLiq,
          abi: hookLiquidityAbi,
          functionName: "remove",
          args: [coin.token, selected.tickLower, selected.tickUpper, liquidity, 0n, 0n, receiveEth, deadline],
        });
        await landed(hash, "Removing liquidity failed on-chain, so nothing changed. Try again.");
        setNote(pct === 100 ? "Position closed. Tokens are in your wallet." : `${pct}% removed. Tokens are in your wallet.`);
        setReload((n) => n + 1);
        onChanged();
        return;
      }
      const calls: `0x${string}`[] = [
        encodeFunctionData({
          abi: positionManagerAbi,
          functionName: "decreaseLiquidity",
          // No minimums needed: nothing is traded here. If someone pushes the price first, the position comes out as more
          // of one token and less of the other, and at the real price that is worth at least as much.
          args: [{ tokenId: selected.id, liquidity, amount0Min: 0n, amount1Min: 0n, deadline }],
        }),
      ];
      calls.push(...collectCalls(selected.id, receiveEth));
      if (pct === 100 && liquidity === selected.liquidity) {
        calls.push(encodeFunctionData({ abi: positionManagerAbi, functionName: "burn", args: [selected.id] }));
      }
      const hash = await wallet.writeContract({
        account,
        chain: giwaChain,
        address: npm,
        abi: positionManagerAbi,
        functionName: "multicall",
        args: [calls],
      });
      await landed(hash, "Removing liquidity failed on-chain, so nothing changed. Try again.");
      setNote(pct === 100 ? "Position closed. Tokens are in your wallet." : `${pct}% removed. Tokens are in your wallet.`);
      setReload((n) => n + 1);
      onChanged();
    } catch (err) {
      noteError(err);
      if (err instanceof NotConfirmed) setReload((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  function collectCalls(tokenId: bigint, asEth: boolean): `0x${string}`[] {
    if (!account) return [];
    if (!asEth) {
      return [
        encodeFunctionData({
          abi: positionManagerAbi,
          functionName: "collect",
          args: [{ tokenId, recipient: account, amount0Max: MAX128, amount1Max: MAX128 }],
        }),
      ];
    }
    return [
      encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "collect",
        args: [{ tokenId, recipient: npm, amount0Max: MAX128, amount1Max: MAX128 }],
      }),
      encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "unwrapWETH9",
        args: [0n, account],
      }),
      encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "sweepToken",
        args: [coin.token, 0n, account],
      }),
    ];
  }

  async function collect() {
    if (!account || !selected) return;
    setNoteAt("held");
    try {
      setBusy(true);
      setNote("Collecting fees.");
      await ensureChain();
      const wallet = clientFor(account);
      const hash = hookLiq
        ? await wallet.writeContract({
            account,
            chain: giwaChain,
            address: hookLiq,
            abi: hookLiquidityAbi,
            functionName: "collect",
            args: [coin.token, selected.tickLower, selected.tickUpper, receiveEth],
          })
        : await wallet.writeContract({
            account,
            chain: giwaChain,
            address: npm,
            abi: positionManagerAbi,
            functionName: "multicall",
            args: [collectCalls(selected.id, receiveEth)],
          });
      await landed(hash, "Collecting fees failed on-chain, so nothing changed. Try again.");
      setNote("Fees collected.");
      toast({ kind: "good", title: "Fees collected" });
      setReload((n) => n + 1);
      onChanged();
    } catch (err) {
      noteError(err);
      if (err instanceof NotConfirmed) setReload((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  const spendableEth = (asEth: boolean) => {
    if (!asEth) return wethBal;
    return ethBal > GAS_RESERVE ? ethBal - GAS_RESERVE : 0n;
  };
  const increaseRange = selected
    ? { tickLower: selected.tickLower, tickUpper: selected.tickUpper }
    : createRange;
  const increaseSide = depositSide(coin.sqrtPriceX96, increaseRange, coin.tokenIs0);
  const shownBounds = tokenPriceBounds(createRange.tickLower, createRange.tickUpper, coin.tokenIs0);
  const windows = { "1D": 86_400, "1W": 86_400 * 7, "1M": 86_400 * 30, "1Y": 86_400 * 365, All: Infinity } as const;
  const now = Math.floor(Date.now() / 1000);
  const series = swaps
    .filter((swap) => swap.sqrtPriceX96 > 0n && now - swap.time <= windows[tf])
    .map((swap) => tokensPerEthFromTick(tickFromSqrtPriceX96(swap.sqrtPriceX96), coin.tokenIs0));
  const points = series.length > 0 ? series : currentTokens > 0 ? [currentTokens] : [];
  const span = 0.95 * zoom;
  const yOf = (price: number) => {
    if (!(price > 0) || !(currentTokens > 0)) return 50;
    return ((Math.log(currentTokens) + span - Math.log(price)) / (2 * span)) * 100;
  };
  const full = rangeMode === "full";
  const bandTop = full ? 0 : Math.max(0, Math.min(100, yOf(shownBounds.max)));
  const bandBot = full ? 100 : Math.max(0, Math.min(100, yOf(shownBounds.min)));
  const line = points
    .map((price, i) => {
      const x = points.length === 1 ? 500 : (i / (points.length - 1)) * 1000;
      const y = Math.min(108, Math.max(-8, yOf(price))) * 2.8;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
  const depth = Array.from({ length: 28 }, (_, i) => {
    const q = (i + 0.5) / 28;
    const logV = Math.log(Math.max(currentTokens, 1e-12)) + span - q * 2 * span;
    const price = Math.exp(logV);
    const dist = currentTokens > 0 ? (logV - Math.log(currentTokens)) / 0.4 : 0;
    const inside = full || (price >= shownBounds.min && price <= shownBounds.max);
    return { width: `${Math.round(Math.exp(-dist * dist) * 80 + 8)}%`, inside };
  });
  const spark = (() => {
    const recent = series.slice(-24);
    const row = recent.length > 1 ? recent : points;
    if (row.length < 2) return "";
    const lo = Math.min(...row);
    const hi = Math.max(...row);
    return row
      .map((price, i) => {
        const x = (i / (row.length - 1)) * 300;
        const y = 62 - ((price - lo) / (hi - lo || 1)) * 54;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  })();
  const usd = (wei: bigint, eth: boolean) => {
    if (!ethUsd || wei <= 0n) return "";
    const n = Number(wei) / 1e18;
    const value = eth ? n * ethUsd : currentTokens > 0 ? (n / currentTokens) * ethUsd : 0;
    if (!Number.isFinite(value) || value <= 0) return "";
    return value >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : `$${value.toFixed(2)}`;
  };
  const stepBound = (which: "min" | "max", dir: 1 | -1) => {
    if (rangeMode !== "custom") return;
    const factor = dir > 0 ? 1.02 : 1 / 1.02;
    const min = which === "min" ? shownBounds.min * factor : shownBounds.min;
    const max = which === "max" ? shownBounds.max * factor : shownBounds.max;
    if (!(max > min)) return;
    const range = ticksFromTokenPrices(min, max, coin.tokenIs0, spacing);
    const next = tokenPriceBounds(range.tickLower, range.tickUpper, coin.tokenIs0);
    setTicks(range);
    setPreset(null);
    setMinText(formatTokenPrice(next.min));
    setMaxText(formatTokenPrice(next.max));
    clearForm("new");
  };

  useEffect(() => {
    function move(event: PointerEvent) {
      const which = dragRef.current;
      const el = chartRef.current;
      if (!which || !el || !(currentTokens > 0)) return;
      const rect = el.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      const price = Math.exp(Math.log(currentTokens) + span - t * 2 * span);
      const bounds = tokenPriceBounds(createRange.tickLower, createRange.tickUpper, coin.tokenIs0);
      const min = which === "min" ? price : bounds.min;
      const max = which === "max" ? price : bounds.max;
      if (!(Math.max(min, max) > Math.min(min, max) * 1.001)) return;
      const range = ticksFromTokenPrices(Math.min(min, max), Math.max(min, max), coin.tokenIs0, spacing);
      const next = tokenPriceBounds(range.tickLower, range.tickUpper, coin.tokenIs0);
      setRangeMode("custom");
      setTicks(range);
      setPreset(null);
      setMinText(formatTokenPrice(next.min));
      setMaxText(formatTokenPrice(next.max));
    }
    function up() {
      dragRef.current = null;
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [coin.tokenIs0, createRange.tickLower, createRange.tickUpper, currentTokens, span]);

  const currentTick = coin.sqrtPriceX96 > 0n ? tickFromSqrtPriceX96(coin.sqrtPriceX96) : 0;
  const heldInRange = selected ? currentTick >= selected.tickLower && currentTick < selected.tickUpper : false;

  return (
    <section className="page pt-4 pb-16">
      <nav className="flex flex-wrap items-center gap-1.5 text-sm text-muted" aria-label="Breadcrumb">
        <Link to="/pools" className="hover:text-fg">Liquidity</Link>
        <IconChevronRight size={13} className="text-faint" />
        <button type="button" onClick={() => onBack?.()} className="hover:text-fg">{coin.symbol} / ETH</button>
        <IconChevronRight size={13} className="text-faint" />
        <span className="text-fg">Position</span>
      </nav>
      <div className="mt-5 flex items-center gap-3.5">
        <button type="button" onClick={() => onBack?.()} aria-label="Back" className="btn btn-icon btn-secondary">
          <IconArrowLeft size={17} />
        </button>
        <h1 className="text-[30px] leading-none font-semibold tracking-[-0.035em] sm:text-[38px]">Set your position</h1>
      </div>

      <div className="mt-7 grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="grid min-w-0 grid-cols-1 gap-4">
          <div className="card p-5">
            <div className="flex items-center gap-3.5">
              <PairMark symbol={coin.symbol} image={image} size={44} />
              <div>
                <div className="text-xl font-semibold tracking-[-0.02em]">{coin.symbol} / ETH</div>
                <span className="chip mt-1.5 h-6">{hookLiq ? "v4 hook" : "v3"} · {feeLabel(fee)}</span>
              </div>
            </div>
            <p className="mt-5 text-[13px] text-muted">Current price</p>
            <p className="mt-0.5 text-lg font-medium tabular-nums">1 ETH = {currentTokens > 0 ? formatTokenPrice(currentTokens) : "—"} {coin.symbol}</p>
            <svg viewBox="0 0 300 70" preserveAspectRatio="none" className="mt-3.5 h-[70px] w-full rounded-lg bg-[radial-gradient(rgba(255,255,255,.07)_1px,transparent_1px)] bg-size-[14px_14px]">
              {spark ? <path d={spark} fill="none" stroke="var(--color-gold)" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
            </svg>
            <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4 border-t border-line pt-4">
              <Stat label="TVL" value={stats?.tvl ?? "—"} />
              <Stat label="24h volume" value={stats?.vol ?? "—"} />
              <Stat label="24h fees" value={stats?.fees ?? "—"} />
              <Stat label="Fee APR" value={stats?.apr ?? "—"} gold />
            </div>
          </div>

          {selected ? (
            <div className="card p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[17px] font-semibold">Your position</h2>
                <span className={`flex items-center gap-1.5 text-[13px] ${heldInRange ? "text-ok" : "text-muted"}`}>
                  <span className={`size-1.5 rounded-full ${heldInRange ? "bg-ok" : "bg-muted"}`} />
                  {heldInRange ? "In range" : "Out of range"}
                </span>
              </div>
              <p className="mt-1 text-[13px] text-muted">{rangeLabel(increaseRange, coin.tokenIs0, coin.symbol, spacing)}{hookLiq ? "" : ` · #${selected.id.toString()}`}</p>
              {positions.length > 1 ? (
                <div className="mt-4">
                  <div className="flex items-baseline justify-between gap-3 text-[12px] text-faint">
                    <span>{positions.length} positions in this pool</span>
                    <span>{coin.symbol} per ETH</span>
                  </div>
                  <div className="mt-2 grid max-h-[15.25rem] gap-1.5 overflow-y-auto" role="group" aria-label="Your positions in this pool">
                    {positions.map((position) => {
                      const on = heldKey(position) === heldKey(selected);
                      const live = currentTick >= position.tickLower && currentTick < position.tickUpper;
                      return (
                        <button
                          key={heldKey(position)}
                          type="button"
                          aria-pressed={on}
                          aria-label={`${rangeLabel(position, coin.tokenIs0, coin.symbol, spacing)}, ${live ? "in range" : "out of range"}`}
                          disabled={busy}
                          onClick={() => {
                            setSelectedId(heldKey(position));
                            clearForm("increase");
                            setNote("");
                          }}
                          className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl border px-3 text-left text-[13px] transition-colors disabled:opacity-60 ${
                            on ? "border-gold/60 bg-gold/10 text-fg" : "border-line bg-raise text-muted hover:text-fg"
                          }`}
                        >
                          <span className={`size-1.5 shrink-0 rounded-full ${live ? "bg-ok" : "bg-muted"}`} />
                          <span className="min-w-0 flex-1 truncate font-medium tabular-nums">
                            {shortRange(position, coin.tokenIs0, spacing)}
                            {hookLiq ? null : <span className="ml-1.5 font-normal text-faint">#{position.id.toString()}</span>}
                          </span>
                          <span className={`shrink-0 text-[12px] ${live ? "text-ok" : "text-faint"}`}>{live ? "In range" : "Out of range"}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {selected.liquidity > 0n ? (
                <>
                  <div className="mt-4 flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted">Remove liquidity</span>
                    <EthToggle on={receiveEth} onChange={setReceiveEth} label="Receive ETH" />
                  </div>
                  <div className="mt-2.5 grid grid-cols-4 gap-1.5">
                    {[25, 50, 75, 100].map((pct) => (
                      <button key={pct} type="button" disabled={busy} onClick={() => void remove(pct)} className="btn btn-sm btn-secondary w-full">
                        {pct === 100 ? "All" : `${pct}%`}
                      </button>
                    ))}
                  </div>
                  <button type="button" disabled={busy} onClick={() => void collect()} className="btn btn-secondary mt-2.5 w-full">
                    Collect fees
                  </button>
                </>
              ) : (
                <p className="mt-3 text-sm text-muted">This position is empty. Increase it to use the same range again.</p>
              )}
              <div className="mt-4 grid gap-3 border-t border-line pt-4">
                <p className="text-sm text-muted">Increase this position. The range stays the same.</p>
                <AmountField label={incAsEth ? "ETH" : "WETH"} value={increaseSide === "token" ? "" : incEth} onChange={(value) => fillIncrease("eth", value)} balance={account ? fmt(spendableEth(incAsEth), 4) : "—"} disabled={increaseSide === "token"} onMax={() => fillIncrease("eth", trimWei(spendableEth(incAsEth)))} />
                <AmountField label={coin.symbol} value={increaseSide === "eth" ? "" : incToken} onChange={(value) => fillIncrease("token", value)} balance={account ? fmt(tokenBal, 2) : "—"} disabled={increaseSide === "eth"} onMax={() => fillIncrease("token", trimWei(tokenBal))} />
                <SlippagePick value={slippageBps} onChange={setSlippageBps} />
                <div className="flex items-center justify-between gap-3">
                  <EthToggle on={incAsEth} onChange={setIncAsEth} label="Add as ETH" />
                  <button type="button" disabled={busy} onClick={() => void submit("increase")} className="btn btn-primary">
                    {busy ? "Confirming…" : "Increase"}
                  </button>
                </div>
                {note && noteAt === "held" ? <p role="status" className="text-center text-sm text-muted">{note}</p> : null}
              </div>
            </div>
          ) : null}
        </aside>

        <div className="card min-w-0 p-4 sm:p-6">
          <h2 className="text-[20px] font-semibold tracking-[-0.02em]">Set price range</h2>
          <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-bg p-1 text-[15px] font-semibold">
            <button type="button" aria-pressed={rangeMode === "full"} onClick={() => setRangeMode("full")} className={`h-10 rounded-lg transition-colors ${rangeMode === "full" ? "bg-raise2 text-fg shadow-[inset_0_1px_0_rgba(255,255,255,.05)]" : "text-muted hover:text-fg"}`}>Full range</button>
            <button type="button" aria-pressed={rangeMode === "custom"} onClick={() => (minText && maxText ? setRangeMode("custom") : applyPreset(preset ?? "wide"))} className={`h-10 rounded-lg transition-colors ${rangeMode === "custom" ? "bg-raise2 text-fg shadow-[inset_0_1px_0_rgba(255,255,255,.05)]" : "text-muted hover:text-fg"}`}>Custom range</button>
          </div>
          <p className="mt-3.5 text-sm text-muted">
            {full ? `Earns fees at every price. A ${feeLabel(fee)} pool cannot hold a band tighter than about ${spacing / 100}%.` : "The band earns fees only while the price stays inside it."}
          </p>

          <div className="mt-4 overflow-hidden rounded-xl border border-line bg-bg">
            <div className="flex flex-wrap justify-between gap-3 px-5 pt-4">
              <div>
                <div className="text-[13px] text-muted">Current price</div>
                <div className="mt-0.5 text-xl font-medium tabular-nums">{currentTokens > 0 ? formatTokenPrice(currentTokens) : "—"} <span className="text-muted">{coin.symbol} per ETH</span></div>
              </div>
            </div>
            <div ref={chartRef} className="relative mt-4 h-[280px] bg-[radial-gradient(rgba(255,255,255,.06)_1px,transparent_1px)] bg-size-[22px_22px] touch-none select-none">
              <div className="absolute right-0 left-0 border-y border-gold/60 bg-gold/12" style={{ top: `${bandTop}%`, height: `${Math.max(0.6, bandBot - bandTop)}%` }} />
              <svg viewBox="0 0 1000 280" preserveAspectRatio="none" className="absolute top-0 left-0 h-full w-[calc(100%-140px)]">
                {line ? <path d={line} fill="none" stroke="var(--color-gold)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
              </svg>
              <div className="absolute right-0 left-0 border-t-[1.5px] border-dashed border-fg/60" style={{ top: `${yOf(currentTokens)}%` }} />
              <div className="absolute top-0 right-[30px] bottom-0 flex w-[104px] flex-col items-end gap-0.5 py-1">
                {depth.map((bar, i) => (
                  <span key={i} className={`min-h-0 flex-1 rounded-l-[3px] ${bar.inside ? "bg-gold/70" : "bg-fg/14"}`} style={{ width: bar.width }} />
                ))}
              </div>
              {!full ? (
                <>
                  <button type="button" aria-label="Drag the max price" onPointerDown={(event) => { event.preventDefault(); dragRef.current = "max"; }} className="absolute right-[3px] size-6 -translate-y-1/2 cursor-ns-resize rounded-full border-4 border-gold bg-fg" style={{ top: `${bandTop}%` }} />
                  <button type="button" aria-label="Drag the min price" onPointerDown={(event) => { event.preventDefault(); dragRef.current = "min"; }} className="absolute right-[3px] size-6 -translate-y-1/2 cursor-ns-resize rounded-full border-4 border-gold bg-fg" style={{ top: `${bandBot}%` }} />
                </>
              ) : (
                <span className="absolute top-3.5 left-4 rounded-full border border-gold/40 bg-bg/80 px-2.5 py-1 text-xs font-semibold text-gold">Full range · earns at every price</span>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line px-4 py-3.5">
              <div className="flex flex-wrap gap-2.5">
                <div className="seg">
                  {(["1D", "1W", "1M", "1Y", "All"] as const).map((item) => (
                    <button key={item} type="button" aria-pressed={tf === item} onClick={() => setTf(item)}>{item}</button>
                  ))}
                </div>
                <div className="seg">
                  <button type="button" aria-label="Zoom out" onClick={() => setZoom((value) => Math.min(3, value / 0.7))}>−</button>
                  <button type="button" aria-label="Zoom in" onClick={() => setZoom((value) => Math.max(0.15, value * 0.7))}>+</button>
                </div>
              </div>
              <button type="button" onClick={() => { setZoom(1); applyPreset("wide"); }} className="btn btn-sm btn-secondary">Reset</button>
            </div>
          </div>

          {!full ? (
            <>
              <p className="mt-5 text-sm text-muted">Price strategies</p>
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                {PRESETS.map((item) => (
                  <button key={item.id} type="button" onClick={() => applyPreset(item.id)} className={`rounded-xl border px-4 py-4 text-left transition-colors ${preset === item.id ? "border-gold/70 bg-gold/8" : "border-line bg-bg hover:border-edge"}`}>
                    <span className="block text-[15px] font-semibold">{item.title}</span>
                    <span className="mt-1.5 block text-[17px] font-medium text-gold tabular-nums">{presetLabel(item.id, coin.sqrtPriceX96, coin.tokenIs0, spacing)}</span>
                    <span className="mt-1 block text-[13px] text-muted">{item.blurb}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
            <PriceStep label="Min price" value={full ? "0" : minText} locked={full} sub={full ? `${coin.symbol} per ETH` : `${signed((shownBounds.min / currentTokens - 1) * 100)} · ${coin.symbol} per ETH`} onChange={(value) => { setMinText(value); setPreset(null); }} onBlur={commitPrices} onInc={() => stepBound("min", 1)} onDec={() => stepBound("min", -1)} />
            <PriceStep label="Max price" value={full ? "∞" : maxText} locked={full} sub={full ? `${coin.symbol} per ETH` : `${signed((shownBounds.max / currentTokens - 1) * 100)} · ${coin.symbol} per ETH`} onChange={(value) => { setMaxText(value); setPreset(null); }} onBlur={commitPrices} onInc={() => stepBound("max", 1)} onDec={() => stepBound("max", -1)} />
          </div>

          <div className="mt-8 border-t border-line pt-6">
            <h2 className="text-[20px] font-semibold tracking-[-0.02em]">Deposit tokens</h2>
            <p className="mt-1.5 text-sm text-muted">{sideCopy(createSide, coin.symbol)}</p>
            <div className={`mt-4 overflow-hidden rounded-xl border border-line bg-bg ${createSide === "token" ? "opacity-45" : ""}`}>
              <label className="block px-5 py-[18px]">
                <div className="flex items-center gap-3">
                  <input inputMode="decimal" autoComplete="off" value={createSide === "token" ? "" : createEth} disabled={createSide === "token"} placeholder="0" onChange={(event) => fillCreate("eth", event.target.value.replace(",", "."))} className="num min-w-0 flex-1 bg-transparent text-[34px] font-medium tracking-[-0.03em] outline-none placeholder:text-faint disabled:opacity-40" />
                  <span className="flex shrink-0 items-center gap-2 rounded-full bg-raise2 py-1.5 pr-3 pl-1.5 text-base font-semibold">
                    <EthLogo size={28} />
                    {createAsEth ? "ETH" : "WETH"}
                  </span>
                </div>
                <div className="mt-2 flex justify-between gap-3 text-[13px] text-muted tabular-nums">
                  <span>{usd(readAmount(createEth) ?? 0n, true)}</span>
                  <span className="flex items-center gap-2">
                    {account ? `${fmt(spendableEth(createAsEth), 4)} ${createAsEth ? "ETH" : "WETH"}` : "Connect to see balance"}
                    {account && createSide !== "token" ? <button type="button" onClick={() => fillCreate("eth", trimWei(spendableEth(createAsEth)))} className="rounded-md bg-gold/14 px-2 py-0.5 text-xs font-semibold text-gold hover:bg-gold/20">Max</button> : null}
                  </span>
                </div>
              </label>
              <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
                <span className="text-sm text-muted">Add as ETH</span>
                <EthToggle on={createAsEth} onChange={setCreateAsEth} label="" />
              </div>
            </div>
            <label className={`mt-2.5 block rounded-xl border border-line bg-bg px-5 py-[18px] ${createSide === "eth" ? "opacity-45" : ""}`}>
              <div className="flex items-center gap-3">
                <input inputMode="decimal" autoComplete="off" value={createSide === "eth" ? "" : createToken} disabled={createSide === "eth"} placeholder="0" onChange={(event) => fillCreate("token", event.target.value.replace(",", "."))} className="num min-w-0 flex-1 bg-transparent text-[34px] font-medium tracking-[-0.03em] outline-none placeholder:text-faint disabled:opacity-40" />
                <span className="flex shrink-0 items-center gap-2 rounded-full bg-raise2 py-1.5 pr-3 pl-1.5 text-base font-semibold">
                  <TokenLogo symbol={coin.symbol} image={image} size={28} />
                  {coin.symbol}
                </span>
              </div>
              <div className="mt-2 flex justify-between gap-3 text-[13px] text-muted tabular-nums">
                <span>{usd(readAmount(createToken) ?? 0n, false)}</span>
                <span className="flex items-center gap-2">
                  {account ? `${fmt(tokenBal, 2)} ${coin.symbol}` : "Connect to see balance"}
                  {account && createSide !== "eth" ? <button type="button" onClick={() => fillCreate("token", trimWei(tokenBal))} className="rounded-md bg-gold/14 px-2 py-0.5 text-xs font-semibold text-gold hover:bg-gold/20">Max</button> : null}
                </span>
              </div>
            </label>
            <SlippagePick value={slippageBps} onChange={setSlippageBps} className="mt-4 px-1" />
            <button type="button" disabled={busy} onClick={() => void submit("new")} className="btn btn-xl btn-primary mt-4 w-full">
              {busy ? "Confirming…" : account ? "Create position" : "Connect wallet"}
            </button>
            {note && (noteAt === "new" || !selected) ? <p role="status" className="mt-3 text-center text-sm text-muted">{note}</p> : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value, gold }: { label: string; value: string; gold?: boolean }) {
  return (
    <div>
      <div className="text-[13px] text-muted">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${gold ? "text-ok" : ""}`}>{value}</div>
    </div>
  );
}

function PriceStep({
  label,
  value,
  locked,
  sub,
  onChange,
  onBlur,
  onInc,
  onDec,
}: {
  label: string;
  value: string;
  locked: boolean;
  sub: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  onInc: () => void;
  onDec: () => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-bg px-5 py-4 transition-colors focus-within:border-edge">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-muted">{label}</div>
        <input value={value} disabled={locked} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} inputMode="decimal" className="num mt-1 w-full bg-transparent text-[24px] font-semibold tracking-[-0.02em] outline-none disabled:opacity-80" />
        <div className="mt-0.5 text-[13px] text-muted tabular-nums">{sub}</div>
      </div>
      <div className={`grid gap-1.5 ${locked ? "opacity-35" : ""}`}>
        <button type="button" aria-label={`Increase ${label}`} disabled={locked} onClick={onInc} className="grid size-8 place-items-center rounded-lg bg-raise2 hover:bg-edge">+</button>
        <button type="button" aria-label={`Decrease ${label}`} disabled={locked} onClick={onDec} className="grid size-8 place-items-center rounded-lg bg-raise2 hover:bg-edge">−</button>
      </div>
    </div>
  );
}

/** How far the price may move before a deposit is refused, for both forms. */
function SlippagePick({ value, onChange, className = "" }: { value: number; onChange: (bps: number) => void; className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`} role="group" aria-label="Max slippage">
      <span className="text-sm text-muted">Max slippage</span>
      <span className="flex gap-1.5">
        {SLIPPAGE.map((bps) => (
          <button
            key={bps}
            type="button"
            aria-pressed={value === bps}
            onClick={() => onChange(bps)}
            className={`num h-7 rounded-lg border px-2.5 text-[13px] font-medium ${value === bps ? "border-fg bg-fg text-bg" : "border-line text-muted hover:text-fg"}`}
          >
            {bps / 100}%
          </button>
        ))}
      </span>
    </div>
  );
}

function EthToggle({ on, onChange, label }: { on: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={() => onChange(!on)} className="flex items-center gap-2 text-sm text-muted">
      {label}
      <span className={`relative h-6 w-11 rounded-full transition-colors ${on ? "bg-ok" : "bg-edge"}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left] ${on ? "left-[22px]" : "left-0.5"}`} />
      </span>
    </button>
  );
}
