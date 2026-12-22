import satori from "satori";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import jpeg from "jpeg-js";
import type { ReactNode } from "react";
import { CARD_H, CARD_W, fitText, nameSize, ticker, type CoinCard } from "@/lib/chimi/share-rules";
import { giwaChain } from "@/lib/chimi/chain";
import { explorerPicture, pictureType, readUpTo } from "@/lib/chimi/picture-rules";
import { isOwnPicture } from "@/server/own-picture";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm?inline";
import fontBold from "./Pretendard-Bold.woff?inline";
import fontSemi from "./Pretendard-SemiBold.woff?inline";
import fontMedium from "./Pretendard-Medium.woff?inline";
import roofJpg from "./roof.jpg?inline";
import markJpg from "./mark.jpg?inline";

/*
 * Chimi's preview cards, drawn on the server: satori lays the card out (JSX → SVG), resvg paints it, and it's sent
 * as a JPEG (about 150 KB; a PNG of the roof is nearly 1 MB, and some apps, WhatsApp for one, skip big pictures).
 * Fonts, the roof and the seal are built into this module, so a card needs nothing from the network except, for a
 * coin, its own picture (and Twemoji for any emoji in its name). Colours are the app's (styles.css @theme).
 */

const C = {
  bg: "#090a0e",
  fg: "#f4f2ec",
  muted: "#b9bcc8",
  faint: "#8a8e9c",
  gold: "#e3b866",
  seal: "#d4432b",
  line: "rgba(255,255,255,0.12)",
};

const bytes = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");

let wasmReady: Promise<void> | undefined;
let fonts: { name: string; data: Buffer; weight: 500 | 600 | 700; style: "normal" }[] | undefined;

function setup() {
  wasmReady ??= initWasm(bytes(resvgWasm)).catch((err) => {
    // resvg's engine loads once per process; a fresh copy of this module (a dev reload) finds it already there.
    if (err instanceof Error && /already initialized/i.test(err.message)) return;
    wasmReady = undefined;
    throw err;
  });
  fonts ??= [
    { name: "Pretendard", data: bytes(fontBold), weight: 700, style: "normal" },
    { name: "Pretendard", data: bytes(fontSemi), weight: 600, style: "normal" },
    { name: "Pretendard", data: bytes(fontMedium), weight: 500, style: "normal" },
  ];
  return wasmReady;
}

/* Emoji in a coin's name are drawn from Twemoji (the font has none). */

const emojiCache = new Map<string, string>();

function emojiCode(segment: string) {
  const points = [...segment].map((c) => c.codePointAt(0)!.toString(16));
  // Twemoji names a sequence without its variation selector unless the sequence joins several emoji.
  return (segment.includes("‍") ? points : points.filter((p) => p !== "fe0f")).join("-");
}

async function loadAsset(code: string, segment: string): Promise<string | []> {
  if (code !== "emoji") return [];
  const key = emojiCode(segment);
  const kept = emojiCache.get(key);
  if (kept) return kept;
  try {
    const res = await fetch(`https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${key}.svg`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const uri = `data:image/svg+xml;base64,${Buffer.from(await res.text()).toString("base64")}`;
    emojiCache.set(key, uri);
    return uri;
  } catch {
    return [];
  }
}

const MAX_PICTURE_BYTES = 5_000_000;

/**
 * A coin's picture as a data URL, if it's a PNG, JPEG or GIF of a sensible size (judged by its bytes, not its headers).
 * The server only fetches from Chimi's own store and the explorer, and isn't sent on from there to anywhere else.
 */
async function picture(url: string | undefined): Promise<string | undefined> {
  if (!url || !(isOwnPicture(url) || explorerPicture(url, giwaChain.blockExplorers.default.url))) return undefined;
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3000) });
    if (!res.ok) return undefined;
    const bytes = await readUpTo(res.body, MAX_PICTURE_BYTES);
    const type = bytes && pictureType(bytes);
    // resvg can't draw WebP.
    return bytes && type && type !== "image/webp" ? `data:${type};base64,${Buffer.from(bytes).toString("base64")}` : undefined;
  } catch {
    return undefined;
  }
}

async function paint(node: ReactNode): Promise<Buffer> {
  await setup();
  const svg = await satori(node, { width: CARD_W, height: CARD_H, fonts: fonts!, loadAdditionalAsset: loadAsset });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: CARD_W }, background: C.bg });
  const image = resvg.render();
  const out = jpeg.encode({ data: Buffer.from(image.pixels), width: image.width, height: image.height }, 86).data;
  image.free();
  resvg.free();
  return Buffer.from(out);
}

/* Pieces ------------------------------------------------------------------------------------ */

function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
      <img src={markJpg} width={64} height={64} style={{ borderRadius: 16, boxShadow: "0 8px 24px rgba(0,0,0,0.45)" }} />
      <span style={{ fontSize: 30, fontWeight: 700, letterSpacing: "0.22em", color: C.fg }}>CHIMI</span>
    </div>
  );
}

function Chip({ children }: { children: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "10px 20px",
        borderRadius: 999,
        border: `1.5px solid ${C.line}`,
        background: "rgba(9,10,14,0.55)",
        fontSize: 22,
        fontWeight: 600,
        color: C.muted,
      }}
    >
      <div style={{ width: 10, height: 10, borderRadius: 999, background: "#45c796" }} />
      {children}
    </div>
  );
}

/** The roof at night under a veil, the backdrop of every card. `veil` is how dark the bottom gets. */
function Backdrop({ veil }: { veil: string }) {
  return (
    <>
      <img src={roofJpg} width={CARD_W} height={CARD_H} style={{ position: "absolute", top: 0, left: 0 }} />
      <div style={{ position: "absolute", top: 0, left: 0, width: CARD_W, height: CARD_H, display: "flex", backgroundImage: veil }} />
    </>
  );
}

