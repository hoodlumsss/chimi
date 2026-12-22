/**
 * GET /api/follows: who follows whom (public; the pages count followers themselves).
 * POST /api/follows: one signed change, { wallet, action, time, signature } (rules in lib/chimi/follow-rules.ts). The
 * wallet followed hears of it in its inbox; stopping takes that notice back.
 *
 * Needs the project's Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN) to change anything.
 */
import { SIGNED_ON } from "@/lib/chimi/signed-on";
import { RELOAD_AND_SIGN } from "@/lib/chimi/signed-on-rules";
import { createFileRoute } from "@tanstack/react-router";
import { isAddress, isHex, recoverMessageAddress } from "viem";
import { SIGNATURE_TTL_MS, applyFollow, emptyFollows, followMessage, publicFollows, type FollowAction, type FollowsDoc } from "@/lib/chimi/follow-rules";
import { readProfiles } from "@/lib/chimi/identity";
import { dojangCheck, type DojangCheck } from "@/lib/chimi/known-profile-rules";
import { signedOnce } from "@/lib/chimi/last-action-rules";
import { tell, untell } from "@/server/inbox";
import { giwa } from "@/server/points";
import { WRITE_TRIES, docStore, json, rateLimited, writePause } from "@/server/store";

const store = () => docStore<FollowsDoc>("chimi:follows:v1");

export const Route = createFileRoute("/api/follows")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const s = store();
          const { doc } = await s.load();
          return json({ state: publicFollows(doc ?? emptyFollows()), writable: s.writable }, 200, { "cache-control": "public, max-age=5" });
        } catch (e) {
          console.error("[follows]", e instanceof Error ? e.message : e);
          return json({ error: "follows unavailable" }, 503);
        }
      },
      POST: async ({ request }) => post(request),
    },
  },
});

type Body = { wallet?: unknown; action?: unknown; time?: unknown; signature?: unknown };

function asAction(a: unknown): FollowAction | null {
  if (!a || typeof a !== "object") return null;
  const o = a as Record<string, unknown>;
  if ((o.type !== "follow" && o.type !== "unfollow") || typeof o.wallet !== "string" || !isAddress(o.wallet, { strict: false })) return null;
  return { type: o.type, wallet: o.wallet.toLowerCase() };
}

async function post(request: Request) {
  if (await rateLimited(request, "follows", 40, 60)) return json({ error: "Too many changes. Try again in a minute." }, 429, { "retry-after": "60" });
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) return json({ error: "invalid request" }, 400);
  const s = store();
  if (!s.writable) return json({ error: "Following isn't switched on yet." }, 503);

  const action = asAction(body.action);
  if (typeof body.wallet !== "string" || !isAddress(body.wallet, { strict: false }) || !action || typeof body.time !== "number" || !Number.isSafeInteger(body.time)) {
    return json({ error: "invalid request" }, 400);
  }
  if (typeof body.signature !== "string" || !isHex(body.signature)) return json({ error: "invalid signature" }, 400);
  const wallet = body.wallet.toLowerCase();
  const time = body.time;
  if (Math.abs(Date.now() - time) > SIGNATURE_TTL_MS) return json({ error: "That signature has expired. Try again." }, 401);
  const signer = await recoverMessageAddress({ message: followMessage(action, wallet, time, SIGNED_ON), signature: body.signature }).catch(() => null);
  if (signer?.toLowerCase() !== wallet) return json({ error: RELOAD_AND_SIGN }, 401);

  // Only following needs a Dojang, checked on the chain at the moment of the change.
  let dojang: DojangCheck = { verified: false };
  if (action.type === "follow") dojang = dojangCheck(await readProfiles(giwa(), [wallet]).then((read) => read[wallet], () => undefined));

  // Reads, applies and writes back, again if another change landed in between.
  for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
    await writePause(attempt);
    const { doc, rev } = await s.load();
    const state = doc ?? emptyFollows();
    const next = signedOnce(state, { wallet, time }, Date.now(), SIGNATURE_TTL_MS, (current) => {
      const out = applyFollow(current, wallet, action, dojang);
      return "error" in out ? out : out.state;
    });
    if ("error" in next) return json({ error: next.error }, next.status);
    const answer = () => json({ state: publicFollows(next), writable: true });
    // Following someone you already follow, or stopping when you don't, leaves nothing to write or to tell.
    if (next === state) return answer();
    if (await s.save(next, rev)) {
      // A new follower is news to the wallet followed, until they stop following.
      const key = `follow:${wallet}`;
      if (action.type === "follow") await tell([{ wallet: action.wallet, item: { kind: "follow", key, time: Date.now(), from: wallet } }]);
      else await untell(action.wallet, [key]);
      return answer();
    }
  }
  return json({ error: "Busy. Try again." }, 503);
}
