/**
 * GET /api/waitlist: how many are on the mainnet waitlist, and with ?wallet= that wallet's place. Only wallets can be
 * looked up: an email's place is only ever told to whoever joins with it, so nobody can test whether an email is on
 * the list.
 * POST /api/waitlist: join, { contact } with an email or a wallet address (readContact in lib/chimi/waitlist-rules.ts).
 * Nothing is signed. Joining again answers with the place already taken.
 * GET /api/waitlist?export=csv (or =json) with `Authorization: Bearer $CHIMI_ADMIN_TOKEN`: the whole list in order,
 * for the admin page (/mainnet/admin) and the read-out at mainnet (docs/MAINNET.md).
 *
 * Needs the project's Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN) to take names.
 */
import { createFileRoute } from "@tanstack/react-router";
import { isAddress } from "viem";
import { contactKind, CSV_HEADER, csvRow, readContact, type WaitlistStatus } from "@/lib/chimi/waitlist-rules";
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

async function get(request: Request) {
  const url = new URL(request.url);
  const list = waitlist();
  try {
    const exported = url.searchParams.get("export");
    if (exported === "csv" || exported === "json") {
      // So the token can't be guessed by trying.
      if (await rateLimited(request, "waitlist-admin", 20, 60)) return json({ error: "Too many tries. Try again in a minute." }, 429, { "retry-after": "60" });
      const token = process.env.CHIMI_ADMIN_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`) return json({ error: "forbidden" }, 403);
      const all = await list.all();
      if (exported === "json") {
        const entries = all.map((e, i) => ({ contact: e.contact, kind: contactKind(e.contact), position: i + 1, at: e.at }));
        return json({ count: all.length, entries }, 200, { "cache-control": "no-store" });
      }
      const rows = all.map((e, i) => csvRow(e.contact, i + 1, e.at));
      return new Response([CSV_HEADER, ...rows].join("\n") + "\n", {
        headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": 'attachment; filename="chimi-mainnet-waitlist.csv"' },
      });
    }
    const asked = url.searchParams.get("wallet");
    const wallet = asked && isAddress(asked) ? asked.toLowerCase() : null;
    const [count, entry] = await Promise.all([list.count(), wallet ? list.entry(wallet) : Promise.resolve(null)]);
    const body: WaitlistStatus = { count, entry, open: list.open };
    // The count alone can be shared for a few seconds; a wallet's own place is never cached.
    return json(body, 200, { "cache-control": wallet ? "no-store" : "public, max-age=0, must-revalidate", "vercel-cdn-cache-control": wallet ? "no-store" : "max-age=5" });
  } catch (e) {
    console.error("[waitlist]", e instanceof Error ? e.message : e);
    return json({ error: "waitlist unavailable" }, 503);
  }
}

/** `website` is a field people never see: a form-filling bot fills it in. `wallet` is what pages from before took. */
type Body = { contact?: unknown; wallet?: unknown; website?: unknown };

async function post(request: Request) {
  // With nothing to sign, these limits are what keep one machine from filling the list.
  if (await rateLimited(request, "waitlist", 10, 60)) return json({ error: "Too many tries. Try again in a minute." }, 429, { "retry-after": "60" });
  if (await rateLimited(request, "waitlist-day", 30, 24 * 60 * 60)) return json({ error: "Too many joins from here today. Try again tomorrow." }, 429);
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body || (typeof body.website === "string" && body.website !== "")) return json({ error: "invalid request" }, 400);
  const raw = typeof body.contact === "string" ? body.contact : typeof body.wallet === "string" ? body.wallet : "";
  const contact = readContact(raw);
  if (!contact) return json({ error: "Enter an email or a 0x wallet address." }, 400);
  const list = waitlist();
  if (!list.open) return json({ error: "The waitlist isn't open yet." }, 503);
  try {
    const { entry } = await list.join(contact.value, Date.now());
    const status: WaitlistStatus = { count: await list.count(), entry, open: true };
    return json(status, 200, { "cache-control": "no-store" });
  } catch (e) {
    console.error("[waitlist]", e instanceof Error ? e.message : e);
    return json({ error: "Couldn't add you just now. Try again." }, 503);
  }
}
