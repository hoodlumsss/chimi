import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatEther, parseEther } from "viem";
import { POOL_FEE, erc20Abi, giwaChain } from "@/lib/chimi/chain";
import { publicClient } from "@/lib/chimi/client";
import { amountText, compactCount, compactUsd, ethText } from "@/lib/chimi/format";
import { SUPPLY, coinStats, useEthUsd, useSwaps } from "@/lib/chimi/live";
import { estimatedOut, feeLabel, short, wethPerToken, type Coin } from "@/lib/chimi/market";
import { priceAtPress, usePoolPrice, useQuote } from "@/lib/chimi/quote";
import { minimumOut } from "@/lib/chimi/quote-rules";
import { hookGuard, useAntiSnipe } from "@/lib/chimi/anti-snipe";
import { afterCut } from "@/lib/chimi/launch-rules";
import { AntiSnipeNotice } from "@/components/chimi/anti-snipe";
import { useRecentCoins } from "@/lib/chimi/recent-coins";
import { GAS_RESERVE, PERCENTS, popularCoins, shareOf } from "@/lib/chimi/swap-rules";
import { useTokenImages } from "@/lib/chimi/token-image";
import { NotConfirmed } from "@/lib/chimi/tx";
import { IconArrowDown, IconChevronDown, IconExternal, IconSearch, IconSliders } from "@/components/chimi/icons";
import { useChimi } from "@/components/chimi/provider";
import { CoinPanel, PopularCoins, RecentCoins, SealPress, TradeHead } from "@/components/chimi/swap-side";
import { SectionTabs } from "@/components/chimi/section-tabs";
import { toast } from "@/components/chimi/toast";
import { LiveNumber } from "@/components/chimi/motion";
import { DoneFloat, DoneLabel, SentNote, numberToWei, toastSent, useTradeDone, weiToNumber } from "@/components/chimi/trade-done";
import { EthLogo, TokenLogo } from "@/components/chimi/token-logo";
import { Modal, Note } from "@/components/chimi/ui";
import { NETWORK } from "@/lib/chimi/network";
import { pageMeta } from "@/lib/chimi/share-rules";

export const Route = createFileRoute("/swap")({
  // ?coin=<address> opens the ticket on that coin (a pick on this page writes it, so a reload keeps it).
  validateSearch: (search: Record<string, unknown>): { coin?: string } => ({
    coin: typeof search.coin === "string" && /^0x[0-9a-fA-F]{40}$/.test(search.coin) ? search.coin.toLowerCase() : undefined,
  }),
  head: () => ({ meta: pageMeta("swap", NETWORK.name, NETWORK.l1?.name) }),
  component: SwapPage,
});

const SLIPPAGE = [100, 200, 500];

