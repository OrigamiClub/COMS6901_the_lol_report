"use client";

import { useMemo, useState } from "react";
import { forceCollide, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";

import { CopyToClipboardButton } from "@/components/copy-to-clipboard-button";
import { answerColor } from "@/utils/demographics/colors";
import { JOKE_Q_THRESHOLD, MIN_JOKE_GROUP_VIEWERS, type LikeRateGap } from "@/utils/demographics/stats";

export type DemographicJoke = {
  caption_id: string;
  /** Position in the study (mapping order). */
  order: number;
  text: string;
  image_url: string | null;
  image_description: string | null;
  /** People who saw it (for a tag: views of its jokes). */
  viewers: number;
  /** People who liked it (for a tag: likes of its jokes). */
  likers: number;
  /** For a tag: how many jokes it pools. */
  joke_count?: number;
  /** One result per grouping, in the same order as `groupings`; `qValue` is adjusted for testing every joke. */
  results: (LikeRateGap & { qValue: number | null })[];
};

/** A way of splitting participants: one survey question, or two combined (e.g. school + undergrad status). */
export type DemographicGrouping = {
  key: string;
  label: string;
  description: string;
  buckets: string[];
  /** Participants in each bucket (same order as `buckets`). */
  sizes: number[];
};

/** What the map shows: individual jokes, or jokes pooled by tag. */
export type DemographicItemSet = {
  key: string;
  label: string;
  kind: "jokes" | "tags";
  items: DemographicJoke[];
  /** e.g. how many jokes have a tag. */
  note?: string;
};

type SortKey = "gap" | "liked" | "least" | "order";
/** `half` = half the thumbnail's side length; `color` = border blend of the groups pulling the joke. */
type MemeNode = SimulationNodeDatum & { joke: number; targetX: number; targetY: number; half: number; color: string };

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "gap", label: "Biggest gap between groups" },
  { value: "liked", label: "Most liked overall" },
  { value: "least", label: "Least liked overall" },
  { value: "order", label: "Study order" },
];

const INITIAL_JOKES = 12;
/** Radius of the ring that stands for a 50-point gap; group anchors sit just outside it. */
const RING_RADIUS = 260;
const ANCHOR_RADIUS = RING_RADIUS + 48;
/** Room around the anchors for group labels; the drawing is square. */
const LABEL_MARGIN = 150;
const VIEW_HALF = ANCHOR_RADIUS + LABEL_MARGIN;
/** A gap this big (highest minus lowest group) puts a meme on the outer ring. */
const FULL_GAP = 0.5;
const GUIDE_GAPS = [0.1, 0.25, 0.5];
/** Group rates are pulled toward the joke's overall rate as if this many extra people had seen it, to calm small groups. */
const SHRINK_VIEWERS = 5;
const LAYOUT_TICKS = 200;
const MAX_LABEL_LINE_CHARS = 18;
/** Half the side of a joke's thumbnail, for the least and most liked jokes. */
const MIN_THUMB_HALF = 15;
/** A joke this far from the middle (as a gap between groups) gets its groups' full color; nearer the middle fades to gray. */
const FULL_COLOR_GAP = 0.25;
const MAX_THUMB_HALF = 30;

const formatPercent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * CSS blend of colors by weight (nested `color-mix`, so theme variables still work in dark mode), then faded
 * toward gray by `1 - strength`.
 */
const blendColors = (parts: { color: string; weight: number }[], strength: number) => {
  const gray = answerColor(-1);
  const used = parts.filter((part) => part.weight > 0);
  if (used.length === 0 || strength <= 0) return gray;
  let mixed = (used[0] as { color: string }).color;
  let total = (used[0] as { weight: number }).weight;
  for (const part of used.slice(1)) {
    const keep = (total / (total + part.weight)) * 100;
    mixed = `color-mix(in oklab, ${mixed} ${keep.toFixed(1)}%, ${part.color})`;
    total += part.weight;
  }
  return `color-mix(in oklab, ${mixed} ${(Math.min(strength, 1) * 100).toFixed(1)}%, ${gray})`;
};

/** Log-odds (log of liked ÷ not liked), clamped so 0% and 100% stay finite. */
const logOdds = (rate: number) => {
  const clamped = Math.min(Math.max(rate, 0.02), 0.98);
  return Math.log(clamped / (1 - clamped));
};

