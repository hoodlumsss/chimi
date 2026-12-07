import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

/*
 * The Bridge page's banner. Ethereum and GIWA sit at the two ends of a roof ridge, the way a chimi sits at the end of
 * one. When the page opens the ridge line draws itself and a row of round end tiles settles under it; then, every few
 * seconds, a wave of light runs from tile to tile the way the ETH goes (to GIWA on Deposit, back on Withdraw) and the
 * logo it reaches ripples. All SVG and CSS: it costs nothing in a hidden tab, and stands still for anyone who asked for
 * less motion.
 */

type Band = { phone: boolean; w: number; h: number; r: number; cy: number; lx: number; rx: number; sag: number; gap: number; tile: number };

function bandOf(w: number): Band {
  const phone = w < 640;
  const r = phone ? 25 : Math.max(44, Math.min(60, w * 0.05));
  const lx = phone ? 34 : Math.max(r + 30, w * 0.13);
  return { phone, w, h: phone ? 118 : 172, r, cy: phone ? 42 : 62, lx, rx: w - lx, sag: phone ? 30 : 48, gap: phone ? 15 : 21, tile: phone ? 3.8 : 5.4 };
}

type Pt = { x: number; y: number };

/** The ridge: from beside one logo to beside the other, sagging in the middle and sweeping up at the ends like a roof. */
function ridgeOf(b: Band): [Pt, Pt, Pt, Pt] {
  const y = b.cy + b.r * 0.22;
  const x0 = b.lx + b.r + 6;
  const x3 = b.rx - b.r - 6;
  const span = x3 - x0;
  return [
    { x: x0, y },
    { x: x0 + span * 0.18, y: y + b.sag },
    { x: x3 - span * 0.18, y: y + b.sag },
    { x: x3, y },
  ];
}

function bezier([p0, p1, p2, p3]: [Pt, Pt, Pt, Pt], u: number): Pt {
  const v = 1 - u;
  return {
    x: v * v * v * p0.x + 3 * v * v * u * p1.x + 3 * v * u * u * p2.x + u * u * u * p3.x,
    y: v * v * v * p0.y + 3 * v * v * u * p1.y + 3 * v * u * u * p2.y + u * u * u * p3.y,
  };
}

