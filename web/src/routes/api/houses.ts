/**
 * GET /api/houses: every house, membership, lock and waiting request (public; the pages add up points themselves).
 * POST /api/houses: one signed change, { wallet, action, time, signature } (rules in lib/chimi/house-rules.ts). A request
 * to join tells the head in their inbox until it is settled; being let in tells the wallet that asked. Being turned down
 * doesn't: inboxes are public, so that wallet's own browser notices instead (useEndedRequest in lib/chimi/rewards.ts).
 *
 * Needs the project's Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN) to change anything. CHIMI_ADMIN_TOKEN lets
 * the operator close a house with that bearer token: POST { admin: "close", tag }.
 */
import { SIGNED_ON } from "@/lib/chimi/signed-on";
import { RELOAD_AND_SIGN } from "@/lib/chimi/signed-on-rules";
import { createFileRoute } from "@tanstack/react-router";
import { isAddress, isHex, recoverMessageAddress } from "viem";
import { readProfiles } from "@/lib/chimi/identity";
import {
  applyAction,
  askedKey,
  closeHouse,
  currentStint,
  emptyHouses,
  houseMessage,
  isLook,
  publicHouses,
  requestOf,
  settledAsks,
  SIGNATURE_TTL_MS,
  type HouseAction,
  type HousesDoc,
  type HousesState,
  type Ink,
  type Seal,
} from "@/lib/chimi/house-rules";
import { dojangCheck, type DojangCheck } from "@/lib/chimi/known-profile-rules";
import { signedOnce, type Refusal } from "@/lib/chimi/last-action-rules";
import { refuseUnlessAdmin } from "@/server/admin";
import { tell, untell } from "@/server/inbox";
import { isOwnPicture } from "@/server/own-picture";
import { giwa } from "@/server/points";
import { WRITE_TRIES, docStore, json, rateLimited, writePause } from "@/server/store";

const store = () => docStore<HousesDoc>("chimi:houses:v1");

export const Route = createFileRoute("/api/houses")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const s = store();
          const { doc } = await s.load();
          return json({ state: publicHouses(doc ?? emptyHouses()), writable: s.writable }, 200, { "cache-control": "public, max-age=5" });
        } catch (e) {
          console.error("[houses]", e instanceof Error ? e.message : e);
          return json({ error: "houses unavailable" }, 503);
        }
      },
      POST: async ({ request }) => post(request),
    },
  },
});

type Body = { wallet?: unknown; action?: unknown; time?: unknown; signature?: unknown; admin?: unknown; tag?: unknown };

function asAction(a: unknown): HouseAction | null {
  if (!a || typeof a !== "object") return null;
  const o = a as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : null);
  const seal = str("seal");
  const ink = str("ink");
  const look = seal !== null && ink !== null && isLook(seal, ink) ? { seal: seal as Seal, ink: ink as Ink } : null;
  // A picture is a URL or null for none; anything else is refused rather than read as none.
  if (o.image !== undefined && o.image !== null && typeof o.image !== "string") return null;
  const image = (o.image ?? null) as string | null;
  const target = str("wallet") && isAddress(str("wallet")!) ? str("wallet")! : null;
  switch (o.type) {
    case "found": {
      const [tag, name, motto] = [str("tag"), str("name"), str("motto") ?? ""];
      if (o.approve !== undefined && typeof o.approve !== "boolean") return null;
      return tag === null || name === null || !look ? null : { type: "found", tag, name, motto, ...look, approve: o.approve === true, image };
    }
    case "seal":
      return look ? { type: "seal", ...look, image } : null;
    case "join":
      return str("tag") === null ? null : { type: "join", tag: str("tag")! };
    case "withdraw":
      return { type: "withdraw" };
    case "accept":
    case "reject":
      return target ? { type: o.type, wallet: target } : null;
    case "approve":
      return typeof o.approve === "boolean" ? { type: "approve", approve: o.approve } : null;
    case "leave":
      return { type: "leave" };
    case "remove":
      return target ? { type: "remove", wallet: target } : null;
    case "motto":
      return str("motto") === null ? null : { type: "motto", motto: str("motto")! };
    default:
      return null;
  }
}

