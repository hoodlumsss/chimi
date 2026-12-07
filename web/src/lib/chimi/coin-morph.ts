import { useEffect, useState, type MouseEvent } from "react";

/*
 * Opening a coin from the board. The page change is a view transition (router.tsx), and the link pressed hands the
 * coin page its picture and its name: they travel from the tile into the coin page's header while the board sinks
 * away behind them, and the picture lands with a ring of seal ink. Going back, the same tile takes them home again.
 *
 * Only the link pressed carries the names for that one change (a name can be on one thing at a time). The coin page's
 * logo and title carry them always (.vt-coin-art and .vt-coin-name in styles.css).
 */

export const ART = "coin-art";
export const NAME = "coin-name";

/** The kind of the next page change, read once by the router: "coin" when a board link was pressed. */
let next: "coin" | undefined;
/** The link the coin was opened from, so the way back can land on it; `until` is set when the coin page closes. */
let from: { key: string; token: string; until: number } | undefined;
/** The coin page that should land its picture with the ink ring. */
let landing: string | undefined;

const canMorph = () =>
  typeof document !== "undefined" &&
  typeof document.startViewTransition === "function" &&
  document.visibilityState === "visible" &&
  !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Takes the names off whatever had them, so a second press (or a press after the way back) starts clean. */
function clearNames() {
  document.querySelectorAll<HTMLElement>("[data-morphing]").forEach((el) => {
    el.style.viewTransitionName = "";
    el.removeAttribute("data-morphing");
  });
}

function name(el: HTMLElement | null, value: string) {
  if (!el) return;
  el.style.viewTransitionName = value;
  el.setAttribute("data-morphing", "");
}

/**
 * Put on a coin link's onClick. `key` says which link it was ("trend:0x…"), for the way back. The link sits inside a
 * `[data-morph]` box holding a `[data-morph-art]` and a `[data-morph-name]`.
 */
export function morphFrom(e: MouseEvent<HTMLElement>, key: string, token: string) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !canMorph()) return;
  clearNames();
  const box = (e.currentTarget.closest("[data-morph]") as HTMLElement | null) ?? e.currentTarget;
  name(box.querySelector<HTMLElement>("[data-morph-art]"), ART);
  name(box.querySelector<HTMLElement>("[data-morph-name]"), NAME);
  next = "coin";
  from = { key, token: token.toLowerCase(), until: Number.POSITIVE_INFINITY };
  landing = token.toLowerCase();
  // If the page change never happens (it was stopped), the names come off anyway.
  window.setTimeout(clearNames, 1500);
}

/** For the router: the kind of page change starting now. */
export function takeNavType(): string {
  const type = next ?? "page";
  next = undefined;
  return type;
}

/** The coin page calls this while it's open: whether it was opened from a board link, so its picture lands with the ring. */
export function useLanding(token: string): boolean {
  const [land] = useState(() => landing === token.toLowerCase());
  useEffect(() => {
    landing = undefined;
    const mine = from?.token === token.toLowerCase() ? from : undefined;
    if (mine) mine.until = Number.POSITIVE_INFINITY;
    // Leaving the coin page: a return to the board right away lands on the link it was opened from.
    return () => {
      if (mine) mine.until = performance.now() + 1500;
    };
  }, [token]);
  return land;
}

/** True for a moment when the board comes back from the coin this link opened: the link then carries the names. */
export function useWayBack(key: string): boolean {
  const [back, setBack] = useState(() => !!from && from.key === key && performance.now() < from.until && canMorph());
  useEffect(() => {
    if (!back) return;
    from = undefined;
    const t = window.setTimeout(() => setBack(false), 1000);
    return () => window.clearTimeout(t);
  }, [back]);
  return back;
}
