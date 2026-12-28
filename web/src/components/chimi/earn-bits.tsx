import type { ReactNode } from "react";
import { hasReady, isEmpty, unitsText, valueOf, type Position, type Tranche } from "@/lib/chimi/earn-rules";
import type { VaultNow } from "@/lib/chimi/earn";
import type { EarnTranche } from "@/lib/chimi/network";
import { IconCheck } from "@/components/chimi/icons";
import { Change } from "@/components/chimi/ui";

/*
 * The Earn page's own pieces: the picture of how the two parts share the vault, the card that picks one, and a row of
 * "Your deposits".
 */

/** GIWA's test USDC: a plain coin with a dollar sign, since it is Mulle's and GIWA's mock and not Circle's. */
export function UsdcMark({ size = 28 }: { size?: number }) {
  return (
    <span aria-hidden className="earn-usdc" style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }}>
      $
    </span>
  );
}

/**
 * Junior is the roof, Senior the hall under it: rain (a loss) meets the roof first, and only reaches the hall once the
 * roof is gone. The part being looked at is lit. Drawn in CSS and SVG; the rain stands still for anyone who asked for
 * less motion.
 */
export function RoofAndHall({ part }: { part: Tranche }) {
  return (
    <svg viewBox="0 0 300 170" className="earn-house" data-part={part} role="img" aria-label="Junior is the roof and takes losses first. Senior is the hall underneath.">
      <g className="earn-rain" aria-hidden>
        {[38, 74, 112, 150, 188, 226, 262].map((x, i) => (
          <line key={x} x1={x} y1="4" x2={x - 5} y2="22" style={{ animationDelay: `${(i * 0.37) % 1.6}s` }} />
        ))}
      </g>
      <g className="earn-roof">
        <path d="M22 88 C58 82 84 62 98 42 L202 42 C216 62 242 82 278 88 C274 93 268 95 262 95 L38 95 C32 95 26 93 22 88 Z" />
        <path className="earn-ridge" d="M92 42 C94 34 98 32 104 35 L196 35 C202 32 206 34 208 42 Z" />
        <g className="earn-tiles">
          {[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((n) => (
            <path key={n} d={`M${150 + n * 11} 43 Q${150 + n * 15} 70 ${150 + n * 25} 93`} />
          ))}
        </g>
        <text x="150" y="75" textAnchor="middle">
          Junior
        </text>
      </g>
      <g className="earn-hall">
        <path d="M54 97 H246 V148 H54 Z" />
        <path className="earn-posts" d="M54 97 V148 M102 97 V148 M198 97 V148 M246 97 V148 M42 150 H258" />
        <text x="150" y="128" textAnchor="middle">
          Senior
        </text>
      </g>
    </svg>
  );
}

export function PartCard({
  part,
  now,
  week,
  decimals,
  symbol,
  on,
  onPick,
}: {
  part: EarnTranche;
  now?: VaultNow;
  week?: number;
  decimals: number;
  symbol: string;
  on: boolean;
  onPick: () => void;
}) {
  const senior = part.key === "senior";
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className="earn-part">
      <span className="flex items-center justify-between gap-3">
        <span className="text-[17px] font-semibold">{part.name}</span>
        <span className="earn-tick" aria-hidden>
          {on ? <IconCheck size={12} /> : null}
        </span>
      </span>
      <span className="mt-3 flex items-baseline gap-2">
        {part.fixedRate !== undefined ? (
          <>
            <span className="num text-[34px] leading-none font-semibold tracking-[-0.03em]">{part.fixedRate}%</span>
            <span className="text-[13px] text-muted">a year, fixed</span>
          </>
        ) : week === undefined ? (
          <span className="skeleton block h-[34px] w-32" aria-label="Loading" />
        ) : (
          <>
            <Change value={week} className="text-[34px] leading-none font-semibold tracking-[-0.03em]" />
            <span className="text-[13px] text-muted">last 7 days</span>
          </>
        )}
      </span>
      <span className="mt-3 mb-3 block text-[13px] leading-relaxed text-muted">
        {senior ? "Paid first. Loses money only after Junior is wiped out." : "Gets what’s left after Senior. Takes every loss first."}
      </span>
      <span className="num mt-auto flex justify-between gap-3 border-t border-line/70 pt-3 text-[12px] text-faint">
        <span>{now?.assets === undefined ? "…" : `${unitsText(now.assets, decimals, 0)} ${symbol} in it`}</span>
        <span>{now?.price === undefined ? "" : `1 share = ${unitsText(now.price, 18, 4)}`}</span>
      </span>
    </button>
  );
}

/** One part of "Your deposits": what it's worth, what's waiting, and what's ready to claim. */
export function PositionRow({
  part,
  place,
  price,
  decimals,
  symbol,
  busy,
  onClaim,
  paid,
}: {
  part: EarnTranche;
  place: Position;
  price?: bigint;
  decimals: number;
  symbol: string;
  /** What is being claimed here right now. */
  busy?: "deposit" | "withdraw";
  onClaim: (what: "deposit" | "withdraw") => void;
  /** A withdrawal's money after the vault's fee. */
  paid: (assets: bigint) => bigint;
}) {
  if (isEmpty(place)) return null;
  const amount = (v: bigint) => unitsText(v, decimals);
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[15px] font-semibold">{part.name}</span>
        {place.shares > 0n ? <span className="num text-right text-[15px] font-semibold">{price === undefined ? "…" : `${amount(valueOf(place.shares, price))} ${symbol}`}</span> : null}
      </div>
      {place.shares > 0n ? <p className="num mt-0.5 text-[12px] text-faint">{amount(place.shares)} shares</p> : null}
      {place.depositing > 0n ? (
        <Step waiting>
          {amount(place.depositing)} {symbol} going in
        </Step>
      ) : null}
      {place.withdrawing > 0n ? <Step waiting>{amount(place.withdrawing)} shares coming out</Step> : null}
      {place.filled > 0n ? (
        <Step action={<Claim busy={busy === "deposit"} off={!!busy} onClick={() => onClaim("deposit")} label="Claim shares" />}>{amount(place.sharesReady)} shares ready</Step>
      ) : null}
      {place.cashed > 0n ? (
        <Step action={<Claim busy={busy === "withdraw"} off={!!busy} onClick={() => onClaim("withdraw")} label={`Collect ${symbol}`} />}>
          {amount(paid(place.assetsReady))} {symbol} ready
        </Step>
      ) : null}
      {hasReady(place) || place.depositing + place.withdrawing === 0n ? null : <p className="mt-2 text-[12px] text-faint">Come back after the next settlement to claim it.</p>}
    </li>
  );
}

function Step({ children, waiting, action }: { children: ReactNode; waiting?: boolean; action?: ReactNode }) {
  return (
    <div className="mt-2.5 flex min-h-9 items-center justify-between gap-3 rounded-xl border border-line bg-bg/60 py-1.5 pr-1.5 pl-3 text-[13px]">
      <span className="num flex min-w-0 items-center gap-2">
        <span aria-hidden className={`earn-dot ${waiting ? "earn-dot-wait" : ""}`} />
        <span className="min-w-0">{children}</span>
      </span>
      {waiting ? <span className="shrink-0 pr-2 text-[12px] text-muted">Waiting</span> : action}
    </div>
  );
}

function Claim({ label, busy, off, onClick }: { label: string; busy: boolean; off: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={off} onClick={onClick} className="btn btn-sm btn-primary shrink-0">
      {busy ? <span className="spinner" aria-hidden /> : null}
      {busy ? "Claiming" : label}
    </button>
  );
}
