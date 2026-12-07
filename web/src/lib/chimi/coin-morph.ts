import { useEffect, useState, type MouseEvent } from "react";

/*
 * Opening a coin from the board, as a seal being stamped. The page change is a view transition (router.tsx) and the
 * link pressed hands the coin page its picture. The picture lifts off the board (it grows a little and tilts, as if
 * picked up), arcs up and over to the coin page's logo, and presses down into it with a small give. The coin page
 * then spreads out from that spot like ink soaking into paper, its title is brushed in, and a ring of seal ink
 * spreads from the logo. Going back, the picture is stamped onto the link it came from and the board spreads from
 * there.
 *
 * Only the link pressed carries the name for that one change (a name can be on one thing at a time). The coin page's
 * logo carries it always (.vt-coin-art in styles.css).
 */

export const ART = "coin-art";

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

/** Takes the name off whatever had it, so a second press (or a press after the way back) starts clean. */
function clearNames() {
  document.querySelectorAll<HTMLElement>("[data-morphing]").forEach((el) => {
    el.style.viewTransitionName = "";
    el.removeAttribute("data-morphing");
  });
}

/**
 * Put on a coin link's onClick. `key` says which link it was ("trend:0x…", "list:0x…", "grid:0x…"), for the way back.
 * The link sits inside a `[data-morph]` box holding a `[data-morph-art]`: the picture that flies.
 */
export function morphFrom(e: MouseEvent<HTMLElement>, key: string, token: string) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !canMorph()) return;
  clearNames();
  const box = (e.currentTarget.closest("[data-morph]") as HTMLElement | null) ?? e.currentTarget;
  const art = box.querySelector<HTMLElement>("[data-morph-art]");
  if (!art) return;
  art.style.viewTransitionName = ART;
  art.setAttribute("data-morphing", "");
  next = "coin";
  from = { key, token: token.toLowerCase(), until: Number.POSITIVE_INFINITY };
  landing = token.toLowerCase();
  // If the page change never happens (it was stopped), the name comes off anyway.
  window.setTimeout(clearNames, 1500);
}

/**
 * For the router: the kind of page change starting now, given where it goes. A board link pressed makes it "coin"; so
 * does going back to the board (by any link, or the browser's Back) from a coin that was opened from it, so the
 * picture is stamped back onto its link.
 */
export function takeNavType(to?: string): string {
  const backToBoard = to === "/" && !!from && from.until === Number.POSITIVE_INFINITY;
  const type = next ?? (backToBoard ? "coin" : "page");
  next = undefined;
  return type;
}

/** The coin page calls this while it's open: whether it was opened from a board link, so it lands with the ring. */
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

/**
 * The board calls this once: which link ("trend:0x…" and so on) the board is coming back to from its coin, for a
 * moment. That link's picture then carries the name, so the coin's picture is stamped back onto it.
 */
export function useWayBackKey(): string | undefined {
  const [back, setBack] = useState(() => (from && performance.now() < from.until && canMorph() ? from.key : undefined));
  useEffect(() => {
    if (!back) return;
    from = undefined;
    const t = window.setTimeout(() => setBack(undefined), 1000);
    return () => window.clearTimeout(t);
  }, [back]);
  return back;
}

/** Props that make a picture carry the name, for the link the board is coming back to. */
export function wayBackProps(on: boolean) {
  return on ? { style: { viewTransitionName: ART }, "data-morphing": "" } : {};
}

type Box = { x: number; y: number; w: number; h: number };

function boxOf(transform: string, width: string, height: string): Box | undefined {
  try {
    const m = new DOMMatrixReadOnly(transform === "none" ? undefined : transform);
    const w = parseFloat(width);
    const h = parseFloat(height);
    if (!Number.isFinite(w) || !Number.isFinite(h)) return undefined;
    return { x: m.e, y: m.f, w, h };
  } catch {
    return undefined;
  }
}

const FLIGHT_MS = 620;
const INK_DELAY_MS = 230;
const INK_MS = 600;

/**
 * Called by the router for every page change: a "coin" change gets the stamp. The browser's own version would slide
 * the picture straight across; this one replaces it, once the browser has worked out where the picture starts and
 * ends. If anything about it can't be read, the plain version (styles.css) plays instead.
 */
