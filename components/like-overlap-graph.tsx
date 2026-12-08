"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";

import {
  HumorTagHeatmap,
  type HeatmapCell,
  type HeatmapMeme,
  type HeatmapTag,
} from "@/components/humor-tag-heatmap";
import { CopyToClipboardButton } from "@/components/copy-to-clipboard-button";
import { louvain } from "@/utils/like-graph/louvain";

export type LikeGraphData = {
  /** Participants who liked at least one caption. */
  nodes: {
    label: string;
    liked: number;
    seen: number;
    /** Answer to the undergraduate demographic question; null when unanswered or a former undergrad. */
    student: "undergrad" | "grad" | null;
    liked_captions: number[];
    seen_captions: number[];
  }[];
  /** [node index, node index, captions both liked]. */
  edges: [number, number, number][];
  /** Captions seen by at least one participant; `liked_captions` and `seen_captions` index into this. */
  captions: {
    caption_id: string;
    text: string;
    image_url: string | null;
    image_description: string | null;
    style: string | null;
    /** Primary subject tag name of the caption's image. */
    subject: string | null;
    style_tag_id: number | null;
    subject_tag_id: number | null;
  }[];
};

/** Row and column order of the study heatmap, reused for the per-group heatmap. */
export type LikeGraphHeatmapAxes = { humorStyles: HeatmapTag[]; subjects: HeatmapTag[] };

type LayoutNode = SimulationNodeDatum & { index: number };
type LayoutLink = SimulationLinkDatum<LayoutNode> & { value: number };

/** One participant pair: captions both liked, and that as a share of captions either liked. */
type Pair = { a: number; b: number; shared: number; similarity: number };

type EdgeMode = "shared" | "similarity";
type LayoutMode = "grouped" | "network";

const LAYOUT_OPTIONS: { value: LayoutMode; label: string }[] = [
  { value: "grouped", label: "By group" },
  { value: "network", label: "Free" },
];

const DEFAULT_NEIGHBORS = 3;
const MAX_NEIGHBORS = 10;
/** Everyone with at least one like is shown by default; raise it to drop people whose overlap could be chance. */
const DEFAULT_MIN_LIKES = 1;
/** Groups smaller than this aren't summarized. */
const MIN_GROUP_SIZE = 3;
/**
 * Groups get the eight categorical colors in order; larger group numbers fall back to gray.
 * Beyond the first three, some color pairs are close for color-blind viewers, so every group
 * also carries a "Group N" label (on the graph, the group cards, and hover).
 */
const GROUP_COLOR_COUNT = 8;
const TOP_GROUP_CAPTIONS = 3;
/** Groups shown in full, ranked by payoff; the rest sit under "More groups". */
const FEATURED_GROUPS = 3;
/** A caption must be liked by at least this share of a group to count as a group favorite. */
const MIN_GROUP_LIKE_SHARE = 0.3;
/** A group is named after a humor style only if that style's share of its likes is at least this much above everyone's. */
const MIN_STYLE_LIFT_FOR_NAME = 0.03;
/** Graph labels wrap tag names onto lines of this many characters (at most two lines per name) so neighbors don't collide. */
const MAX_LABEL_LINE_CHARS = 16;
const MAX_LABEL_LINES_PER_NAME = 2;
/** A group's rate for a caption is only compared when at least this many members saw it. */
const MIN_VIEWERS_TO_COMPARE = 5;
const DISAGREEMENT_COUNT = 5;
/** Only list captions where the most and least enthusiastic groups differ by at least this much. */
const MIN_DISAGREEMENT_GAP = 0.3;
/** Group heatmap cells seen by fewer members than this are drawn dashed and left out of the color scale. */
const GROUP_HEATMAP_MIN_VIEWERS = 5;
/**
 * Fit = average similarity to the rest of one's group ÷ to the next-closest group. Groups come from each
 * person's few closest matches, so someone can be closer on average to another group. On study 122 at the
 * defaults these cutoffs split people about 75 fit / 48 between / 47 closer to another group.
 */
const FIT_RATIO = 1.1;
const BETWEEN_RATIO = 0.9;
const PERSON_MATCHES = 3;
const LAYOUT_TICKS = 300;
/** Width ÷ height assumed before the drawing is measured (a wide desktop panel). */
const DEFAULT_ASPECT = 1.4;
/**
 * The group ring stretches to the drawing's shape only within this range: beyond it, groups at the ends of
 * the long axis crowd each other (on study 122 the gap between clusters stays ≥18 units inside it).
 */
const MIN_ASPECT = 0.8;
const MAX_ASPECT = 1.4;
const PADDING = 24;
const TOP_PARTNERS = 5;
const TOP_PAIRS = 25;

const MODE_OPTIONS: { value: EdgeMode; label: string; description: string }[] = [
  {
    value: "similarity",
    label: "Similarity",
    description:
      "Lines connect each person to the people whose likes overlap most (shared likes ÷ captions either liked). Dot size = number of lines.",
  },
  {
    value: "shared",
    label: "Shared likes",
    description: "Lines connect each person to the people they share the most liked captions with. Dot size = likes.",
  },
];

/** Light-mode values, used as fallbacks if the theme variables aren't loaded (so dots never render black). */
const GROUP_COLOR_FALLBACKS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];
const OTHER_GROUP_FALLBACK = "#8f8e89";

const groupColor = (group: number | undefined) =>
  group !== undefined && group < GROUP_COLOR_COUNT
    ? `var(--graph-group-${group + 1}, ${GROUP_COLOR_FALLBACKS[group] ?? OTHER_GROUP_FALLBACK})`
    : `var(--graph-group-other, ${OTHER_GROUP_FALLBACK})`;

const formatPercent = (value: number) => `${Math.round(value * 100)}%`;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * Splits a tag name into lines of at most `max` characters, breaking at spaces or after hyphens
 * ("Micro-" / "Observation"); only a line that still doesn't fit is shortened.
 */
const wrapLabel = (text: string, max: number, maxLines: number) => {
  const join = (left: string, right: string) => (left.endsWith("-") ? `${left}${right}` : `${left} ${right}`);
  const pieces = text.split(/\s+/).flatMap((word) => word.split(/(?<=-)/));
  const lines: string[] = [];
  for (const piece of pieces) {
    const last = lines[lines.length - 1];
    if (last !== undefined && join(last, piece).length <= max) lines[lines.length - 1] = join(last, piece);
    else lines.push(piece);
  }
  if (lines.length <= maxLines) return lines.map((line) => truncate(line, max));
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = truncate(lines.slice(maxLines - 1).reduce(join), max);
  return kept;
};

/**
 * How much more alike a group's members are with each other than with everyone else shown,
 * as average pairwise similarity inside ÷ average similarity to outsiders.
 */
type GroupStrength = { within: number; across: number; ratio: number | null; level: "tight" | "moderate" | "loose" };

/**
 * Cutoffs calibrated on study 122, where groups ranged from 1.16× to 1.90×. A random set of people
 * scores about 1×, and Louvain always finds some grouping, so groups near 1× may be mostly chance.
 */
const TIGHT_RATIO = 1.5;
const LOOSE_RATIO = 1.25;

const strengthLevel = (ratio: number | null): GroupStrength["level"] =>
  ratio === null || ratio >= TIGHT_RATIO ? "tight" : ratio >= LOOSE_RATIO ? "moderate" : "loose";

