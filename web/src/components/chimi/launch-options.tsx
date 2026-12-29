import { useId, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { bpsLabel, type FeeSplit } from "@/lib/chimi/fee-split";
import { clampHolderBps, maxHolderBps } from "@/lib/chimi/fee-rules";
import { ethText } from "@/lib/chimi/format";
import { ANTI_SNIPE_STOPS, fallLabel, fallMoments, feeShareEth, holderBpsAfterKey, holderBpsAt, keptLabel, stances } from "@/lib/chimi/launch-rules";
import { hookFallMoments } from "@/lib/chimi/hook-rules";
import { feeLabel } from "@/lib/chimi/market";
import { IconCheck, IconLock } from "@/components/chimi/icons";

/*
 * The launch form's two options on ChimiPadV5 (lib/chimi/launch-rules.ts has the numbers).
 *
 * FeeSplitter: the whole ETH fee drawn as one bar, and the bar is the control. The holders' part grows from the left
 * as its edge is dragged (or moved with the arrow keys); the creator's part is what is left of their side; the parts
 * nobody can move are hatched and locked at the right. Under it, the same split as a ledger in ETH.
 *
 * SnipeGuard: a rail of times with Off as its first stop, and what a buy keeps at five moments of the fall.
 */

const pct = (bps: number) => bps / 100;

export function FeeSplitter({
  coin,
  split,
  burnOwn,
  holderBps,
  onHolderBps,
  onBurnOwn,
}: {
  /** The coin's ticker, or "your coin" until one is typed. */
  coin: string;
  split: FeeSplit;
  burnOwn: boolean;
  holderBps: number;
  onHolderBps: (bps: number) => void;
  onBurnOwn: (on: boolean) => void;
}) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const max = maxHolderBps(burnOwn);
  const fixedBps = 10_000 - max;
  const youBps = max - holderBps;

  const at = (e: PointerEvent) => {
    const box = bar.current?.getBoundingClientRect();
    if (box) onHolderBps(holderBpsAt(e.clientX - box.left, box.width, burnOwn));
  };
  const onKey = (e: KeyboardEvent) => {
    const next = holderBpsAfterKey(e.key, holderBps, burnOwn);
    if (next === null) return;
    e.preventDefault();
    onHolderBps(next);
  };

  // Per 100 ETH of buys: the ETH side of the fee comes from buys (the coin side, from sells, is burned).
  const eth = (bps: number) => `${ethText(feeShareEth(100, split.fee, bps))} ETH`;
  const rows: { key: string; label: string; bps: number; tone: string; fixed?: boolean }[] = [
    { key: "holders", label: `${coin} holders`, bps: holderBps, tone: "fs-dot-holders" },
    { key: "you", label: "You", bps: youBps, tone: "fs-dot-you" },
    ...(burnOwn ? [{ key: "burn", label: `${coin} burn`, bps: split.ownBurnBps, tone: "fs-dot-burn" }] : []),
    { key: "chimi", label: "CHIMI burn", bps: split.chimiBurnBps, tone: "fs-dot-chimi", fixed: true },
    { key: "platform", label: "Platform", bps: split.platformBps, tone: "fs-dot-platform", fixed: true },
  ];

  return (
    <div className="fs">
      <div className="fs-heads">
        <label className="fs-head" htmlFor={`${id}-n`}>
          <span className="fs-cap">
            <i className="fs-dot fs-dot-holders" aria-hidden />
            {coin} holders earn
          </span>
          <span className="fs-num fs-num-holders">
            <input
              id={`${id}-n`}
              inputMode="numeric"
              autoComplete="off"
              value={String(pct(holderBps))}
              onChange={(e) => onHolderBps(clampHolderBps(Number(e.target.value.replace(/[^0-9]/g, "").slice(0, 3) || "0") * 100, burnOwn))}
              onFocus={(e) => e.target.select()}
              aria-label={`Share of fees for ${coin} holders, in percent, 0 to ${pct(max)}`}
              style={{ width: `${String(pct(holderBps)).length}ch` }}
            />
            %
          </span>
        </label>
        <div className="fs-head fs-head-you">
          <span className="fs-cap">
            You keep
            <i className="fs-dot fs-dot-you" aria-hidden />
          </span>
          <span className="fs-num fs-num-you">{bpsLabel(youBps)}</span>
        </div>
      </div>

      <div
        ref={bar}
        className="fs-bar"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          at(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e);
        }}
      >
        <span className="fs-track" aria-hidden>
          <span className="fs-seg fs-holders" style={{ width: `${pct(holderBps)}%` }}>
            {holderBps >= 1_500 ? "Holders" : null}
          </span>
          <span className="fs-seg fs-you" style={{ width: `${pct(youBps)}%` }}>
            {youBps >= 1_000 ? "You" : null}
          </span>
          <span className="fs-fixed" style={{ width: `${pct(fixedBps)}%` }}>
            {burnOwn ? <span className="fs-seg fs-burn" style={{ flexGrow: split.ownBurnBps }} /> : null}
            <span className="fs-seg fs-chimi" style={{ flexGrow: split.chimiBurnBps }} />
            <span className="fs-seg fs-platform" style={{ flexGrow: split.platformBps }} />
            <IconLock size={12} className="fs-fixed-lock" />
          </span>
        </span>
        <span
          className="fs-handle"
          role="slider"
          tabIndex={0}
          aria-label={`Share of fees for ${coin} holders`}
          aria-valuemin={0}
          aria-valuemax={pct(max)}
          aria-valuenow={pct(holderBps)}
          aria-valuetext={`${bpsLabel(holderBps)} to holders, ${bpsLabel(youBps)} to you`}
          onKeyDown={onKey}
          style={{ left: `${pct(holderBps)}%` }}
        >
          <i aria-hidden />
        </span>
      </div>
      <div className="fs-scale" aria-hidden>
        <span style={{ width: `${pct(max)}%` }}>
          <span>Drag the edge, or tap the bar</span>
          <span className="num">up to {bpsLabel(max)}</span>
        </span>
        <span style={{ width: `${pct(fixedBps)}%` }}>Fixed</span>
      </div>

      <div className="fs-stances" role="group" aria-label="Ready splits">
        {stances(burnOwn).map((s) => (
          <button key={s.id} type="button" aria-pressed={holderBps === s.holderBps} onClick={() => onHolderBps(s.holderBps)} className="fs-stance">
            <span>{s.label}</span>
            <span className="num">
              {pct(s.holderBps)} <i aria-hidden>/</i> {pct(max - s.holderBps)}
            </span>
          </button>
        ))}
      </div>

      <p className={`fs-say ${holderBps === max ? "fs-say-warn" : ""}`} role="status">
        {holderBps === 0
          ? `No rewards for holders: ${coin} launches as a plain coin with nothing to claim.`
          : holderBps === max
            ? `You keep nothing from trading fees, for good. Everything that would be yours goes to ${coin} holders.`
            : `Holders are paid in ETH, by how much ${coin} they hold, and claim it on the coin’s page.`}
      </p>

      <table className="fs-ledger">
        <caption>
          Per 100 ETH of buys, the {feeLabel(split.fee)} fee is <span className="num">{ethText(feeShareEth(100, split.fee, 10_000))} ETH</span>. Where it goes:
        </caption>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.bps === 0 ? "fs-row-none" : undefined}>
              <th scope="row">
                <span>
                  <i className={`fs-dot ${r.tone}`} aria-hidden />
                  {r.label}
                  {r.fixed ? (
                    <span className="fs-lock">
                      <IconLock size={11} />
                      <span className="sr-only">fixed</span>
                    </span>
                  ) : null}
                </span>
              </th>
              <td className="num">{bpsLabel(r.bps)}</td>
              <td className="num">{eth(r.bps)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <button type="button" role="switch" aria-checked={burnOwn} onClick={() => onBurnOwn(!burnOwn)} className="fs-switch">
        <span className="fs-switch-track" aria-hidden>
          <i />
        </span>
        <span className="min-w-0">
          <span className="fs-switch-title">Burn {coin} with 10% of its fees</span>
          <span className="fs-switch-body">
            Buys {coin} back a little at a time and burns it, for good. Off, that 10% joins your side to keep or give to holders.
          </span>
        </span>
      </button>
    </div>
  );
}

