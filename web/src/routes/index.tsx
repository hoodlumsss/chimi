import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { compactUsd, ethText } from "@/lib/chimi/format";
import { useHomeFeed } from "@/lib/chimi/feed";
import { useBurned } from "@/lib/chimi/burned";
import { useCreatorRewardsPaid } from "@/lib/chimi/creator-rewards";
import { useAllLocks } from "@/lib/chimi/creator-lock";
import { unlockedAt } from "@/lib/chimi/creator-lock-rules";
import { useTokenProfiles } from "@/lib/chimi/token-image";
import { PairsBoard, type CoinLinks } from "@/components/chimi/home-board";
import { HomeBanner, type HeroStat } from "@/components/chimi/home-hero";
import { HomeIntro } from "@/components/chimi/home-intro";
import { LiveNumber } from "@/components/chimi/motion";
import { useChimi } from "@/components/chimi/provider";
import { useNow } from "@/components/chimi/rewards-bits";
import { Empty } from "@/components/chimi/ui";
import { pageMeta } from "@/lib/chimi/share-rules";
import { NETWORK } from "@/lib/chimi/network";

/**
 * The home page is the board: the roof banner, then every coin on Chimi, with the live trades and the day's leaders
 * over it. What the traders are doing and saying, the feed, lives on the Traders page.
 */
export const Route = createFileRoute("/")({
  head: () => ({ meta: pageMeta("home", NETWORK.name, NETWORK.l1?.name) }),
  component: Home,
});

function Home() {
  const { coins, deployment, preview, note, refresh, loading } = useChimi();
  const nowMs = useNow(30_000);
  // The feed's hook paints the pairs this browser saw last time at once, and keeps them live.
  const feed = useHomeFeed(nowMs);
  const listed = preview ? coins : feed.live;
  const profiles = useTokenProfiles(useMemo(() => listed.map((coin) => coin.token), [listed]));
  const { images, links } = useMemo(() => {
    const images: Record<string, string> = {};
    const links: Record<string, CoinLinks> = {};
    for (const [token, p] of Object.entries(profiles)) {
      if (p.image) images[token] = p.image;
      if (p.twitter || p.telegram || p.website) links[token] = { twitter: p.twitter, telegram: p.telegram, website: p.website };
    }
    return { images, links };
  }, [profiles]);
  const burned = useBurned(feed.live);
  // The platform's own coin: the one every coin's fee buys back and burns.
  const official = (deployment?.burner?.chimi ?? deployment?.flywheel?.chimi)?.toLowerCase();
  // Coins whose creator's first buy is still locked.
  const { locks } = useAllLocks();
  const locked = useMemo(() => {
    const now = Math.floor(Date.now() / 1000);
    return new Set((locks ?? []).filter((l) => unlockedAt(l, now) < l.amount).map((l) => l.token));
  }, [locks]);

  const usd = (eth: number | undefined) => (eth === undefined ? "—" : feed.ethUsd ? compactUsd(eth * feed.ethUsd) : `${ethText(eth)} ETH`);
  const dayVolEth = useMemo(() => {
    const all = Object.values(feed.stats);
    return all.every((s) => s.volEth !== undefined) ? all.reduce((sum, s) => sum + (s.volEth ?? 0), 0) : undefined;
  }, [feed.stats]);
  // What creators have been paid from their coins' trading fees so far.
  const paidEth = useCreatorRewardsPaid();
  const heroStats: HeroStat[] = [
    ["Coins", loading ? null : <LiveNumber value={feed.live.length} format={(n) => Math.round(n).toLocaleString("en-US")} countUp flash={false} />],
    ["24h volume", loading ? null : dayVolEth === undefined ? "—" : <LiveNumber value={dayVolEth} format={usd} countUp />],
    ["Paid to creators", paidEth === undefined ? null : <LiveNumber value={paidEth} format={usd} countUp />],
  ];

  const failed = !loading && !feed.hasCoins && !preview && !!note;

  return (
    <main className="pb-16">
      <HomeIntro />
      <HomeBanner stats={heroStats} live={!preview} />
      <div className="page mt-8 sm:mt-10">
        {failed ? (
          <div className="card">
            <Empty
              mark="끊김"
              title="Couldn’t reach GIWA"
              action={
                <button type="button" onClick={() => void refresh().catch(() => undefined)} className="btn btn-secondary">
                  Try again
                </button>
              }
            >
              The board reads straight from the chain and the node didn’t answer. {note}
            </Empty>
          </div>
        ) : (
          <PairsBoard
            coins={listed}
            stats={feed.stats}
            images={images}
            byPool={feed.byPool}
            burned={burned}
            links={links}
            official={official}
            locked={locked}
            ethUsd={feed.ethUsd}
            launched={feed.launched}
            known={feed.points?.file.profiles}
            now={feed.now}
            waiting={feed.waiting}
            tradesReady={feed.tradesReady}
          />
        )}
      </div>
    </main>
  );
}