const STRENGTH_TEXT: Record<GroupStrength["level"], string> = {
  tight: "Tight group",
  moderate: "Moderate group",
  loose: "Loose group: treat with caution",
};
const formatPoints = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(Math.round(value * 100))} pts`;

/** Dot radius grows with the square root of the value, so area tracks it. */
const radiusFor = (value: number, max: number) => 3 + 6 * Math.sqrt(value / Math.max(max, 1));

/** Likers and viewers of one caption among a set of people. */
const countAmong = (members: Set<number>, likers: number[], viewers: number[]) => ({
  likers: likers.filter((person) => members.has(person)).length,
  viewers: viewers.filter((person) => members.has(person)).length,
});

export function LikeOverlapGraph({
  data,
  heatmapAxes = null,
  studyId = null,
}: {
  data: LikeGraphData;
  heatmapAxes?: LikeGraphHeatmapAxes | null;
  /** Named in the copied groups brief. */
  studyId?: number | null;
}) {
  const maxLiked = Math.max(1, ...data.nodes.map((node) => node.liked));
  const [mode, setMode] = useState<EdgeMode>("similarity");
  const [neighbors, setNeighbors] = useState(DEFAULT_NEIGHBORS);
  const [minLikes, setMinLikes] = useState(Math.min(DEFAULT_MIN_LIKES, maxLiked));
  const [hovered, setHovered] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<number | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("grouped");
  // The layout is stretched to the panel's shape (tall on phones, wide on desktops) so the graph fills it
  // instead of shrinking to fit a circle. Rounded so small resizes don't re-run the layout.
  const containerRef = useRef<SVGSVGElement>(null);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry?.contentRect ?? { width: 0, height: 0 };
      if (width <= 0 || height <= 0) return;
      const next = Math.round(Math.min(Math.max(width / height, MIN_ASPECT), MAX_ASPECT) * 10) / 10;
      setAspect((current) => (current === next ? current : next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const focus = hovered ?? pinned;
  const [searchText, setSearchText] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const personHeadingRef = useRef<HTMLHeadingElement>(null);
  /** Set when a person is opened from the keyboard-reachable controls, so focus moves to their details. */
  const focusPersonOnOpen = useRef(false);
  useEffect(() => {
    if (pinned === null || !focusPersonOnOpen.current) return;
    focusPersonOnOpen.current = false;
    personHeadingRef.current?.focus();
  }, [pinned]);

  const pairs = useMemo<Pair[]>(
    () =>
      data.edges.map(([a, b, shared]) => {
        const union = (data.nodes[a]?.liked ?? 0) + (data.nodes[b]?.liked ?? 0) - shared;
        return { a, b, shared, similarity: union > 0 ? shared / union : 0 };
      }),
    [data.edges, data.nodes],
  );

  /** For each caption, who liked it and who saw it (node indexes). */
  const audience = useMemo(() => {
    const likers: number[][] = data.captions.map(() => []);
    const viewers: number[][] = data.captions.map(() => []);
    data.nodes.forEach((node, person) => {
      for (const caption of node.liked_captions) likers[caption]?.push(person);
      for (const caption of node.seen_captions) viewers[caption]?.push(person);
    });
    return { likers, viewers };
  }, [data.nodes, data.captions]);

  const similarityBetween = useMemo(() => {
    const lookup = new Map<number, number>();
    const size = data.nodes.length;
    for (const pair of pairs) lookup.set(Math.min(pair.a, pair.b) * size + Math.max(pair.a, pair.b), pair.similarity);
    return (a: number, b: number) => lookup.get(Math.min(a, b) * size + Math.max(a, b)) ?? 0;
  }, [pairs, data.nodes.length]);

  const graph = useMemo(() => {
    const metric = (pair: Pair) => (mode === "shared" ? pair.shared : pair.similarity);
    const eligible = (index: number) => (data.nodes[index]?.liked ?? 0) >= minLikes;

    // Each eligible person's partners, strongest first (ties: more shared likes first).
    const partners = new Map<number, Pair[]>();
    for (const pair of pairs) {
      if (!eligible(pair.a) || !eligible(pair.b)) continue;
      for (const node of [pair.a, pair.b]) {
        const list = partners.get(node);
        if (list) list.push(pair);
        else partners.set(node, [pair]);
      }
    }
    for (const list of partners.values()) list.sort((x, y) => metric(y) - metric(x) || y.shared - x.shared);

    // Union of everyone's top-k partners.
    const edgeByKey = new Map<string, Pair>();
    for (const list of partners.values()) {
      for (const pair of list.slice(0, neighbors)) edgeByKey.set(`${pair.a}-${pair.b}`, pair);
    }
    const edges = [...edgeByKey.values()].map((pair) => ({ ...pair, value: metric(pair) }));

    const nodeIndexes = [...new Set(edges.flatMap((edge) => [edge.a, edge.b]))].sort((a, b) => a - b);
    const local = new Map(nodeIndexes.map((node, index) => [node, index]));
    const communities = louvain(
      nodeIndexes.length,
      edges.map((edge) => [local.get(edge.a) as number, local.get(edge.b) as number, Math.max(edge.value, 1e-6)]),
    );
    const groupOf = new Map(nodeIndexes.map((node, index) => [node, communities[index] as number]));

    const degree = new Map<number, number>();
    for (const edge of edges) {
      degree.set(edge.a, (degree.get(edge.a) ?? 0) + 1);
      degree.set(edge.b, (degree.get(edge.b) ?? 0) + 1);
    }

    return {
      partners,
      edges,
      nodeIndexes,
      groupOf,
      degree,
      maxDegree: Math.max(1, ...degree.values()),
      eligibleCount: data.nodes.filter((node) => node.liked >= minLikes).length,
    };
  }, [data.nodes, pairs, mode, neighbors, minLikes]);

  const groups = useMemo(() => {
    const members = new Map<number, number[]>();
    for (const [node, group] of graph.groupOf) {
      const list = members.get(group);
      if (list) list.push(node);
      else members.set(group, [node]);
    }

    /** Share of `people` who liked each caption. */
    const likeShare = (people: number[]) => {
      const counts = new Map<number, number>();
      for (const person of people) {
        for (const caption of data.nodes[person]?.liked_captions ?? []) counts.set(caption, (counts.get(caption) ?? 0) + 1);
      }
      return (caption: number) => (counts.get(caption) ?? 0) / Math.max(people.length, 1);
    };
    /** Share of `people`'s likes that went to each humor style (or image subject). */
    const tagShare = (people: number[], dimension: "style" | "subject") => {
      const counts = new Map<string, number>();
      let total = 0;
      for (const person of people) {
        for (const caption of data.nodes[person]?.liked_captions ?? []) {
          const tag = data.captions[caption]?.[dimension];
          if (!tag) continue;
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
          total += 1;
        }
      }
      return (tag: string) => (counts.get(tag) ?? 0) / Math.max(total, 1);
    };
    const overallCaption = likeShare(graph.nodeIndexes);
    const overall = { style: tagShare(graph.nodeIndexes, "style"), subject: tagShare(graph.nodeIndexes, "subject") };
    const tagNames = {
      style: [...new Set(data.captions.flatMap((caption) => (caption.style ? [caption.style] : [])))],
      subject: [...new Set(data.captions.flatMap((caption) => (caption.subject ? [caption.subject] : [])))],
    };
    /** Tags this group over-likes by at least `minLift`, biggest lift first. */
    const leanings = (people: number[], dimension: "style" | "subject", minLift = MIN_STYLE_LIFT_FOR_NAME) => {
      const share = tagShare(people, dimension);
      return tagNames[dimension]
        .map((name) => ({ name, lift: share(name) - overall[dimension](name) }))
        .filter((tag) => tag.lift >= minLift)
        .sort((x, y) => y.lift - x.lift);
    };

    // Similarity for every pair shown (pairs with no shared likes are absent, i.e. 0).
    const shown = new Set(graph.nodeIndexes);
    const pairSimilarity = pairs.filter((pair) => shown.has(pair.a) && shown.has(pair.b));
    const strengthOf = (people: number[]): GroupStrength => {
      const inGroup = new Set(people);
      let withinSum = 0;
      let acrossSum = 0;
      for (const pair of pairSimilarity) {
        const aIn = inGroup.has(pair.a);
        const bIn = inGroup.has(pair.b);
        if (aIn && bIn) withinSum += pair.similarity;
        else if (aIn !== bIn) acrossSum += pair.similarity;
      }
      const n = people.length;
      const outsiders = shown.size - n;
      const within = n > 1 ? withinSum / ((n * (n - 1)) / 2) : 0;
      const across = outsiders > 0 ? acrossSum / (n * outsiders) : 0;
      const ratio = across > 0 ? within / across : null;
      return { within, across, ratio, level: strengthLevel(ratio) };
    };

    const summaries = [...members.entries()]
      .filter(([, people]) => people.length >= MIN_GROUP_SIZE)
      .sort((a, b) => a[0] - b[0])
      .map(([group, people]) => {
        const groupCaption = likeShare(people);
        const favorites = data.captions
          .map((caption, index) => ({ caption, group: groupCaption(index), overall: overallCaption(index) }))
          .filter((row) => row.group >= MIN_GROUP_LIKE_SHARE && row.group > row.overall)
          .sort((x, y) => y.group - y.overall - (x.group - x.overall))
          .slice(0, TOP_GROUP_CAPTIONS);
        const styles = leanings(people, "style");
        const subjects = leanings(people, "subject");
        const totalLikes = people.reduce((sum, person) => sum + (data.nodes[person]?.liked ?? 0), 0);
        // Payoff: how many more of this group's likes went to its leaning (style, else subject) than if the
        // group liked it at everyone's share. Big, active groups with a strong leaning score highest.
        const leaning = styles[0] ?? subjects[0] ?? null;
        const labeled = people.filter((person) => data.nodes[person]?.student);
        return {
          group,
          people,
          averageLikes: totalLikes / people.length,
          payoff: leaning ? { name: leaning.name, likes: totalLikes * leaning.lift } : null,
          students: {
            labeled: labeled.length,
            undergrads: labeled.filter((person) => data.nodes[person]?.student === "undergrad").length,
          },
          favorites,
          style: styles[0] ?? null,
          subject: subjects[0] ?? null,
          shares: { style: tagShare(people, "style"), subject: tagShare(people, "subject") },
          strength: strengthOf(people),
        };
      });

    // Name = the humor style the group over-likes most, or its image subject when no style stands out.
    // Groups that end up with the same name add the style or subject they like most compared with the other
    // groups of that name (their own share of likes minus those groups' average share), so the trait names
    // what actually separates them.
    const primaryName = (summary: (typeof summaries)[number]) => summary.style?.name ?? summary.subject?.name ?? null;
    const nameByGroup = new Map<
      number,
      { style: string | null; trait: string | null; traitGap: number; peers: number[] }
    >();
    for (const summary of summaries) {
      const name = primaryName(summary);
      const peers = name === null ? [] : summaries.filter((peer) => peer !== summary && primaryName(peer) === name);
      let trait: string | null = null;
      let traitGap = 0;
      if (peers.length > 0) {
        const contrast = (["style", "subject"] as const)
          .flatMap((dimension) =>
            tagNames[dimension]
              .filter((tag) => tag !== name)
              .map((tag) => ({
                tag,
                gap:
                  summary.shares[dimension](tag) -
                  peers.reduce((sum, peer) => sum + peer.shares[dimension](tag), 0) / peers.length,
              })),
          )
          .sort((x, y) => y.gap - x.gap)[0];
        if (contrast && contrast.gap > 0) {
          trait = contrast.tag;
          traitGap = contrast.gap;
        }
      }
      nameByGroup.set(summary.group, { style: name, trait, traitGap, peers: peers.map((peer) => peer.group) });
    }
    const inSmallGroups = [...members.values()].filter((people) => people.length < MIN_GROUP_SIZE).flat().length;
    // Best groups to write for first: loose groups (possibly chance) last, then by payoff.
    const ranked = [...summaries].sort(
      (x, y) =>
        Number(x.strength.level === "loose") - Number(y.strength.level === "loose") ||
        (y.payoff?.likes ?? 0) - (x.payoff?.likes ?? 0),
    );
    const everyoneLabeled = graph.nodeIndexes.filter((person) => data.nodes[person]?.student);
    const students = {
      labeled: everyoneLabeled.length,
      undergrads: everyoneLabeled.filter((person) => data.nodes[person]?.student === "undergrad").length,
    };
    return { summaries, ranked, inSmallGroups, nameByGroup, members, students };
  }, [graph, pairs, data.nodes, data.captions]);

  /** Captions the summarized groups disagree on most: highest vs lowest like rate among members who saw it. */
  const disagreements = useMemo(() => {
    const memberSets = groups.summaries.map((summary) => ({ group: summary.group, members: new Set(summary.people) }));
    if (memberSets.length < 2) return [];
    const everyone = new Set(graph.nodeIndexes);
    return data.captions
      .flatMap((caption, index) => {
        const likers = audience.likers[index] ?? [];
        const viewers = audience.viewers[index] ?? [];
        const rates = memberSets
          .map(({ group, members }) => ({ group, ...countAmong(members, likers, viewers) }))
          .filter((row) => row.viewers >= MIN_VIEWERS_TO_COMPARE)
          .map((row) => ({ ...row, rate: row.likers / row.viewers }));
        if (rates.length < 2) return [];
        rates.sort((x, y) => y.rate - x.rate || y.viewers - x.viewers);
        const high = rates[0] as (typeof rates)[number];
        const low = rates[rates.length - 1] as (typeof rates)[number];
        const overall = countAmong(everyone, likers, viewers);
        return [{ caption, high, low, gap: high.rate - low.rate, overall }];
      })
      .filter((row) => row.gap >= MIN_DISAGREEMENT_GAP)
      .sort((x, y) => y.gap - x.gap)
      .slice(0, DISAGREEMENT_COUNT);
  }, [groups.summaries, graph.nodeIndexes, data.captions, audience]);

  /** The study heatmap recomputed from the selected group's views and likes only. */
  const groupHeatmap = useMemo(() => {
    if (!heatmapAxes || selectedGroup === null) return null;
    const members = new Set(groups.members.get(selectedGroup) ?? []);
    const cells = new Map<string, HeatmapCell>();
    const memesByCell: Record<string, HeatmapMeme[]> = {};
    let hits = 0;
    let sample = 0;
    data.captions.forEach((caption, index) => {
      if (caption.style_tag_id === null || caption.subject_tag_id === null) return;
      const counts = countAmong(members, audience.likers[index] ?? [], audience.viewers[index] ?? []);
      if (counts.viewers === 0) return;
      const key = `${caption.style_tag_id}|${caption.subject_tag_id}`;
      const cell = cells.get(key) ?? {
        humor_style_tag_id: caption.style_tag_id,
        subject_tag_id: caption.subject_tag_id,
        captions: 0,
        sample: 0,
        hits: 0,
      };
      cell.captions += 1;
      cell.sample += counts.viewers;
      cell.hits += counts.likers;
      cells.set(key, cell);
      (memesByCell[key] ??= []).push({
        id: `${caption.caption_id}-${index}`,
        caption_text: caption.text,
        image_url: caption.image_url,
        image_description: caption.image_description,
        sample: counts.viewers,
        hits: counts.likers,
      });
      hits += counts.likers;
      sample += counts.viewers;
    });
    const usedStyles = new Set([...cells.values()].map((cell) => cell.humor_style_tag_id));
    const usedSubjects = new Set([...cells.values()].map((cell) => cell.subject_tag_id));
    return {
      humorStyles: heatmapAxes.humorStyles.filter((tag) => usedStyles.has(tag.id)),
      subjects: heatmapAxes.subjects.filter((tag) => usedSubjects.has(tag.id)),
      cells: [...cells.values()],
      memesByCell,
      rate: sample > 0 ? hits / sample : 0,
    };
  }, [heatmapAxes, selectedGroup, groups.members, data.captions, audience]);

  /** Details for the clicked participant: closest matches, how well they fit their group, and their main style. */
  const person = useMemo(() => {
    if (pinned === null || !graph.groupOf.has(pinned)) return null;
    const own = graph.groupOf.get(pinned) as number;
    const averageTo = (people: number[]) => {
      const others = people.filter((other) => other !== pinned);
      return others.length > 0 ? others.reduce((sum, other) => sum + similarityBetween(pinned, other), 0) / others.length : 0;
    };
    const ownAverage = averageTo(groups.members.get(own) ?? []);
    const nextClosest = [...groups.members.entries()]
      .filter(([group, people]) => group !== own && people.length >= MIN_GROUP_SIZE)
      .map(([group, people]) => ({ group, average: averageTo(people) }))
      .sort((x, y) => y.average - x.average)[0];
    const styleCounts = new Map<string, number>();
    let tagged = 0;
    for (const caption of data.nodes[pinned]?.liked_captions ?? []) {
      const style = data.captions[caption]?.style;
      if (!style) continue;
      styleCounts.set(style, (styleCounts.get(style) ?? 0) + 1);
      tagged += 1;
    }
    const topStyle = [...styleCounts.entries()].sort((x, y) => y[1] - x[1])[0];
    return {
      index: pinned,
      own,
      ownAverage,
      nextClosest: nextClosest ?? null,
      fit:
        !nextClosest || ownAverage >= FIT_RATIO * nextClosest.average
          ? ("fits" as const)
          : ownAverage >= BETWEEN_RATIO * nextClosest.average
            ? ("between" as const)
            : ("closer-elsewhere" as const),
      topStyle: topStyle && tagged > 0 ? { name: topStyle[0], share: topStyle[1] / tagged } : null,
      matches: (graph.partners.get(pinned) ?? []).slice(0, PERSON_MATCHES).map((pair) => ({
        other: pair.a === pinned ? pair.b : pair.a,
        pair,
      })),
    };
  }, [pinned, graph, groups.members, similarityBetween, data.nodes, data.captions]);

  /** Lines of each group's label on the graph: "Group N", then its name and distinguishing trait, wrapped. */
  const labelLines = useMemo(() => {
    const lines = new Map<number, string[]>();
    for (const [group, name] of groups.nameByGroup) {
      lines.set(group, [
        `Group ${group + 1}`,
        ...[name.style, name.trait].flatMap((text) =>
          text ? wrapLabel(text, MAX_LABEL_LINE_CHARS, MAX_LABEL_LINES_PER_NAME) : [],
        ),
      ]);
    }
    return lines;
  }, [groups.nameByGroup]);

  const radiusOf = (node: number) =>
    mode === "shared"
      ? radiusFor(data.nodes[node]?.liked ?? 0, maxLiked)
      : radiusFor(graph.degree.get(node) ?? 0, graph.maxDegree);

  const layout = useMemo(() => {
    const radius = (node: number) =>
      mode === "shared"
        ? radiusFor(data.nodes[node]?.liked ?? 0, maxLiked)
        : radiusFor(graph.degree.get(node) ?? 0, graph.maxDegree);
    const values = graph.edges.map((edge) => edge.value);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const strength = (value: number) => (high === low ? 0.5 : (value - low) / (high - low));

    const nodes: LayoutNode[] = graph.nodeIndexes.map((index) => ({ index }));
    const byIndex = new Map(nodes.map((node) => [node.index, node]));
    const links: LayoutLink[] = graph.edges.map((edge) => ({
      source: byIndex.get(edge.a) as LayoutNode,
      target: byIndex.get(edge.b) as LayoutNode,
      value: edge.value,
    }));

    const grouped = layoutMode === "grouped";
    const groupOfNode = (node: LayoutNode) => graph.groupOf.get(node.index);
    const sameGroup = (link: LayoutLink) =>
      groupOfNode(link.source as LayoutNode) === groupOfNode(link.target as LayoutNode);

    // Grouped view: each group gets an anchor on a ring (largest first, clockwise from the top),
    // with the ring sized so neighboring groups don't overlap.
    const groupSizes = new Map<number, number>();
    for (const group of graph.groupOf.values()) groupSizes.set(group, (groupSizes.get(group) ?? 0) + 1);
    const groupIds = [...groupSizes.keys()].sort((a, b) => a - b);
    const clusterRadius = (group: number) => 14 * Math.sqrt(groupSizes.get(group) ?? 1) + 10;
    const circumference = groupIds.reduce((sum, group) => sum + 2 * clusterRadius(group) + 30, 0);
    // The ring is an ellipse shaped like the panel (tall on phones, wide on desktops) with the same perimeter a
    // circle would need, and groups are placed by distance along it, so spacing between neighbors is unchanged
    // while the layout fills the panel and draws larger.
    const anchors = new Map<number, { x: number; y: number }>();
    if (groupIds.length > 1) {
      const perimeter = Math.max(circumference, 2 * Math.PI * 80);
      const unitX = Math.sqrt(aspect);
      const unitY = 1 / Math.sqrt(aspect);
      const steps = 720;
      const angleAt = (step: number) => (step / steps) * 2 * Math.PI - Math.PI / 2;
      const cumulative = [0];
      for (let step = 1; step <= steps; step += 1) {
        const [a, b] = [angleAt(step - 1), angleAt(step)];
        const length = Math.hypot(unitX * (Math.cos(b) - Math.cos(a)), unitY * (Math.sin(b) - Math.sin(a)));
        cumulative.push((cumulative[step - 1] as number) + length);
      }
      const scale = perimeter / (cumulative[steps] as number);
      let travelled = 0;
      let step = 0;
      for (const group of groupIds) {
        const arc = 2 * clusterRadius(group) + 30;
        const target = ((travelled + arc / 2) / circumference) * (cumulative[steps] as number);
        while (step < steps && (cumulative[step + 1] as number) < target) step += 1;
        const angle = angleAt(step);
        anchors.set(group, { x: scale * unitX * Math.cos(angle), y: scale * unitY * Math.sin(angle) });
        travelled += arc;
      }
    }
    const anchorOf = (node: LayoutNode) => anchors.get(groupOfNode(node) ?? -1) ?? { x: 0, y: 0 };

    const simulation = forceSimulation(nodes)
      .force(
        "link",
        forceLink<LayoutNode, LayoutLink>(links)
          .distance((link) => (grouped && !sameGroup(link) ? 160 : 25 + 90 * (1 - strength(link.value))))
          .strength((link) =>
            grouped && !sameGroup(link) ? 0.01 : 0.15 + 0.6 * strength(link.value),
          ),
      )
      .force("charge", forceManyBody().strength(grouped ? -25 : -40))
      .force("collide", forceCollide<LayoutNode>((node) => radius(node.index) + 2));
    if (grouped) {
      simulation
        .force("groupX", forceX<LayoutNode>((node) => anchorOf(node).x).strength(0.25))
        .force("groupY", forceY<LayoutNode>((node) => anchorOf(node).y).strength(0.25));
    } else {
      // Gentle pull toward the center, stronger along the panel's short side, so the blob matches its shape.
      simulation
        .force("center", forceCenter(0, 0))
        .force("shapeX", forceX<LayoutNode>(0).strength(0.03 / aspect))
        .force("shapeY", forceY<LayoutNode>(0).strength(0.03 * aspect));
    }
    simulation.stop().tick(LAYOUT_TICKS);

    // Label position per group: centered above its members.
    const labels = grouped
      ? groupIds.flatMap((group) => {
          const members = nodes.filter((node) => groupOfNode(node) === group);
          if (members.length < MIN_GROUP_SIZE) return [];
          const xs = members.map((node) => node.x ?? 0);
          const top = Math.min(...members.map((node) => (node.y ?? 0) - radius(node.index)));
          // The label's lines (number, name, distinguishing trait) sit above the group's topmost dot.
          const extraLines = (labelLines.get(group)?.length ?? 1) - 1;
          return [{ group, x: (Math.min(...xs) + Math.max(...xs)) / 2, y: top - 8 - 13 * extraLines }];
        })
      : [];

    const xs = nodes.map((node) => node.x ?? 0);
    const ys = nodes.map((node) => node.y ?? 0);
    const minX = Math.min(0, ...xs) - PADDING;
    const minY = Math.min(0, ...ys, ...labels.map((label) => label.y - 12)) - PADDING;
    const width = Math.max(...xs, 0) + PADDING - minX;
    const height = Math.max(...ys, 0) + PADDING - minY;
    return { nodes, links, labels, low, high, viewBox: `${minX} ${minY} ${Math.max(width, 1)} ${Math.max(height, 1)}` };
  }, [graph, mode, data.nodes, maxLiked, layoutMode, aspect, labelLines]);

  const edgeWidth = (value: number) =>
    layout.high === layout.low ? 2 : 0.6 + 4.4 * ((value - layout.low) / (layout.high - layout.low));
  const describePair = (pair: Pair) => `${pair.shared} shared, ${formatPercent(pair.similarity)} similar`;
  /** "Group 2 · Wordplay", plus a second trait ("· Animals") when another group shares the style; else "Group 2". */
  const groupLabel = (group: number | undefined) => {
    if (group === undefined) return "no group";
    const name = groups.nameByGroup.get(group);
    return [`Group ${group + 1}`, name?.style, name?.trait].filter(Boolean).join(" · ");
  };
  type GroupSummary = (typeof groups.summaries)[number];
  /** Plain-text summary of the groups as shown (current filters), for pasting into a chatbot while drafting memes. */
  const buildGroupsBrief = () => {
    const shownPeople = graph.nodeIndexes.length;
    const memeLine = (row: GroupSummary["favorites"][number]) => {
      const description = row.caption.image_description?.replace(/\s+/g, " ").trim();
      const image = description ? `[Image: ${description}] ` : "";
      const tags = [row.caption.style, row.caption.subject].filter(Boolean).join(" / ");
      return `    - ${image}Caption: "${row.caption.text}" (group ${formatPercent(row.group)} liked vs everyone ${formatPercent(row.overall)}${tags ? `; ${tags}` : ""})`;
    };
    const groupLines = groups.ranked.flatMap((summary, rank) => {
      const name = groups.nameByGroup.get(summary.group);
      const lines = [
        `${rank + 1}. ${groupLabel(summary.group)}: ${summary.people.length} people, ${summary.averageLikes.toFixed(1)} likes on average, ${STRENGTH_TEXT[summary.strength.level].toLowerCase()}.`,
      ];
      if (summary.students.labeled > 0) {
        lines.push(`   Current undergrads: ${summary.students.undergrads} of ${summary.students.labeled} who answered.`);
      }
      if (summary.payoff) {
        lines.push(
          `   Write ${summary.payoff.name}: about ${Math.round(summary.payoff.likes)} more of their likes went to it than if they liked it like everyone else.`,
        );
      }
      if (summary.style) lines.push(`   Humor style they over-like most: ${summary.style.name} (${formatPoints(summary.style.lift)} share of likes).`);
      if (summary.subject) lines.push(`   Image subject they over-like most: ${summary.subject.name} (${formatPoints(summary.subject.lift)} share of likes).`);
      if (name?.trait) lines.push(`   Compared with other ${name.style} groups, they like ${name.trait} more.`);
      if (summary.favorites.length > 0) {
        lines.push("   Favorite memes:", ...summary.favorites.map(memeLine));
      }
      return [...lines, ""];
    });
    return [
      `Meme taste groups${studyId === null ? "" : ` from Humor Project study #${studyId}`} (for writing Columbia Sidechat memes)`,
      "",
      `Data: ${shownPeople} participants, grouped by which memes (image + caption) they liked in common.${
        groups.students.labeled > 0
          ? ` ${groups.students.undergrads} of the ${groups.students.labeled} who answered the demographic question are current Columbia undergrads (Sidechat's main audience).`
          : ""
      } Humor styles and image subjects are AI-assigned tags. "Share of likes" differences are percentage points versus everyone shown. Groups are listed best to write for first: big groups whose likes lean hardest toward one style or subject. Loose groups may be mostly chance.`,
      "",
      ...groupLines,
      "Task: Use these groups to write or improve meme captions for Columbia's Sidechat. Aim at the groups with the most current undergrads and the biggest payoff, borrow what their favorite memes do, and say which group each suggestion targets.",
    ].join("\n");
  };
  /** Group card: a region with a heading and a Highlight toggle (clicking the card is a mouse shortcut). */
  const renderGroupCard = (summary: GroupSummary, compact: boolean) => {
    const isSelected = selectedGroup === summary.group;
    const undergradShare =
      summary.students.labeled > 0
        ? `${summary.students.undergrads} of ${summary.students.labeled} who answered are current undergrads`
        : null;
    return (
      <article
        aria-labelledby={`group-card-${summary.group}`}
        onClick={() => toggleGroup(summary.group)}
        className={`app-card h-full cursor-pointer space-y-1 rounded-lg p-3 text-sm ${
          isSelected ? "outline outline-2 outline-[var(--foreground)]" : ""
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <h4 id={`group-card-${summary.group}`} className="flex flex-wrap items-center gap-2 font-semibold">
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-full"
              style={{ background: groupColor(summary.group) }}
            />
            {groupLabel(summary.group)}
          </h4>
          <button
            type="button"
            aria-pressed={isSelected}
            aria-label={`Highlight ${groupLabel(summary.group)}`}
            onClick={(event) => {
              event.stopPropagation();
              toggleGroup(summary.group);
            }}
            className="app-button shrink-0 rounded-md px-2 py-0.5 text-xs"
          >
            {isSelected ? "Highlighted" : "Highlight"}
          </button>
        </div>
        <span className="app-muted block text-xs">
          {summary.people.length} people · {summary.averageLikes.toFixed(1)} likes on average ·{" "}
          <span className={summary.strength.level === "loose" ? "text-amber-700 dark:text-amber-400" : undefined}>
            {STRENGTH_TEXT[summary.strength.level]}
          </span>
        </span>
        {undergradShare ? <span className="app-muted block text-xs">{undergradShare}</span> : null}
        {summary.payoff ? (
          <span className="block">
            Write <strong>{summary.payoff.name}</strong>: about {Math.round(summary.payoff.likes)} more of their likes
            went to it than if they liked it like everyone else
          </span>
        ) : (
          <span className="app-muted block">No humor style or image subject stands out for this group.</span>
        )}
        {!compact && summary.style && summary.subject && summary.payoff?.name === summary.style.name ? (
          <span className="block">
            Images: mostly <strong>{summary.subject.name}</strong>{" "}
            <span className="app-muted">({formatPoints(summary.subject.lift)} share of their likes)</span>
          </span>
        ) : null}
        {!compact && summary.favorites.length > 0 ? (
          <span className="grid grid-cols-2 items-start gap-2 pt-1 sm:grid-cols-3">
            {summary.favorites.map((favorite) => (
              <span key={favorite.caption.caption_id} className="block min-w-0">
                {favorite.caption.image_url ? (
                  <span className="flex h-28 items-center justify-center rounded-md bg-white/40 p-1 dark:bg-slate-950/20">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={favorite.caption.image_url}
                      alt={favorite.caption.image_description ?? favorite.caption.text}
                      loading="lazy"
                      decoding="async"
                      className="max-h-full max-w-full object-contain"
                    />
                  </span>
                ) : null}
                <span className="block text-xs leading-snug break-words">{favorite.caption.text}</span>
                <span className="app-muted mt-0.5 block text-xs tabular-nums">
                  {formatPercent(favorite.group)} of group vs {formatPercent(favorite.overall)} of everyone
                </span>
              </span>
            ))}
          </span>
        ) : null}
        {!compact ? (
          <details className="app-muted text-xs" onClick={(event) => event.stopPropagation()}>
            <summary className="cursor-pointer">More about this group</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {summary.style ? (
                <li>
                  Humor style: {summary.style.name} ({formatPoints(summary.style.lift)} share of their likes)
                </li>
              ) : null}
              {summary.subject ? (
                <li>
                  Image subject: {summary.subject.name} ({formatPoints(summary.subject.lift)} share of their likes)
                </li>
              ) : null}
              {groups.nameByGroup.get(summary.group)?.trait ? (
                <li>
                  Unlike{" "}
                  {groups.nameByGroup
                    .get(summary.group)
                    ?.peers.map((peer) => `Group ${peer + 1}`)
                    .join(" and ")}
                  : more {groups.nameByGroup.get(summary.group)?.trait} (
                  {formatPoints(groups.nameByGroup.get(summary.group)?.traitGap ?? 0)} share of their likes)
                </li>
              ) : null}
              <li>
                {summary.strength.ratio !== null
                  ? `Members are ${summary.strength.ratio.toFixed(1)}× as alike with each other as with everyone else (${formatPercent(summary.strength.within)} vs ${formatPercent(summary.strength.across)} average similarity)`
                  : "No overlap with anyone outside the group"}
              </li>
              {summary.favorites.length === 0 ? <li>No caption stands out for this group.</li> : null}
            </ul>
          </details>
        ) : null}
      </article>
    );
  };

  const isDimmed = (node: number) =>
    selectedGroup !== null ? graph.groupOf.get(node) !== selectedGroup : focus !== null && focus !== node;

  const topPairs = [...graph.edges].sort((x, y) => y.value - x.value || y.shared - x.shared).slice(0, TOP_PAIRS);
  const hoverNode = hovered === null ? null : data.nodes[hovered];
  const hoverPartners = hovered === null ? [] : (graph.partners.get(hovered) ?? []).slice(0, TOP_PARTNERS);
  const modeOption = MODE_OPTIONS.find((option) => option.value === mode);
  const hiddenForLikes = data.nodes.length - graph.eligibleCount;

  /** Search suggestions: "Name · Group 2 · Wordplay" → node index, for everyone shown in the graph. */
  const participantByOption = new Map<string, number>();
  for (const node of graph.nodeIndexes) {
    const option = `${data.nodes[node]?.label ?? "?"} · ${groupLabel(graph.groupOf.get(node))}`;
    if (!participantByOption.has(option)) participantByOption.set(option, node);
  }

  const pickParticipant = (text: string) => {
    const query = text.trim().toLowerCase();
    if (!query) return;
    const exact = participantByOption.get(text);
    const matches =
      exact !== undefined
        ? [exact]
        : graph.nodeIndexes.filter((node) => data.nodes[node]?.label.toLowerCase().includes(query));
    if (matches.length !== 1) {
      setSearchError(
        matches.length === 0
          ? "Nobody shown in the network matches. They may be hidden by the minimum likes."
          : `${matches.length} people match. Keep typing or pick one from the list.`,
      );
      return;
    }
    setSearchError(null);
    setSelectedGroup(null);
    focusPersonOnOpen.current = true;
    setPinned(matches[0] as number);
  };

  const toggleGroup = (group: number) => {
    setPinned(null);
    setSelectedGroup((current) => (current === group ? null : group));
  };

  const resetSelection = () => {
    setPinned(null);
    setSelectedGroup(null);
  };

  const minLikesControl = (
    <label className="app-muted space-y-1">
      <span className="block">Minimum likes per person: {minLikes}</span>
      <input
        type="range"
        min={1}
        max={maxLiked}
        value={minLikes}
        onChange={(event) => {
          setMinLikes(Number(event.target.value));
          resetSelection();
        }}
        className="w-44"
      />
    </label>
  );

  if (graph.nodeIndexes.length < 2) {
    return (
      <div className="space-y-2 text-sm">
        {minLikesControl}
        <p className="app-muted">Fewer than two people meet the minimum likes. Lower it to see the graph.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-4 text-sm">
        <fieldset className="space-y-1">
          <legend className="app-muted mb-1">Line strength</legend>
          <div className="flex gap-1" role="radiogroup">
            {MODE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={mode === option.value}
                onClick={() => {
                  setMode(option.value);
                  resetSelection();
                }}
                className={`app-button rounded-md px-3 py-1 text-sm ${mode === option.value ? "app-button-primary" : ""}`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="app-muted mb-1">Layout</legend>
          <div className="flex gap-1" role="radiogroup">
            {LAYOUT_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={layoutMode === option.value}
                onClick={() => setLayoutMode(option.value)}
                className={`app-button rounded-md px-3 py-1 text-sm ${layoutMode === option.value ? "app-button-primary" : ""}`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="app-muted space-y-1">
          <span className="block">Closest matches per person: {neighbors}</span>
          <input
            type="range"
            min={1}
            max={MAX_NEIGHBORS}
            value={neighbors}
            onChange={(event) => {
              setNeighbors(Number(event.target.value));
              resetSelection();
            }}
            className="w-44"
          />
        </label>
        {minLikesControl}
        <p className="app-muted text-xs">
          {graph.nodeIndexes.length.toLocaleString()} of {data.nodes.length.toLocaleString()} participants shown
          {hiddenForLikes > 0 ? ` (${hiddenForLikes} with fewer than ${minLikes} likes hidden)` : ""} ·{" "}
          {graph.edges.length.toLocaleString()} lines
        </p>
      </div>
      <p className="app-muted text-xs">
        {modeOption?.description}
        {layoutMode === "grouped"
          ? " By group: each group is pulled to its own spot, so lines between groups are long and faint."
          : " Free: positions come only from the lines, so groups can overlap."}
      </p>

      <div className="flex flex-wrap items-end gap-4 text-sm">
        <form
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            pickParticipant(searchText);
          }}
        >
          <label htmlFor="participant-search" className="app-muted block">
            Find a participant
          </label>
          <div className="flex gap-2">
            <input
              id="participant-search"
              list="participant-search-options"
              value={searchText}
              onChange={(event) => {
                setSearchText(event.target.value);
                setSearchError(null);
                // Picking from the suggestion list sets the full value; open that person right away.
                if (participantByOption.has(event.target.value)) pickParticipant(event.target.value);
              }}
              placeholder="Name or email"
              aria-describedby={searchError ? "participant-search-error" : undefined}
              className="app-input h-9 w-64 rounded-md px-2 text-sm outline-none"
            />
            <button type="submit" className="app-button rounded-md px-3 py-1 text-sm">
              Show
            </button>
          </div>
          <datalist id="participant-search-options">
            {[...participantByOption.keys()].map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
          {searchError ? (
            <p id="participant-search-error" role="alert" className="text-xs text-red-600 dark:text-red-400">
              {searchError}
            </p>
          ) : null}
        </form>
      </div>

      {groups.summaries.length > 0 ? (
        <div className="space-y-1 text-sm">
          <p className="app-muted text-xs" id="graph-legend-label">
            Groups (click to highlight):
          </p>
          <ul className="flex flex-wrap gap-2" aria-labelledby="graph-legend-label">
            {groups.summaries.map((summary) => (
              <li key={summary.group}>
                <button
                  type="button"
                  aria-pressed={selectedGroup === summary.group}
                  onClick={() => toggleGroup(summary.group)}
                  className={`app-button flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs ${
                    selectedGroup === summary.group ? "outline outline-2 outline-[var(--foreground)]" : ""
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ background: groupColor(summary.group) }}
                  />
                  {groupLabel(summary.group)}
                </button>
              </li>
            ))}
            {groups.inSmallGroups > 0 || groups.summaries.some((summary) => summary.group >= GROUP_COLOR_COUNT) ? (
              <li className="app-muted flex items-center gap-1.5 px-2 py-0.5 text-xs">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: groupColor(undefined) }}
                />
                Gray: smaller groups
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}

      {/* Below 40rem the drawing keeps a minimum width and scrolls sideways inside its panel instead of shrinking. */}
      <p className="app-muted text-xs sm:hidden">Swipe sideways inside the panel to see the whole network.</p>
      <div className="app-table-shell h-[32rem] overflow-x-auto overflow-y-hidden rounded-xl sm:h-[36rem]">
        <svg
          ref={containerRef}
          viewBox={layout.viewBox}
          className="block h-full w-full min-w-[40rem]"
          role="img"
          aria-label="Network of participants linked to their closest matches by shared likes, colored by group. Use Find a participant above to open anyone's details; the group summaries and top pairs table below list the same data."
          onClick={resetSelection}
        >
          <g>
            {layout.links.map((link) => {
              const source = link.source as LayoutNode;
              const target = link.target as LayoutNode;
              const incident = focus !== null && (source.index === focus || target.index === focus);
              const inSelectedGroup =
                selectedGroup !== null &&
                graph.groupOf.get(source.index) === selectedGroup &&
                graph.groupOf.get(target.index) === selectedGroup;
              const emphasized = selectedGroup !== null ? inSelectedGroup : incident;
              const anySelection = focus !== null || selectedGroup !== null;
              return (
                <line
                  key={`${source.index}-${target.index}`}
                  x1={source.x}
                  y1={source.y}
                  x2={target.x}
                  y2={target.y}
                  style={{ stroke: emphasized ? "var(--foreground)" : "var(--muted)" }}
                  strokeOpacity={
                    anySelection
                      ? emphasized
                        ? 0.75
                        : 0.05
                      : layoutMode === "grouped" &&
                          graph.groupOf.get(source.index) !== graph.groupOf.get(target.index)
                        ? 0.08
                        : 0.28
                  }
                  strokeWidth={edgeWidth(link.value)}
                  strokeLinecap="round"
                />
              );
            })}
          </g>
          <g>
            {layout.nodes.map((node) => {
              const info = data.nodes[node.index];
              if (!info) return null;
              const group = graph.groupOf.get(node.index);
              const r = radiusOf(node.index);
              const isFocus = focus === node.index;
              return (
                <g
                  key={node.index}
                  transform={`translate(${node.x ?? 0} ${node.y ?? 0})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHovered(node.index)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedGroup(null);
                    setPinned((current) => (current === node.index ? null : node.index));
                  }}
                >
                  {/* Larger invisible hit target than the dot itself. */}
                  <circle r={r + 6} fill="transparent" />
                  <circle
                    r={r}
                    style={{
                      fill: groupColor(group),
                      stroke: isFocus ? "var(--foreground)" : "var(--background)",
                    }}
                    fillOpacity={isDimmed(node.index) ? 0.25 : 1}
                    strokeWidth={isFocus ? 2.5 : 1.5}
                  />
                  <title>{`${info.label} (${groupLabel(group)}): liked ${info.liked} of ${info.seen} seen`}</title>
                </g>
              );
            })}
          </g>
          <g aria-hidden="true">
            {layout.labels.map((label) => (
              <text
                key={label.group}
                x={label.x}
                y={label.y}
                textAnchor="middle"
                fontSize={12}
                fontWeight={600}
                style={{
                  fill: "var(--foreground)",
                  opacity: selectedGroup === null || selectedGroup === label.group ? 1 : 0.3,
                  paintOrder: "stroke",
                  stroke: "var(--background)",
                  strokeWidth: 3,
                }}
                className="pointer-events-none select-none"
              >
                {(labelLines.get(label.group) ?? [`Group ${label.group + 1}`]).map((line, index) =>
                  index === 0 ? (
                    <tspan key={index} x={label.x}>
                      {line}
                    </tspan>
                  ) : (
                    <tspan key={index} x={label.x} dy={13} fontSize={10} fontWeight={500}>
                      {line}
                    </tspan>
                  ),
                )}
              </text>
            ))}
          </g>
        </svg>
      </div>

      {/* Announces only deliberate picks (click, search, match buttons), not mouse hovering. */}
      <p className="sr-only" aria-live="polite">
        {person ? `Showing details for ${data.nodes[person.index]?.label}, ${groupLabel(person.own)}.` : ""}
      </p>
      <p className="min-h-5 text-sm">
        {hoverNode && hovered !== null ? (
          <>
            <strong>{hoverNode.label}</strong> ({groupLabel(graph.groupOf.get(hovered))}): liked {hoverNode.liked} of{" "}
            {hoverNode.seen} captions seen.
            {hoverPartners.length > 0 ? (
              <>
                {" "}
                Closest matches:{" "}
                {hoverPartners
                  .map((pair) => `${data.nodes[pair.a === hovered ? pair.b : pair.a]?.label ?? "?"} (${describePair(pair)})`)
                  .join(", ")}
                .
              </>
            ) : null}
          </>
        ) : (
          <span className="app-muted">
            Hover over a participant for a quick look; click a dot or use Find a participant for details. Click a group
            to highlight it and see its heatmap.
          </span>
        )}
      </p>

      {person ? (
        <section className="app-card space-y-2 rounded-xl p-4 text-sm" aria-label={`Details for ${data.nodes[person.index]?.label}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 ref={personHeadingRef} tabIndex={-1} className="text-base font-semibold outline-none">
                {data.nodes[person.index]?.label}
              </h3>
              <p className="flex flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-3 rounded-full"
                  style={{ background: groupColor(person.own) }}
                />
                {groupLabel(person.own)}
                <span className="app-muted">
                  · liked {data.nodes[person.index]?.liked} of {data.nodes[person.index]?.seen} captions seen
                </span>
              </p>
            </div>
            <button type="button" onClick={() => setPinned(null)} className="app-button rounded-md px-3 py-1 text-sm">
              Close
            </button>
          </div>
          <p>
            {person.nextClosest === null ? (
              <>Average similarity to the rest of the group: {formatPercent(person.ownAverage)}.</>
            ) : person.fit === "fits" ? (
              <>
                <strong>Fits the group:</strong> {formatPercent(person.ownAverage)} average similarity to the rest of{" "}
                {groupLabel(person.own)}, vs {formatPercent(person.nextClosest.average)} to the next closest,{" "}
                {groupLabel(person.nextClosest.group)}.
              </>
            ) : person.fit === "between" ? (
              <>
                <strong>Between groups:</strong> about as close to {groupLabel(person.nextClosest.group)} (
                {formatPercent(person.nextClosest.average)} average similarity) as to the rest of their own group (
                {formatPercent(person.ownAverage)}).
              </>
            ) : (
              <>
                <strong>Closer on average to {groupLabel(person.nextClosest.group)}</strong> (
                {formatPercent(person.nextClosest.average)} vs {formatPercent(person.ownAverage)} with their own group).
                They were placed by their few closest matches, which sit in {groupLabel(person.own)}.
              </>
            )}
            {person.topStyle ? (
              <>
                {" "}
                Most of their likes are <strong>{person.topStyle.name}</strong> ({formatPercent(person.topStyle.share)}
                ).
              </>
            ) : null}
          </p>
          {person.matches.length > 0 ? (
            <div className="space-y-1">
              <p className="app-muted text-xs">Closest matches (click to switch):</p>
              <ul className="flex flex-wrap gap-2">
                {person.matches.map(({ other, pair }) => (
                  <li key={other}>
                    <button
                      type="button"
                      onClick={() => {
                        focusPersonOnOpen.current = true;
                        setPinned(other);
                      }}
                      className="app-button flex items-center gap-2 rounded-md px-3 py-1 text-left text-xs"
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ background: groupColor(graph.groupOf.get(other)) }}
                      />
                      <span>
                        <span className="font-medium">{data.nodes[other]?.label}</span>{" "}
                        <span className="app-muted">
                          {groupLabel(graph.groupOf.get(other))} · {describePair(pair)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <section id="participant-groups" className="scroll-mt-6 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Groups</h3>
          {groups.ranked.length > 0 ? (
            <CopyToClipboardButton
              text={buildGroupsBrief()}
              label="Copy groups for a chatbot"
              className="app-button app-button-primary rounded-md px-3 py-1.5 text-xs font-medium transition"
            />
          ) : null}
        </div>
        <p className="app-muted text-xs">
          People with similar likes, found automatically. The best groups to write for come first: those whose likes
          lean hardest toward one humor style or subject, weighted by how many likes they give. Click a group to
          highlight it and see its own heatmap.
          {groups.students.labeled > 0
            ? ` ${groups.students.undergrads} of the ${groups.students.labeled} people shown who answered the demographic question are current undergrads (Sidechat's main audience).`
            : ""}
        </p>
        <details className="app-muted text-xs">
          <summary className="cursor-pointer font-medium text-foreground">How are groups calculated?</summary>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              Groups are found from the lines in the network (Louvain clustering): people with many strong lines among
              themselves end up together. The eight largest get their own color; any beyond that are gray.
            </li>
            <li>
              <strong>Name:</strong> the humor style the group over-likes most, compared with everyone shown, if one
              stands out by at least {Math.round(MIN_STYLE_LIFT_FOR_NAME * 100)} pts, otherwise the image subject it
              over-likes most. When groups get the same name, each adds the humor style or subject it likes most
              compared with the others of that name, to show what separates them.
            </li>
            <li>
              <strong>Favorites:</strong> captions liked by at least {formatPercent(MIN_GROUP_LIKE_SHARE)} of the group,
              ranked by how much more the group liked them than everyone shown (group % vs everyone %).
            </li>
            <li>
              <strong>Order (payoff):</strong> each group&apos;s total likes × how much bigger its leaning style (or
              subject) is as a share of its likes than as a share of everyone&apos;s, i.e. roughly how many extra likes
              that style earned from the group. Loose groups are listed last.
            </li>
            <li>
              <strong>Undergrads:</strong> members who answered &ldquo;current undergraduate&rdquo; to the demographic
              question, out of members who answered current or never undergraduate.
            </li>
            <li>
              <strong>Strength:</strong> average similarity inside the group ÷ average similarity to everyone else (a
              random set of people scores about 1×). Tight is {TIGHT_RATIO}× or more; loose is under {LOOSE_RATIO}×,
              where the grouping may be mostly chance.
            </li>
          </ul>
        </details>
        <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {groups.ranked.slice(0, FEATURED_GROUPS).map((summary) => (
            <li key={summary.group}>{renderGroupCard(summary, false)}</li>
          ))}
        </ul>
        {groups.ranked.length > FEATURED_GROUPS ? (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">
              {groups.ranked.length - FEATURED_GROUPS} more groups
            </summary>
            <ul className="mt-2 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {groups.ranked.slice(FEATURED_GROUPS).map((summary) => (
                <li key={summary.group}>{renderGroupCard(summary, true)}</li>
              ))}
            </ul>
          </details>
        ) : null}
        {groups.inSmallGroups > 0 ? (
          <p className="app-muted text-xs">
            {groups.inSmallGroups} people are in groups smaller than {MIN_GROUP_SIZE} and aren&apos;t summarized.
          </p>
        ) : null}
      </section>

      {groupHeatmap && selectedGroup !== null ? (
        <section className="space-y-2" aria-label={`Heatmap for ${groupLabel(selectedGroup)}`}>
          <h3 className="text-base font-semibold">What {groupLabel(selectedGroup)} likes, by humor style × subject</h3>
          <p className="app-muted text-xs">
            The study heatmap above, using only this group&apos;s {groups.members.get(selectedGroup)?.length ?? 0}{" "}
            members: rate = members who liked ÷ members who saw. Compared with the group&apos;s own average; cells seen
            by fewer than {GROUP_HEATMAP_MIN_VIEWERS} members are dashed.
          </p>
          <HumorTagHeatmap
            key={selectedGroup}
            humorStyles={groupHeatmap.humorStyles}
            subjects={groupHeatmap.subjects}
            cells={groupHeatmap.cells}
            metricLabel="Like rate"
            sampleLabel="members who saw"
            hitLabel="liked"
            studyRate={groupHeatmap.rate}
            baselineLabel="group"
            minSample={GROUP_HEATMAP_MIN_VIEWERS}
            memesByCell={groupHeatmap.memesByCell}
          />
        </section>
      ) : null}

      {groups.summaries.length > 1 ? (
        <details id="group-disagreements" className="scroll-mt-6 space-y-2">
          <summary className="cursor-pointer text-base font-semibold">
            Where groups disagree ({disagreements.length})
          </summary>
          <p className="app-muted text-xs">
            Captions with the biggest gap between the group that liked them most and the group that liked them least,
            among members who saw them (at least {MIN_VIEWERS_TO_COMPARE} per group). Some gap is expected, since groups
            are formed from likes.
          </p>
          {disagreements.length === 0 ? (
            <p className="app-muted text-sm">
              No caption was seen by enough members of two groups with a gap of at least{" "}
              {Math.round(MIN_DISAGREEMENT_GAP * 100)} pts.
            </p>
          ) : null}
          <ul className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {disagreements.map(({ caption, high, low, overall }) => (
              <li key={caption.caption_id} className="app-card overflow-hidden rounded-xl">
                {caption.image_url ? (
                  <div className="flex h-44 items-center justify-center bg-white/40 p-2 dark:bg-slate-950/20">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={caption.image_url}
                      alt={caption.image_description ?? caption.text}
                      loading="lazy"
                      decoding="async"
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                ) : null}
                <div className="space-y-1 p-3 text-sm">
                  <p className="font-medium leading-snug break-words">{caption.text}</p>
                  {[high, low].map((row) => (
                    <p key={row.group} className="flex items-center gap-2 text-xs tabular-nums">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: groupColor(row.group) }}
                      />
                      <span>
                        <strong>{formatPercent(row.rate)}</strong> of {groupLabel(row.group)}{" "}
                        <span className="app-muted">
                          ({row.likers} of {row.viewers})
                        </span>
                      </span>
                    </p>
                  ))}
                  <p className="app-muted text-xs tabular-nums">
                    Everyone shown: {formatPercent(overall.viewers > 0 ? overall.likers / overall.viewers : 0)} (
                    {overall.likers} of {overall.viewers})
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">
          Top {TOP_PAIRS} pairs by {mode === "shared" ? "shared likes" : "similarity"}
        </summary>
        <div className="app-table-shell mt-2 overflow-x-auto rounded-xl">
          <table className="app-table w-full min-w-[44rem] text-sm">
            <thead>
              <tr className="text-left">
                <th className="px-3 py-2 font-semibold">Participant</th>
                <th className="px-3 py-2 font-semibold">Participant</th>
                <th className="px-3 py-2 font-semibold">Groups</th>
                <th className="px-3 py-2 text-right font-semibold">Shared likes</th>
                <th className="px-3 py-2 text-right font-semibold">Similarity</th>
                <th className="px-3 py-2 text-right font-semibold">Each one&apos;s likes</th>
              </tr>
            </thead>
            <tbody>
              {topPairs.map((pair) => (
                <tr key={`${pair.a}-${pair.b}`}>
                  <td className="px-3 py-2">{data.nodes[pair.a]?.label}</td>
                  <td className="px-3 py-2">{data.nodes[pair.b]?.label}</td>
                  <td className="app-muted px-3 py-2 text-xs">
                    {groupLabel(graph.groupOf.get(pair.a))} / {groupLabel(graph.groupOf.get(pair.b))}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{pair.shared}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatPercent(pair.similarity)}</td>
                  <td className="app-muted px-3 py-2 text-right tabular-nums">
                    {data.nodes[pair.a]?.liked} / {data.nodes[pair.b]?.liked}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