/**
 * `toHolders` is how hook launches do it (../hooks): an early buy pays part of its ETH as a fee, which goes to the
 * coin's holders, instead of losing part of its coins to a burn.
 */
export function SnipeGuard({ coin, seconds, onSeconds, toHolders = false }: { coin: string; seconds: number; onSeconds: (seconds: number) => void; toHolders?: boolean }) {
  const stops = ANTI_SNIPE_STOPS;
  const index = Math.max(0, stops.indexOf(seconds as (typeof stops)[number]));
  const rail = useRef<HTMLDivElement>(null);
  const moments = toHolders ? hookFallMoments(seconds) : fallMoments(seconds);
  const move = (to: number) => {
    const next = Math.min(stops.length - 1, Math.max(0, to));
    onSeconds(stops[next]);
    rail.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    const to = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: stops.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };

  return (
    <div className="sg">
      <div ref={rail} className="sg-rail" role="radiogroup" aria-label="How long anti-snipe lasts" onKeyDown={onKey} style={{ ["--sg-at" as string]: index / (stops.length - 1) }}>
        <span className="sg-line" aria-hidden>
          <i />
        </span>
        {stops.map((s, i) => (
          <button key={s} type="button" role="radio" aria-checked={i === index} tabIndex={i === index ? 0 : -1} onClick={() => onSeconds(s)} className={`sg-stop ${i <= index && index > 0 ? "sg-stop-in" : ""}`}>
            <i aria-hidden />
            <span>{fallLabel(s, true)}</span>
          </button>
        ))}
      </div>

      {seconds > 0 ? (
        <>
          <div
            className="sg-fall"
            role="img"
            aria-label={`${toHolders ? "What is left of a buy after the early fee" : "What a buy keeps"}: ${moments.map((m) => `${keptLabel(m.keptBps)} at ${m.at === 0 ? "launch" : fallLabel(m.at)}`).join(", ")}.`}
          >
            <p className="sg-fall-cap">{toHolders ? <>What is left of a buy after the early fee <span>the fee is paid to holders</span></> : <>What a buy keeps <span>the rest is burned</span></>}</p>
            <div className="sg-vessels">
              {moments.map((m, i) => (
                <div key={i} className={`sg-vessel ${m.keptBps === 10_000 ? "sg-vessel-full" : ""}`}>
                  <span className="num sg-kept">{keptLabel(m.keptBps)}</span>
                  <span className="sg-glass">
                    <i style={{ height: `${Math.max(3, m.keptBps / 100)}%` }} />
                  </span>
                  <span className="num sg-when">{m.at === 0 ? "Launch" : fallLabel(m.at, true)}</span>
                </div>
              ))}
            </div>
          </div>
          {toHolders ? (
            <>
              <p className="sg-say" role="status">
                A bot that buys the moment {coin} launches pays <b className="num">98%</b> of its ETH as an early fee. Halfway, at {fallLabel(Math.round(seconds / 2))}, the fee is about half. From{" "}
                <b className="num">{fallLabel(seconds)}</b> on, there is no early fee.
              </p>
              <ul className="sg-facts">
                <li>
                  <IconCheck size={11} />
                  Your own first buy never pays it.
                </li>
                <li>
                  <IconCheck size={11} />
                  Sells never pay it.
                </li>
                <li>
                  <IconCheck size={11} />
                  The fee is paid in ETH to {coin}’s holders once the time is up.
                </li>
              </ul>
              <p className="sg-care">Real early buyers pay it too. They see the fee before they buy, and the amount they are quoted already counts it. A short time stops bots without making people wait.</p>
            </>
          ) : (
            <>
          <p className="sg-say" role="status">
            A bot that buys the moment {coin} launches keeps <b className="num">1%</b> of its coins. Halfway, at {fallLabel(Math.round(seconds / 2))}, a buyer keeps about half. From{" "}
            <b className="num">{fallLabel(seconds)}</b> on, every buy keeps everything.
          </p>
          <ul className="sg-facts">
            <li>
              <IconCheck size={11} />
              Your own first buy is never cut.
            </li>
            <li>
              <IconCheck size={11} />
              Sells and wallet-to-wallet transfers are never cut.
            </li>
            <li>
              <IconCheck size={11} />
              The cut is burned, and the buyer’s ETH stays in your locked pool.
            </li>
          </ul>
          <p className="sg-care">Real early buyers are cut too, and only chimi.club warns them before they buy. A short time stops bots without making people wait.</p>
            </>
          )}
        </>
      ) : (
        <p className="sg-off" role="status">
          Off. Anyone can buy any amount from the first block, bots included.
        </p>
      )}
    </div>
  );
}
