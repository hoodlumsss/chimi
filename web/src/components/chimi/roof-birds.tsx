import { useEffect, useRef } from "react";

/*
 * Birds on the home banner's roof. One at a time they fly in, land on the ridge, sit a while, peck or hop, and fly off;
 * then others come. They are drawn over the roof art but under the mist and the shading behind the text.
 *
 * The roof art is cropped to fit the banner (object-fit: cover), so the birds' layer is laid out the same way: a box the
 * size and place of the whole picture, and a perch is a point on the ridge in the picture's own pixels. Nothing here
 * runs for visitors who ask for less motion, and no new bird comes while the banner is off screen or the tab is hidden.
 */

/** The roof picture's size; the still and the loop share it (16:9). */
const ART_W = 1792;
const ART_H = 1008;

/** The gold line along the ridge, measured in the picture: [x, y]. The ridge's top edge sits 17 px above it. */
const GOLD: [number, number][] = [
  [400, 505], [460, 511], [520, 516], [580, 520], [640, 523], [700, 526], [760, 528], [820, 530], [880, 531],
  [940, 531], [1000, 530], [1060, 529], [1120, 527], [1180, 525], [1240, 521], [1300, 518], [1360, 513], [1420, 508],
];
const RIDGE_ABOVE_GOLD = 17;

/** Where the ridge's top edge is at x, in the picture's pixels. */
function ridgeAt(x: number): number {
  for (let i = 1; i < GOLD.length; i++) {
    const [x1, y1] = GOLD[i];
    const [x0, y0] = GOLD[i - 1];
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) - RIDGE_ABOVE_GOLD;
  }
  return GOLD[GOLD.length - 1][1] - RIDGE_ABOVE_GOLD;
}

/** Kinds of bird, so the ones that come next aren't the ones that left. Drawn facing right, feet at the bottom. */
const KINDS = [
  {
    // Long tail, white belly and shoulder.
    name: "pied",
    scale: 1,
    tail: "M12 19.5 L1.5 25.5 L3 27.5 L14 22 Z",
    patch: `<path d="M15.5 20.5 Q21 24 26.5 17.5 Q22 19 15.5 20.5 Z" fill="rgba(226,232,246,0.78)"/><path d="M13.5 13.5 Q17 11.5 20 13.2 Q16.5 14.8 13.5 13.5 Z" fill="rgba(226,232,246,0.6)"/>`,
  },
  {
    // Small and round, short tail.
    name: "round",
    scale: 0.82,
    tail: "M11 18.5 L5 21.5 L6.2 23.6 L12.5 21 Z",
    patch: `<path d="M16 21.5 Q21.5 24 26 18.5 Q21 20.5 16 21.5 Z" fill="rgba(196,170,140,0.42)"/>`,
  },
  {
    // Slim, forked tail.
    name: "fork",
    scale: 0.9,
    tail: "M12 19.5 L2 21 L5.5 22.4 L1.5 25.5 L13.5 22 Z",
    patch: `<path d="M24.5 13.5 Q27.5 16.5 29.5 14 Q27.5 13.4 24.5 13.5 Z" fill="rgba(200,90,70,0.55)"/>`,
  },
] as const;

const INK = "#06070f";

function birdSvg(kind: (typeof KINDS)[number]): string {
  return `<svg viewBox="0 0 40 32" aria-hidden="true">
  <g class="b-body" fill="${INK}">
    <path d="${kind.tail}"/>
    <ellipse cx="18.5" cy="17.5" rx="10" ry="6.4" transform="rotate(-18 18.5 17.5)"/>
    <g class="b-head"><circle cx="27.6" cy="10.6" r="4.9"/><path d="M31.8 9.4 L36.6 10.9 L31.8 12.3 Z"/><circle cx="29" cy="9.6" r="0.75" fill="rgba(255,255,255,0.7)"/></g>
  </g>
  ${kind.patch}
  <g class="b-fold" fill="${INK}"><path d="M12 15.5 Q19 11 25.5 15.5 Q19 21 11.5 19 Z" stroke="rgba(160,176,220,0.22)" stroke-width="0.6"/></g>
  <g class="b-legs" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"><path d="M18 22.5 L17 30.6 M21.4 22 L21.4 30.6 M15.6 30.8 L19 30.8 M20 30.8 L23.4 30.8"/></g>
  <g class="b-wings" fill="${INK}"><path d="M15 15 C12 6 7 1.5 1.5 1.5 C6.5 5 10.5 10 13 17.5 Z M20 14.5 C21.5 6 25 2 30 1 C26.5 5.5 24.5 10 23 16 Z"/></g>
</svg>`;
}

