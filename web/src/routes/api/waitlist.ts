/**
 * GET /api/waitlist: how long the mainnet waitlist's line is, and with ?wallet= whether that wallet is on the list
 * (not its place). Only wallets can be asked about.
 * POST /api/waitlist: join, { contact } with an email or a wallet address (readContact in lib/chimi/waitlist-rules.ts).
 * Nothing is signed. A wallet's first join is answered with its place, the only time it is told (again within two
 * minutes, in case that answer got lost); after that, joining says only that it's on the list. An email always gets the same answer, so nobody can test whether one is on the list.
 *
 * For the operator, with `Authorization: Bearer $CHIMI_ADMIN_TOKEN`:
 * GET /api/waitlist?export=csv (or =json): the whole list in order, for the admin page (/mainnet/admin) and the
 * read-out at mainnet (docs/MAINNET.md).
 * POST { admin: "remove", contact }: takes an email or wallet off the list. Everyone else keeps their place.
 *
 * Needs the project's Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN) to take names.
 */
import { createFileRoute } from "@tanstack/react-router";
import { isAddress } from "viem";
import { ALREADY_ON, CSV_HEADER, csvRow, listRows, readContact, type JoinAnswer, type WaitlistStatus } from "@/lib/chimi/waitlist-rules";
import { refuseUnlessAdmin } from "@/server/admin";
import { json, rateLimited } from "@/server/store";
import { waitlist } from "@/server/waitlist";

export const Route = createFileRoute("/api/waitlist")({
  server: {
    handlers: {
      GET: async ({ request }) => get(request),
      POST: async ({ request }) => post(request),
    },
  },
});

const NO_STORE = { "cache-control": "no-store" };

async function get(request: Request) {
  const url = new URL(request.url);
  const list = waitlist();
  try {
    const exported = url.searchParams.get("export");
    if (exported === "csv" || exported === "json") {
      const refused = await refuseUnlessAdmin(request);
      if (refused) return refused;
      const { line, emails } = await list.all();
      const rows = listRows(line, emails);
      if (exported === "json") return json({ count: rows.length, entries: rows }, 200, NO_STORE);
      return new Response([CSV_HEADER, ...rows.map(csvRow)].join("\n") + "\n", {
        headers: { ...NO_STORE, "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="chimi-mainnet-waitlist.csv"' },
      });
    }
    const asked = url.searchParams.get("wallet");
    const wallet = asked && isAddress(asked, { strict: false }) ? asked.toLowerCase() : null;
    // Enough for a page left open and a few profiles, too few to walk through every wallet on the chain.
    if (wallet && (await rateLimited(request, "waitlist-wallet", 60, 60))) {
      return json({ error: "Too many tries. Try again in a minute." }, 429, { ...NO_STORE, "retry-after": "60" });
    }
    const [count, listed] = await Promise.all([list.count(), wallet ? list.has(wallet) : false]);
    const body: WaitlistStatus = { count, listed, open: list.open };
    // The count alone can be shared for a few seconds; an answer about a wallet is never cached.
    return json(body, 200, wallet ? NO_STORE : { "cache-control": "public, max-age=0, must-revalidate", "vercel-cdn-cache-control": "max-age=5" });
  } catch (e) {
    console.error("[waitlist]", e instanceof Error ? e.message : e);
    return json({ error: "waitlist unavailable" }, 503, NO_STORE);
  }
}

/** `website` is a field people never see: a form-filling bot fills it in. `wallet` is what pages from before took. */
type Body = { contact?: unknown; wallet?: unknown; website?: unknown; admin?: unknown };

async function post(request: Request) {
  const body = (await request.json().catch(() => null)) as Body | null;
  if (body?.admin !== undefined) return admin(request, body);
  // With nothing to sign, these limits are what keep one machine from filling the list.
  if (await rateLimited(request, "waitlist", 10, 60)) return json({ error: "Too many tries. Try again in a minute." }, 429, { "retry-after": "60" });
  if (await rateLimited(request, "waitlist-day", 30, 24 * 60 * 60)) return json({ error: "Too many joins from here today. Try again tomorrow." }, 429);
  if (!body || (typeof body.website === "string" && body.website !== "")) return json({ error: "invalid request" }, 400);
  const raw = typeof body.contact === "string" ? body.contact : typeof body.wallet === "string" ? body.wallet : "";
  const contact = readContact(raw);
  if (!contact) return json({ error: "Enter an email or a 0x wallet address." }, 400);
  const list = waitlist();
  if (!list.open) return json({ error: "The waitlist isn't open yet." }, 503);
  try {
    let answer: JoinAnswer;
    if (contact.kind === "email") {
      await list.joinEmail(contact.value, Date.now());
      // Nothing here may depend on whether the email was new: no place, no time, no count.
      answer = { ok: true, kind: "email", error: ALREADY_ON };
    } else {
      const told = await list.joinWallet(contact.value, Date.now());
      const on = { ok: true, kind: "wallet", listed: true, open: true } as const;
      // The count comes with the place: one read less that could fail and lose the place.
      answer = told ? { ...on, count: told.count, entry: { position: told.position, at: told.at } } : { ...on, count: await list.count(), error: ALREADY_ON };
    }
    return json(answer, 200, NO_STORE);
  } catch (e) {
    console.error("[waitlist]", e instanceof Error ? e.message : e);
    return json({ error: "Couldn't add you just now. Try again." }, 503);
  }
}

/** The operator takes an email or wallet off the list, when whoever it belongs to asks. */
async function admin(request: Request, body: Body) {
  const refused = await refuseUnlessAdmin(request);
  if (refused) return refused;
  const contact = body.admin === "remove" && typeof body.contact === "string" ? readContact(body.contact) : null;
  if (!contact) return json({ error: "invalid request" }, 400, NO_STORE);
  try {
    return (await waitlist().remove(contact.value)) ? json({ ok: true }, 200, NO_STORE) : json({ error: "That isn't on the list." }, 404, NO_STORE);
  } catch (e) {
    console.error("[waitlist]", e instanceof Error ? e.message : e);
    return json({ error: "Couldn't take that off just now. Try again." }, 503, NO_STORE);
  }
}
