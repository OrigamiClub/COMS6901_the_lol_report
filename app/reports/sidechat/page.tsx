import Link from "next/link";

import { CopyToClipboardButton } from "@/components/copy-to-clipboard-button";
import { getLatestRun } from "@/utils/meme-tagging/queries";
import { scopeHref } from "@/utils/meme-tagging/scope";
import {
  avoidedTags,
  buildSidechatBrief,
  favoredTags,
  formatPoints,
  formatRate,
} from "@/utils/student-audience/brief";
import { STUDENT_GROUP_LABEL } from "@/utils/student-audience/labels";
import {
  buildSidechatAudienceReport,
  MIN_MEME_VOTES,
  MIN_PAIR_VOTES,
  MIN_SPLIT_VOTES,
  MIN_TAG_VOTES,
  type AudienceMeme,
  type AudienceTagRow,
  type GroupTagStats,
} from "@/utils/student-audience/report";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

/** Below this share of undergrad votes on tagged memes, the page suggests running the tagging scope. */
const TAGGED_SHARE_WARNING = 0.9;

const STUDENT_VOTES_SCOPE = { kind: "student_votes" } as const;

/** Diverging bar for a lift, scaled so `max` fills half the track. */
function LiftBar({ lift, max }: { lift: number; max: number }) {
  const width = max > 0 ? Math.min(50, (Math.abs(lift) / max) * 50) : 0;
  return (
    <div className="relative h-2 w-28 rounded-full" style={{ background: "var(--lift-track)" }} aria-hidden="true">
      <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--muted)]" />
      <div
        className="absolute inset-y-0 rounded-full"
        style={{
          width: `${width}%`,
          left: lift >= 0 ? "50%" : `${50 - width}%`,
          background: lift >= 0 ? "var(--lift-up)" : "var(--lift-down)",
        }}
      />
    </div>
  );
}

function LiftValue({ stats, max }: { stats: GroupTagStats | null; max: number }) {
  if (!stats) return <span className="app-muted text-xs">too few votes</span>;
  return (
    <span className="flex items-center justify-end gap-2">
      <LiftBar lift={stats.lift} max={max} />
      <span className="w-16 text-right tabular-nums">{formatPoints(stats.lift)}</span>
      <span className="app-muted w-14 text-xs">{stats.clear ? "" : "maybe chance"}</span>
    </span>
  );
}

