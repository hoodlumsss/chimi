import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { EARN, EARN_OPEN, TRANCHES, useEarn, useEarnHistory } from "@/lib/chimi/earn";
import { EMPTY, afterFee, bpsText, depositProblem, hasReady, isEmpty, parseUnits, sharesFor, sharesToRedeem, unitsInput, unitsText, valueOf, waitText, withdrawProblem, type Tranche } from "@/lib/chimi/earn-rules";
import { giwaChain } from "@/lib/chimi/chain";
import { ago } from "@/lib/chimi/format";
import { DOJANG_URL } from "@/lib/chimi/identity";
import { short, shortAddr } from "@/lib/chimi/market";
import { NETWORK } from "@/lib/chimi/network";
import { pageMeta } from "@/lib/chimi/share-rules";
import { PERCENTS } from "@/lib/chimi/swap-rules";
import { NotConfirmed } from "@/lib/chimi/tx";
import { PartCard, PositionRow, RoofAndHall, UsdcMark } from "@/components/chimi/earn-bits";
import { IconExternal } from "@/components/chimi/icons";
import { useChimi } from "@/components/chimi/provider";
import { useNow } from "@/components/chimi/rewards-bits";
import { SectionTabs } from "@/components/chimi/section-tabs";
import { TradeHead } from "@/components/chimi/swap-side";
import { toast } from "@/components/chimi/toast";
import { Note, PageHead, Seg } from "@/components/chimi/ui";

/*
 * Earn: Mulle's vault on GIWA, through Chimi's own wrapped share tokens. The vault has two parts: Senior is paid a fixed
 * rate first, and Junior gets what is left and takes losses first. Deposits and withdrawals are requests that the next
 * settlement fills, so the page is as much about "Your deposits" (what is waiting, what is ready) as about the form.
 * Chimi holds nothing. Until Mulle has made Chimi's tokens (network-rules.ts `earn`) it shows the vault and takes no money.
 */

export const Route = createFileRoute("/earn")({
  head: () => ({ meta: pageMeta("earn", NETWORK.name, NETWORK.l1?.name) }),
  component: EarnPage,
});

const explorer = giwaChain.blockExplorers.default.url;

function EarnPage() {
  if (!EARN) {
    return (
      <main className="page pt-6 pb-20 sm:pt-8">
        <PageHead eyebrow="Vaults" title="Earn">
          There’s no vault on this network yet.
        </PageHead>
      </main>
    );
  }
  return <Earn />;
}

