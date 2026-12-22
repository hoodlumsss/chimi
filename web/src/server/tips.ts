/**
 * POST /api/tips { tx }: puts a tip in the creator's inbox. The page sends it after the tip confirms; the server reads
 * the transaction's receipt and trusts only the `Tipped` events the tips contract wrote there, so nobody can announce
 * a tip that didn't happen. Sending the same transaction again changes nothing (each tip has one inbox key), and an old
 * one goes where its block's time puts it.
 */
import { isHash, parseEventLogs, type Address } from "viem";
import deployment from "../../public/deployments.json";
import { tipsAbi, type Deployment } from "@/lib/chimi/chain";
import { tipItem } from "@/lib/chimi/inbox-rules";
import { shownMessage } from "@/lib/chimi/tip-rules";
import { tell } from "@/server/inbox";
import { giwa } from "@/server/points";
import { json, rateLimited } from "@/server/store";

export async function postTip(request: Request) {
  if (await rateLimited(request, "tips", 20, 60)) return json({ error: "Too many requests. Try again in a minute." }, 429, { "retry-after": "60" });
  const tips = (deployment as Deployment).tips?.address;
  if (!tips) return json({ error: "Tips aren't switched on yet." }, 503);
  const body = (await request.json().catch(() => null)) as { tx?: unknown } | null;
  if (!body || typeof body.tx !== "string" || !isHash(body.tx)) return json({ error: "invalid request" }, 400);

  let receipt;
  try {
    receipt = await giwa().getTransactionReceipt({ hash: body.tx });
  } catch {
    return json({ error: "That transaction isn't on GIWA yet." }, 404);
  }
  if (receipt.status !== "success") return json({ error: "That transaction didn't go through." }, 400);
  const tipped = parseEventLogs({ abi: tipsAbi, eventName: "Tipped", logs: receipt.logs }).filter(
    (log) => log.address.toLowerCase() === (tips as Address).toLowerCase(),
  );
  if (tipped.length === 0) return json({ error: "That transaction has no tip in it." }, 400);

  let blockTime: bigint;
  try {
    blockTime = (await giwa().getBlock({ blockNumber: receipt.blockNumber })).timestamp;
  } catch {
    return json({ error: "Couldn't reach GIWA to check that tip. Try again." }, 503);
  }
  await tell(
    tipped.map((log) => ({
      wallet: log.args.creator,
      item: tipItem({
        tx: receipt.transactionHash,
        logIndex: log.logIndex,
        blockTime,
        from: log.args.from,
        token: log.args.token,
        wei: log.args.amount,
        text: shownMessage(log.args.message),
      }),
    })),
  );
  return json({ ok: true, tips: tipped.length });
}
