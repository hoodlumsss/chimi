import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { DOJANG_URL } from "@/lib/chimi/identity";
import { MAX_MEMBERS, REQUEST_DAYS, SEALS, checkMotto, currentStint, lockedUntil, requestOf, requestsFor, scoreHouses } from "@/lib/chimi/house-rules";
import { dayLabel } from "@/lib/chimi/points-rules";
import { fmtPoints, useEndedRequest, useHouseAction, useHouses, useMyProfile, usePoints, useProfiles } from "@/lib/chimi/rewards";
import { useChimi } from "@/components/chimi/provider";
import { EditSealDialog, NewMembersDialog } from "@/components/chimi/found-house";
import { HouseSeal } from "@/components/chimi/house-seal";
import { IconChevronRight } from "@/components/chimi/icons";
import { Empty } from "@/components/chimi/ui";
import { DayBars, DojangMark, SectionLabel, Skeleton, Stat, WalletName } from "@/components/chimi/rewards-bits";
import { pageCards, pageCardUrl, shareMeta } from "@/lib/chimi/share-rules";
import { NETWORK } from "@/lib/chimi/network";

export const Route = createFileRoute("/houses/$tag")({
  head: ({ params }) => {
    const card = pageCards(NETWORK.name).houses;
    return {
      meta: shareMeta({
        title: `[${params.tag.toUpperCase()}] · Chimi houses`,
        description: `The [${params.tag.toUpperCase()}] house on Chimi. ${card.description}`,
        path: `/houses/${encodeURIComponent(params.tag)}`,
        image: pageCardUrl("houses"),
        alt: `Chimi: ${card.headline}`,
      }),
    };
  },
  component: HousePage,
});

const when = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "Asia/Seoul" });