type Perch = { x: number; y: number };
type Bird = { el: HTMLDivElement; perch: Perch; leaving: boolean };

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

export function RoofBirds({ narrowQuery = "(max-width: 639.98px)" }: { narrowQuery?: string }) {
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const layer = layerRef.current;
    const frame = layer?.parentElement;
    if (!layer || !frame) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const narrow = window.matchMedia(narrowQuery);
    let scale = 1;
    let box = { left: 0, top: 0, width: 0, height: 0 };

    // Lay the layer over the picture as object-fit: cover places it: centred (the right end on phones), 42% down.
    const place = () => {
      const w = frame.clientWidth;
      const h = frame.clientHeight;
      scale = Math.max(w / ART_W, h / ART_H);
      const width = ART_W * scale;
      const height = ART_H * scale;
      box = { left: (w - width) * (narrow.matches ? 1 : 0.5), top: (h - height) * 0.42, width, height };
      layer.style.left = `${box.left}px`;
      layer.style.top = `${box.top}px`;
      layer.style.width = `${width}px`;
      layer.style.height = `${height}px`;
      // A bird about 36 px of the picture, kept big enough to see on a phone.
      layer.style.setProperty("--bird", `${Math.max(16, Math.min(26, 36 * scale))}px`);
    };
    place();
    const sizes = new ResizeObserver(place);
    sizes.observe(frame);
    narrow.addEventListener("change", place);

    const birds: Bird[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, fn: () => void) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };

    // The part of the ridge a visitor can see and that isn't behind the words: the banner's right side.
    const freePerch = (): Perch | null => {
      const w = frame.clientWidth;
      const fromX = Math.max(430, (w * (narrow.matches ? 0.45 : 0.58) - box.left) / scale);
      const toX = Math.min(1400, (w * 0.95 - box.left) / scale);
      if (toX - fromX < 40) return null;
      for (let tries = 0; tries < 12; tries++) {
        const x = rand(fromX, toX);
        if (birds.every((b) => Math.abs(b.perch.x - x) > 70)) return { x, y: ridgeAt(x) };
      }
      return null;
    };

    let onScreen = true;
    const awake = () => onScreen && document.visibilityState === "visible";
    const most = () => (narrow.matches ? 2 : 3);

    const pose = (bird: Bird, p: "fly" | "sit") => (bird.el.dataset.pose = p);
    const face = (bird: Bird, right: boolean) => bird.el.style.setProperty("--face", right ? "1" : "-1");

    const arrive = () => {
      const perch = freePerch();
      if (!perch) return;
      const kind = pick(KINDS);
      const el = document.createElement("div");
      el.className = "roof-bird";
      el.style.left = `${(perch.x / ART_W) * 100}%`;
      el.style.top = `${(perch.y / ART_H) * 100}%`;
      el.style.setProperty("--size", String(kind.scale * rand(0.92, 1.08)));
      el.innerHTML = `<div class="roof-bird-turn">${birdSvg(kind)}</div>`;
      const bird: Bird = { el, perch, leaving: false };
      pose(bird, "fly");
      layer.appendChild(el);
      birds.push(bird);

      // In from off the banner, high up on one side, gliding down onto the perch with a little lift before it lands.
      const fromLeft = Math.random() < 0.5;
      face(bird, fromLeft);
      const w = frame.clientWidth;
      const dx = (fromLeft ? -1 : 1) * rand(w * 0.35, w * 0.6);
      const dy = -rand(90, 170);
      const flight = el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)`, opacity: 0 },
          { transform: `translate(${dx * 0.8}px, ${dy * 0.85}px)`, opacity: 1, offset: 0.12 },
          { transform: `translate(${dx * 0.12}px, -16px)`, offset: 0.8 },
          { transform: "translate(0, 0)" },
        ],
        { duration: rand(2200, 3000), easing: "cubic-bezier(0.25, 0.55, 0.35, 1)", fill: "both" },
      );
      flight.onfinish = () => {
        flight.cancel();
        pose(bird, "sit");
        el.animate([{ transform: "scaleY(0.86)" }, { transform: "scaleY(1)" }], { duration: 260, easing: "ease-out" });
        sit(bird, rand(5000, 11000));
      };
    };

    // While it sits it now and then pecks, hops a step or turns round; then it goes.
    const sit = (bird: Bird, left: number) => {
      if (left <= 0) return leave(bird);
      const wait = rand(1400, 3200);
      later(Math.min(wait, left), () => {
        if (bird.leaving) return;
        const roll = Math.random();
        const svg = bird.el.querySelector<SVGGElement>(".b-head");
        if (roll < 0.45 && svg) {
          svg.animate(
            [{ transform: "rotate(0deg)" }, { transform: "rotate(28deg)" }, { transform: "rotate(0deg)" }],
            { duration: 420, easing: "ease-in-out", iterations: Math.random() < 0.5 ? 1 : 2 },
          );
        } else if (roll < 0.7) {
          const turn = bird.el.querySelector<HTMLDivElement>(".roof-bird-turn");
          turn?.animate([{ transform: "translateY(0)" }, { transform: "translateY(-6px)" }, { transform: "translateY(0)" }], {
            duration: 300,
            easing: "ease-out",
          });
          later(150, () => face(bird, bird.el.style.getPropertyValue("--face") !== "1"));
        } else if (roll < 0.85) {
          // A short hop along the ridge.
          const step = rand(-28, 28);
          const x = Math.min(1400, Math.max(430, bird.perch.x + step));
          if (birds.every((b) => b === bird || Math.abs(b.perch.x - x) > 60)) {
            face(bird, step > 0);
            const from = bird.el.getBoundingClientRect();
            bird.perch = { x, y: ridgeAt(x) };
            bird.el.style.left = `${(x / ART_W) * 100}%`;
            bird.el.style.top = `${(bird.perch.y / ART_H) * 100}%`;
            const to = bird.el.getBoundingClientRect();
            const ox = from.left - to.left;
            const oy = from.top - to.top;
            bird.el.animate(
              [
                { transform: `translate(${ox}px, ${oy}px)` },
                { transform: `translate(${ox / 2}px, ${oy / 2 - 9}px)` },
                { transform: "translate(0, 0)" },
              ],
              { duration: 380, easing: "ease-in-out" },
            );
          }
        }
        sit(bird, left - wait);
      });
    };

    // Up and away, off whichever side it faces (mostly), climbing as it goes.
    const leave = (bird: Bird) => {
      if (bird.leaving) return;
      bird.leaving = true;
      const right = Math.random() < 0.75 ? bird.el.style.getPropertyValue("--face") === "1" : Math.random() < 0.5;
      face(bird, right);
      const w = frame.clientWidth;
      const dx = (right ? 1 : -1) * rand(w * 0.4, w * 0.7);
      const dy = -rand(140, 220);
      bird.el.animate([{ transform: "scaleY(1)" }, { transform: "scaleY(0.84)" }], { duration: 160, easing: "ease-in", fill: "forwards" }).onfinish = () => {
        pose(bird, "fly");
        const flight = bird.el.animate(
          [
            { transform: "translate(0, 0)", opacity: 1 },
            { transform: `translate(${dx * 0.18}px, ${dy * 0.3}px)`, offset: 0.25 },
            { transform: `translate(${dx * 0.85}px, ${dy * 0.85}px)`, opacity: 1, offset: 0.85 },
            { transform: `translate(${dx}px, ${dy}px)`, opacity: 0 },
          ],
          { duration: rand(1800, 2500), easing: "cubic-bezier(0.45, 0, 0.75, 0.6)", fill: "forwards" },
        );
        flight.onfinish = () => {
          bird.el.remove();
          birds.splice(birds.indexOf(bird), 1);
        };
      };
    };

    // Every few seconds, if the roof has room, another bird comes. Now and then two come together.
    const tick = () => {
      if (awake() && birds.filter((b) => !b.leaving).length < most()) {
        arrive();
        if (Math.random() < 0.25) later(rand(250, 700), () => birds.length < most() && arrive());
      }
      later(rand(2600, 6000), tick);
    };
    later(1800, tick);

    const watcher = new IntersectionObserver(([entry]) => (onScreen = !!entry?.isIntersecting), { threshold: 0.1 });
    watcher.observe(frame);

    return () => {
      timers.forEach(clearTimeout);
      sizes.disconnect();
      watcher.disconnect();
      narrow.removeEventListener("change", place);
      birds.forEach((b) => b.el.remove());
    };
  }, [narrowQuery]);

  return <div ref={layerRef} className="roof-birds" aria-hidden="true" />;
}