function TagTable({ title, rows }: { title: string; rows: AudienceTagRow[] }) {
  const max = Math.max(0.01, ...rows.flatMap((row) => [Math.abs(row.undergrad.lift), Math.abs(row.grad?.lift ?? 0)]));
  return (
    <div className="space-y-2">
      <h3 className="text-base font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="app-muted text-sm">No tags with {MIN_TAG_VOTES}+ undergrad votes yet.</p>
      ) : (
        <div className="app-table-shell overflow-x-auto rounded-xl">
          <table className="app-table w-full min-w-[44rem] text-sm">
            <thead>
              <tr className="text-left">
                <th className="w-1/3 px-3 py-2 font-semibold">Tag</th>
                <th className="px-3 py-2 text-right font-semibold">Current undergrads vs. their average</th>
                <th className="px-3 py-2 text-right font-semibold">Never undergrads vs. their average</th>
                <th className="px-3 py-2 text-right font-semibold">Undergrad votes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.tag_id}>
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    {row.name}
                    <span className="app-muted block text-xs font-normal">
                      {row.description ? `${row.description} · ` : ""}
                      {row.captions} memes
                    </span>
                  </th>
                  <td className="px-3 py-2">
                    <LiftValue stats={row.undergrad} max={max} />
                  </td>
                  <td className="px-3 py-2">
                    <LiftValue stats={row.grad} max={max} />
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.undergrad.votes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TagList({ title, rows, empty }: { title: string; rows: AudienceTagRow[]; empty: string }) {
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-semibold">{title}</h4>
      {rows.length === 0 ? (
        <p className="app-muted text-sm">{empty}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {rows.map((row) => (
            <li key={row.tag_id}>
              <span className="font-medium">{row.name}</span>{" "}
              <span className="tabular-nums">{formatPoints(row.undergrad.lift)}</span>
              {row.grad ? (
                <span className="app-muted"> · never undergrads {formatPoints(row.grad.lift)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MemeGrid({ memes }: { memes: AudienceMeme[] }) {
  if (memes.length === 0) return <p className="app-muted text-sm">None yet.</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {memes.map((meme) => (
        <li key={meme.caption_id} className="app-card flex flex-col rounded-xl p-3">
          <div className="flex h-48 items-center justify-center rounded-lg bg-white/40 dark:bg-slate-950/20">
            {meme.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={meme.image_url}
                alt={meme.image_description ?? "Meme image"}
                loading="lazy"
                decoding="async"
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <span className="app-muted text-xs">No image</span>
            )}
          </div>
          <p className="mt-2 text-sm font-medium">{meme.text}</p>
          <p className="app-muted mt-2 text-xs">
            Current undergrads {formatRate(meme.undergrad.rate)} of {meme.undergrad.votes}
            {meme.grad ? ` · never undergrads ${formatRate(meme.grad.rate)} of ${meme.grad.votes}` : ""}
          </p>
          {meme.style || meme.subject ? (
            <p className="app-muted text-xs">{[meme.style, meme.subject].filter(Boolean).join(" · ")}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export default async function SidechatReportPage() {
  const supabase = await createClient();
  const [report, latestRun] = await Promise.all([
    buildSidechatAudienceReport(supabase),
    getLatestRun(supabase, STUDENT_VOTES_SCOPE),
  ]);
  const brief = buildSidechatBrief(report);
  const { undergrad, grad } = report.groups;
  const favoredStyles = favoredTags(report.styles);
  const avoidedStyles = avoidedTags(report.styles);
  const favoredSubjects = favoredTags(report.subjects);
  const avoidedSubjects = avoidedTags(report.subjects);

  return (
    <main className="page-shell min-h-screen p-6 text-foreground">
      <section className="app-panel mx-auto w-full max-w-6xl space-y-8 rounded-2xl p-6 sm:p-8">
        <header className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="app-kicker text-xs font-semibold uppercase tracking-[0.24em]">For meme makers</p>
              <h1 className="mt-1 text-3xl font-semibold">Writing for Sidechat</h1>
            </div>
            <div className="flex flex-wrap gap-2">
              <CopyToClipboardButton
                text={brief}
                label="Copy results for a chatbot"
                className="app-button app-button-primary rounded-lg px-3 py-2 text-sm font-medium transition"
              />
              <Link href="/" className="app-button inline-flex rounded-lg px-3 py-2 text-sm font-medium transition">
                Home
              </Link>
            </div>
          </div>
          <p className="app-muted max-w-3xl text-sm">
            Sidechat&apos;s audience is mostly current Columbia undergrads. This page shows which kinds of memes (by AI caption and
            image tags) they upvote in the Humor Project app, compared with people who were never undergrads here, so you
            can write memes for them. Copy the results to paste into a chatbot while you draft.
          </p>
        </header>

        <section aria-labelledby="sidechat-audience" className="grid gap-3 sm:grid-cols-3">
          <h2 id="sidechat-audience" className="sr-only">
            Who voted
          </h2>
          {(["undergrad", "grad"] as const).map((group) => (
            <div key={group} className="app-card rounded-xl p-4">
              <p className="app-muted text-xs font-semibold uppercase tracking-wide">{STUDENT_GROUP_LABEL[group]}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatRate(report.groups[group].rate)}</p>
              <p className="app-muted text-sm">
                upvoted · {report.groups[group].voters} people · {report.groups[group].votes.toLocaleString()} votes
              </p>
            </div>
          ))}
          <div className="app-card rounded-xl p-4">
            <p className="app-muted text-xs font-semibold uppercase tracking-wide">Memes covered</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{report.captions_voted.toLocaleString()}</p>
            <p className="app-muted text-sm">{formatRate(report.tagged_vote_share)} of undergrad votes have AI tags</p>
          </div>
        </section>

        {report.tagged_vote_share < TAGGED_SHARE_WARNING ? (
          <p className="app-card rounded-lg px-3 py-2 text-sm">
            Only {formatRate(report.tagged_vote_share)} of undergrad votes are on memes with AI caption tags
            {latestRun ? ` (latest tagging run #${latestRun.id} is ${latestRun.status})` : ""}. Run{" "}
            <Link href={scopeHref(STUDENT_VOTES_SCOPE)} className="underline">
              AI tagging for &ldquo;Memes students voted on&rdquo;
            </Link>{" "}
            to tag the rest with the active tags.
          </p>
        ) : null}

        <section aria-labelledby="sidechat-summary" className="space-y-3">
          <h2 id="sidechat-summary" className="text-xl font-semibold">
            What to write
          </h2>
          <p className="app-muted text-sm">
            Undergrads upvote {formatRate(undergrad.rate)} of memes and never undergrads {formatRate(grad.rate)}, so each
            group is compared with its own average. Only differences unlikely to be chance are listed; open &ldquo;All
            caption and image tags&rdquo; for what each tag means.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="app-card space-y-3 rounded-xl p-4">
              <h3 className="font-semibold">Do more</h3>
              <TagList title="Caption tags" rows={favoredStyles} empty="No caption tag stands out yet." />
              <TagList title="Image tags" rows={favoredSubjects} empty="No image tag stands out yet." />
              {report.pairs.length > 0 ? (
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">Best combinations</h4>
                  <ul className="space-y-1 text-sm">
                    {report.pairs.map((pair) => (
                      <li key={`${pair.style}-${pair.subject}`}>
                        {pair.style} + {pair.subject}{" "}
                        <span className="tabular-nums">{formatPoints(pair.undergrad.lift)}</span>
                        <span className="app-muted"> · {pair.undergrad.votes} votes</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <div className="app-card space-y-3 rounded-xl p-4">
              <h3 className="font-semibold">Do less</h3>
              <TagList title="Caption tags" rows={avoidedStyles} empty="No caption tag clearly underperforms." />
              <TagList title="Image tags" rows={avoidedSubjects} empty="No image tag clearly underperforms." />
            </div>
          </div>
        </section>

        <section aria-labelledby="sidechat-top-memes" className="space-y-3">
          <h2 id="sidechat-top-memes" className="text-xl font-semibold">
            Memes undergrads rated highest
          </h2>
          <p className="app-muted text-sm">
            Memes with {MIN_MEME_VOTES}+ undergrad votes, ranked with small samples pulled toward the undergrad average.
          </p>
          <MemeGrid memes={report.top_memes} />
        </section>

        <details className="app-card rounded-xl p-4">
          <summary className="cursor-pointer font-semibold">All caption and image tags</summary>
          <div className="mt-4 space-y-6">
            <TagTable title="Caption tags" rows={report.styles} />
            <TagTable title="Image tags" rows={report.subjects} />
          </div>
        </details>

        <details className="app-card rounded-xl p-4">
          <summary className="cursor-pointer font-semibold">
            Memes undergrads liked much more than never undergrads ({report.undergrad_more.length})
          </summary>
          <p className="app-muted mt-2 text-sm">
            At least {MIN_SPLIT_VOTES} votes from each group, and the undergrad rate at least 25 pts further above its
            average than the never-undergrad rate. Few memes have enough votes from both groups, so treat these as
            examples.
          </p>
          <div className="mt-3">
            <MemeGrid memes={report.undergrad_more} />
          </div>
        </details>

        <details className="app-card rounded-xl p-4">
          <summary className="cursor-pointer font-semibold">Memes that fell flat with undergrads</summary>
          <div className="mt-3">
            <MemeGrid memes={report.flops} />
          </div>
        </details>

        <details className="app-card rounded-xl p-4">
          <summary className="cursor-pointer font-semibold">How is this calculated?</summary>
          <ul className="app-muted mt-2 list-disc space-y-1 pl-5 text-sm">
            <li>
              Groups come from the demographic question &ldquo;Are you or have you ever been an undergraduate student at
              Columbia?&rdquo;: &ldquo;current undergraduate&rdquo; vs. &ldquo;never an undergraduate&rdquo;. Former
              undergrads are left out (too few voters).
            </li>
            <li>
              Votes include every up or down vote in the app and in studies; each person&apos;s latest vote per meme
              counts. Study votes are far more positive than app votes, so each vote is compared with its group&apos;s
              average for where it was cast.
            </li>
            <li>
              Caption tag is each caption&apos;s primary AI tag and image tag is each image&apos;s primary AI tag, using
              only the tags currently approved on the tagging page, from the newest run that covered them.
            </li>
            <li>
              Tags need {MIN_TAG_VOTES}+ undergrad votes and combinations {MIN_PAIR_VOTES}+. &ldquo;Maybe chance&rdquo;
              means the difference is under two standard errors.
            </li>
          </ul>
        </details>

        <details className="app-card rounded-xl p-4">
          <summary className="cursor-pointer font-semibold">Preview the copied text</summary>
          <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap text-xs">{brief}</pre>
        </details>
      </section>
    </main>
  );
}