/* Page cards -------------------------------------------------------------------------------- */

/** A page's card: the roof, the seal, the page's headline and line, and where it lives. */
export function pageCardJpeg({ headline, sub, path, network }: { headline: string; sub: string; path: string; network: string }) {
  const size = [...headline].length <= 26 ? 76 : [...headline].length <= 36 ? 64 : 56;
  return paint(
    <div style={{ width: CARD_W, height: CARD_H, display: "flex", position: "relative", background: C.bg, fontFamily: "Pretendard" }}>
      <Backdrop veil="linear-gradient(180deg, rgba(9,10,14,0.30) 0%, rgba(9,10,14,0.10) 30%, rgba(9,10,14,0.62) 58%, rgba(9,10,14,0.96) 100%)" />
      <div style={{ position: "absolute", top: 48, left: 64, right: 64, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Brand />
        <Chip>{network}</Chip>
      </div>
      <div style={{ position: "absolute", left: 64, right: 64, bottom: 54, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", fontSize: size, fontWeight: 700, letterSpacing: "-0.035em", lineHeight: 1.04, color: C.fg, maxWidth: 1040 }}>{headline}</div>
        <div style={{ display: "flex", marginTop: 18, fontSize: 30, fontWeight: 500, letterSpacing: "-0.01em", color: C.muted }}>{sub}</div>
        <div style={{ display: "flex", marginTop: 26, fontSize: 24, fontWeight: 600, color: C.gold }}>{`chimi.club${path === "/" ? "" : path}`}</div>
      </div>
    </div>,
  );
}

/* Coin cards -------------------------------------------------------------------------------- */

function hueOf(text: string) {
  let h = 7;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
  return h;
}

function hsl(h: number, s: number, l: number) {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `rgb(${f(0)}, ${f(8)}, ${f(4)})`;
}

const ART = 400;

/** The coin's picture, or (like the app's TokenArt) its ticker on a tint of its own. */
function Art({ symbol, src }: { symbol: string; src?: string }) {
  // Keep the shadow's blur small: resvg blurs in software, and an 80px blur under this tile took a card from 0.2 s to
  // 1.3 s here and to 8 s on Vercel's smaller machines.
  const frame = { width: ART, height: ART, borderRadius: 44, boxShadow: "0 16px 24px rgba(0,0,0,0.5)", border: "2px solid rgba(255,255,255,0.10)" };
  if (src) return <img src={src} width={ART} height={ART} style={{ ...frame, objectFit: "cover" }} />;
  const h = hueOf(symbol || "?");
  const text = fitText(symbol, 6);
  // Bold capitals run about 0.7em wide; the ticker stays inside the tile with room either side.
  const size = Math.min(120, Math.floor(320 / (Math.max(2, [...text].length) * 0.7)));
  return (
    <div style={{ ...frame, display: "flex", alignItems: "center", justifyContent: "center", backgroundImage: `linear-gradient(140deg, ${hsl(h, 46, 30)}, ${hsl((h + 38) % 360, 52, 14)})` }}>
      <span style={{ fontSize: size, fontWeight: 700, letterSpacing: "-0.04em", color: "rgba(255,255,255,0.9)" }}>{text}</span>
    </div>
  );
}

/** A coin's card: its picture, name, ticker and market cap over the roof. */
export async function coinCardJpeg(coin: CoinCard, network: string, capText: string | undefined) {
  const name = fitText(coin.name, 40);
  const src = await picture(coin.image);
  return paint(
    <div style={{ width: CARD_W, height: CARD_H, display: "flex", position: "relative", background: C.bg, fontFamily: "Pretendard" }}>
      <Backdrop veil="linear-gradient(90deg, rgba(9,10,14,0.97) 0%, rgba(9,10,14,0.90) 50%, rgba(9,10,14,0.55) 100%)" />
      <div style={{ position: "absolute", top: 48, left: 64, display: "flex" }}>
        <Brand />
      </div>
      <div style={{ position: "absolute", top: 115, right: 72, display: "flex" }}>
        <Art symbol={coin.symbol} src={src} />
      </div>
      <div style={{ position: "absolute", left: 64, top: 128, bottom: 118, width: 600, display: "flex", flexDirection: "column", justifyContent: "center" }}>
        <div style={{ display: "flex", fontSize: 40, fontWeight: 600, letterSpacing: "-0.01em", color: C.gold }}>{fitText(ticker(coin.symbol), 14)}</div>
        <div style={{ display: "flex", marginTop: 8, fontSize: nameSize(name), fontWeight: 700, letterSpacing: "-0.04em", lineHeight: 1.02, color: C.fg }}>{name}</div>
        {capText ? (
          <div style={{ display: "flex", flexDirection: "column", marginTop: 34 }}>
            <span style={{ fontSize: 22, fontWeight: 600, letterSpacing: "0.14em", color: C.faint }}>MARKET CAP</span>
            <span style={{ marginTop: 6, fontSize: 60, fontWeight: 700, letterSpacing: "-0.03em", color: C.fg }}>{capText}</span>
          </div>
        ) : null}
      </div>
      <div style={{ position: "absolute", left: 64, bottom: 52, display: "flex", alignItems: "center", gap: 18 }}>
        <span style={{ fontSize: 24, fontWeight: 600, color: C.gold }}>Trade it on chimi.club</span>
        <Chip>{network}</Chip>
      </div>
    </div>,
  );
}