async function post(request: Request) {
  if (await rateLimited(request, "houses", 30, 60)) return json({ error: "Too many changes. Try again in a minute." }, 429, { "retry-after": "60" });
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) return json({ error: "invalid request" }, 400);
  const s = store();
  if (!s.writable) return json({ error: "Houses aren't switched on yet." }, 503);

  // Operator: close a house (abuse, impersonation).
  if (body.admin !== undefined) {
    const refused = await refuseUnlessAdmin(request);
    if (refused) return refused;
    if (body.admin !== "close" || typeof body.tag !== "string") return json({ error: "invalid request" }, 400);
    const tag = body.tag;
    const closed = await commit(s, (doc) => {
      const out = closeHouse(doc, tag, Date.now());
      return "error" in out ? out : out.state;
    });
    if ("error" in closed) return json({ error: closed.error }, closed.status);
    await tellAbout(null, closed.before, closed.after);
    return json({ state: publicHouses(closed.after), writable: true });
  }

  const action = asAction(body.action);
  if (typeof body.wallet !== "string" || !isAddress(body.wallet) || !action || typeof body.time !== "number" || !Number.isSafeInteger(body.time)) {
    return json({ error: "invalid request" }, 400);
  }
  if (typeof body.signature !== "string" || !isHex(body.signature)) return json({ error: "invalid signature" }, 400);
  const wallet = body.wallet.toLowerCase();
  const time = body.time;
  if (Math.abs(Date.now() - time) > SIGNATURE_TTL_MS) return json({ error: "That signature has expired. Try again." }, 401);
  const signer = await recoverMessageAddress({ message: houseMessage(action, wallet, time, SIGNED_ON), signature: body.signature }).catch(() => null);
  if (signer?.toLowerCase() !== wallet) return json({ error: RELOAD_AND_SIGN }, 401);

  // Only founding and joining need a Dojang, checked on the chain at the moment of the change.
  let dojang: DojangCheck = { verified: false };
  if (action.type === "found" || action.type === "join") dojang = dojangCheck(await readProfiles(giwa(), [wallet]).then((read) => read[wallet], () => undefined));
  const foreignPicture = (action.type === "found" || action.type === "seal") && !!action.image && !isOwnPicture(action.image);

  const done = await commit(s, (doc) =>
    signedOnce(doc, { wallet, time }, Date.now(), SIGNATURE_TTL_MS, (current) => {
      const out = applyAction(current, wallet, action, Date.now(), { ...dojang, foreignPicture });
      return "error" in out ? out : out.state;
    }),
  );
  if ("error" in done) return json({ error: done.error }, done.status);
  if (done.after !== done.before) await tellAbout({ action, wallet }, done.before, done.after);
  return json({ state: publicHouses(done.after), writable: true });
}

/**
 * Inbox notes for requests: the head hears of a new one, and stops hearing of it once it is settled; the wallet that
 * asked hears that it was let in. `by` is absent when the operator made the change.
 */
async function tellAbout(by: { action: HouseAction; wallet: string } | null, before: HousesState, after: HousesState) {
  await Promise.all(settledAsks(before, after).map(({ head, keys }) => untell(head, keys)));
  if (!by) return;
  const { action, wallet } = by;
  const now = Date.now();
  if (action.type === "join") {
    const asked = requestOf(after, wallet, now);
    const house = asked ? after.houses[asked.tag] : undefined;
    if (asked && house) await tell([{ wallet: house.head, item: { kind: "house", key: askedKey(asked.tag, wallet), time: now, from: wallet, tag: asked.tag, what: "asked" } }]);
  } else if (action.type === "accept") {
    const tag = currentStint(before, wallet)?.tag;
    const target = action.wallet.toLowerCase();
    if (tag) await tell([{ wallet: target, item: { kind: "house", key: `house:accepted:${tag}:${target}:${now}`, time: now, from: wallet, tag, what: "accepted" } }]);
  }
}

/** Reads, applies and writes back, again if another change landed in between. The same document back means nothing to write. */
async function commit(s: ReturnType<typeof store>, change: (doc: HousesDoc) => HousesDoc | Refusal): Promise<{ before: HousesDoc; after: HousesDoc } | Refusal> {
  for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
    await writePause(attempt);
    const { doc, rev } = await s.load();
    const before = doc ?? emptyHouses();
    const after = change(before);
    if ("error" in after) return after;
    if (after === before || (await s.save(after, rev))) return { before, after };
  }
  return { error: "Busy. Try again.", status: 503 };
}