/** Points along the ridge an even distance apart (by length, not by the curve's parameter), the ends left clear. */
function tilesAlong(ridge: [Pt, Pt, Pt, Pt], gap: number): Pt[] {
  const steps = 240;
  const pts = Array.from({ length: steps + 1 }, (_, i) => bezier(ridge, i / steps));
  const at: number[] = [0];
  for (let i = 1; i <= steps; i++) at.push(at[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
  const total = at[steps]!;
  const count = Math.max(2, Math.floor((total - gap) / gap));
  const start = (total - (count - 1) * gap) / 2;
  const out: Pt[] = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const want = start + k * gap;
    while (j < steps && at[j + 1]! < want) j++;
    const f = (want - at[j]!) / Math.max(1e-6, at[j + 1]! - at[j]!);
    out.push({ x: pts[j]!.x + (pts[j + 1]!.x - pts[j]!.x) * f, y: pts[j]!.y + (pts[j + 1]!.y - pts[j]!.y) * f });
  }
  return out;
}

export function BridgeArt({ direction, from, to, children }: { direction: "in" | "out"; from: string; to: string; children?: ReactNode }) {
  const band = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const id = useId().replace(/:/g, "");

  useEffect(() => {
    const el = band.current;
    if (!el) return;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const b = w > 0 ? bandOf(w) : undefined;
  const ridge = b ? ridgeOf(b) : undefined;
  const tiles = b && ridge ? tilesAlong(ridge, b.gap) : [];
  const d = ridge ? `M${ridge[0].x},${ridge[0].y} C${ridge[1].x},${ridge[1].y} ${ridge[2].x},${ridge[2].y} ${ridge[3].x},${ridge[3].y}` : "";
  const n = tiles.length;

  return (
    <div className="br-hero">
      <div className="br-title">{children}</div>
      <div ref={band} className="br-band">
        {b ? (
          <svg aria-hidden className="br-ridge-art" viewBox={`0 0 ${b.w} ${b.h}`} width={b.w} height={b.h}>
            <defs>
              <linearGradient id={`${id}-gold`} x1="0" x2="1">
                <stop offset="0" stopColor="#b9c2ff" />
                <stop offset=".5" stopColor="#ffd98f" />
                <stop offset="1" stopColor="#f08a5d" />
              </linearGradient>
              <radialGradient id={`${id}-lit`}>
                <stop offset="0" stopColor="#fff6dc" />
                <stop offset=".55" stopColor="#ffcf7a" />
                <stop offset="1" stopColor="#e4563d" />
              </radialGradient>
              <filter id={`${id}-glow`} x="-200%" y="-200%" width="500%" height="500%">
                <feGaussianBlur stdDeviation={b.phone ? 2.2 : 3.2} result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <Seal kind="eth" cx={b.lx} cy={b.cy} r={b.r} role={direction === "in" ? "from" : "to"} />
            <Seal kind="giwa" cx={b.rx} cy={b.cy} r={b.r} role={direction === "in" ? "to" : "from"} />

            {/* The ridge: a dark beam with a line of gold along its top. */}
            <path d={d} pathLength={1} className="br-ridge" fill="none" stroke="#0b0d13" strokeWidth={b.phone ? 6 : 8} strokeLinecap="round" />
            <path d={d} pathLength={1} className="br-ridge" fill="none" stroke={`url(#${id}-gold)`} strokeWidth={b.phone ? 1.3 : 1.7} strokeLinecap="round" transform={`translate(0 ${b.phone ? -2.6 : -3.6})`} />

            {/* Round end tiles hanging under the ridge. */}
            {tiles.map((p, i) => (
              <g key={i} transform={`translate(${p.x} ${p.y + (b.phone ? 6.5 : 9)})`}>
                <g className="br-tile" style={{ "--i": i, "--k": direction === "in" ? i : n - 1 - i, "--n": n } as CSSProperties}>
                  <circle r={b.tile} fill="#12151d" stroke="rgba(227,184,102,.6)" strokeWidth="1" />
                  <circle r={b.tile * 0.45} fill="none" stroke="rgba(227,184,102,.4)" strokeWidth=".8" />
                  <circle r={b.tile} className="br-tile-lit" fill={`url(#${id}-lit)`} filter={`url(#${id}-glow)`} />
                </g>
              </g>
            ))}
          </svg>
        ) : null}
        {b ? (
          <>
            <span className="br-name" style={{ left: b.lx, top: b.cy + b.r + 10 }}>
              {from}
            </span>
            <span className="br-name" style={{ left: b.rx, top: b.cy + b.r + 10 }}>
              {to}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One end of the ridge: a round seal with the chain's mark, a soft halo, and a ring that ripples out when the wave of
 * light leaves it (`from`) or reaches it (`to`).
 */
function Seal({ kind, cx, cy, r, role }: { kind: "eth" | "giwa"; cx: number; cy: number; r: number; role: "from" | "to" }) {
  const id = useId().replace(/:/g, "");
  const tile = Math.max(7, r / 4);
  const eth = kind === "eth";
  return (
    <g className="br-seal">
      <defs>
        <radialGradient id={`${id}-fill`} cx="35%" cy="30%" r="85%">
          {eth ? (
            <>
              <stop offset="0" stopColor="#2a3266" />
              <stop offset=".6" stopColor="#141935" />
              <stop offset="1" stopColor="#0a0d1d" />
            </>
          ) : (
            <>
              <stop offset="0" stopColor="#16406f" />
              <stop offset=".65" stopColor="#0b2443" />
              <stop offset="1" stopColor="#06111f" />
            </>
          )}
        </radialGradient>
        <radialGradient id={`${id}-halo`}>
          <stop offset=".5" stopColor={eth ? "rgba(124,140,255,.34)" : "rgba(227,184,102,.3)"} />
          <stop offset="1" stopColor="rgba(0,0,0,0)" />
        </radialGradient>
        {eth ? null : (
          <>
            {/* Roof tiles: rows of scallops, every other row half a tile along (giwa is the Korean roof tile). */}
            <pattern id={`${id}-tiles`} width={tile * 2} height={tile * 1.6} patternUnits="userSpaceOnUse" patternTransform={`translate(${cx} ${cy})`}>
              <path d={`M0 ${tile * 0.8} a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0`} fill="none" stroke="rgba(124,196,255,.55)" strokeWidth="1.1" />
              <path d={`M${-tile / 2} ${tile * 1.6} a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0 a${tile / 2} ${tile / 2} 0 0 0 ${tile} 0`} fill="none" stroke="rgba(124,196,255,.4)" strokeWidth="1.1" />
            </pattern>
            <clipPath id={`${id}-clip`}>
              <circle cx={cx} cy={cy} r={r} />
            </clipPath>
          </>
        )}
      </defs>
      <circle className={`br-halo ${eth ? "" : "br-halo-late"}`} cx={cx} cy={cy} r={r * 1.65} fill={`url(#${id}-halo)`} />
      <circle className={`br-ripple br-ripple-${role}`} cx={cx} cy={cy} r={r} fill="none" stroke="#ffd98f" strokeWidth="1.5" />
      <circle cx={cx} cy={cy} r={r} fill={`url(#${id}-fill)`} />
      {eth ? (
        <g transform={`translate(${cx} ${cy}) scale(${r / 60})`}>
          <path d="M0 -36 L22 2 L0 14 L-22 2 Z" fill="#c9d1ff" />
          <path d="M0 -36 L22 2 L0 14 Z" fill="#9aa8ff" />
          <path d="M0 19 L22 6 L0 36 L-22 6 Z" fill="#c9d1ff" />
          <path d="M0 19 L22 6 L0 36 Z" fill="#9aa8ff" />
        </g>
      ) : (
        <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} fill={`url(#${id}-tiles)`} clipPath={`url(#${id}-clip)`} />
      )}
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,226,168,.55)" strokeWidth="1.5" />
      <circle cx={cx} cy={cy} r={r + 4} fill="none" stroke="rgba(227,184,102,.22)" strokeWidth="1" strokeDasharray="2 4" />
    </g>
  );
}
