"use client";

import { useState } from "react";

import { answerColor } from "@/utils/demographics/colors";
import { formatPValue, SIGNIFICANCE, type LikeRateGap } from "@/utils/demographics/stats";

export type DemographicGapQuestion = { id: number; label: string; text: string; buckets: string[]; result: LikeRateGap };

const groupColor = answerColor;

const formatPercent = (value: number) => `${Math.round(value * 100)}%`;
const formatPoints = (value: number) => `${Math.round(value * 100)} pts`;

const isClear = (result: LikeRateGap) => result.pValue !== null && result.pValue < SIGNIFICANCE;

/** Like rate per answer for each demographic question, with a check of whether the gap could be chance. */
export function DemographicGaps({ questions: allQuestions }: { questions: DemographicGapQuestion[] }) {
  /** Question id to show alone, or null for every marker. */
  const [onlyId, setOnlyId] = useState<number | null>(null);
  if (allQuestions.length === 0) {
    return <p className="app-muted text-sm">Too few participants answered the demographic survey to compare.</p>;
  }
  const questions = onlyId === null ? allQuestions : allQuestions.filter((question) => question.id === onlyId);
  const clear = questions.filter((question) => isClear(question.result));
  const single = questions.length === 1 ? questions[0] : null;
  // Bars share one scale so groups can be compared across questions.
  const maxRate = Math.max(0.01, ...questions.flatMap((question) => question.result.rows.map((row) => row.rate)));

  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span className="app-muted block">Demographic marker</span>
        <select
          value={onlyId ?? ""}
          onChange={(event) => setOnlyId(event.target.value === "" ? null : Number(event.target.value))}
          className="app-input h-9 min-w-56 rounded-md px-2 text-sm outline-none"
        >
          <option value="">All markers</option>
          {allQuestions.map((question) => (
            <option key={question.id} value={question.id}>
              {question.label}
            </option>
          ))}
        </select>
      </label>
      <p className="app-card rounded-xl p-4 text-sm">
        {clear.length > 0 ? (
          <>
            <strong>Clear gap{clear.length > 1 ? "s" : ""} by {clear.map((question) => question.label.toLowerCase()).join(", ")}.</strong>
            {single ? "" : " The other markers show differences that random reshuffling produces just as often."}
          </>
        ) : (
          <>
            <strong>
              {single
                ? `No clear like-rate gap by ${single.label.toLowerCase()} in this study.`
                : "No demographic marker shows a clear like-rate gap in this study."}
            </strong>{" "}
            {single ? "The difference below is" : "Every difference below is"} about as big as random reshuffling of the
            same answers produces.
          </>
        )}
      </p>
      <ul className={`grid gap-3 ${questions.length > 1 ? "lg:grid-cols-2" : ""}`}>
        {questions.map((question) => {
          const { result } = question;
          const clearGap = isClear(result);
          return (
            <li key={question.id} className="app-card space-y-2 rounded-xl p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold">{question.label}</h3>
                <span
                  className={`rounded-md border px-2 py-0.5 text-xs ${
                    clearGap
                      ? "border-current font-semibold"
                      : "app-muted border-[var(--card-border)]"
                  }`}
                >
                  {result.pValue === null
                    ? "Only one answer group"
                    : clearGap
                      ? "Clear gap"
                      : "Could be chance"}
                </span>
              </div>
              <p className="app-muted text-xs">
                {question.text} {result.answered} participants answered · gap between highest and lowest{" "}
                {formatPoints(result.gap)} · everyone who answered {formatPercent(result.overall)}
                {result.pValue !== null ? ` · chance check ${formatPValue(result.pValue)}` : ""}
              </p>
              <ul className="space-y-1.5">
                {result.rows.map((row) => (
                  <li key={row.bucket} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-sm">
                    <span className="truncate" title={question.buckets[row.bucket]}>
                      {question.buckets[row.bucket]}
                    </span>
                    <span className="relative block h-3 rounded-full bg-[var(--lift-track)]" aria-hidden="true">
                      <span
                        className="absolute inset-y-0 left-0 rounded-full"
                        style={{ width: `${(row.rate / maxRate) * 100}%`, background: groupColor(row.bucket) }}
                      />
                      <span
                        className="absolute inset-y-[-3px] w-0.5 bg-[var(--foreground)]"
                        style={{ left: `${(result.overall / maxRate) * 100}%` }}
                      />
                    </span>
                    <span className="text-right text-xs tabular-nums">
                      <strong>{formatPercent(row.rate)}</strong>{" "}
                      <span className="app-muted">
                        · {row.people} {row.people === 1 ? "person" : "people"}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <details className="app-muted text-xs">
        <summary className="cursor-pointer font-medium text-foreground">How is this calculated?</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>
            Like rate = captions liked ÷ captions seen, for everyone in the study who gave that answer (the same rule as
            the study&apos;s overall like rate). The black tick on each bar is the rate of everyone who answered.
          </li>
          <li>
            Each person&apos;s latest answer counts. Answers given by fewer than 5 participants are pooled into
            &ldquo;Other answers&rdquo;; people who skipped a question are left out of it.
          </li>
          <li>
            <strong>Chance check:</strong> the same answers are reassigned to the same people at random up to 2,000 times
            (stopping early once 20 shuffles match the real spread). The
            p-value is the share of shuffles whose spread between answer groups (each group&apos;s squared distance from
            the overall rate, weighted by captions seen) is at least as large as the real one. &ldquo;Clear gap&rdquo;
            means under {SIGNIFICANCE}.
          </li>
          <li>
            {questions.length} markers are checked, so about {formatPercent(1 - (1 - SIGNIFICANCE) ** questions.length)}{" "}
            of studies would show at least one &ldquo;clear&rdquo; gap by luck alone. Trust a gap more when it repeats
            across studies.
          </li>
        </ul>
      </details>
    </div>
  );
}
