/*
 * What a Chimi link shows when it's pasted into X, Telegram, Discord or a chat app: its title, its line of text and
 * its picture (the "preview card"). Every page sends these in its <head> (shareMeta); the pictures are drawn on the
 * server as 1200×630 JPEGs (server/card/render.tsx, GET /api/card/...). Pure, so it's tested on its own (web/test/share.test.ts).
 */

import { compactUsd } from "./format.ts";

/** Where Chimi lives. Cards and their links always point here, so a card copied from a preview build still leads home. */
export const SITE = "https://www.chimi.club";

/** Bumped when the pictures' design changes, so apps that keep a card for days fetch the new one. */
export const CARD_VERSION = 1;

export const CARD_W = 1200;
export const CARD_H = 630;

export type PageKey = "home" | "clubhouse" | "launch" | "swap" | "bridge" | "earn" | "pools" | "points" | "houses" | "locks" | "docs" | "mainnet";

export type PageCard = {
  path: string;
  /** The tab title and the card's bold line. */
  title: string;
  /** The card's line of text under the title. */
  description: string;
  /** Drawn large on the picture. */
  headline: string;
  /** Drawn under the headline. */
  sub: string;
};

/** Each page's card. `network` is where coins live ("GIWA Sepolia"); `l1` is where the Bridge page brings ETH from. */
export function pageCards(network: string, l1 = "Ethereum"): Record<PageKey, PageCard> {
  return {
    home: {
      path: "/",
      title: "Chimi · Launch and trade coins on GIWA",
      description: `Launch a coin on ${network} in one transaction, straight into a locked Uniswap pool. No bonding curve. Follow traders, copy their buys, and watch creators live.`,
      headline: "The crown goes on first.",
      sub: "Launch a coin straight into a locked Uniswap pool. No bonding curve.",
    },
    clubhouse: {
      path: "/clubhouse",
      title: "Clubhouse · Chimi",
      description: `Who bought, sold and launched on Chimi today, and what they said about it. Follow the traders you like and copy their buys.`,
      headline: "See who’s trading what",
      sub: "Follow traders, read their calls, copy their buys.",
    },
    launch: {
      path: "/launch",
      title: "Launch a coin · Chimi",
      description: `Name it, add a picture, and it’s live on ${network}: all billion coins go into a locked Uniswap pool. No bonding curve, nothing to graduate.`,
      headline: "Launch a coin in one transaction",
      sub: "A billion coins, all in a locked Uniswap pool from the first block.",
    },
    swap: {
      path: "/swap",
      title: "Swap · Chimi",
      description: `Buy and sell any Chimi coin on ${network}, straight through its own pool at the pool’s price.`,
      headline: "Swap any Chimi coin",
      sub: "Straight through the coin’s own pool, at its price.",
    },
    bridge: {
      path: "/bridge",
      title: "Bridge ETH to GIWA · Chimi",
      description: `Bring ETH from ${l1} to ${network} through GIWA’s own bridge. No Chimi fee; it usually lands within a few minutes.`,
      headline: "Bridge ETH to GIWA",
      sub: "Through GIWA’s own bridge. No Chimi fee.",
    },
    earn: {
      path: "/earn",
      title: "Earn · Chimi",
      description: `Put USDC into Mulle’s bond vault on ${network}: Senior is paid a fixed rate first, Junior takes what’s left and any loss first.`,
      headline: "Put your USDC to work",
      sub: "Senior is paid first. Junior takes the rest, and losses first.",
    },
    pools: {
      path: "/pools",
      title: "Liquidity · Chimi",
      description: `Every Chimi pool on ${network}: its liquidity, its volume and the fees it has earned.`,
      headline: "Every pool, in one place",
      sub: "Liquidity, volume and the fees each pool has earned.",
    },
    points: {
      path: "/points",
      title: "Points · Chimi",
      description: "Every day a pool of points is shared out at midnight in Seoul, by how much each wallet traded on Chimi. Climb the leagues; wallets with a GIWA Dojang share it.",
      headline: "Trade, and take a share of every day’s pool",
      sub: "A pool of points every day, shared by how much you trade.",
    },
    houses: {
      path: "/houses",
      title: "Houses · Chimi",
      description: "Found or join a house and trade together: every member’s points add up to the house’s.",
      headline: "Pick a house",
      sub: "Trade together. Every member’s points count.",
    },
    locks: {
      path: "/locks",
      title: "Creator locks · Chimi",
      description: "Every creator first buy locked at launch on Chimi, with its schedule.",
      headline: "Creators who locked their first buy",
      sub: "Each lock and when it opens, read from the chain.",
    },
    docs: {
      path: "/docs",
      title: "Docs · Chimi",
      description: "How Chimi works: launching, trading, fees, burns, creator rewards, points and the contracts.",
      headline: "How Chimi works",
      sub: "Launching, trading, fees, burns and the contracts.",
    },
    mainnet: {
      path: "/mainnet",
      title: "Mainnet waitlist · Chimi",
      description: "Be first through the gate: join the Chimi mainnet waitlist with your email or wallet. Nothing to sign.",
      headline: "Be first through the gate",
      sub: "Join with your email or wallet. Nothing to sign.",
    },
  };
}

