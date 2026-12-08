import Link from "next/link";

import { StudyHeaderActions } from "@/components/study-header-actions";
import { TaggingRunProgress } from "@/components/tagging-run-progress";
import { TaggingTaxonomyEditor } from "@/components/tagging-taxonomy-editor";
import { getMemeTaggingModelName, isGeminiConfigured } from "@/utils/meme-tagging/gemini";
import {
  getLatestRun,
  getLatestRunStatusByScope,
  getRunProgress,
  listMemeTags,
  listRunningRuns,
  listUnfitNotes,
} from "@/utils/meme-tagging/queries";
import { MEME_TAG_DIMENSIONS } from "@/utils/meme-tagging/schema";
import { scopeKey, scopeOfRun, STUDENT_VOTES_SCOPE_KEY, type TaggingScope } from "@/utils/meme-tagging/scope";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

type TaggingPageProps = {
  searchParams: Promise<{ studyId?: string | string[]; scope?: string | string[] }>;
};

export default async function TaggingPage({ searchParams }: TaggingPageProps) {
  const { studyId: rawStudyId, scope: rawScope } = await searchParams;
  const requestedStudyId = Number.parseInt(Array.isArray(rawStudyId) ? (rawStudyId[0] ?? "") : (rawStudyId ?? ""), 10);
  const supabase = await createClient();
  const [tags, studiesResult, runningRuns, runStatusByScope] = await Promise.all([
    listMemeTags(supabase),
    supabase.from("studies").select("id, slug").order("id", { ascending: false }),
    listRunningRuns(supabase),
    getLatestRunStatusByScope(supabase),
  ]);
  if (studiesResult.error) throw new Error(`Unable to load studies: ${studiesResult.error.message}`);
  const studies = studiesResult.data ?? [];
  const initialStudyId = studies.some((study) => study.id === requestedStudyId) ? requestedStudyId : null;
  const initialScope: TaggingScope =
    (Array.isArray(rawScope) ? rawScope[0] : rawScope) === STUDENT_VOTES_SCOPE_KEY
      ? { kind: "student_votes" }
      : { kind: "studies", studyId: initialStudyId };
  // The run panel always shows the latest run for the selected scope, never another scope's run.
  const latestRun = await getLatestRun(supabase, initialScope);
  const otherRunningRuns = runningRuns.filter((running) => running.id !== latestRun?.id);
  const [progress, notes] = latestRun
    ? await Promise.all([getRunProgress(supabase, latestRun.id), listUnfitNotes(supabase, latestRun.id)])
    : [null, []];

  const geminiConfigured = isGeminiConfigured();
  const activeCounts = Object.fromEntries(
    MEME_TAG_DIMENSIONS.map((dimension) => [
      dimension,
      tags.filter((tag) => tag.dimension === dimension && tag.status === "active").length,
    ]),
  ) as Record<(typeof MEME_TAG_DIMENSIONS)[number], number>;

  return (
    <main className="page-shell min-h-screen p-6 text-foreground">
      <section className="app-panel mx-auto w-full max-w-7xl space-y-6 rounded-2xl p-6">
        <header className="space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="app-kicker text-xs font-semibold uppercase tracking-[0.24em]">Humor Study Stats</p>
              <h1 className="text-2xl font-semibold">AI Meme Tagging</h1>
            </div>
            {initialScope.kind === "studies" && initialStudyId !== null ? (
              <StudyHeaderActions studyId={initialStudyId} current="tagging" />
            ) : (
              <Link href="/" className="app-button inline-flex rounded-lg px-3 py-2 text-sm font-medium transition">
                Home
              </Link>
            )}
          </div>
          <p className="app-muted text-sm">
            Tags study images by <strong>subject matter</strong> and study captions by <strong>humor style</strong>{" "}
            using <code>{getMemeTaggingModelName()}</code>. 1. Draft each taxonomy with AI. 2. Edit it and approve it.
            3. Start a run, which tags every study meme against the approved tags. The &ldquo;Memes students voted
            on&rdquo; scope tags the app memes that current and never undergrads voted on, which the Writing for
            Sidechat report needs.
          </p>
          {!geminiConfigured ? (
            <p className="app-card rounded-lg px-3 py-2 text-sm">
              <code>GOOGLE_GENERATIVE_AI_API_KEY</code> is not set. Add it to <code>.env.local</code> and restart the
              server to enable AI drafting and tagging.
            </p>
          ) : null}
        </header>

        <div className="grid gap-6 lg:grid-cols-2">
          {MEME_TAG_DIMENSIONS.map((dimension) => (
            <TaggingTaxonomyEditor
              key={dimension}
              dimension={dimension}
              tags={tags
                .filter((tag) => tag.dimension === dimension)
                .map(({ id, slug, name, description, status }) => ({ id, slug, name, description, status }))}
              aiEnabled={geminiConfigured}
            />
          ))}
        </div>

        <TaggingRunProgress
          key={scopeKey(initialScope)}
          runStatusByScope={runStatusByScope}
          otherRunningRuns={otherRunningRuns.map((running) => ({ id: running.id, scope_key: scopeKey(scopeOfRun(running)) }))}
          aiEnabled={geminiConfigured}
          canStart={activeCounts.subject > 0 && activeCounts.humor_style > 0}
          studies={studies}
          initialScopeKey={scopeKey(initialScope)}
          run={
            latestRun
              ? {
                  id: latestRun.id,
                  status: latestRun.status,
                  model_name: latestRun.model_name,
                  prompt_version: latestRun.prompt_version,
                  scope_key: scopeKey(scopeOfRun(latestRun)),
                  created_datetime_utc: latestRun.created_datetime_utc,
                  total: latestRun.image_ids.length,
                  done: progress?.done ?? 0,
                  errored: progress?.errored ?? 0,
                  unfit: progress?.unfit ?? 0,
                  captions_done: latestRun.captions_done,
                }
              : null
          }
          notes={notes}
        />
      </section>
    </main>
  );
}
