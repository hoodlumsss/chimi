import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { DOJANG_URL } from "@/lib/chimi/identity";
import { shortAddr } from "@/lib/chimi/market";
import { NETWORK } from "@/lib/chimi/network";
import { ordinal, PERKS, shareText, shortEmail } from "@/lib/chimi/waitlist-rules";
import { useWaitlist } from "@/lib/chimi/waitlist";
import { IconArrowRight, IconCheck, IconExternal, IconHouse, IconPoints, IconWallet, IconX } from "@/components/chimi/icons";
import { CHIMI_X } from "@/components/chimi/shell";
import { Note } from "@/components/chimi/ui";
import { pageMeta } from "@/lib/chimi/share-rules";

/*
 * The mainnet waitlist. Chimi runs on GIWA Sepolia until GIWA mainnet opens. You join here with an email or a wallet
 * address (nothing to sign, no gas): a wallet gets the perks on mainnet (PERKS in lib/chimi/waitlist-rules.ts), an
 * email is told when mainnet opens. A wallet hears its place when it joins and this browser remembers it; an email, or
 * a wallet that joined elsewhere, sees that it's on the list, without a number (emails that joined before emails had a
 * list of their own keep the place this browser remembers). The roof carries the pitch, the count
 * and the join; under it what joining gets you, what to do meanwhile, and the plain answers.
 */

export const Route = createFileRoute("/mainnet")({
  head: () => ({ meta: pageMeta("mainnet", NETWORK.name, NETWORK.l1?.name) }),
  component: MainnetPage,
});

const FAQ: [q: string, a: ReactNode][] = [
  ["Does joining cost anything?", "No. Type your email or your wallet address and you're on. There's nothing to sign and no transaction, so no gas."],
  ["Email or wallet?", "Either. The OG seal and the points boost go to wallets, so join with your wallet to get them. With an email, we'll write to you when mainnet opens, and use it for nothing else."],
  ["Do I need a Dojang?", "Not to join. Points on Chimi only go to wallets with a GIWA Dojang, on mainnet as now, so the points boost needs one."],
  ["When does mainnet open?", "When GIWA opens its mainnet. GIWA hasn't announced a date; the waitlist hears first."],
  ["Can I lose my place?", "No. A wallet's place is the order it joined in, and it doesn't change. We tell you the number once, when the wallet joins, and only that browser remembers it. An email that joins now doesn't get one; emails that joined earlier keep theirs."],
  [
    "Can I leave the list?",
    <>
      Yes. Message us on X,{" "}
      <a href={CHIMI_X} target="_blank" rel="noopener noreferrer" className="text-fg underline decoration-line underline-offset-3 hover:text-gold">
        @chimi_giwa
      </a>
      , and we’ll take your email or wallet off.
    </>,
  ],
];

