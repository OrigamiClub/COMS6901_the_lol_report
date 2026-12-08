"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { cancelRunAction, startRunAction, tagNextBatchAction } from "@/app/tagging/actions";
import {
  ALL_STUDIES_SCOPE_KEY,
  parseScopeKey,
  scopeHref as scopeHrefOf,
  scopeLabel as scopeLabelOf,
  STUDENT_VOTES_SCOPE_KEY,
} from "@/utils/meme-tagging/scope";

type RunSummary = {
  id: number;
  status: string;
  model_name: string;
  prompt_version: string;
  scope_key: string;
  created_datetime_utc: string;
  total: number;
  done: number;
  errored: number;
  unfit: number;
  captions_done: number;
};

type RunNote = {
  image_id: string;
  unfit_notes: string | null;
  error_message: string | null;
  status: string;
  image_url: string | null;
  image_description: string | null;
};

type StudyOption = {
  id: number;
  slug: string | null;
};

type TaggingRunProgressProps = {
  aiEnabled: boolean;
  canStart: boolean;
  studies: StudyOption[];
  /** Pre-selected scope key (from `/tagging?studyId=` or `?scope=student-votes`). */
  initialScopeKey: string;
  /** Latest run for the selected scope. */
  run: RunSummary | null;
  notes: RunNote[];
  /** Runs still in progress for other scopes. */
  otherRunningRuns: { id: number; scope_key: string }[];
  /** Latest run per scope key, for the picker's status labels. */
  runStatusByScope: Record<string, { run_id: number; status: string }>;
};

const LEAVE_WARNING =
  "A tagging run is in progress in this tab. Leaving pauses it after the current batch (you can resume later). Leave anyway?";

/** Picker suffix such as "tagged (run #3)" or "not tagged". */
const describeScopeStatus = (latest: { run_id: number; status: string } | undefined) => {
  if (!latest) return "not tagged";
  if (latest.status === "completed") return `tagged (run #${latest.run_id})`;
  if (latest.status === "running") return `in progress (run #${latest.run_id})`;
  return `${latest.status} (run #${latest.run_id})`;
};

const scopeLabel = (key: string) => scopeLabelOf(parseScopeKey(key));
const scopeHref = (key: string) => scopeHrefOf(parseScopeKey(key));

type LiveProgress = Pick<RunSummary, "done" | "errored" | "captions_done" | "total">;