function Earn() {
  const e = EARN!;
  const { symbol, decimals } = e.asset;
  const { account, connect, earn } = useChimi();
  const [part, setPart] = useState<Tranche>("senior");
  const [way, setWay] = useState<"deposit" | "withdraw">("deposit");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [claiming, setClaiming] = useState<{ part: Tranche; what: "deposit" | "withdraw" }>();
  const [taking, setTaking] = useState(false);
  const [note, setNote] = useState<{ kind: "" | "bad" | "good"; text: string }>({ kind: "", text: "" });
  const { limits, vaults, tokensRight, mine, failed, refresh } = useEarn(account);
  const { week, settledAt } = useEarnHistory();
  const nowMs = useNow(15_000);

  const tranche = TRANCHES.find((t) => t.key === part)!;
  const now = vaults[part];
  const place = mine.places?.[part];
  const feeBps = now?.withdrawFeeBps ?? 0;
  const paid = (assets: bigint) => afterFee(assets, feeBps);
  const amount = parseUnits(text, decimals);
  const depositing = way === "deposit";
  // Tokens that don't answer for their vaults close the page to money, the same as not having them.
  const open = EARN_OPEN && tokensRight !== false;
  const held = place && now?.price !== undefined ? valueOf(place.shares, now.price) : undefined;
  const faucet = mine.faucet;
  const available = depositing ? mine.balance : held;
  const problem = depositing
    ? depositProblem({ text, decimals, symbol, limits, balance: mine.balance, tranche: part })
    : withdrawProblem({ text, decimals, symbol, limits, held: place?.shares, price: now?.price });
  // Known to have no Dojang the vault takes. While that is still being read, the vault decides.
  const noDojang = !!account && mine.allowed === false;
  const ready = open && !!account && !noDojang && !problem && now?.price !== undefined;
  const label = !open
    ? "Not open yet"
    : busy
      ? busy
      : !account
        ? "Connect wallet"
        : noDojang
          ? "Needs a Dojang"
          : (problem ?? (depositing ? `Deposit ${unitsText(amount ?? 0n, decimals)} ${symbol}` : `Withdraw ${unitsText(amount ?? 0n, decimals)} ${symbol}`));

  const places = TRANCHES.map((t) => ({ t, place: mine.places?.[t.key] ?? EMPTY }));
  const holding = places.some((p) => !isEmpty(p.place));
  const waiting = places.filter((p) => hasReady(p.place));

  const clear = () => {
    setText("");
    setNote({ kind: "", text: "" });
  };

  function failedWith(err: unknown) {
    if (err instanceof NotConfirmed) {
      setNote({ kind: "", text: err.message });
      toast({ kind: "info", title: "Sent, not confirmed yet", body: "Check it on the explorer before you send it again.", href: `${explorer}/tx/${err.hash}` });
      setText("");
      return;
    }
    const said = short(err);
    setNote({ kind: "bad", text: /reject|denied|cancel/i.test(said) ? "You cancelled it in your wallet." : said });
  }

  async function submit() {
    setNote({ kind: "", text: "" });
    if (!open) return;
    if (!account) {
      try {
        await connect();
      } catch (err) {
        failedWith(err);
      }
      return;
    }
    if (!ready || amount === null) return;
    try {
      if (depositing) {
        setBusy("Approve, then confirm in your wallet");
        const hash = await earn.deposit(part, amount);
        toast({ kind: "good", title: `${unitsText(amount, decimals)} ${symbol} is on its way into ${tranche.name}`, body: "The next settlement fills it. Then claim your shares here.", href: `${explorer}/tx/${hash}` });
        setNote({ kind: "good", text: "Requested. Claim your shares under Your deposits after the next settlement." });
      } else {
        setBusy("Confirm in your wallet");
        const hash = await earn.withdraw(part, sharesToRedeem(amount, now!.price!, place!.shares));
        toast({ kind: "good", title: `Withdrawing about ${unitsText(amount, decimals)} ${symbol}`, body: "It’s ready to collect here in a settlement or two.", href: `${explorer}/tx/${hash}` });
        setNote({ kind: "good", text: "Requested. Collect it under Your deposits once it has settled." });
      }
      setText("");
    } catch (err) {
      failedWith(err);
    } finally {
      setBusy("");
      refresh();
    }
  }

  async function claim(key: Tranche, what: "deposit" | "withdraw") {
    setClaiming({ part: key, what });
    try {
      const hash = await earn.claim(key, what);
      toast({ kind: "good", title: what === "deposit" ? "Shares claimed" : `${symbol} collected`, body: what === "deposit" ? "They’re in your wallet, earning." : "It’s in your wallet.", href: `${explorer}/tx/${hash}` });
    } catch (err) {
      if (err instanceof NotConfirmed) toast({ kind: "info", title: "Sent, not confirmed yet", body: "Check it on the explorer before you send it again.", href: `${explorer}/tx/${err.hash}` });
      else toast({ kind: "bad", title: "Couldn’t claim that", body: short(err) });
    } finally {
      setClaiming(undefined);
      refresh();
    }
  }

  async function testMoney() {
    setTaking(true);
    setNote({ kind: "", text: "" });
    try {
      const { hash, amount: got } = await earn.testMoney();
      toast({ kind: "good", title: `${unitsText(got, decimals)} test ${symbol} is in your wallet`, body: `From ${e.provider.name}’s faucet. You can get more in a day.`, href: `${explorer}/tx/${hash}` });
    } catch (err) {
      failedWith(err);
    } finally {
      setTaking(false);
      refresh();
    }
  }

  const portion = (p: number) => {
    if (!available) return;
    // All of a holding is typed as its full worth, which hands in every share (sharesToRedeem).
    setText(unitsInput(p === 100 ? available : (available * BigInt(p)) / 100n, decimals));
  };
  const settled = settledAt === undefined ? undefined : `${ago(Math.max(0, Math.floor((nowMs ?? Date.now()) / 1000) - settledAt))} ago`;
  const out = amount === null || now?.price === undefined ? undefined : depositing ? sharesFor(amount, now.price) : paid(amount);

  return (
    <main className="page pt-6 pb-20 sm:pt-8">
      <div className="mx-auto w-full max-w-[1120px]">
        <SectionTabs section="dex" className="mb-2" />
        <TradeHead title="Earn" art={<RoofAndHall part={part} />}>
          Put {symbol} to work in {e.provider.name}’s {e.name} vault.
        </TradeHead>

        {!open ? (
          <p className="mt-6 rounded-xl border border-gold/25 bg-gold/8 px-4 py-3 text-sm" role="status">
            Deposits aren’t open yet. {e.provider.name} is setting Chimi up; these are its vault’s live numbers.
          </p>
        ) : null}

        {failed && !limits ? (
          <p className="mt-6 rounded-xl border border-line bg-bg/60 px-4 py-3 text-sm text-muted" role="status">
            GIWA isn’t answering just now, so the numbers are missing. Trying again.
          </p>
        ) : null}

        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:gap-8">
          <div className="trade-arrive">
            {waiting.length > 0 ? (
              <a href="#your-deposits" className="earn-ready lg:hidden">
                <span aria-hidden className="earn-dot" />
                <span className="flex-1">Something’s ready to claim</span>
                <span className="text-[13px] text-muted">View ↓</span>
              </a>
            ) : null}
            <div role="radiogroup" aria-label="Part of the vault" className="grid gap-3 sm:grid-cols-2">
              {TRANCHES.map((t) => (
                <PartCard
                  key={t.key}
                  part={t}
                  now={vaults[t.key]}
                  week={week[t.key]}
                  decimals={decimals}
                  symbol={symbol}
                  on={part === t.key}
                  onPick={() => {
                    setPart(t.key);
                    clear();
                  }}
                />
              ))}
            </div>

            <div className="mt-5 flex items-center justify-between gap-3">
              <Seg
                label="Deposit or withdraw"
                value={way}
                onChange={(v) => {
                  setWay(v);
                  clear();
                }}
                options={[
                  ["deposit", "Deposit"],
                  ["withdraw", "Withdraw"],
                ]}
              />
              <span className="num text-[13px] text-muted">{settled ? `Settled ${settled}` : ""}</span>
            </div>

            <div className={`swap-leg mt-3 ${/^(Not enough|You have)/.test(problem ?? "") ? "swap-leg-bad" : ""}`}>
              <span className="text-[14px] text-muted">{depositing ? `Into ${tranche.name}` : `Out of ${tranche.name}`}</span>
              <div className="mt-3 flex items-center gap-3">
                <input
                  inputMode="decimal"
                  value={text}
                  placeholder="0"
                  aria-label={`${symbol} to ${way}`}
                  autoComplete="off"
                  onChange={(ev) => setText(ev.target.value.replace(",", "."))}
                  className="swap-amount num w-0 min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
                />
                <span className="swap-chip">
                  <UsdcMark />
                  {symbol}
                </span>
              </div>
              <div className="mt-4 flex items-center justify-between gap-3">
                <span className="num text-[13px] text-muted">{available === undefined ? "" : `${depositing ? "Balance" : "In it"} ${unitsText(available, decimals)}`}</span>
                <div className="flex gap-1.5">
                  {PERCENTS.map(([p, t]) => (
                    <button key={p} type="button" disabled={!available} onClick={() => portion(p)} className="swap-pct">
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <dl className="space-y-2.5 px-2 pt-4 pb-4 text-[13px]">
              <Row label={depositing ? "You get, about" : "You get back, about"} value={out === undefined ? "—" : `${unitsText(out, decimals)} ${depositing ? `${tranche.name} shares` : symbol}`} />
              <Row label={depositing ? "Filled at" : "Ready to collect"} value={depositing ? "The next settlement, about hourly" : "Usually the second settlement"} />
              <Row label="Minimum" value={limits ? `${unitsText(limits.min, decimals)} ${symbol}${depositing ? "" : ", or all of it"}` : "…"} />
              <Row label={`${e.provider.name}’s withdrawal fee`} value={now?.withdrawFeeBps === undefined ? "…" : now.withdrawFeeBps === 0 ? "None" : bpsText(now.withdrawFeeBps)} />
            </dl>

            <button type="button" disabled={!!busy || !open || (!!account && !ready)} onClick={() => void submit()} className={`btn btn-xl w-full ${open && (!account || ready) ? "btn-primary" : "btn-secondary"}`}>
              {busy ? <span className="spinner" aria-hidden /> : null}
              {label}
            </button>
            <Note kind={note.kind} className="mt-2.5 text-center">
              {note.text}
            </Note>
            {open && noDojang ? (
              <p className="mt-3 rounded-xl border border-gold/25 bg-gold/8 px-4 py-3 text-[13px] leading-relaxed">
                This vault only takes wallets with a {e.dojang} Dojang, going in and coming out.{" "}
                <a href={DOJANG_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-gold hover:underline">
                  Get a Dojang ↗
                </a>
              </p>
            ) : null}
            {/* Offered while the wallet has less than one claim's worth; once it's used, only a wallet that can't deposit hears when. */}
            {open && depositing && !noDojang && faucet && mine.balance !== undefined && mine.balance < faucet.amount && (faucet.wait === 0 || (limits && mine.balance < limits.min)) ? (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-bg/60 py-2 pr-2 pl-4 text-[13px]">
                <span className="text-muted">{faucet.wait === 0 ? `Free test ${symbol}, once a day.` : `More free test ${symbol} in ${waitText(faucet.wait)}.`}</span>
                {faucet.wait === 0 ? (
                  <button type="button" disabled={taking || !!busy} onClick={() => void testMoney()} className="btn btn-sm btn-secondary shrink-0">
                    {taking ? <span className="spinner" aria-hidden /> : null}
                    {taking ? "Getting it" : `Get ${unitsText(faucet.amount, decimals)} ${symbol}`}
                  </button>
                ) : null}
              </div>
            ) : null}
            <p className="mt-4 px-2 text-[13px] leading-relaxed text-faint">
              A request can’t be cancelled, and its price is set when it settles.{NETWORK.testnet ? ` This is ${NETWORK.name} test ${symbol}, worth nothing outside the testnet.` : ""}
            </p>
          </div>

          <aside className="grid gap-5">
            <section id="your-deposits" className="card trade-arrive scroll-mt-24 p-5" style={{ animationDelay: "80ms" }} aria-label="Your deposits">
              <h2 className="text-[15px] font-semibold">Your deposits</h2>
              {!account ? (
                <p className="mt-2 text-[13px] text-muted">Connect a wallet to see what it has in here.</p>
              ) : !mine.places ? (
                failed ? (
                  <p className="mt-2 text-[13px] text-muted">Couldn’t read them just now. Trying again.</p>
                ) : (
                  <div className="mt-3 space-y-2.5" aria-hidden>
                    <span className="skeleton block h-4 w-2/3" />
                    <span className="skeleton block h-4 w-1/2" />
                  </div>
                )
              ) : holding ? (
                <ul className="mt-3 divide-y divide-line/70">
                  {places.map(({ t, place: p }) => (
                    <PositionRow
                      key={t.key}
                      part={t}
                      place={p}
                      price={vaults[t.key]?.price}
                      decimals={decimals}
                      symbol={symbol}
                      busy={claiming?.part === t.key ? claiming.what : undefined}
                      onClaim={(what) => void claim(t.key, what)}
                      paid={(v) => afterFee(v, vaults[t.key]?.withdrawFeeBps ?? 0)}
                    />
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[13px] text-muted">Nothing yet.</p>
              )}
            </section>

            <section className="card trade-arrive p-5" style={{ animationDelay: "140ms" }} aria-label="How it works">
              <h2 className="text-[15px] font-semibold">How it works</h2>
              <ol className="earn-steps mt-3">
                <li>
                  <b>Deposit.</b> Your {symbol} goes to {e.provider.name}’s vault, not to Chimi.
                </li>
                <li>
                  <b>Settle.</b> About once an hour the vault sets its price and fills requests.
                </li>
                <li>
                  <b>Claim.</b> Come back for your shares. They gain value as the vault earns.
                </li>
                <li>
                  <b>Withdraw.</b> The same way back, usually a couple of hours.
                </li>
              </ol>
              <p className="mt-4 text-[13px] leading-relaxed text-muted">
                Neither part guarantees your money back. {e.provider.name} runs the vault and pays Chimi a share of its own fee; Chimi adds none to yours.
              </p>
              <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                <a href={e.provider.docs} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-fg">
                  {e.provider.name}’s docs <IconExternal size={11} />
                </a>
                {TRANCHES.map((t) => (
                  <a key={t.key} href={`${explorer}/address/${t.token ?? t.vault}`} target="_blank" rel="noopener noreferrer" className="num inline-flex items-center gap-1 text-faint hover:text-fg">
                    {t.name} {shortAddr(t.token ?? t.vault)} <IconExternal size={11} />
                  </a>
                ))}
              </p>
            </section>
          </aside>
        </div>
      </div>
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
