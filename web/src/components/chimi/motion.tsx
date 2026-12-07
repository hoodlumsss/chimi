import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/*
 * Small pieces of motion shared across the app: numbers that roll to a new value and flash which way they went, list
 * rows that glide to their new place when the order changes, and rows that light up when a fresh trade lands. Each
 * one stands still for anyone who asked for less motion. (Sections that rise in as they're scrolled to use the CSS
 * `reveal` class in styles.css instead.)
 */

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * A number that moves when it changes: it rolls from the old value to the new one and flashes green going up, red going
 * down. `value` is in the unit a change is judged in (ETH for a market cap) and `format` turns it into text, so a new
 * ETH price re-labels it without a flash. With `countUp` the first value counts up from zero as well.
 */
export function LiveNumber({
  value,
  format,
  countUp = false,
  flash = true,
  ms = 700,
  className = "",
}: {
  value: number | undefined;
  format: (n: number) => ReactNode;
  countUp?: boolean;
  flash?: boolean;
  ms?: number;
  className?: string;
}) {
  const [shown, setShown] = useState(value);
  const [dir, setDir] = useState<"" | "up" | "down">("");
  // The value last asked for, and the one on screen right now (mid-roll, it's between the two).
  const last = useRef<number | undefined>(countUp ? undefined : value);
  const onScreen = useRef<number | undefined>(countUp ? undefined : value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useIsoLayoutEffect(() => {
    const prev = last.current;
    last.current = value;
    if (value === undefined || !Number.isFinite(value)) {
      onScreen.current = value;
      setShown(value);
      return;
    }
    // Roll on from wherever the number is now, so a change mid-roll carries on smoothly (and an effect run twice
    // picks up where the first left off).
    const from = onScreen.current === undefined || !Number.isFinite(onScreen.current) ? (countUp ? 0 : value) : onScreen.current;
    // A page in a background tab draws no frames, so there's nothing to roll for: show the number as it is.
    if (from === value || reducedMotion() || document.hidden) {
      onScreen.current = value;
      setShown(value);
      return;
    }
    if (flash && prev !== undefined && Number.isFinite(prev) && prev !== value) {
      setDir(value > prev ? "up" : "down");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDir(""), 1200);
    }
    let frame = 0;
    // The clock starts on the first frame drawn, so a page busy mounting doesn't skip the roll.
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / ms);
      const v = from + (value - from) * easeOut(t);
      onScreen.current = v;
      setShown(v);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    onScreen.current = from;
    setShown(from);
    frame = requestAnimationFrame(step);
    // A window the browser isn't drawing (hidden behind other windows) never gets a frame, and the number would sit at
    // its starting point until someone looked. Land on the real value once the roll should long be over.
    const landing = setTimeout(() => {
      cancelAnimationFrame(frame);
      onScreen.current = value;
      setShown(value);
    }, ms + 1500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(landing);
    };
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <span className={`live-num ${className}`} data-dir={dir || undefined}>
      {shown === undefined || !Number.isFinite(shown) ? "—" : format(shown)}
    </span>
  );
}

/**
 * Rows that change places glide to their new place instead of jumping (up and down a list, or along a row of tiles),
 * and rows new to the list fade in. Mark each row with `data-flip={key}`; `order` is the rows' keys joined, so it
 * changes exactly when the order does.
 */
export function useFlip(box: RefObject<HTMLElement | null>, order: string) {
  const spots = useRef(new Map<string, { x: number; y: number }>());
  const was = useRef(order);
  useIsoLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const rows = el.querySelectorAll<HTMLElement>("[data-flip]");
    const next = new Map<string, { x: number; y: number }>();
    rows.forEach((row) => next.set(row.dataset.flip!, { x: row.offsetLeft, y: row.offsetTop }));
    if (order !== was.current && spots.current.size > 0 && !reducedMotion()) {
      rows.forEach((row) => {
        const before = spots.current.get(row.dataset.flip!);
        const after = next.get(row.dataset.flip!)!;
        if (before === undefined) {
          row.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: "ease-out" });
        } else if (Math.abs(before.x - after.x) > 1 || Math.abs(before.y - after.y) > 1) {
          row.animate([{ transform: `translate(${before.x - after.x}px, ${before.y - after.y}px)` }, { transform: "none" }], { duration: 560, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
        }
      });
    }
    spots.current = next;
    was.current = order;
  });
}

/**
 * Which items were just hit by something new (a fresh trade): `stamp` changes when it happens, `tone` says how. Items
 * are marked for `ms`, so a row can light up. Nothing is marked until `armed` (the first full read), so opening the
 * page doesn't light everything at once.
 */
export function useHits(items: { id: string; stamp?: string; tone: string }[], armed: boolean, ms = 1800): Record<string, string> {
  const seen = useRef<Map<string, string | undefined> | null>(null);
  const [hits, setHits] = useState<Record<string, string>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const key = items.map((i) => `${i.id}=${i.stamp ?? ""}`).join("|");
  useEffect(() => {
    if (!armed) return;
    const fresh: Record<string, string> = {};
    if (seen.current) {
      for (const item of items) {
        // Only an item already on the list counts: one that just appeared (a filter, a new launch) isn't a trade.
        if (item.stamp && seen.current.has(item.id) && seen.current.get(item.id) !== item.stamp) fresh[item.id] = item.tone;
      }
    }
    seen.current = new Map(items.map((i) => [i.id, i.stamp]));
    const ids = Object.keys(fresh);
    if (ids.length === 0 || reducedMotion()) return;
    setHits((h) => ({ ...h, ...fresh }));
    for (const id of ids) {
      clearTimeout(timers.current.get(id));
      timers.current.set(
        id,
        setTimeout(() => {
          setHits((h) => {
            const next = { ...h };
            delete next[id];
            return next;
          });
          timers.current.delete(id);
        }, ms),
      );
    }
    // `items` is keyed by `key`.
  }, [key, armed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => clearTimeout(t));
  }, []);
  return hits;
}
