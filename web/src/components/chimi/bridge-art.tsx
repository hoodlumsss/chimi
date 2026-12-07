import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/*
 * The Bridge page's banner: Ethereum on the left, GIWA on the right (a planet tiled like a roof, since giwa is the
 * Korean roof tile), and a band of light drawn between them with beads running along it the way the ETH goes: left to
 * right for a deposit, back for a withdrawal. The planets are SVG; the light and the stars are drawn on a canvas,
 * which stops when the tab is hidden and draws one still frame for anyone who asked for less motion.
 */

type Layout = { phone: boolean; r: number; cy: number; lx: number; rx: number; top: number };

function layoutOf(w: number, h: number): Layout {
  const phone = w < 640;
  const r = phone ? 27 : Math.max(48, Math.min(82, w * 0.066));
  const lx = phone ? 44 : Math.max(r + 28, w * 0.13);
  return { phone, r, cy: phone ? 74 : h * 0.46, lx, rx: w - lx, top: phone ? 10 : 20 };
}

/** The arc's four control points: from the top right of Ethereum, high over the title, to the top left of GIWA. */
function arcOf({ r, cy, lx, rx, top }: Layout) {
  const a = (-40 * Math.PI) / 180;
  const p0 = { x: lx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  const p3 = { x: rx - r * Math.cos(a), y: p0.y };
  const span = p3.x - p0.x;
  return [p0, { x: p0.x + span * 0.2, y: top - 12 }, { x: p3.x - span * 0.2, y: top - 12 }, p3] as const;
}

function pointAt(arc: ReturnType<typeof arcOf>, u: number) {
  const [p0, p1, p2, p3] = arc;
  const v = 1 - u;
  const a = v * v * v;
  const b = 3 * v * v * u;
  const c = 3 * v * u * u;
  const d = u * u * u;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

const INTRO_MS = 1500;
const BEADS = 8;

export function BridgeArt({ direction, from, to, children }: { direction: "in" | "out"; from: string; to: string; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const dir = useRef(direction);
  dir.current = direction;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !size || size.w === 0) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(size.w * dpr);
    cv.height = Math.round(size.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const lay = layoutOf(size.w, size.h);
    const arc = arcOf(lay);
    const samples = Array.from({ length: 121 }, (_, i) => pointAt(arc, i / 120));
    // Stars in a fixed scatter (seeded, so a resize doesn't reshuffle the sky).
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const stars = Array.from({ length: Math.round(size.w / 16) }, () => ({ x: rand() * size.w, y: rand() * size.h * 0.9, r: 0.4 + rand() * 0.9, phase: rand() * 6.28, speed: 0.6 + rand() * 1.4 }));
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const gradient = ctx.createLinearGradient(arc[0].x, 0, arc[3].x, 0);
    gradient.addColorStop(0, "rgba(154,168,255,0.95)");
    gradient.addColorStop(0.5, "rgba(255,226,168,1)");
    gradient.addColorStop(1, "rgba(240,128,92,0.95)");

    const line = (upTo: number, width: number, alpha: number, blur: number) => {
      const last = Math.max(1, Math.round(upTo * 120));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = gradient;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.shadowColor = "rgba(255,214,150,0.8)";
      ctx.shadowBlur = blur;
      ctx.beginPath();
      ctx.moveTo(samples[0]!.x, samples[0]!.y);
      for (let i = 1; i <= last; i++) ctx.lineTo(samples[i]!.x, samples[i]!.y);
      ctx.stroke();
      ctx.restore();
    };
    const dot = (x: number, y: number, r: number, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
      g.addColorStop(0, "rgba(255,248,230,1)");
      g.addColorStop(0.25, "rgba(255,222,160,0.7)");
      g.addColorStop(1, "rgba(255,200,140,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r * 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    let start = 0;
    let frame = 0;
    // Where the beads are along the arc; it keeps running the same way after a switch of direction.
    let phase = 0;
    let last = 0;
    const draw = (now: number) => {
      if (!start) start = now;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const t = (now - start) / 1000;
      ctx.clearRect(0, 0, size.w, size.h);
      for (const s of stars) {
        ctx.globalAlpha = still ? 0.5 : 0.2 + 0.6 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        ctx.fillStyle = "#f4f2ec";
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const intro = still ? 1 : Math.min(1, (now - start) / INTRO_MS);
      const drawn = 1 - Math.pow(1 - intro, 3);
      line(drawn, 6, 0.18, 22);
      line(drawn, 1.6, 0.95, 10);
      if (intro < 1) {
        const head = pointAt(arc, drawn);
        dot(head.x, head.y, 2.6, 1);
      } else {
        phase = (phase + (dt / 1000) * 0.11 * (dir.current === "in" ? 1 : -1) + 1) % 1;
        for (let k = 0; k < BEADS; k++) {
          const u = (phase + k / BEADS) % 1;
          const p = pointAt(arc, u);
          // Beads fade in as they leave one world and out as they reach the other.
          dot(p.x, p.y, 1.7, Math.sin(Math.PI * u) * 0.95);
        }
      }
      if (!still && !document.hidden) frame = requestAnimationFrame(draw);
    };
    const resume = () => {
      if (!document.hidden && !still) {
        cancelAnimationFrame(frame);
        last = 0;
        frame = requestAnimationFrame(draw);
      }
    };
    frame = requestAnimationFrame(draw);
    document.addEventListener("visibilitychange", resume);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [size]);

  const lay = size ? layoutOf(size.w, size.h) : undefined;
  return (
    <div ref={box} className="br-hero">
      <canvas ref={canvas} aria-hidden className="br-sky" style={size ? { width: size.w, height: size.h } : undefined} />
      {lay && size ? (
        <svg aria-hidden className="br-worlds" viewBox={`0 0 ${size.w} ${size.h}`} width={size.w} height={size.h}>
          <EthWorld cx={lay.lx} cy={lay.cy} r={lay.r} />
          <GiwaWorld cx={lay.rx} cy={lay.cy} r={lay.r} />
        </svg>
      ) : null}
      {lay ? (
        <>
          <span className="br-name" style={{ left: lay.lx, top: lay.cy + lay.r + 12 }}>
            {from}
          </span>
          <span className="br-name" style={{ left: lay.rx, top: lay.cy + lay.r + 12 }}>
            {to}
          </span>
        </>
      ) : null}
      <div className="br-title">{children}</div>
    </div>
  );
}

function EthWorld({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const id = useId().replace(/:/g, "");
  const s = r / 60;
  return (
    <g className="br-world br-world-eth">
      <defs>
        <radialGradient id={`${id}-fill`} cx="35%" cy="30%" r="80%">
          <stop offset="0" stopColor="#2a3266" />
          <stop offset=".6" stopColor="#141935" />
          <stop offset="1" stopColor="#0a0d1d" />
        </radialGradient>
        <radialGradient id={`${id}-halo`}>
          <stop offset=".55" stopColor="rgba(124,140,255,.35)" />
          <stop offset="1" stopColor="rgba(124,140,255,0)" />
        </radialGradient>
      </defs>
      <circle className="br-halo" cx={cx} cy={cy} r={r * 1.7} fill={`url(#${id}-halo)`} />
      <circle cx={cx} cy={cy} r={r} fill={`url(#${id}-fill)`} stroke="rgba(154,168,255,.55)" strokeWidth="1.5" />
      {/* Ethereum's diamond. */}
      <g transform={`translate(${cx} ${cy}) scale(${s})`}>
        <path d="M0 -36 L22 2 L0 14 L-22 2 Z" fill="#c9d1ff" />
        <path d="M0 -36 L22 2 L0 14 Z" fill="#9aa8ff" />
        <path d="M0 19 L22 6 L0 36 L-22 6 Z" fill="#c9d1ff" />
        <path d="M0 19 L22 6 L0 36 Z" fill="#9aa8ff" />
      </g>
    </g>
  );
}

function GiwaWorld({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const id = useId().replace(/:/g, "");
  const tile = Math.max(8, r / 4.2);
  const rx = r * 1.55;
  const ry = r * 0.36;
  const ring = (front: boolean) => (front ? `M${cx + rx},${cy} A${rx} ${ry} 0 0 1 ${cx - rx},${cy}` : `M${cx - rx},${cy} A${rx} ${ry} 0 0 1 ${cx + rx},${cy}`);
  return (
    <g className="br-world br-world-giwa">
      <defs>
        <radialGradient id={`${id}-fill`} cx="35%" cy="30%" r="85%">
          <stop offset="0" stopColor="#16406f" />
          <stop offset=".65" stopColor="#0b2443" />
          <stop offset="1" stopColor="#06111f" />
        </radialGradient>
        <radialGradient id={`${id}-halo`}>
          <stop offset=".55" stopColor="rgba(227,184,102,.3)" />
          <stop offset="1" stopColor="rgba(227,184,102,0)" />
        </radialGradient>
        {/* Roof tiles: rows of scallops, every other row half a tile along. */}
        <pattern id={`${id}-tiles`} width={tile * 2} height={tile * 1.6} patternUnits="userSpaceOnUse" patternTransform={`translate(${cx} ${cy}) rotate(-8)`}>
          <path d={`M0 ${tile * 0.8} a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0`} fill="none" stroke="rgba(124,196,255,.55)" strokeWidth="1.2" />
          <path d={`M${-tile / 2} ${tile * 1.6} a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0`} fill="none" stroke="rgba(124,196,255,.4)" strokeWidth="1.2" />
        </pattern>
        <clipPath id={`${id}-clip`}>
          <circle cx={cx} cy={cy} r={r} />
        </clipPath>
      </defs>
      <circle className="br-halo br-halo-late" cx={cx} cy={cy} r={r * 1.7} fill={`url(#${id}-halo)`} />
      <g transform={`rotate(-16 ${cx} ${cy})`}>
        <path d={ring(false)} fill="none" stroke="rgba(227,184,102,.55)" strokeWidth="1.6" />
      </g>
      <circle cx={cx} cy={cy} r={r} fill={`url(#${id}-fill)`} />
      <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} fill={`url(#${id}-tiles)`} clipPath={`url(#${id}-clip)`} />
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,226,168,.5)" strokeWidth="1.5" />
      <g transform={`rotate(-16 ${cx} ${cy})`}>
        <path d={ring(true)} fill="none" stroke="rgba(255,226,168,.9)" strokeWidth="1.8" />
      </g>
    </g>
  );
}
