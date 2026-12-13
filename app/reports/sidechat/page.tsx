import Link from "next/link";

import { DemographicGaps } from "@/components/demographic-gaps";
import { DemographicJokes } from "@/components/demographic-jokes";
import { NEW_STYLE_MIN_STUDY_ID } from "@/components/study-header-actions";
import { fetchDemographicAnswers } from "@/utils/demographics/answers";
import { buildJokeAnalysis } from "@/utils/demographics/joke-analysis";
import { fetchActivePrimaryTags, fetchStudyJokeAudiences } from "@/utils/demographics/study-likes";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

/** With no studies picked, the newest studies with at least this many participants are used. */
const DEFAULT_STUDY_COUNT = 3;
const DEFAULT_MIN_PARTICIPANTS = 20;

type SidechatPageProps = { searchParams: Promise<{ study?: string | string[] }> };

export default async function SidechatReportPage({ searchParams }: SidechatPageProps) {
  const { study: studyParam } = await searchParams;
  const supabase = await createClient();

  const { data: studyRows, error: studyError } = await supabase
    .from("studies")
    .select("id, slug, is_hidden")
    .gte("id", NEW_STYLE_MIN_STUDY_ID)
    .eq("is_hidden", false)
    .order("id", { ascending: false });
  if (studyError) throw new Error(`Unable to load studies: ${studyError.message}`);
  const studyIds = (studyRows ?? []).map((row) => row.id);
  const { data: summaryRows, error: summaryError } =
    studyIds.length > 0
      ? await supabase.from("study_summaries").select("study_id, viewer_count, caption_count").in("study_id", studyIds)
      : { data: [], error: null };
  if (summaryError) throw new Error(`Unable to load study summaries: ${summaryError.message}`);
  const summaryByStudy = new Map((summaryRows ?? []).map((row) => [row.study_id, row]));
  // Only studies people actually took part in can be combined.
  const studies = (studyRows ?? [])
    .map((row) => ({
      ...row,
      participants: summaryByStudy.get(row.id)?.viewer_count ?? 0,
      captions: summaryByStudy.get(row.id)?.caption_count ?? 0,
    }))
    .filter((row) => row.participants > 0);

  const requested = new Set(
    (Array.isArray(studyParam) ? studyParam : studyParam ? [studyParam] : [])
      .map((value) => Number.parseInt(value, 10))
      .filter((value) => Number.isInteger(value)),
  );
  const picked = studies.filter((row) => requested.has(row.id));
  const selected =
    picked.length > 0
      ? picked
      : studies.filter((row) => row.participants >= DEFAULT_MIN_PARTICIPANTS).slice(0, DEFAULT_STUDY_COUNT);
  const selectedIds = selected.map((row) => row.id);

  const { audiences, people, participantIds } = await fetchStudyJokeAudiences(supabase, selectedIds);
  const [demographics, tags] = await Promise.all([
    fetchDemographicAnswers(supabase, participantIds),
    fetchActivePrimaryTags(
      supabase,
      audiences.map((audience) => audience.caption_id),
      [...new Set(audiences.flatMap((audience) => (audience.image_id ? [audience.image_id] : [])))],
    ),
  ]);
  const captionTagOf = (audience: (typeof audiences)[number]) => tags.captionTag.get(audience.caption_id) ?? null;
  const imageTagOf = (audience: (typeof audiences)[number]) =>
    audience.image_id ? (tags.imageTag.get(audience.image_id) ?? null) : null;
  const { groupings, jokes, gapQuestions, tagViews } = buildJokeAnalysis({
    demographics,
    participantIds,
    audiences,
    people,
    // Pooled views so a map of many jokes stays readable; current tag set only.
    tagSets: [
      { key: "caption-tags", label: "Caption tags", tagOf: captionTagOf },
      { key: "image-tags", label: "Image tags", tagOf: imageTagOf },
      {
        key: "pair-tags",
        label: "Caption + image tags",
        tagOf: (audience) => {
          const [caption, image] = [captionTagOf(audience), imageTagOf(audience)];
          return caption && image ? { name: `${caption.name} + ${image.name}`, description: null } : null;
        },
      },
    ],
  });
  const taggedJokes = audiences.filter((audience) => captionTagOf(audience) || imageTagOf(audience)).length;
  const answered = participantIds.filter((id) => (demographics.answersByProfile.get(id)?.size ?? 0) > 0).length;
  const studyList = selected.map((row) => `#${row.id}${row.slug ? ` ${row.slug}` : ""}`).join(", ");

  return (
    <main className="page-shell min-h-screen p-6 text-foreground">
      <section className="app-panel mx-auto w-full max-w-7xl space-y-6 rounded-2xl p-6 sm:p-8">
        <header className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="app-kicker text-xs font-semibold uppercase tracking-[0.24em]">For meme makers</p>
              <h1 className="mt-1 text-3xl font-semibold">Writing for Sidechat</h1>
            </div>
            <Link href="/" className="app-button inline-flex rounded-lg px-3 py-2 text-sm font-medium transition">
              Home
            </Link>
          </div>
          <p className="app-muted max-w-3xl text-sm">
            Sidechat&apos;s audience is mostly current Columbia undergrads. Pick the studies to combine for more data,
            then see which jokes landed with which groups of students. Copy the results to paste into a chatbot while you
            draft.
          </p>
        </header>

        <form method="get" className="app-card space-y-3 rounded-xl p-4">
          <fieldset>
            <legend className="text-sm font-semibold">Studies to combine</legend>
            <p className="app-muted text-xs">
              A joke shown in more than one study counts once, and so does each person who saw it. Test studies are left
              out.
            </p>
            <ul className="mt-2 grid max-h-64 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
              {studies.map((row) => (
                <li key={row.id}>
                  <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1 text-sm hover:bg-[var(--lift-track)]">
                    <input
                      type="checkbox"
                      name="study"
                      value={row.id}
                      defaultChecked={selectedIds.includes(row.id)}
                      className="mt-1"
                    />
                    <span>
                      <span className="font-medium">#{row.id}</span> {row.slug ?? "Untitled study"}
                      <span className="app-muted block text-xs">
                        {row.participants.toLocaleString()} participants · {row.captions.toLocaleString()} jokes
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <button type="submit" className="app-button app-button-primary rounded-md px-4 py-2 text-sm font-medium">
            Show results
          </button>
        </form>

        <section aria-label="Data used" className="grid gap-3 sm:grid-cols-3">
          <div className="app-card rounded-xl p-4">
            <p className="app-muted text-xs font-semibold uppercase tracking-wide">Studies</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{selected.length}</p>
            <p className="app-muted text-sm break-words">{studyList || "None selected"}</p>
          </div>
          <div className="app-card rounded-xl p-4">
            <p className="app-muted text-xs font-semibold uppercase tracking-wide">Participants</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{participantIds.length.toLocaleString()}</p>
            <p className="app-muted text-sm">{answered.toLocaleString()} answered the demographic survey</p>
          </div>
          <div className="app-card rounded-xl p-4">
            <p className="app-muted text-xs font-semibold uppercase tracking-wide">Jokes</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{jokes.length.toLocaleString()}</p>
            <p className="app-muted text-sm">memes (image + caption) seen by these participants</p>
          </div>
        </section>

        <section id="joke-breakdown" className="scroll-mt-6 space-y-2">
          <div>
            <h2 className="text-lg font-semibold">Which Groups Each Joke Landed With</h2>
            <p className="app-muted text-sm">
              Each thumbnail is a joke, placed among demographic groups: jokes every group liked about equally sit in the
              middle, and jokes one group liked more are pulled toward that group. Bigger thumbnails were liked by more
              people overall. To reduce crowding, switch <strong>Show</strong> to AI tags, which pools jokes by
              their caption or image tag.
            </p>
            {taggedJokes < jokes.length ? (
              <p className="app-muted text-xs">
                {taggedJokes} of {jokes.length} jokes have a tag from the current AI tag set, so the tag views leave the
                rest out. Tag the other studies on the{" "}
                <Link href="/tagging" className="underline">
                  AI meme tagging page
                </Link>
                .
              </p>
            ) : null}
          </div>
          {jokes.length > 0 ? (
            <DemographicJokes
              jokes={jokes}
              groupings={groupings}
              tagSets={tagViews.filter((view) => view.items.length > 1)}
              briefTitle={`Columbia Sidechat meme brief (Humor Project studies ${selectedIds.map((id) => `#${id}`).join(", ")})`}
            />
          ) : (
            <p className="app-muted text-sm">Pick at least one study with participants above.</p>
          )}
        </section>

        {gapQuestions.length > 0 ? (
          <details id="demographic-gaps" className="scroll-mt-6 space-y-2">
            <summary className="cursor-pointer text-lg font-semibold">Overall like rates by demographic</summary>
            <p className="app-muted text-sm">
              All the selected jokes together: the like rate for each answer, and whether the gap between answers is
              bigger than chance would produce.
            </p>
            <DemographicGaps questions={gapQuestions} />
          </details>
        ) : null}
      </section>
    </main>
  );
}
