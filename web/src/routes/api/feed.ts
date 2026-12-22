import { createFileRoute } from "@tanstack/react-router";
import { isAddress } from "viem";
import { emptyFollows, followingOf, type FollowsState } from "@/lib/chimi/follow-rules";
import { receivedBuys, tradeFeed } from "@/server/ledger";
import { docStore, json, rateLimited } from "@/server/store";

/**
 * GET /api/feed?wallet=0x…: { trades, following, through, throughTs, writable }. The latest trades made by the
 * wallets this one follows, newest first, from the trade record (server/ledger.ts). The record stops a few minutes
 * short of the chain's head, so the home page lays the very latest trades, which it reads itself, on top.
 *
 * GET /api/feed?received=1: { from, through, keys }. The buys between those two blocks that someone else sent, so every
 * page can tell them from a wallet's own (lib/chimi/received.ts). The same answer for everyone, and an old one only
 * means the browser looks up a few more trades itself, so the edge may keep it a while.
 */
export const Route = createFileRoute("/api/feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const received = params.has("received");
        const wallet = params.get("wallet") ?? "";
        if (!received && !isAddress(wallet, { strict: false })) return json({ error: "wallet must be a 0x address" }, 400);
        if (await rateLimited(request, "feed", 90, 60)) return json({ error: "slow down" }, 429);
        try {
          if (received) return json(await receivedBuys(), 200, { "cache-control": "public, max-age=30, s-maxage=60, stale-while-revalidate=300" });
          const { doc } = await docStore<FollowsState>("chimi:follows:v1").load();
          const following = followingOf(doc ?? emptyFollows(), wallet);
          const feed = await tradeFeed(following);
          return json({ ...feed, following }, 200, { "cache-control": "public, max-age=10, s-maxage=15, stale-while-revalidate=45" });
        } catch (e) {
          console.error("[feed]", e instanceof Error ? e.message : e);
          return json({ error: "feed unavailable" }, 503);
        }
      },
    },
  },
});