function SwapPage() {
  const { coins, deployment, account, connect, trade, live, loading } = useChimi();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const token = search.coin ?? "";
  const [payEth, setPayEth] = useState(true);
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(200);
  const [settings, setSettings] = useState(false);
  const [picker, setPicker] = useState(false);
  const images = useTokenImages(useMemo(() => coins.map((item) => item.token), [coins]));
  const ethUsd = useEthUsd();
  const [payBal, setPayBal] = useState<bigint>();
  const [recvBal, setRecvBal] = useState<bigint>();
  const [note, setNote] = useState<ReactNode>("");
  const [kind, setKind] = useState<"" | "bad" | "good">("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [recent, addRecent] = useRecentCoins();
  const [done, markDone] = useTradeDone();
  const ticketRef = useRef<HTMLDivElement>(null);

  const listed = useMemo(() => (token ? coins.find((c) => c.token.toLowerCase() === token) : undefined), [coins, token]);
  // The list's price is from when the site loaded. The picked coin's is kept up to date, for the rate and the dollars.
  const { sqrt } = usePoolPrice(listed?.preview ? undefined : listed?.pool, reload);
  const coin = useMemo(() => (listed && sqrt && sqrt !== listed.sqrtPriceX96 ? { ...listed, sqrtPriceX96: sqrt } : listed), [listed, sqrt]);

  // The day's trades for every pool, for the coin panel and the popular list (shared with the board, so often read).
  const fromChain = useMemo(() => coins.filter((c) => !c.preview), [coins]);
  const { byPool } = useSwaps(fromChain, { live: true });
  const stats = useMemo(() => {
    const out: Record<string, ReturnType<typeof coinStats>> = {};
    for (const c of fromChain) out[c.token.toLowerCase()] = coinStats(c, byPool[c.pool.toLowerCase()]);
    return out;
  }, [fromChain, byPool]);
  const popular = useMemo(() => popularCoins(fromChain, stats, 5), [fromChain, stats]);
  const byToken = useMemo(() => new Map(coins.map((c) => [c.token.toLowerCase(), c])), [coins]);
  const recentCoins = useMemo(() => recent.map((t) => byToken.get(t)).filter((c): c is Coin => !!c), [recent, byToken]);

  useEffect(() => {
    if (!account) {
      setPayBal(undefined);
      setRecvBal(undefined);
      return;
    }
    let cancel = false;
    const eth = publicClient.getBalance({ address: account });
    const tok = coin && !coin.preview ? publicClient.readContract({ address: coin.token, abi: erc20Abi, functionName: "balanceOf", args: [account] }) : Promise.resolve(undefined);
    void Promise.all([eth, tok])
      .then(([e, t]) => {
        if (cancel) return;
        setPayBal(payEth ? e : t);
        setRecvBal(payEth ? t : e);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [account, coin, payEth, reload]);

  const price = coin ? wethPerToken(coin.sqrtPriceX96, coin.tokenIs0) : 0n;
  let parsed = 0n;
  let badAmount = false;
  try {
    parsed = amount.trim() ? parseEther(amount.trim()) : 0n;
  } catch {
    badAmount = true;
  }
  const tradable = Boolean(coin && live && !coin.preview);
  const side = payEth ? "buy" : "sell";
  // What the pool would really pay, as on the coin page (lib/chimi/quote.ts). What the price comes to only stands in,
  // greyed out, until the pool has answered.
  const answer = useQuote(deployment, tradable ? coin : undefined, side, badAmount ? 0n : parsed, reload);
  const quote = answer.out ?? (coin && !badAmount && !answer.failed ? estimatedOut(parsed, price, payEth, coin.fee ?? POOL_FEE) : 0n);
  const minOut = minimumOut(quote, slippageBps);
  // While a coin's anti-snipe runs a buy keeps only part of what the pool sends, as on the coin page: what is shown
  // is cut, the swap's own minimum is not.
  // A hook coin's quote already has its early-buy fee in, so nothing is cut from what it shows (see the coin page).
  const guard = useAntiSnipe(coin?.token, !tradable, hookGuard(deployment, coin));
  const cutBps = payEth && guard?.on && !guard.hook ? guard.cutBps : 0;
  const earlyFeeBps = payEth && guard?.on && guard.hook ? guard.cutBps : 0;
  const receive = afterCut(quote, cutBps);
  const priceEth = Number(price) / 1e18;
  const usdOf = (wei: bigint, isEth: boolean) => (ethUsd && wei > 0n ? compactUsd((Number(wei) / 1e18) * (isEth ? 1 : priceEth) * ethUsd) : undefined);
  const payUsd = !badAmount ? usdOf(parsed, payEth) : undefined;
  const recvUsd = usdOf(receive, !payEth);
  const lacking = !!account && payBal !== undefined && parsed > payBal;

  function pick(next: Coin, { buy = false, scroll = false } = {}) {
    void navigate({ to: "/swap", search: { coin: next.token.toLowerCase() }, replace: true });
    addRecent(next.token);
    if (buy) setPayEth(true);
    setAmount("");
    setNote("");
    // On a phone the lists sit under the ticket: bring the ticket back into view.
    if (scroll && ticketRef.current && ticketRef.current.getBoundingClientRect().top < 0) ticketRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function submit() {
    if (!coin) {
      setPicker(true);
      return;
    }
    if (!tradable || !deployment) return;
    if (!amount.trim() || badAmount || parsed === 0n) {
      setKind("bad");
      setNote("Enter an amount.");
      return;
    }
    if (!account) {
      try {
        await connect();
      } catch (err) {
        setKind("bad");
        setNote(short(err));
      }
      return;
    }
    try {
      setBusy(true);
      setKind("");
      setNote("Pricing the trade…");
      // Priced at the press and before the wallet is asked for anything, so the minimum can't come from an old number.
      const now = await priceAtPress({ deployment, coin, side, amountIn: parsed, slippageBps, live: answer });
      setNote(payEth ? "Confirm in your wallet." : "Approve, then confirm the sale in your wallet.");
      // What the trade brings in, about (the quote), for the number that floats up when it lands.
      const got = payEth ? `+${compactCount(Number(afterCut(now.out, cutBps)) / 1e18)} ${coin.symbol}` : `+${ethText(Number(now.out) / 1e18)} ETH`;
      const hash = await trade(coin, side, amount.trim(), now.minOut);
      markDone(side, got);
      setKind("good");
      setNote(payEth ? "Bought." : "Sold. The ETH is in your wallet.");
      toast({
        kind: "good",
        title: payEth ? `Bought ${coin.symbol}` : `Sold ${coin.symbol}`,
        body: payEth ? undefined : `${amount.trim()} ${coin.symbol} sold for ETH.`,
        href: `${giwaChain.blockExplorers.default.url}/tx/${hash}`,
      });
      setAmount("");
      setReload((n) => n + 1);
    } catch (err) {
      if (err instanceof NotConfirmed) {
        setKind("");
        setNote(<SentNote hash={err.hash} />);
        toastSent(err.hash);
        setAmount("");
        setReload((n) => n + 1);
      } else {
        setKind("bad");
        setNote(short(err));
      }
    } finally {
      setBusy(false);
    }
  }

  const coinImage = coin ? images[coin.token.toLowerCase()] : undefined;
  const coinSide = { symbol: coin?.symbol, image: coinImage, onPick: coins.length > 0 ? () => setPicker(true) : undefined };
  const flip = () => {
    setPayEth((v) => !v);
    setAmount("");
    setNote("");
  };
  const percent = (p: number) => {
    if (payBal === undefined) return;
    const wei = shareOf(payBal, p, payEth ? GAS_RESERVE : 0n);
    setAmount(wei === 0n ? "" : formatEther(wei));
  };
  const paySymbol = payEth ? "ETH" : (coin?.symbol ?? "");
  const ready = !!coin && tradable && !!account && parsed > 0n && !badAmount && !lacking;
  const label = loading
    ? "Loading coins…"
    : busy
      ? "Swapping…"
      : !coin
        ? coins.length === 0
          ? "No coins yet"
          : "Select a coin"
        : !tradable
          ? "Preview coin"
          : !account
            ? "Connect wallet"
            : parsed === 0n || badAmount
              ? "Enter an amount"
              : lacking
                ? `Not enough ${paySymbol}`
                : payEth
                  ? `Buy ${coin.symbol}`
                  : `Sell ${coin.symbol}`;

  return (
    <main className="page pt-6 pb-20 sm:pt-8">
      <div className="mx-auto w-full max-w-[1120px]">
        <SectionTabs section="dex" className="mb-2" />
        <TradeHead title="Swap" art={<SealPress />}>
          Trade any coin on {NETWORK.name}, straight from its locked pool.
        </TradeHead>

        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:gap-8">
          <div ref={ticketRef} className="trade-arrive scroll-mt-24">
            <div className="relative flex flex-col gap-1.5">
              <div className={`swap-leg ${lacking ? "swap-leg-bad" : ""}`}>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[14px] text-muted">You pay</span>
                  <div className="relative">
                    <button type="button" aria-expanded={settings} onClick={() => setSettings((v) => !v)} className={`swap-slip ${settings ? "swap-slip-on" : ""}`}>
                      <IconSliders size={14} />
                      Slippage <span className="num text-fg">{slippageBps / 100}%</span>
                    </button>
                    {settings ? (
                      <div className="swap-slip-menu" role="group" aria-label="Max slippage">
                        {SLIPPAGE.map((bps) => (
                          <button
                            key={bps}
                            type="button"
                            aria-pressed={slippageBps === bps}
                            onClick={() => {
                              setSlippageBps(bps);
                              setSettings(false);
                            }}
                            className={`num h-8 rounded-lg px-3 text-[13px] font-medium ${slippageBps === bps ? "bg-fg text-bg" : "text-muted hover:bg-raise2 hover:text-fg"}`}
                          >
                            {bps / 100}%
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <input
                    inputMode="decimal"
                    value={amount}
                    placeholder="0"
                    aria-label="Amount to pay"
                    autoComplete="off"
                    onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                    className="swap-amount num w-0 min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
                  />
                  <Chip eth={payEth} {...coinSide} />
                </div>
                <p className="num mt-1 h-[18px] text-[13px] text-muted">{payUsd ?? ""}</p>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="num text-[13px] text-muted">{payBal === undefined ? "" : <>Balance <LiveNumber value={weiToNumber(payBal)} format={(n) => amountText(numberToWei(n))} /></>}</span>
                  <div className="flex gap-1.5">
                    {PERCENTS.map(([p, text]) => (
                      <button key={p} type="button" disabled={payBal === undefined} onClick={() => percent(p)} className="swap-pct">
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button type="button" aria-label="Flip direction" onClick={flip} className="swap-flip">
                <IconArrowDown size={17} />
              </button>

              <div className="swap-leg swap-leg-out">
                <span className="text-[14px] text-muted">You receive</span>
                <div className="mt-3 flex items-center gap-3">
                  <span aria-busy={answer.loading || undefined} className={`swap-amount num min-w-0 flex-1 truncate transition-opacity duration-150 ${quote === 0n ? "text-faint" : ""} ${answer.loading ? "opacity-50" : ""}`}>{quote === 0n ? "0" : amountText(receive, 6)}</span>
                  <Chip eth={!payEth} {...coinSide} />
                </div>
                <p className="num mt-1 h-[18px] text-[13px] text-muted">{recvUsd ?? ""}</p>
                <div className="mt-3 flex items-center justify-between gap-3 text-[13px] text-muted">
                  <span className="num">{recvBal === undefined ? "" : <>Balance <LiveNumber value={weiToNumber(recvBal)} format={(n) => amountText(numberToWei(n))} /></>}</span>
                  <span>Same wallet</span>
                </div>
              </div>
            </div>

            {coin ? (
              <div key={coin.token} className="trade-arrive mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1 text-[13px]">
                <span className="swap-check">Check the address</span>
                <a href={`${giwaChain.blockExplorers.default.url}/token/${coin.token}`} target="_blank" rel="noopener noreferrer" className="num inline-flex items-center gap-1 text-muted hover:text-fg">
                  Chimi coin · {coin.token.slice(0, 6)}…{coin.token.slice(-4)}
                  <IconExternal size={11} />
                </a>
              </div>
            ) : null}

            {coin && payEth ? <AntiSnipeNotice guard={guard} symbol={coin.symbol} /> : null}

            <div className="relative mt-3">
              <button type="button" disabled={busy || (!!coin && (!tradable || lacking))} onClick={() => void submit()} className={`btn btn-xl w-full ${done ? "btn-done" : ready || (!!coin && !account) ? "btn-primary" : "btn-secondary"}`}>
                {done ? (
                  <DoneLabel side={done.side} />
                ) : (
                  <>
                    {busy ? <span className="spinner" aria-hidden /> : null}
                    {label}
                  </>
                )}
              </button>
              <DoneFloat done={done} />
            </div>
            <Note kind={kind} className="mt-2.5 text-center">
              {note}
            </Note>

            {answer.failed && answer.out === undefined ? <p className="mt-3 px-2 text-[13px] text-muted">The price couldn’t be read just now. It’s asked for again when you press.</p> : null}
            {coin && quote > 0n ? (
              <dl className="trade-arrive mt-3 space-y-2.5 px-2 text-[13px]">
                <Row label="Rate" value={`1 ${coin.symbol} = ${priceEth > 0 ? ethText(priceEth) : "0"} ETH`} />
                <Row label={answer.exact ? "Minimum received" : "Minimum received, about"} value={`${amountText(afterCut(minOut, cutBps), 6)} ${payEth ? coin.symbol : "ETH"}`} />
                {earlyFeeBps > 0 ? <Row label="Early-buy fee, to holders" value={`${amountText((parsed * BigInt(earlyFeeBps)) / 10_000n, 6)} ETH`} /> : null}
                <Row label="Route" value={`Chimi pool · ${feeLabel(coin.fee ?? POOL_FEE)} fee`} />
              </dl>
            ) : null}

            <p className="mt-5 px-1 text-[13px] text-faint">
              {coin ? `One ${feeLabel(coin.fee ?? POOL_FEE)} pool fee, already in the quote` : "One pool fee per coin, already in the quote"} · Names repeat: check the address
            </p>
            {!loading && !live ? <p className="mt-3 px-1 text-sm text-muted">Preview pools. Swaps open once a coin is on the factory.</p> : null}
          </div>

          <aside className="grid gap-5">
            {coin ? <CoinPanel coin={coin} image={coinImage} stats={coin.preview ? undefined : coinStats(coin, byPool[coin.pool.toLowerCase()])} ethUsd={ethUsd} /> : null}
            <PopularCoins list={popular} images={images} ethUsd={ethUsd} picked={coin?.token} onPick={(c) => pick(c, { buy: true, scroll: true })} />
            <RecentCoins coins={recentCoins} images={images} onPick={(c) => pick(c, { buy: true, scroll: true })} />
          </aside>
        </div>
      </div>

      {picker ? (
        <Picker
          coins={coins}
          images={images}
          current={coin?.token}
          ethUsd={ethUsd}
          onClose={() => setPicker(false)}
          onPick={(c) => {
            setPicker(false);
            pick(c);
          }}
        />
      ) : null}
    </main>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="num text-right">{value}</dd>
    </div>
  );
}

/** The ETH side, or the coin side: a pill to pick another coin, or a white "Select coin" while none is picked. */
function Chip({ eth, symbol, image, onPick }: { eth: boolean; symbol?: string; image?: string; onPick?: () => void }) {
  if (eth) {
    return (
      <span className="swap-chip">
        <EthLogo size={28} />
        ETH
      </span>
    );
  }
  if (!symbol) {
    return (
      <button type="button" onClick={onPick} disabled={!onPick} className="swap-chip swap-chip-empty">
        Select coin
        <IconChevronDown size={15} />
      </button>
    );
  }
  return (
    <button type="button" onClick={onPick} disabled={!onPick} className="swap-chip swap-chip-pick">
      <TokenLogo symbol={symbol} image={image} size={28} />
      <span className="max-w-[8rem] truncate">${symbol}</span>
      <IconChevronDown size={15} className="text-muted" />
    </button>
  );
}

function Picker({
  coins,
  images,
  current,
  ethUsd,
  onClose,
  onPick,
}: {
  coins: Coin[];
  images: Record<string, string>;
  current?: string;
  ethUsd?: number;
  onClose: () => void;
  onPick: (coin: Coin) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = q ? coins.filter((c) => c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q) || c.token.toLowerCase() === q) : coins;
  return (
    <Modal title="Select a coin" onClose={onClose} width={480}>
      <label className="field mt-4 flex items-center gap-2.5 py-0">
        <IconSearch size={16} className="shrink-0 text-faint" />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, ticker or address" aria-label="Find a coin" className="h-11 min-w-0 flex-1 bg-transparent outline-none" />
      </label>
      <div className="-mx-2 mt-3 flex max-h-[52dvh] flex-col gap-0.5 overflow-y-auto">
        {list.length === 0 ? <p className="px-3 py-8 text-center text-sm text-muted">No coin matches “{query.trim()}”.</p> : null}
        {list.map((c) => {
          const eth = Number(wethPerToken(c.sqrtPriceX96, c.tokenIs0)) / 1e18;
          return (
            <button key={c.token} type="button" onClick={() => onPick(c)} className={`flex items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-raise2 ${c.token.toLowerCase() === current?.toLowerCase() ? "bg-raise" : ""}`}>
              <TokenLogo symbol={c.symbol} image={images[c.token.toLowerCase()]} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{c.name}</span>
                <span className="block text-[13px] text-muted">
                  ${c.symbol}
                  {c.preview ? " · preview" : ""}
                </span>
              </span>
              <span className="num text-right text-[13px] text-muted">{ethUsd ? compactUsd(eth * SUPPLY * ethUsd) : `${ethText(eth)} ETH`}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
