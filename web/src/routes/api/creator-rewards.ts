import { createFileRoute } from "@tanstack/react-router";
import { creatorRewardsPaid } from "@/server/creator-rewards";
import { json } from "@/server/store";

/** GET /api/creator-rewards: { paidWei, sweeps, positions, at }, what creators have been paid from trading fees. Public. */
export const Route = createFileRoute("/api/creator-rewards")({
  server: {
    handlers: {
      GET: async () => {
        try {
          return json(await creatorRewardsPaid(), 200, { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600" });
        } catch (e) {
          console.error("[creator-rewards]", e instanceof Error ? e.message : e);
          return json({ error: "creator rewards unavailable" }, 503);
        }
      },
    },
  },
});