function MainnetPage() {
  const { status, joined, email, hasWallet, joining, error, join, forgetEmail, account } = useWaitlist();
  const [value, setValue] = useState("");
  // Joined already, and adding an email or another wallet.
  const [adding, setAdding] = useState(false);
  const closed = status?.open === false;
  const count = status?.count;
  const origin = typeof window === "undefined" ? "https://www.chimi.club" : window.location.origin;
  const share = `https://x.com/intent/post?text=${encodeURIComponent(shareText(joined?.entry?.position ?? null))}&url=${encodeURIComponent(`${origin}/mainnet`)}`;

  if (!NETWORK.testnet) {
    return (
      <main className="page pt-10 pb-16">
        <div className="card p-8 text-center">
          <p className="font-serif text-xl text-gold">메인넷</p>
          <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.03em]">Chimi is live on {NETWORK.name}.</h1>
          <p className="mt-2 text-muted">The gate is open.</p>
          <Link to="/" className="btn btn-primary mt-5">
            Go to the board
            <IconArrowRight size={16} />
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="pb-16">
      <section className="page pt-3 sm:pt-4">
        <div className="home-banner roof-frame relative isolate overflow-hidden rounded-[24px] border border-line bg-[#0d1024]">
          <picture>
            <source media="(max-width: 640px)" srcSet="/banner-960.webp" />
            <img src="/banner.webp" alt="" fetchPriority="high" className="absolute inset-0 -z-20 size-full object-cover object-[center_42%] max-sm:object-[100%_42%]" />
          </picture>
          <div className="banner-fog -z-10" />
          <div className="roof-scrim absolute inset-0 -z-10" />

          <div className="relative flex min-h-[360px] flex-col justify-end gap-5 p-5 pb-7 sm:min-h-[380px] sm:p-8 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-[560px]">
              <p className="flex items-center gap-2 text-[13px] font-medium text-fg/90">
                <span className="font-serif text-[15px] text-gold">메인넷</span>
                The road to GIWA mainnet
              </p>
              <h1 className="mt-2 text-[32px] leading-[1.02] font-semibold tracking-[-0.04em] text-balance sm:text-[44px]">Be first through the gate.</h1>
              <p className="mt-3 text-[15px] leading-relaxed text-fg/80">
                Chimi moves to GIWA mainnet when it opens. Join with your wallet for the OG seal and a first-week points boost there, or with your email to hear the day it opens.
              </p>
              {joined && !adding ? (
                <>
                  <div className="mt-5 flex flex-wrap items-center gap-2">
                    <span className="btn btn-light pointer-events-none">
                      <IconCheck size={16} />
                      {joined.entry ? `You’re ${ordinal(joined.entry.position)} through the gate` : "You’re on the list"}
                    </span>
                    <a href={share} target="_blank" rel="noopener noreferrer" className="btn btn-glass">
                      <IconX size={14} />
                      Share on X
                    </a>
                  </div>
                  <div className="mt-3 grid justify-items-start gap-1.5 text-[13px] text-fg/75">
                    {joined.entry || joined.kind === "wallet" ? (
                      <p className="text-fg/60">
                        {joined.entry ? `Joined ${new Date(joined.entry.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : "Joined"}
                        {joined.kind === "wallet" ? (
                          <>
                            {" "}
                            with <span className="num">{shortAddr(joined.contact)}</span>
                          </>
                        ) : null}
                        . {joined.entry ? "Your place doesn’t change." : "We tell a wallet its place once, when it joins. It doesn’t change."}
                      </p>
                    ) : null}
                    {email ? (
                      <p>
                        We’ll email {shortEmail(email)} when mainnet opens.{" "}
                        <button type="button" onClick={forgetEmail} className="waitlist-link text-fg/60" title="Clears this email from this browser. It stays on the list.">
                          Not you?
                        </button>
                      </p>
                    ) : null}
                    {hasWallet ? (
                      <button type="button" onClick={() => setAdding(true)} className="waitlist-link text-fg/60">
                        Add an email or another wallet
                      </button>
                    ) : (
                      <p>
                        The OG seal and points boost go to wallets:{" "}
                        <button
                          type="button"
                          onClick={() => {
                            setAdding(true);
                            if (account) setValue(account);
                          }}
                          className="waitlist-link font-semibold text-fg"
                        >
                          add your wallet
                        </button>
                        .
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <form
                  className="mt-5"
                  noValidate
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const website = String(new FormData(e.currentTarget).get("website") ?? "");
                    if (await join(value, website)) {
                      setValue("");
                      setAdding(false);
                    }
                  }}
                >
                  <div className="waitlist-join">
                    <label htmlFor="waitlist-contact" className="sr-only">
                      Email or wallet address
                    </label>
                    <input
                      id="waitlist-contact"
                      name="contact"
                      type="text"
                      inputMode="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      placeholder="Email or 0x wallet address"
                      disabled={closed}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? "waitlist-error" : undefined}
                    />
                    <button type="submit" disabled={joining || closed} className="btn btn-primary btn-lg">
                      {joining ? "Joining…" : "Join the waitlist"}
                    </button>
                  </div>
                  {/* People never see this; bots that fill in every field do, and the server turns them away. */}
                  <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="waitlist-trap" />
                  <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-fg/60">
                    <span>{closed ? "The waitlist opens soon." : "Free, nothing to sign."}</span>
                    {account && !closed && value.trim().toLowerCase() !== account.toLowerCase() ? (
                      <button type="button" onClick={() => setValue(account)} className="waitlist-link inline-flex items-center gap-1.5 text-fg/80">
                        <IconWallet size={13} />
                        Use my wallet <span className="num">{shortAddr(account)}</span>
                      </button>
                    ) : null}
                    {adding ? (
                      <button type="button" onClick={() => setAdding(false)} className="waitlist-link text-fg/60">
                        Cancel
                      </button>
                    ) : null}
                  </p>
                </form>
              )}
              {error ? (
                <Note kind="bad" className="mt-3 max-w-[420px]">
                  <span id="waitlist-error">{error}</span>
                </Note>
              ) : null}
            </div>

            <div className="glass shrink-0 rounded-2xl px-5 py-4 lg:min-w-[220px]">
              <p className="num text-[34px] leading-none font-semibold tracking-[-0.03em]">
                {count === undefined ? <span className="skeleton block h-8 w-24 opacity-60" /> : count.toLocaleString("en-US")}
              </p>
              <p className="mt-1.5 text-xs text-fg/60">already on the waitlist</p>
            </div>
          </div>
        </div>
      </section>

      <section className="page mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="card p-5 sm:p-6">
          <p className="eyebrow">On mainnet</p>
          <h2 className="mt-1 text-[20px] font-semibold tracking-[-0.02em]">What the waitlist gets</h2>
          <ul className="mt-4 grid gap-3">
            {PERKS.map((perk, i) => (
              <li key={perk.title} className="flex gap-3.5 rounded-xl border border-line bg-bg p-4">
                <span className="num grid size-8 shrink-0 place-items-center rounded-full border border-gold/40 bg-gold/10 text-[13px] font-semibold text-gold">{i + 1}</span>
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold">{perk.title}</span>
                  <span className="mt-0.5 block text-sm leading-relaxed text-muted">{perk.body}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="card p-5 sm:p-6">
          <p className="eyebrow">Meanwhile, on the testnet</p>
          <h2 className="mt-1 text-[20px] font-semibold tracking-[-0.02em]">Get ready now</h2>
          <ul className="mt-4 grid gap-2">
            <Step href={DOJANG_URL} icon={<IconCheck size={17} />} title="Get a Dojang" body="GIWA’s ID for real people. Points only go to wallets with one." external />
            <Step to="/houses" icon={<IconHouse size={17} />} title="Join a house" body="Up to 100 traders under one seal, points added up together." />
            <Step to="/points" icon={<IconPoints size={17} />} title="Earn points" body="100,000 points a day, shared by everyone with a Dojang who trades." />
          </ul>
        </div>
      </section>

      <section className="page mt-5">
        <div className="card p-5 sm:p-6">
          <h2 className="text-[20px] font-semibold tracking-[-0.02em]">Questions</h2>
          <dl className="mt-3 divide-y divide-line/70">
            {FAQ.map(([q, a]) => (
              <div key={q} className="py-3.5">
                <dt className="text-[15px] font-semibold">{q}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </main>
  );
}

function Step({ icon, title, body, to, href, external }: { icon: ReactNode; title: string; body: string; to?: "/houses" | "/points"; href?: string; external?: boolean }) {
  const inner = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-raise2 text-gold">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="mt-0.5 block text-sm text-muted">{body}</span>
      </span>
      {external ? <IconExternal size={15} className="shrink-0 text-faint" /> : <IconArrowRight size={15} className="shrink-0 text-faint transition-transform group-hover:translate-x-0.5" />}
    </>
  );
  const cls = "group flex items-center gap-3.5 rounded-xl border border-line bg-bg p-3.5 transition-colors hover:border-edge hover:bg-raise";
  return (
    <li>
      {to ? (
        <Link to={to} className={cls}>
          {inner}
        </Link>
      ) : (
        <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
          {inner}
        </a>
      )}
    </li>
  );
}