/**
 * Like rates bunch up around 50%, so sizes and line widths are stretched over the range this study actually has,
 * on a log-odds scale: 0 = the lowest rate shown, 1 = the highest.
 */
const stretchRates = (rates: number[]) => {
  const low = rates.length > 0 ? Math.min(...rates) : 0;
  const high = rates.length > 0 ? Math.max(...rates) : 1;
  const [from, to] = [logOdds(low), logOdds(high)];
  return { low, high, scale: (rate: number) => (to > from ? (logOdds(rate) - from) / (to - from) : 0.5) };
};
const rateOf = (joke: DemographicJoke) => (joke.viewers > 0 ? joke.likers / joke.viewers : 0);
const isLikelyReal = (result: DemographicJoke["results"][number] | undefined) =>
  result?.qValue !== null && result?.qValue !== undefined && result.qValue < JOKE_Q_THRESHOLD;

/** Splits a label into at most two lines of `max` characters, breaking at spaces. */
const wrapLabel = (text: string, max: number) => {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length <= 2) return lines;
  const second = lines.slice(1).join(" ");
  return [lines[0] as string, second.length > max ? `${second.slice(0, max - 1)}…` : second];
};

/**
 * Every joke placed among the demographic groups: universal jokes sit in the middle, and jokes one group likes
 * more than the others are pulled toward that group. Below the map, each joke's card lists the numbers.
 */