export const isPageKey = (key: string): key is PageKey =>
  ["home", "clubhouse", "launch", "swap", "bridge", "earn", "pools", "points", "houses", "locks", "docs", "mainnet"].includes(key);

/** The picture for a page's card. */
export const pageCardUrl = (key: PageKey) => `${SITE}/api/card/page/${key}?v=${CARD_VERSION}`;

/** The picture for a coin's card. Its market cap moves, so the server keeps it only a few minutes. */
export const coinCardUrl = (token: string) => `${SITE}/api/card/coin/${token.toLowerCase()}?v=${CARD_VERSION}`;

type Meta = { title: string } | { name: string; content: string } | { property: string; content: string };

/**
 * The <head> tags for a page's card: title, description, and the Open Graph and X tags apps read. `path` sets the
 * card's link; the site-wide fallback leaves it out, so a page without its own card isn't claimed as the home page.
 * `tab` is the browser tab's title when it should differ from the card's.
 */
export function shareMeta({ title, tab, description, path, image, alt }: { title: string; tab?: string; description: string; path?: string; image: string; alt: string }): Meta[] {
  return [
    { title: tab ?? title },
    { name: "description", content: description },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: "Chimi" },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    ...(path === undefined ? [] : [{ property: "og:url", content: `${SITE}${path}` }]),
    { property: "og:image", content: image },
    { property: "og:image:type", content: "image/jpeg" },
    { property: "og:image:width", content: String(CARD_W) },
    { property: "og:image:height", content: String(CARD_H) },
    { property: "og:image:alt", content: alt },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
    { name: "twitter:image:alt", content: alt },
  ];
}

/** A page's tags, from its card. */
export function pageMeta(key: PageKey, network: string, l1?: string): Meta[] {
  const card = pageCards(network, l1)[key];
  return shareMeta({ title: card.title, description: card.description, path: card.path, image: pageCardUrl(key), alt: `Chimi: ${card.headline}` });
}

/** What a coin's card needs. `capUsd` is missing when the price couldn't be read. */
export type CoinCard = { token: string; name: string; symbol: string; capUsd?: number; image?: string };

/** "$CHIMI" — a ticker as people write it. Already-prefixed tickers aren't doubled. */
export const ticker = (symbol: string) => (symbol.startsWith("$") ? symbol : `$${symbol}`);

/** The coin page's title (the one its tab shows, "chimi ($CHIMI) · Chimi") and line of text. */
export function coinShare(coin: Pick<CoinCard, "name" | "symbol" | "capUsd">, network: string): { title: string; description: string } {
  const cap = coin.capUsd !== undefined && Number.isFinite(coin.capUsd) && coin.capUsd > 0 ? compactUsd(coin.capUsd) : undefined;
  return {
    title: `${coin.name} (${ticker(coin.symbol)}) · Chimi`,
    description: `${cap ? `Market cap ${cap}. ` : ""}Trade ${ticker(coin.symbol)} on ${network}: its whole supply sits in a locked Uniswap pool, so the pool is the market.`,
  };
}

/** A coin page's tags. Before the coin is known (or if it can't be read), the page shares a plain coin card. */
export function coinMeta(token: string, coin: CoinCard | null | undefined, network: string): Meta[] {
  const path = `/coin/${token.toLowerCase()}`;
  if (!coin) {
    return shareMeta({
      title: "A coin on Chimi",
      description: `Trade it on ${network}: its whole supply sits in a locked Uniswap pool, so the pool is the market.`,
      path,
      image: coinCardUrl(token),
      alt: "A coin on Chimi",
    });
  }
  const { title, description } = coinShare(coin, network);
  return shareMeta({ title, description, path, image: coinCardUrl(token), alt: `${ticker(coin.symbol)} on Chimi` });
}

/** A name or ticker cut to fit a card: whole characters (emoji and Hangul count as one), with an ellipsis if cut. */
export function fitText(text: string, max: number): string {
  const chars = [...text.trim()];
  if (chars.length <= max) return chars.join("");
  const cut = chars.slice(0, max - 1).join("");
  // At a word break when one is near the end, so a word isn't left as a stub ("Long Coin Nam…").
  const space = cut.lastIndexOf(" ");
  return `${(space >= cut.length * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The headline size for a coin's name on its card: long names get smaller type so they stay on two lines. */
export function nameSize(name: string): number {
  const n = [...name].length;
  return n <= 8 ? 96 : n <= 14 ? 80 : n <= 22 ? 64 : n <= 30 ? 54 : 46;
}