export function shapeCoinFlight(transition: ViewTransition, types: readonly string[] | undefined) {
  if (!types?.includes("coin")) return;
  transition.ready
    .then(() => {
      const html = document.documentElement;
      const of = (pseudo: string) => document.getAnimations().filter((a) => a.playState !== "finished" && (a.effect as KeyframeEffect | null)?.pseudoElement === pseudo);
      // Ours hold their last frame while the change runs; once it's over they must go, or the next change's picture and
      // pages would start out stuck where these ended.
      const ours: Animation[] = [];
      void transition.finished.finally(() => ours.forEach((a) => a.cancel()));
      const group = of(`::view-transition-group(${ART})`)[0];
      const start = group ? (group.effect as KeyframeEffect).getKeyframes()[0] : undefined;
      if (!group || !start) return;
      const a = boxOf(String(start.transform ?? "none"), String(start.width ?? ""), String(start.height ?? ""));
      if (!a) return;
      // Where it lands: the group's own resting place, read once the browser's flight is off it (while that runs, the
      // computed style is wherever the flight has got to).
      group.cancel();
      const end = getComputedStyle(html, `::view-transition-group(${ART})`);
      const b = boxOf(end.transform, end.width, end.height);
      if (!b) {
        group.play();
        return;
      }

      // Where it would land is off the screen (back to a board opened at the top, its link further down): the seal
      // lifts and fades where it is instead, and the page spreads from there.
      const onScreen = b.y < innerHeight && b.y + b.h > 0 && b.x < innerWidth && b.x + b.w > 0;
      if (!onScreen) {
        ours.push(
          html.animate(
            [
              { transform: `translate(${a.x}px, ${a.y}px)`, width: `${a.w}px`, height: `${a.h}px`, opacity: 1 },
              { transform: `translate(${a.x}px, ${a.y - 24}px) scale(1.12) rotate(-6deg)`, width: `${a.w}px`, height: `${a.h}px`, opacity: 0 },
            ],
            { duration: 360, easing: "cubic-bezier(0.3, 0.7, 0.4, 1)", fill: "both", pseudoElement: `::view-transition-group(${ART})` },
          ),
        );
        spread(a);
        return;
      }

      // Lifted: halfway along, above the straight line by a fifth of the distance, a little bigger, tilted.
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const lift = Math.min(150, Math.max(40, dist * 0.22));
      const midW = ((a.w + b.w) / 2) * 1.12;
      const midH = ((a.h + b.h) / 2) * 1.12;
      const mid = { x: (a.x + b.x) / 2 - (midW - (a.w + b.w) / 2) / 2, y: (a.y + b.y) / 2 - lift - (midH - (a.h + b.h) / 2) / 2 };
      const at = (box: { x: number; y: number }, extra = "") => `translate(${box.x}px, ${box.y}px)${extra}`;
      const flight = html.animate(
        [
          { offset: 0, transform: at(a), width: `${a.w}px`, height: `${a.h}px`, easing: "cubic-bezier(0.3, 0.7, 0.4, 1)" },
          { offset: 0.48, transform: at(mid, " rotate(-6deg)"), width: `${midW}px`, height: `${midH}px`, easing: "cubic-bezier(0.55, 0, 0.75, 0.45)" },
          { offset: 0.84, transform: at(b, " scale(1.04)"), width: `${b.w}px`, height: `${b.h}px`, easing: "ease-in" },
          { offset: 0.92, transform: at(b, " scale(0.93)"), width: `${b.w}px`, height: `${b.h}px`, easing: "ease-out" },
          { offset: 1, transform: at(b), width: `${b.w}px`, height: `${b.h}px` },
        ],
        { duration: FLIGHT_MS, fill: "both", pseudoElement: `::view-transition-group(${ART})` },
      );
      ours.push(flight);
      spread(b);

      // The new page spreads from the picture's spot, a soft-edged circle growing until it covers the screen; the page
      // it leaves dims under it.
      function spread(from: Box) {
        const cx = from.x + from.w / 2;
        const cy = from.y + from.h / 2;
        const r = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy)) * 1.3;
        for (const anim of [...of("::view-transition-new(root)"), ...of("::view-transition-old(root)")]) anim.cancel();
        const ink = "radial-gradient(circle closest-side, #000 72%, transparent)";
        ours.push(
          html.animate(
            [
              { maskImage: ink, maskRepeat: "no-repeat", maskSize: "0px 0px", maskPosition: `${cx}px ${cy}px` },
              { maskImage: ink, maskRepeat: "no-repeat", maskSize: `${r * 2}px ${r * 2}px`, maskPosition: `${cx - r}px ${cy - r}px` },
            ],
            { duration: INK_MS, delay: INK_DELAY_MS, easing: "cubic-bezier(0.35, 0.1, 0.25, 1)", fill: "both", pseudoElement: "::view-transition-new(root)" },
          ),
          html.animate([{ opacity: 1, filter: "brightness(1)" }, { opacity: 1, filter: "brightness(0.55)" }], {
            duration: INK_DELAY_MS + INK_MS,
            easing: "ease-out",
            fill: "both",
            pseudoElement: "::view-transition-old(root)",
          }),
        );
      }
    })
    .catch(() => {
      /* skipped (a second click), or no animations to shape: the plain version stands */
    });
}