export function DemographicJokes({
  jokes: jokeItems,
  groupings,
  briefTitle = null,
  tagSets = [],
}: {
  jokes: DemographicJoke[];
  groupings: DemographicGrouping[];
  /** When set, shows a "Copy results for a chatbot" button whose text starts with this title. */
  briefTitle?: string | null;
  /** Optional pooled views (e.g. by caption tag) offered in a "Show" picker to reduce crowding. */
  tagSets?: DemographicItemSet[];
}) {
  const sets = useMemo<DemographicItemSet[]>(
    () => [{ key: "jokes", label: "Individual jokes", kind: "jokes", items: jokeItems }, ...tagSets],
    [jokeItems, tagSets],
  );
  const [setIndex, setSetIndex] = useState(0);
  const activeSet = (sets[setIndex] ?? sets[0]) as DemographicItemSet;
  const jokes = activeSet.items;
  const isTags = activeSet.kind === "tags";
  /** "jokes" or "tags", for wording. */
  const noun = isTags ? "tags" : "jokes";
  const [groupingIndex, setGroupingIndex] = useState(0);
  const [sort, setSort] = useState<SortKey>("gap");
  const [showAll, setShowAll] = useState(false);
  const [selectedJoke, setSelectedJoke] = useState<number | null>(null);
  const [hoveredJoke, setHoveredJoke] = useState<number | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<number | null>(null);
  const grouping = groupings[groupingIndex] ?? null;

  /** Each group's like rate for each joke (null when too few of the group saw it), shrunk toward the joke's rate. */
  const groupRates = useMemo(
    () =>
      jokes.map((joke) => {
        const result = joke.results[groupingIndex];
        const overall = rateOf(joke);
        return (grouping?.buckets ?? []).map((_, bucket) => {
          const row = result?.rows.find((candidate) => candidate.bucket === bucket);
          if (!row || row.people < MIN_JOKE_GROUP_VIEWERS) return null;
          return {
            raw: row.rate,
            shrunk: (row.liked + SHRINK_VIEWERS * overall) / (row.seen + SHRINK_VIEWERS),
            liked: row.liked,
            people: row.people,
          };
        });
      }),
    [jokes, grouping, groupingIndex],
  );

  /** Every group × joke rate drawn as a line, for stretching line widths. */
  const lineScale = useMemo(
    () => stretchRates(groupRates.flatMap((rates) => rates.flatMap((rate) => (rate ? [rate.raw] : [])))),
    [groupRates],
  );
  const sizeRange = useMemo(() => stretchRates(jokes.map(rateOf)), [jokes]);

  const layout = useMemo(() => {
    const count = grouping?.buckets.length ?? 0;
    // Two groups sit left and right (the panel is wide); more go around the ring from the top.
    const start = count === 2 ? Math.PI : -Math.PI / 2;
    const directions = Array.from({ length: count }, (_, bucket) => {
      const angle = start + (2 * Math.PI * bucket) / Math.max(count, 1);
      return { x: Math.cos(angle), y: Math.sin(angle) };
    });
    const sizeScale = stretchRates(jokes.map(rateOf)).scale;
    const nodes: MemeNode[] = jokes.map((joke, index) => {
      const rates = groupRates[index] ?? [];
      const valid = rates.flatMap((rate, bucket) => (rate ? [{ bucket, rate: rate.shrunk }] : []));
      const mean = valid.reduce((sum, entry) => sum + entry.rate, 0) / Math.max(valid.length, 1);
      // Sum of each group's direction weighted by how much more (or less) it liked the joke than the groups'
      // average: zero when every group liked it equally, about the gap in the direction of a group that stands out.
      let x = 0;
      let y = 0;
      for (const entry of valid) {
        const direction = directions[entry.bucket] as { x: number; y: number };
        x += (entry.rate - mean) * direction.x;
        y += (entry.rate - mean) * direction.y;
      }
      const distance = Math.hypot(x, y);
      const scale = distance > 0 ? (Math.min(distance / FULL_GAP, 1) * RING_RADIUS) / distance : 0;
      // Least-liked joke gets the smallest thumbnail, most-liked the largest (log-odds in between).
      const half = MIN_THUMB_HALF + (MAX_THUMB_HALF - MIN_THUMB_HALF) * sizeScale(rateOf(joke));
      // Border: blend of the groups that liked it more than average, weighted by how much more; gray in the middle.
      const color = blendColors(
        valid.map((entry) => ({ color: answerColor(entry.bucket), weight: Math.max(entry.rate - mean, 0) })),
        distance / FULL_COLOR_GAP,
      );
      return { joke: index, targetX: x * scale, targetY: y * scale, x: x * scale, y: y * scale, half, color };
    });
    forceSimulation(nodes)
      .force("x", forceX<MemeNode>((node) => node.targetX).strength(0.5))
      .force("y", forceY<MemeNode>((node) => node.targetY).strength(0.5))
      // Room for the square thumbnail plus its number underneath.
      .force("collide", forceCollide<MemeNode>((node) => (isTags ? Math.max(node.half + 6, 46) : node.half * 1.25 + 7)))
      .stop()
      .tick(LAYOUT_TICKS);
    const anchors = directions.map((direction, bucket) => ({
      bucket,
      x: direction.x * ANCHOR_RADIUS,
      y: direction.y * ANCHOR_RADIUS,
      lines: wrapLabel(grouping?.buckets[bucket] ?? "", MAX_LABEL_LINE_CHARS),
      labelX: direction.x * (ANCHOR_RADIUS + 22),
      labelY: direction.y * (ANCHOR_RADIUS + 22),
      anchor: (Math.abs(direction.x) < 0.3 ? "middle" : direction.x > 0 ? "start" : "end") as "middle" | "start" | "end",
    }));
    return { nodes, anchors };
  }, [jokes, grouping, groupRates, isTags]);

  if (!grouping || jokes.length === 0) {
    return <p className="app-muted text-sm">No jokes with demographic answers to compare yet.</p>;
  }

  const sorted = [...jokes.keys()].sort((a, b) => {
    const [x, y] = [jokes[a] as DemographicJoke, jokes[b] as DemographicJoke];
    if (sort === "gap") return (y.results[groupingIndex]?.gap ?? 0) - (x.results[groupingIndex]?.gap ?? 0);
    if (sort === "liked") return rateOf(y) - rateOf(x);
    if (sort === "least") return rateOf(x) - rateOf(y);
    return x.order - y.order;
  });
  const shown = showAll ? sorted : sorted.slice(0, INITIAL_JOKES);
  const likelyReal = jokes.filter((joke) => isLikelyReal(joke.results[groupingIndex])).length;
  /** The group that liked a joke most (among groups with enough viewers). */
  const favoriteGroup = (index: number) => {
    const rates = groupRates[index] ?? [];
    let best: number | null = null;
    let bestRate = -1;
    for (const [bucket, rate] of rates.entries()) {
      if (rate && rate.raw > bestRate) {
        best = bucket;
        bestRate = rate.raw;
      }
    }
    return best;
  };
  /** Plain-text version of the current grouping's results, for pasting into a chatbot while drafting memes. */
  const buildBrief = () => {
    const groupList = grouping.buckets.map((name, bucket) => `${name} (${grouping.sizes[bucket] ?? 0} people)`).join(", ");
    const jokeLines = [...jokes.keys()]
      .sort((a, b) => rateOf(jokes[b] as DemographicJoke) - rateOf(jokes[a] as DemographicJoke))
      .map((index) => {
        const joke = jokes[index] as DemographicJoke;
        const result = joke.results[groupingIndex];
        const description = joke.image_description?.replace(/\s+/g, " ").trim();
        const groups = (result?.rows ?? [])
          .filter((row) => row.people >= MIN_JOKE_GROUP_VIEWERS)
          .map((row) => `${grouping.buckets[row.bucket]} ${formatPercent(row.rate)} (${row.liked}/${row.seen})`)
          .join("; ");
        const verdict =
          result && result.pValue !== null
            ? `gap ${Math.round(result.gap * 100)} pts, ${isLikelyReal(result) ? "likely a real difference" : "could be chance"}`
            : "too few people per group to compare";
        return [
          isTags
            ? `- Tag "${joke.text}"${description ? ` (${description})` : ""}, ${joke.joke_count ?? 0} memes`
            : `- ${description ? `[Image: ${description}] ` : ""}Caption: "${joke.text}"`,
          `  Everyone: ${formatPercent(rateOf(joke))} ${isTags ? "of views liked" : "liked it"} (${joke.likers}/${joke.viewers}). By group: ${groups || "n/a"}. ${verdict}.`,
        ].join("\n");
      });
    return [
      briefTitle,
      "",
      "Audience: Columbia's Sidechat is mostly current Columbia undergraduates.",
      isTags
        ? `Data: memes (image + caption) from Humor Project studies pooled into ${jokes.length} AI-assigned ${activeSet.label.toLowerCase()}. Like rate = likes ÷ views of the tag's memes. ${activeSet.note ?? ""}`
        : `Data: ${jokes.length} memes (image + caption) shown in Humor Project studies. Like rate = people who liked a meme ÷ people who saw it.`,
      ` Groups (${grouping.label}): ${groupList}. A difference is "likely real" when it passes a shuffle test adjusted for testing every meme; otherwise it could be chance.`,
      "",
      isTags ? "Tags, most liked overall first:" : "Memes, most liked overall first:",
      ...jokeLines,
      "",
      "Task: Using these results, write or improve meme captions for Columbia's Sidechat. Favor what current undergrads liked, learn from memes every group liked, avoid what fell flat, and say which result each suggestion builds on.",
    ].join("\n");
  };
  const focusJoke = hoveredJoke ?? selectedJoke;
  const hovered = hoveredJoke === null ? null : jokes[hoveredJoke];

  const selectGroup = (bucket: number) => {
    setSelectedJoke(null);
    setSelectedGroup((current) => (current === bucket ? null : bucket));
  };

  const renderCard = (index: number) => {
    const joke = jokes[index] as DemographicJoke;
    const result = joke.results[groupingIndex];
    const overall = rateOf(joke);
    const likely = isLikelyReal(result);
    const isSelected = selectedJoke === index;
    return (
      <article
        className={`app-card h-full overflow-hidden rounded-xl ${isSelected ? "outline outline-2 outline-[var(--foreground)]" : ""}`}
        aria-label={isTags ? `Tag ${joke.text}` : `Joke ${joke.order + 1}`}
      >
        {joke.image_url ? (
          <div className="flex h-48 items-center justify-center bg-white/40 p-2 dark:bg-slate-950/20">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={joke.image_url}
              alt={joke.image_description ?? joke.text}
              loading="lazy"
              decoding="async"
              className="max-h-full max-w-full object-contain"
            />
          </div>
        ) : null}
        <div className="space-y-2 p-3 text-sm">
          <p className="font-medium leading-snug break-words">{joke.text}</p>
          {isTags && joke.image_description ? <p className="app-muted text-xs">{joke.image_description}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="app-muted text-xs tabular-nums">
              {isTags ? `${joke.joke_count ?? 0} jokes` : `Joke #${joke.order + 1}`} · Everyone:{" "}
              <strong className="text-foreground">{formatPercent(overall)}</strong>{" "}
              {isTags ? "of views liked" : "liked it"} ({joke.likers} of {joke.viewers})
            </p>
            <button
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                setSelectedGroup(null);
                setSelectedJoke(isSelected ? null : index);
              }}
              className="app-button rounded-md px-2 py-0.5 text-xs"
            >
              {isSelected ? "Shown on map" : "Show on map"}
            </button>
          </div>
          {result ? (
            <ul className="space-y-1">
              {result.rows.map((row) => {
                const tooFew = row.people < MIN_JOKE_GROUP_VIEWERS;
                return (
                  <li
                    key={row.bucket}
                    className={`grid grid-cols-[minmax(0,8.5rem)_1fr_auto] items-center gap-2 text-xs ${tooFew ? "opacity-60" : ""}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: answerColor(row.bucket) }}
                      />
                      <span className="truncate" title={grouping.buckets[row.bucket]}>
                        {grouping.buckets[row.bucket]}
                      </span>
                    </span>
                    <span className="relative block h-2.5 rounded-full bg-[var(--lift-track)]" aria-hidden="true">
                      <span
                        className="absolute inset-y-0 left-0 rounded-full"
                        style={{ width: `${row.rate * 100}%`, background: answerColor(row.bucket) }}
                      />
                      <span
                        className="absolute inset-y-[-3px] w-0.5 bg-[var(--foreground)]"
                        style={{ left: `${overall * 100}%` }}
                      />
                    </span>
                    <span className="text-right tabular-nums">
                      <strong>{formatPercent(row.rate)}</strong>{" "}
                      <span className="app-muted">
                        {row.liked}/{row.seen}
                        {tooFew ? " · too few" : ""}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {result && result.pValue !== null ? (
            <p className={`text-xs ${likely ? "font-semibold" : "app-muted"}`}>
              Gap {Math.round(result.gap * 100)} pts · {likely ? "likely a real difference" : "could be chance"}
            </p>
          ) : (
            <p className="app-muted text-xs">Too few people in each group to compare.</p>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-4 text-sm">
        {sets.length > 1 ? (
          <label className="space-y-1">
            <span className="app-muted block">Show</span>
            <select
              value={setIndex}
              onChange={(event) => {
                setSetIndex(Number(event.target.value));
                setSelectedJoke(null);
                setHoveredJoke(null);
                setShowAll(false);
              }}
              className="app-input h-9 min-w-48 rounded-md px-2 text-sm outline-none"
            >
              {sets.map((option, index) => (
                <option key={option.key} value={index}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="space-y-1">
          <span className="app-muted block">Groups</span>
          <select
            value={groupingIndex}
            onChange={(event) => {
              setGroupingIndex(Number(event.target.value));
              setSelectedGroup(null);
            }}
            className="app-input h-9 min-w-64 rounded-md px-2 text-sm outline-none"
          >
            {groupings.map((option, index) => (
              <option key={option.key} value={index}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {briefTitle ? (
          <CopyToClipboardButton
            text={buildBrief()}
            label="Copy results for a chatbot"
            className="app-button app-button-primary rounded-md px-3 py-2 text-sm font-medium transition"
          />
        ) : null}
      </div>

      <p className="app-card rounded-xl p-4 text-sm" aria-live="polite">
        <strong>
          {likelyReal === 0
            ? `No ${isTags ? "tag" : "joke"} is liked by one group clearly more than chance would explain.`
            : `${likelyReal} of ${jokes.length} ${noun} went over clearly differently between these groups (thick solid borders).`}
        </strong>{" "}
        <span className="app-muted">
          {grouping.description}
          {activeSet.note ? ` ${activeSet.note}` : ""}
        </span>
      </p>

      <div className="space-y-1 text-sm">
        <p className="app-muted text-xs" id="joke-map-legend-label">
          Groups (click to highlight their lines):
        </p>
        <ul className="flex flex-wrap gap-2" aria-labelledby="joke-map-legend-label">
          {grouping.buckets.map((name, bucket) => (
            <li key={name}>
              <button
                type="button"
                aria-pressed={selectedGroup === bucket}
                onClick={() => selectGroup(bucket)}
                className={`app-button flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs ${
                  selectedGroup === bucket ? "outline outline-2 outline-[var(--foreground)]" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: answerColor(bucket) }}
                />
                {name} ({grouping.sizes[bucket] ?? 0})
              </button>
            </li>
          ))}
        </ul>
      </div>

      <p className="app-muted text-xs sm:hidden">Swipe sideways inside the panel to see the whole map.</p>
      {/* Square, as large as fits the screen height; on narrow screens it keeps a minimum size and scrolls sideways. */}
      <div className="app-table-shell mx-auto aspect-square min-h-[34rem] w-full max-w-[min(100%,56rem,85vh)] overflow-x-auto overflow-y-hidden rounded-xl">
        <svg
          viewBox={`${-VIEW_HALF} ${-VIEW_HALF} ${2 * VIEW_HALF} ${2 * VIEW_HALF}`}
          className="block h-full w-full min-w-[34rem]"
          role="img"
          aria-label={`Map of ${jokes.length} ${noun} among ${grouping.buckets.length} groups (${grouping.label}). Jokes near the middle were liked about equally by every group; jokes toward a group were liked more by it. The joke cards below list the same numbers.`}
          onClick={() => {
            setSelectedJoke(null);
            setSelectedGroup(null);
          }}
        >
          <g aria-hidden="true">
            {GUIDE_GAPS.map((gap) => (
              <g key={gap}>
                <circle
                  r={(gap / FULL_GAP) * RING_RADIUS}
                  fill="none"
                  style={{ stroke: "var(--muted)" }}
                  strokeOpacity={0.35}
                  strokeDasharray="3 4"
                />
                <text
                  x={4}
                  y={-(gap / FULL_GAP) * RING_RADIUS - 3}
                  fontSize={9}
                  style={{ fill: "var(--muted)" }}
                  className="select-none"
                >
                  {Math.round(gap * 100)} pt gap
                </text>
              </g>
            ))}
          </g>
          <g>
            {layout.nodes.flatMap((node) =>
              layout.anchors.map((anchor) => {
                const rate = groupRates[node.joke]?.[anchor.bucket];
                if (!rate) return null;
                const emphasized =
                  focusJoke !== null ? focusJoke === node.joke : selectedGroup !== null ? selectedGroup === anchor.bucket : false;
                const anySelection = focusJoke !== null || selectedGroup !== null;
                return (
                  <line
                    key={`${node.joke}-${anchor.bucket}`}
                    x1={node.x}
                    y1={node.y}
                    x2={anchor.x}
                    y2={anchor.y}
                    style={{ stroke: emphasized ? answerColor(anchor.bucket) : "var(--muted)" }}
                    strokeOpacity={anySelection ? (emphasized ? 0.85 : 0.03) : 0.1}
                    strokeWidth={0.5 + 6.5 * lineScale.scale(rate.raw)}
                    strokeLinecap="round"
                  />
                );
              }),
            )}
          </g>
          <g>
            {layout.anchors.map((anchor) => (
              <g
                key={anchor.bucket}
                className="cursor-pointer"
                onClick={(event) => {
                  event.stopPropagation();
                  selectGroup(anchor.bucket);
                }}
              >
                <circle
                  cx={anchor.x}
                  cy={anchor.y}
                  r={12}
                  style={{ fill: answerColor(anchor.bucket), stroke: "var(--background)" }}
                  strokeWidth={2}
                  fillOpacity={selectedGroup === null || selectedGroup === anchor.bucket ? 1 : 0.3}
                />
                <text
                  x={anchor.labelX}
                  y={anchor.labelY}
                  textAnchor={anchor.anchor}
                  dominantBaseline="middle"
                  fontSize={12}
                  fontWeight={600}
                  style={{
                    fill: "var(--foreground)",
                    paintOrder: "stroke",
                    stroke: "var(--background)",
                    strokeWidth: 3,
                  }}
                  className="pointer-events-none select-none"
                >
                  {anchor.lines.map((line, index) => (
                    <tspan
                      key={index}
                      x={anchor.labelX}
                      dy={index === 0 ? (anchor.lines.length > 1 ? -7 : 0) : 14}
                    >
                      {line}
                    </tspan>
                  ))}
                </text>
              </g>
            ))}
          </g>
          <g>
            {layout.nodes.map((node) => {
              const joke = jokes[node.joke] as DemographicJoke;
              const isFocus = focusJoke === node.joke;
              const dimmed = focusJoke !== null && !isFocus;
              return (
                <g
                  key={joke.caption_id}
                  transform={`translate(${node.x ?? 0} ${node.y ?? 0})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredJoke(node.joke)}
                  onMouseLeave={() => setHoveredJoke(null)}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedGroup(null);
                    setSelectedJoke((current) => (current === node.joke ? null : node.joke));
                  }}
                >
                  <rect
                    x={-node.half - 4}
                    y={-node.half - 4}
                    width={2 * node.half + 8}
                    height={2 * node.half + 20}
                    fill="transparent"
                  />
                  {isTags ? (
                    <g opacity={dimmed ? 0.3 : 1}>
                      {isFocus ? (
                        <circle r={node.half + 4} fill="none" style={{ stroke: "var(--foreground)" }} strokeWidth={1.5} />
                      ) : null}
                      <circle
                        r={node.half}
                        style={{ fill: "var(--background)", stroke: node.color }}
                        strokeWidth={isLikelyReal(joke.results[groupingIndex]) ? 5 : 3}
                        strokeDasharray={isLikelyReal(joke.results[groupingIndex]) ? undefined : "5 3"}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={10}
                        fontWeight={600}
                        style={{ fill: "var(--foreground)" }}
                        className="pointer-events-none select-none"
                      >
                        {formatPercent(rateOf(joke))}
                      </text>
                    </g>
                  ) : (
                  <g opacity={dimmed ? 0.3 : 1}>
                    {/* The whole image is shown (no cropping); the border color carries the group signal. */}
                    {isFocus ? (
                      <rect
                        x={-node.half - 4}
                        y={-node.half - 4}
                        width={2 * node.half + 8}
                        height={2 * node.half + 8}
                        rx={6}
                        fill="none"
                        style={{ stroke: "var(--foreground)" }}
                        strokeWidth={1.5}
                      />
                    ) : null}
                    <rect
                      x={-node.half}
                      y={-node.half}
                      width={2 * node.half}
                      height={2 * node.half}
                      rx={4}
                      style={{ fill: "var(--background)", stroke: node.color }}
                      strokeWidth={isLikelyReal(joke.results[groupingIndex]) ? 4 : 2.5}
                      strokeDasharray={isLikelyReal(joke.results[groupingIndex]) ? undefined : "5 3"}
                    />
                    {joke.image_url ? (
                      <image
                        href={joke.image_url}
                        x={-node.half + 2.5}
                        y={-node.half + 2.5}
                        width={2 * node.half - 5}
                        height={2 * node.half - 5}
                        preserveAspectRatio="xMidYMid meet"
                      />
                    ) : null}
                  </g>
                  )}
                  <text
                    y={node.half + 10}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={9}
                    fontWeight={600}
                    style={{
                      fill: "var(--foreground)",
                      paintOrder: "stroke",
                      stroke: "var(--background)",
                      strokeWidth: 2.5,
                      opacity: dimmed ? 0.4 : 1,
                    }}
                    className="pointer-events-none select-none"
                  >
                    {isTags
                      ? wrapLabel(joke.text, MAX_LABEL_LINE_CHARS).map((line, index) => (
                          <tspan key={index} x={0} dy={index === 0 ? 0 : 11}>
                            {line}
                          </tspan>
                        ))
                      : joke.order + 1}
                  </text>
                  <title>
                    {isTags
                      ? `${joke.text}: ${joke.joke_count ?? 0} jokes, ${formatPercent(rateOf(joke))} of views liked`
                      : `#${joke.order + 1}: ${joke.text} (${formatPercent(rateOf(joke))} liked)`}
                  </title>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      <p className="min-h-5 text-sm">
        {hovered && hoveredJoke !== null ? (
          <>
            <strong>{isTags ? hovered.text : `#${hovered.order + 1}`}</strong> {isTags ? "" : hovered.text}{" "}
            <span className="app-muted">
              · {formatPercent(rateOf(hovered))} {isTags ? `of views liked (${hovered.joke_count ?? 0} jokes)` : "of everyone liked it"}
              {favoriteGroup(hoveredJoke) !== null
                ? ` · liked most by ${grouping.buckets[favoriteGroup(hoveredJoke) as number]}`
                : ""}
            </span>
          </>
        ) : (
          <span className="app-muted">
            {isTags ? "Bigger circle" : "Bigger thumbnail"} = liked by more people overall (smallest {formatPercent(sizeRange.low)}, largest{" "}
            {formatPercent(sizeRange.high)}); thicker line = that group liked it more (thinnest{" "}
            {formatPercent(lineScale.low)}, thickest {formatPercent(lineScale.high)}). Border color
            blends the colors of the groups that liked the joke more than average (gray when every group liked it about
            the same). A thick solid border means the difference passed the chance check; dashed means it could be
            chance.
            Click a thumbnail to see its caption and numbers.
          </span>
        )}
      </p>

      {selectedJoke !== null ? (
        <section aria-label="Selected joke" className="max-w-md">
          {renderCard(selectedJoke)}
        </section>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
        <h3 className="text-base font-semibold">{isTags ? `Every tag (${activeSet.label.toLowerCase()})` : "Every joke"}</h3>
        <label className="space-y-1 text-sm">
          <span className="app-muted block">Sort jokes by</span>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            className="app-input h-9 min-w-56 rounded-md px-2 text-sm outline-none"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ul className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((index) => (
          <li key={jokes[index]?.caption_id}>{renderCard(index)}</li>
        ))}
      </ul>
      {sorted.length > INITIAL_JOKES ? (
        <button
          type="button"
          onClick={() => setShowAll((current) => !current)}
          className="app-button rounded-md px-3 py-1.5 text-sm"
        >
          {showAll ? `Show fewer ${noun}` : `Show all ${sorted.length} ${noun}`}
        </button>
      ) : null}
      <details className="app-muted text-xs">
        <summary className="cursor-pointer font-medium text-foreground">How is this calculated?</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>
            For each joke and group: people in the group who liked it ÷ people in the group who saw it (a like counts in
            the same session as the view). Each person&apos;s latest survey answers count; groups with fewer than 5
            participants are pooled into &ldquo;Other answers&rdquo;.
          </li>
          <li>
            <strong>Position:</strong> each group pulls a joke toward itself by how much more it liked the joke than the
            groups&apos; average, so a joke every group liked equally sits in the middle and a joke one group liked much
            more sits toward that group. Distance from the middle is roughly the gap between groups; the dashed rings
            mark 10, 25 and 50 point gaps. To keep small groups from swinging jokes around, each group&apos;s rate is
            pulled slightly toward the joke&apos;s overall rate (as if {SHRINK_VIEWERS} more people had seen it), groups
            where fewer than {MIN_JOKE_GROUP_VIEWERS} people saw a joke don&apos;t pull it, and thumbnails are nudged apart so
            they don&apos;t overlap.
          </li>
          <li>
            <strong>Thumbnail size</strong> = share of everyone who liked the joke; <strong>line thickness</strong> = share of
            that group who liked it. Because rates bunch up around 50%, both are stretched over the range in this study
            on a log-odds scale (log of liked ÷ not liked): the least-liked joke gets the smallest thumbnail and the
            most-liked the largest, so small differences are visible. Sizes compare jokes within this study only.
          </li>
          {sets.length > 1 ? (
            <li>
              <strong>Tags:</strong> instead of individual jokes, each circle pools every joke with that AI tag (the
              caption&apos;s primary humor-style tag, the image&apos;s primary subject tag, or both), from the current tag
              set only. Rate = likes ÷ views of those jokes, and the number in the circle is everyone&apos;s rate. The
              chance check shuffles people, with all their views of the tag&apos;s jokes, between groups. Jokes without a
              current tag are left out; tag more studies on the AI meme tagging page.
            </li>
          ) : null}
          <li>
            <strong>Chance check:</strong> the viewers&apos; group labels are shuffled up to 1,000 times to see how often a
            spread this big happens by luck (stopping early once 20 shuffles match it, since then it is clearly
            chance), then adjusted for testing every joke at once (Benjamini–Hochberg).
            &ldquo;Likely a real difference&rdquo; (a thick solid border) means the adjusted value is under {JOKE_Q_THRESHOLD},
            so about one in ten flagged jokes could still be a fluke.
          </li>
        </ul>
      </details>
    </div>
  );
}