function HousePage() {
  const tag = Route.useParams().tag.toUpperCase();
  const { account } = useChimi();
  const { data: houses, loading } = useHouses();
  const { data: points } = usePoints();
  const { profile: myProfile } = useMyProfile();
  const endedRequest = useEndedRequest();
  const action = useHouseAction();
  const [editing, setEditing] = useState<"seal" | "motto" | "members" | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null); // "leave" or a wallet to remove
  const [motto, setMotto] = useState("");

  const scores = useMemo(() => (houses ? scoreHouses(houses.state, points) : []), [houses, points]);
  const score = scores.find((s) => s.house.tag === tag);
  const requests = useMemo(() => (houses ? requestsFor(houses.state, tag, Date.now()) : []), [houses, tag]);
  const profiles = useProfiles([...(score?.members.map((m) => m.wallet) ?? []), ...requests.map((r) => r.wallet)], points?.file.profiles);
  const seasonOf = useMemo(() => new Map((points?.season ?? []).map((s) => [s.wallet.toLowerCase(), s.points])), [points]);

  if (loading && !houses) {
    return (
      <main className="page pt-4 pb-16">
        <Skeleton className="h-64 w-full rounded-2xl" />
      </main>
    );
  }
  const house = houses?.state.houses[tag];
  if (!houses || !house || !score) {
    return (
      <main className="page pt-4 pb-16">
        <div className="card mt-4">
          <Empty
            mark="없음"
            title={house?.closedAt ? `[${tag}] has closed` : `There’s no house called [${tag}]`}
            action={
              <Link to="/houses" className="btn btn-secondary">
                All houses
              </Link>
            }
          />
        </div>
      </main>
    );
  }

  const me = account?.toLowerCase();
  const myStint = me ? currentStint(houses.state, me) : undefined;
  const member = myStint?.tag === tag;
  const head = house.head === me;
  const full = score.members.length >= MAX_MEMBERS;
  const lock = me ? lockedUntil(houses.state, me, Date.now()) : 0;
  const lastHouse = me ? houses.state.stints.filter((s) => s.wallet === me).sort((a, b) => b.from - a.from)[0]?.tag : undefined;
  const lockedOut = !member && lock > 0 && lastHouse !== tag;
  const noDojang = myProfile?.verified === false && !myProfile.unknown;
  const headProfile = profiles[house.head];
  const myRequest = me ? requestOf(houses.state, me, Date.now()) : undefined;
  const asked = myRequest?.tag === tag;
  const elsewhere = myRequest && !asked ? myRequest.tag : null;
  const lapses = myRequest ? Math.max(1, Math.ceil((myRequest.at + REQUEST_DAYS * 86_400_000 - Date.now()) / 86_400_000)) : 0;
  const today = points?.live?.day;

  async function act(a: Parameters<typeof action.run>[0]) {
    const done = await action.run(a);
    if (done) {
      setConfirm(null);
      setEditing(null);
    }
  }

  return (
    <main>
      <section className="page pt-4 pb-16">
        <nav className="flex items-center gap-1.5 text-sm text-muted" aria-label="Breadcrumb">
          <Link to="/houses" className="hover:text-fg">
            Houses
          </Link>
          <IconChevronRight size={13} className="text-faint" />
          <span className="text-fg">{house.name}</span>
        </nav>

        <div className="card relative mt-4 overflow-hidden p-5 sm:p-8">
          <img src="/banner-960.webp" alt="" decoding="async" className="pointer-events-none absolute inset-0 size-full object-cover object-[center_30%] opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent_70%)]" />
          <div className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full bg-[radial-gradient(closest-side,rgba(212,67,43,.18),transparent)]" />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-start">
            <HouseSeal seal={house.seal} ink={house.ink} image={house.image} size={128} className="-rotate-3 drop-shadow-[0_14px_30px_rgba(0,0,0,.45)]" title={`${SEALS[house.seal]} seal`} />
            <div className="min-w-0 flex-1">
              <SectionLabel>
                HOUSE #{score.rank} · {SEALS[house.seal].toUpperCase()}
              </SectionLabel>
              <h1 className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[32px] leading-none font-semibold tracking-[-0.03em] sm:text-[42px]">
                <span className="min-w-0 break-words">{house.name}</span>
                <span className="rounded-lg border border-edge bg-raise px-2 py-0.5 text-base font-semibold tracking-[0.1em] text-muted">{house.tag}</span>
              </h1>
              {editing === "motto" ? (
                <form
                  className="mt-3 flex max-w-[520px] gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act({ type: "motto", motto: motto.trim() });
                  }}
                >
                  <input autoFocus maxLength={80} value={motto} onChange={(e) => setMotto(e.target.value)} className="field min-w-0 flex-1 font-serif" placeholder="A line for the house" />
                  <button type="submit" disabled={!!action.pending || !!checkMotto(motto.trim())} className="btn btn-primary h-11">
                    {action.pending ? "Signing…" : "Save"}
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className="btn btn-ghost h-11">
                    Cancel
                  </button>
                </form>
              ) : (
                <p className="mt-3 font-serif text-lg text-fg/85">{house.motto || <span className="text-muted">No motto yet.</span>}</p>
              )}
              <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
                Headed by
                <span className="inline-flex items-center gap-1 text-fg">
                  <WalletName wallet={house.head} profile={headProfile} you={head} />
                </span>
                · founded {when(house.createdAt)} · {house.approve ? "the head approves new members" : "anyone can join"}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap gap-2 sm:flex-col sm:items-stretch">
              {member ? (
                confirm === "leave" ? (
                  <div className="glass rounded-xl p-3.5 text-sm sm:w-60">
                    <p className="text-muted">
                      {head && score.members.length === 1
                        ? `Leave [${tag}]? It closes with nobody in it${lock ? `, and you can’t join or found another house until ${when(lock)}` : ""}.`
                        : `Leave [${tag}]? ${lock ? `You can come back, but can’t join or found another house until ${when(lock)}.` : "You can come back any time."}${head ? " The longest-standing member becomes head." : ""}`}
                    </p>
                    <div className="mt-2.5 flex gap-2">
                      <button type="button" disabled={!!action.pending} onClick={() => void act({ type: "leave" })} className="btn btn-sm btn-primary">
                        {action.pending ? "Signing…" : "Leave"}
                      </button>
                      <button type="button" onClick={() => setConfirm(null)} className="btn btn-sm btn-ghost">
                        Stay
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {head ? (
                      <>
                        <button type="button" onClick={() => setEditing("seal")} className="btn btn-secondary">
                          Change seal
                        </button>
                        <button type="button" onClick={() => setEditing("members")} className="btn btn-secondary">
                          New members: {house.approve ? "you approve" : "anyone"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMotto(house.motto);
                            setEditing("motto");
                          }}
                          className="btn btn-secondary"
                        >
                          Edit motto
                        </button>
                      </>
                    ) : null}
                    <button type="button" onClick={() => setConfirm("leave")} className="btn btn-ghost">
                      Leave house
                    </button>
                  </>
                )
              ) : (
                <div className="sm:w-56">
                  {asked ? (
                    <>
                      <div className="btn btn-lg w-full cursor-default border border-gold/40 bg-gold/10 text-gold" aria-live="polite">
                        Request sent
                      </div>
                      <p className="mt-2 text-xs text-muted">
                        The head of [{tag}] lets you in or turns the request down. It lapses in {lapses} day{lapses === 1 ? "" : "s"}.{" "}
                        <button type="button" disabled={!!action.pending} onClick={() => void act({ type: "withdraw" })} className="text-fg underline underline-offset-2">
                          {action.pending === "withdraw" ? "Withdrawing…" : "Withdraw"}
                        </button>
                      </p>
                    </>
                  ) : (
                    <>
                      {endedRequest === tag ? (
                        <p className="mb-2 text-sm text-fg" aria-live="polite">
                          Your request to join [{tag}] is no longer waiting.
                        </p>
                      ) : null}
                      <button
                        type="button"
                        disabled={!!action.pending || full || lockedOut || noDojang}
                        onClick={() => void act({ type: "join", tag })}
                        className="btn btn-lg btn-primary w-full"
                      >
                        {action.pending ? "Sign in your wallet…" : full ? "House is full" : house.approve ? (myStint ? `Ask to move to [${tag}]` : `Ask to join [${tag}]`) : myStint ? `Move to [${tag}]` : `Join [${tag}]`}
                      </button>
                      <p className="mt-2 text-xs text-muted">
                        {lockedOut ? (
                          `You can switch houses from ${when(lock)}.`
                        ) : noDojang ? (
                          <>
                            Houses are for wallets with a Dojang.{" "}
                            <a href={DOJANG_URL} target="_blank" rel="noreferrer" className="text-fg underline underline-offset-2">
                              Get one ↗
                            </a>
                          </>
                        ) : house.approve ? (
                          `The head approves new members.${elsewhere ? ` This replaces your request to join [${elsewhere}].` : ""}${myStint ? ` If they let you in, you leave [${myStint.tag}].` : ""} A signature, not a transaction.`
                        ) : myStint ? (
                          `You’ll leave [${myStint.tag}]. A signature, not a transaction.`
                        ) : (
                          "A signature, not a transaction. You stay at least 7 days."
                        )}
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          {action.error ? <p role="alert" className="relative mt-4 text-sm text-down">{action.error}</p> : null}

          <div className="relative mt-7 grid grid-cols-2 gap-4 border-t border-line pt-5 sm:grid-cols-4">
            <Stat label="Season" value={fmtPoints(score.season)} sub="points" />
            <Stat label="Today so far" value={fmtPoints(score.live)} sub={today ? dayLabel(today) : "estimate"} />
            <Stat label="Rank" value={`#${score.rank}`} sub={`of ${scores.length} house${scores.length === 1 ? "" : "s"}`} />
            <Stat label="Members" value={`${score.members.length}/${MAX_MEMBERS}`} sub={full ? "full" : `${MAX_MEMBERS - score.members.length} seats open`} />
          </div>
        </div>

        {head && (requests.length > 0 || house.approve) ? (
          <div className="card mt-5 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
              <SectionLabel>REQUESTS · {requests.length}</SectionLabel>
              <span className="text-xs text-muted">{full ? "Your house is full: make room to let anyone in." : `Requests lapse after ${REQUEST_DAYS} days.`}</span>
            </div>
            {requests.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted sm:px-5">No one is waiting. When a wallet asks to join, it shows up here and in your inbox.</p>
            ) : (
              <ol>
                {requests.map((r) => {
                  const p = profiles[r.wallet];
                  const pts = seasonOf.get(r.wallet) ?? 0;
                  const busy = !!action.pending;
                  return (
                    <li key={r.wallet} className="row-hover flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line/70 px-4 py-3 last:border-0 sm:px-5">
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5 text-[15px]">
                          <WalletName wallet={r.wallet} profile={p} />
                          <DojangMark verified={p?.verified} />
                        </span>
                        <span className="block text-xs text-muted">
                          asked {when(r.at)} · {fmtPoints(pts)} season points
                        </span>
                      </span>
                      <span className="flex shrink-0 gap-2">
                        <button type="button" disabled={busy || full} onClick={() => void act({ type: "accept", wallet: r.wallet })} className="btn btn-sm btn-primary">
                          {action.pending === "accept" ? "Signing…" : "Accept"}
                        </button>
                        <button type="button" disabled={busy} onClick={() => void act({ type: "reject", wallet: r.wallet })} className="btn btn-sm btn-ghost">
                          {action.pending === "reject" ? "Signing…" : "Turn down"}
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ) : null}

        <div className="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="card min-w-0 overflow-hidden">
            <div className="th grid grid-cols-[2.25rem_minmax(0,1fr)_6rem] gap-3 border-b border-line px-4 py-3 sm:grid-cols-[2.5rem_minmax(0,1fr)_6rem_7rem_5.5rem] sm:px-5">
              <span>#</span>
              <span>Member</span>
              <span className="hidden text-right sm:block">Today</span>
              <span className="text-right">Season</span>
              <span className="hidden sm:block" />
            </div>
            <ol>
              {score.members.map((m, i) => {
                const p = profiles[m.wallet];
                const isHead = m.wallet === house.head;
                return (
                  <li key={m.wallet} className={`row-hover grid grid-cols-[2.25rem_minmax(0,1fr)_6rem] items-center gap-3 border-b border-line/70 px-4 py-3 last:border-0 sm:grid-cols-[2.5rem_minmax(0,1fr)_6rem_7rem_5.5rem] sm:px-5 ${m.wallet === me ? "bg-gold/6 shadow-[inset_3px_0_0_var(--color-gold)]" : ""}`}>
                    <span className="num text-sm text-faint">{i + 1}</span>
                    <span className="min-w-0">
                      <span className="flex min-w-0 items-center gap-1.5 text-[15px]">
                        <WalletName wallet={m.wallet} profile={p} you={m.wallet === me} />
                        <DojangMark verified={p?.verified} />
                        {isHead ? <span className="shrink-0 rounded-md bg-gold/15 px-1.5 py-px text-[11px] font-semibold text-gold">head</span> : null}
                      </span>
                      <span className="block text-xs text-muted">since {when(m.since)}</span>
                    </span>
                    <span className="hidden text-right text-sm text-muted tabular-nums sm:block">{m.live > 0 ? `+${fmtPoints(m.live)}` : "—"}</span>
                    <span className="text-right text-[15px] font-semibold tabular-nums">{fmtPoints(m.season)}</span>
                    <span className="hidden justify-end sm:flex">
                      {head && !isHead ? (
                        confirm === m.wallet ? (
                          <button type="button" disabled={!!action.pending} onClick={() => void act({ type: "remove", wallet: m.wallet })} className="btn btn-sm btn-primary h-7 px-2.5 text-xs">
                            {action.pending ? "…" : "Confirm"}
                          </button>
                        ) : (
                          <button type="button" onClick={() => setConfirm(m.wallet)} className="btn btn-sm btn-ghost h-7 px-2.5 text-xs">
                            Remove
                          </button>
                        )
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="card p-5">
            <SectionLabel>DAY BY DAY</SectionLabel>
            {score.daily.length > 0 || score.live > 0 ? (
              <div className="mt-4">
                <DayBars days={score.daily} live={today ? { day: today, points: score.live } : null} color={INK_FOR_BARS[house.ink] ?? "#e4563d"} height={96} />
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted">No points yet. Members’ trades count from the day they join.</p>
            )}
            <p className="mt-5 text-xs text-muted">Each day counts for the house its traders are in at midnight in Seoul.</p>
          </div>
        </div>
      </section>
      {editing === "seal" ? <EditSealDialog house={house} onClose={() => setEditing(null)} /> : null}
      {editing === "members" ? <NewMembersDialog house={house} onClose={() => setEditing(null)} /> : null}
    </main>
  );
}

/** Bar colors for each ink, lifted so they read on the dark page. */
const INK_FOR_BARS: Record<string, string> = {
  seal: "#e4563d",
  ink: "#b9bcc8",
  indigo: "#6f8fc9",
  jade: "#5fb3a6",
  pine: "#7fae6f",
  plum: "#c06a9e",
  gold: "#e3b866",
  rust: "#d07a3e",
};
