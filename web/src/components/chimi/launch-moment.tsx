import { useEffect, useRef } from "react";
import { giwaChain } from "@/lib/chimi/chain";
import { IconExternal } from "@/components/chimi/icons";
import { TokenArt } from "@/components/chimi/token-logo";

/*
 * The moment a coin goes live: the screen dims, the new coin's picture rises into a slow turn of gold light, and
 * Chimi's seal stamps onto it with a ring of ink, the way a seal is pressed onto a finished document. Then the name,
 * and a button into the coin's page; it goes there by itself after a few seconds.
 */

const ONWARD_MS = 6000;

export function LaunchMoment({ token, symbol, name, image, onOpen }: { token: string; symbol: string; name: string; image?: string; onOpen: () => void }) {
  const opened = useRef(false);
  const open = () => {
    if (opened.current) return;
    opened.current = true;
    onOpen();
  };
  const openRef = useRef(open);
  openRef.current = open;
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onward = setTimeout(() => openRef.current(), ONWARD_MS);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") openRef.current();
    };
    window.addEventListener("keydown", onKey);
    const focus = setTimeout(() => button.current?.focus({ preventScroll: true }), 900);
    return () => {
      clearTimeout(onward);
      clearTimeout(focus);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div className="launch-moment" role="dialog" aria-modal="true" aria-label={`${symbol} is live`}>
      <div className="launch-moment-body">
        <div className="launch-moment-stage" aria-hidden>
          <span className="launch-moment-rays" />
          <span className="launch-moment-art">
            <TokenArt symbol={symbol} image={image} />
          </span>
          <span className="launch-moment-ink" />
          <span className="launch-moment-seal">
            <img src="/brand/mark.jpg" alt="" width={84} height={84} />
          </span>
        </div>
        <p className="launch-moment-kicker">Live on {giwaChain.name}</p>
        <h2 className="launch-moment-title">${symbol} is live</h2>
        <p className="launch-moment-sub">
          {name}’s pool is open and locked. Trading starts now.
        </p>
        <div className="launch-moment-actions">
          <button ref={button} type="button" onClick={open} className="btn btn-lg btn-primary">
            Open ${symbol}
          </button>
          <a href={`${giwaChain.blockExplorers.default.url}/address/${token}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-fg">
            View contract <IconExternal size={11} />
          </a>
        </div>
        <span aria-hidden className="launch-moment-timer" style={{ animationDuration: `${ONWARD_MS}ms` }} />
      </div>
    </div>
  );
}