export function TaggingRunProgress({
  aiEnabled,
  canStart,
  studies,
  initialScopeKey,
  run,
  notes,
  otherRunningRuns,
  runStatusByScope,
}: TaggingRunProgressProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isLooping, setIsLooping] = useState(false);
  const [live, setLive] = useState<LiveProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRequested = useRef(false);
  const [scope, setScope] = useState<string>(initialScopeKey);

  // While a run loops in this tab, warn before closing/reloading the tab or following an in-app link.
  useEffect(() => {
    if (!isLooping) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const onLinkClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!anchor || anchor.getAttribute("target") === "_blank") return;
      if (!window.confirm(LEAVE_WARNING)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onLinkClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onLinkClick, true);
    };
  }, [isLooping]);

  // If this panel goes away (navigation, scope change), stop the loop after its current batch.
  useEffect(
    () => () => {
      stopRequested.current = true;
    },
    [],
  );

  /** Switching scope reloads the page so the panel shows that scope's own latest run. */
  const changeScope = (value: string) => {
    setScope(value);
    router.replace(scopeHref(value), { scroll: false });
  };

  const progress: LiveProgress | null = live ?? (run ? { done: run.done, errored: run.errored, captions_done: run.captions_done, total: run.total } : null);
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const isRunning = run?.status === "running";

  const loop = async (runId: number, retryErrors: boolean) => {
    stopRequested.current = false;
    setIsLooping(true);
    setError(null);
    try {
      while (!stopRequested.current) {
        const result = await tagNextBatchAction(runId, retryErrors);
        if (!result.ok) {
          setError(result.error);
          break;
        }
        setLive({
          done: result.data.done,
          errored: result.data.errored,
          captions_done: result.data.captions_done,
          total: result.data.total,
        });
        if (result.data.finished) break;
      }
    } finally {
      setIsLooping(false);
      router.refresh();
    }
  };

  const handleStart = () => {
    setError(null);
    startTransition(async () => {
      const result = await startRunAction(scope);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLive(null);
      router.refresh();
      void loop(result.data.runId, false);
    });
  };

  const handleCancel = () => {
    if (!run) return;
    stopRequested.current = true;
    startTransition(async () => {
      const result = await cancelRunAction(run.id);
      if (!result.ok) setError(result.error);
      router.refresh();
    });
  };

  return (
    <section className="app-card space-y-4 rounded-xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Tagging run · {scopeLabel(scope)}</h2>
          {run ? (
            <p className="app-muted text-xs">
              Latest run for {scopeLabel(run.scope_key)}: #{run.id} · {run.status} · {run.model_name} ·{" "}
              {run.prompt_version} · started {new Date(run.created_datetime_utc).toLocaleString()}
            </p>
          ) : (
            <p className="app-muted text-xs">No runs for {scopeLabel(scope)} yet.</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {isRunning && !isLooping ? (
            <>
              <button
                type="button"
                disabled={!aiEnabled || isPending}
                onClick={() => run && void loop(run.id, false)}
                className="app-button app-button-primary rounded-md px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                Resume
              </button>
              {(progress?.errored ?? 0) > 0 ? (
                <button
                  type="button"
                  disabled={!aiEnabled || isPending}
                  onClick={() => run && void loop(run.id, true)}
                  className="app-button rounded-md px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Retry failed
                </button>
              ) : null}
            </>
          ) : null}
          {isLooping ? (
            <button
              type="button"
              onClick={() => {
                stopRequested.current = true;
              }}
              className="app-button rounded-md px-3 py-1.5 text-sm"
            >
              Pause after this batch
            </button>
          ) : null}
          {isRunning ? (
            <button
              type="button"
              disabled={isPending}
              onClick={handleCancel}
              className="app-button rounded-md px-3 py-1.5 text-sm"
            >
              Cancel run
            </button>
          ) : null}
          <label className="sr-only" htmlFor="tagging-run-scope">
            Memes to tag
          </label>
          <select
            id="tagging-run-scope"
            value={scope}
            onChange={(event) => changeScope(event.target.value)}
            disabled={isPending || isLooping}
            className="app-input h-9 max-w-80 rounded-md px-2 text-sm outline-none"
          >
            <option value={STUDENT_VOTES_SCOPE_KEY}>
              Memes students voted on · {describeScopeStatus(runStatusByScope[STUDENT_VOTES_SCOPE_KEY])}
            </option>
            <option value={ALL_STUDIES_SCOPE_KEY}>
              All studies · {describeScopeStatus(runStatusByScope[ALL_STUDIES_SCOPE_KEY])}
            </option>
            {studies.map((study) => (
              <option key={study.id} value={study.id}>
                #{study.id} {study.slug ?? ""} · {describeScopeStatus(runStatusByScope[study.id.toString()])}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!aiEnabled || !canStart || isPending || isLooping}
            onClick={handleStart}
            title={canStart ? undefined : "Approve at least one tag in each taxonomy first."}
            className="app-button rounded-md px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {run ? `Start new run for ${scopeLabel(scope)}` : `Start run for ${scopeLabel(scope)}`}
          </button>
        </div>
      </div>

      {run && isRunning ? (
        <p className="app-muted text-xs">
          Starting a new run snapshots the currently active tags and cancels this run (runs for other studies keep
          going). Old runs and their tags are kept for comparison.
        </p>
      ) : null}

      {otherRunningRuns.length > 0 ? (
        <p className="app-muted text-xs">
          Also in progress:{" "}
          {otherRunningRuns.map((other, index) => (
            <span key={other.id}>
              {index > 0 ? ", " : ""}
              <Link href={scopeHref(other.scope_key)} className="underline">
                run #{other.id} ({scopeLabel(other.scope_key)})
              </Link>
            </span>
          ))}
        </p>
      ) : null}

      {progress ? (
        <div className="space-y-2">
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-[var(--card-border)]"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label="Images tagged"
          >
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${percent}%`, background: "var(--accent-strong)" }}
            />
          </div>
          <p className="text-sm">
            {scopeLabel(scope)}: {progress.done} / {progress.total} images ({percent}%) · {progress.captions_done} captions tagged
            {progress.errored > 0 ? ` · ${progress.errored} failed` : ""}
            {run && run.unfit > 0 ? ` · ${run.unfit} with "no tag fit" notes` : ""}
            {isLooping ? " · working…" : ""}
          </p>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}

      {notes.length > 0 ? (
        <details className="space-y-2">
          <summary className="cursor-pointer text-sm font-medium">Recent notes and errors ({notes.length})</summary>
          <ul className="mt-2 space-y-2">
            {notes.map((note) => (
              <li
                key={note.image_id}
                className="flex gap-3 rounded-lg border border-[var(--card-border)] p-2 text-sm"
              >
                <div className="flex h-24 w-32 shrink-0 items-center justify-center rounded-md bg-white/40 dark:bg-slate-950/20">
                  {note.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={note.image_url}
                      alt={note.image_description ?? "Study image"}
                      loading="lazy"
                      decoding="async"
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <span className="app-muted text-xs">No image</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  {note.error_message ? (
                    <p className="text-red-600 dark:text-red-400">Error: {note.error_message}</p>
                  ) : null}
                  {note.unfit_notes ? <p className="app-muted">No good fit: {note.unfit_notes}</p> : null}
                  <code className="app-muted block break-all text-xs">{note.image_id}</code>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
