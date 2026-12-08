import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/src/types/supabase";
import {
  chunk,
  fetchStudentGroups,
  fetchStudentVotes,
  type StudentGroup,
  type StudentVote,
} from "@/utils/student-audience/labels";

type Client = SupabaseClient<Database>;

const PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 100;

/** A tag needs this many undergrad votes before it is ranked. */
export const MIN_TAG_VOTES = 30;
/** A style × subject pair needs this many undergrad votes before it is ranked. */
export const MIN_PAIR_VOTES = 40;
/** A meme needs this many undergrad votes before it is ranked. */
export const MIN_MEME_VOTES = 5;
/** Votes from each group before a meme's two groups are compared. */
export const MIN_SPLIT_VOTES = 4;
/** Ranked memes are pulled toward the group average as if they had this many extra average votes. */
const SHRINK_VOTES = 10;
const EXAMPLE_COUNT = 6;
const PAIR_COUNT = 5;
const SPLIT_MIN_GAP = 0.25;

export const STUDENT_GROUPS: StudentGroup[] = ["undergrad", "grad"];

export type GroupStats = { voters: number; votes: number; upvotes: number; rate: number };

export type GroupTagStats = {
  votes: number;
  voters: number;
  rate: number;
  /** Upvote rate minus this group's overall upvote rate. */
  lift: number;
  /** The lift is at least two standard errors from zero. */
  clear: boolean;
};

export type AudienceTagRow = {
  tag_id: number;
  name: string;
  description: string | null;
  captions: number;
  undergrad: GroupTagStats;
  grad: GroupTagStats | null;
};

export type AudiencePairRow = { style: string; subject: string; undergrad: GroupTagStats };

export type AudienceMeme = {
  caption_id: string;
  text: string;
  image_url: string | null;
  image_description: string | null;
  style: string | null;
  subject: string | null;
  undergrad: { votes: number; rate: number };
  grad: { votes: number; rate: number } | null;
};

export type SidechatAudienceReport = {
  groups: Record<StudentGroup, GroupStats>;
  captions_voted: number;
  /** Share of undergrad votes on captions that have a humor-style tag. */
  tagged_vote_share: number;
  styles: AudienceTagRow[];
  subjects: AudienceTagRow[];
  pairs: AudiencePairRow[];
  top_memes: AudienceMeme[];
  flops: AudienceMeme[];
  /** Memes undergrads liked much more than never undergrads (relative to each group's average). */
  undergrad_more: AudienceMeme[];
};

/**
 * `expected` sums each vote's chance of being an upvote given its group and where it was cast (study votes
 * run far more positive than app votes), so lift = (upvotes − expected) ÷ votes isn't skewed by which memes
 * were in studies. `variance` sums p(1 − p) for the standard error.
 */
type Tally = { votes: number; upvotes: number; expected: number; variance: number; voters: Set<string> };
const newTally = (): Tally => ({ votes: 0, upvotes: 0, expected: 0, variance: 0, voters: new Set() });

const tagStats = (tally: Tally | undefined): GroupTagStats | null => {
  if (!tally || tally.votes === 0) return null;
  const rate = tally.upvotes / tally.votes;
  const lift = (tally.upvotes - tally.expected) / tally.votes;
  const standardError = Math.sqrt(tally.variance) / tally.votes;
  return { votes: tally.votes, voters: tally.voters.size, rate, lift, clear: Math.abs(lift) >= 2 * standardError };
};

const liftOf = (tally: Tally) => (tally.votes > 0 ? (tally.upvotes - tally.expected) / tally.votes : 0);

type TagRef = { id: number; name: string; description: string | null };

/**
 * Primary tag per item, among the currently active tags, from the newest run that tagged it (any scope).
 * Retired taxonomies are ignored so one report never mixes two sets of tags.
 */
const fetchLatestPrimaryTags = async (
  supabase: Client,
  table: "caption_meme_tags" | "image_meme_tags",
  ids: string[],
  activeTagIds: number[],
): Promise<Map<string, number>> => {
  if (activeTagIds.length === 0) return new Map();
  const column = table === "caption_meme_tags" ? "caption_id" : "image_id";
  const best = new Map<string, { run: number; tag: number }>();
  await Promise.all(
    chunk(ids, IN_CHUNK_SIZE).map(async (idChunk) => {
      for (let from = 0; ; from += PAGE_SIZE) {
        const query =
          table === "caption_meme_tags"
            ? supabase.from("caption_meme_tags").select("caption_id, meme_tag_id, run_id").in("caption_id", idChunk)
            : supabase.from("image_meme_tags").select("image_id, meme_tag_id, run_id").in("image_id", idChunk);
        const { data, error } = await query
          .eq("is_primary", true)
          .in("meme_tag_id", activeTagIds)
          .order(column)
          .order("run_id")
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw new Error(`Unable to load ${table}: ${error.message}`);
        for (const row of (data ?? []) as Record<string, string | number>[]) {
          const id = row[column] as string;
          const run = row.run_id as number;
          const current = best.get(id);
          if (!current || run > current.run) best.set(id, { run, tag: row.meme_tag_id as number });
        }
        if ((data?.length ?? 0) < PAGE_SIZE) break;
      }
    }),
  );
  return new Map([...best].map(([id, value]) => [id, value.tag]));
};

const fetchCaptions = async (supabase: Client, captionIds: string[]) => {
  const rows: { id: string; content: string | null; image_id: string | null }[] = [];
  await Promise.all(
    chunk(captionIds, IN_CHUNK_SIZE).map(async (ids) => {
      const { data, error } = await supabase.from("captions").select("id, content, image_id").in("id", ids);
      if (error) throw new Error(`Unable to load captions: ${error.message}`);
      rows.push(...(data ?? []));
    }),
  );
  return new Map(rows.map((row) => [row.id, row]));
};

const fetchImages = async (supabase: Client, imageIds: string[]) => {
  const rows: { id: string; url: string | null; image_description: string | null }[] = [];
  for (const ids of chunk(imageIds, IN_CHUNK_SIZE)) {
    const { data, error } = await supabase.from("images").select("id, url, image_description").in("id", ids);
    if (error) throw new Error(`Unable to load images: ${error.message}`);
    rows.push(...(data ?? []));
  }
  return new Map(rows.map((row) => [row.id, row]));
};

export const buildSidechatAudienceReport = async (supabase: Client): Promise<SidechatAudienceReport> => {
  const studentGroups = await fetchStudentGroups(supabase);
  const votes = await fetchStudentVotes(supabase, studentGroups);
  const captionIds = [...new Set(votes.map((vote) => vote.caption_id))];

  const { data: activeTags, error: tagError } = await supabase
    .from("meme_tags")
    .select("id, name, description, dimension")
    .eq("status", "active");
  if (tagError) throw new Error(`Unable to load meme tags: ${tagError.message}`);
  const tags = new Map<number, TagRef>((activeTags ?? []).map((tag) => [tag.id, tag]));
  const tagIdsOf = (dimension: string) =>
    (activeTags ?? []).filter((tag) => tag.dimension === dimension).map((tag) => tag.id);

  const captions = await fetchCaptions(supabase, captionIds);
  const imageIds = [...new Set([...captions.values()].flatMap((caption) => (caption.image_id ? [caption.image_id] : [])))];
  const [styleByCaption, subjectByImage] = await Promise.all([
    fetchLatestPrimaryTags(supabase, "caption_meme_tags", captionIds, tagIdsOf("humor_style")),
    fetchLatestPrimaryTags(supabase, "image_meme_tags", imageIds, tagIdsOf("subject")),
  ]);

  // Upvote rate per group and per group × where the vote was cast.
  const sourceKey = (vote: StudentVote) => `${vote.group}:${vote.from_study ? "study" : "app"}`;
  const sourceCounts = new Map<string, { votes: number; upvotes: number }>();
  for (const vote of votes) {
    const counts = sourceCounts.get(sourceKey(vote)) ?? { votes: 0, upvotes: 0 };
    counts.votes += 1;
    if (vote.up) counts.upvotes += 1;
    sourceCounts.set(sourceKey(vote), counts);
  }
  const expectedRate = (vote: StudentVote) => {
    const counts = sourceCounts.get(sourceKey(vote));
    return counts && counts.votes > 0 ? counts.upvotes / counts.votes : 0;
  };
  const addVote = (tally: Tally, vote: StudentVote) => {
    const p = expectedRate(vote);
    tally.votes += 1;
    if (vote.up) tally.upvotes += 1;
    tally.expected += p;
    tally.variance += p * (1 - p);
    tally.voters.add(vote.profile_id);
  };

  const overall: Record<StudentGroup, Tally> = { undergrad: newTally(), grad: newTally() };
  for (const vote of votes) addVote(overall[vote.group], vote);
  const groups = Object.fromEntries(
    STUDENT_GROUPS.map((group) => {
      const tally = overall[group];
      return [
        group,
        {
          voters: tally.voters.size,
          votes: tally.votes,
          upvotes: tally.upvotes,
          rate: tally.votes > 0 ? tally.upvotes / tally.votes : 0,
        },
      ];
    }),
  ) as Record<StudentGroup, GroupStats>;

  const styleOf = (captionId: string) => styleByCaption.get(captionId);
  const subjectOf = (captionId: string) => {
    const imageId = captions.get(captionId)?.image_id;
    return imageId ? subjectByImage.get(imageId) : undefined;
  };

  // Per tag, per pair, and per caption tallies.
  const byTag = { style: new Map<number, Record<StudentGroup, Tally>>(), subject: new Map<number, Record<StudentGroup, Tally>>() };
  const captionsPerTag = { style: new Map<number, Set<string>>(), subject: new Map<number, Set<string>>() };
  const byPair = new Map<string, Tally>();
  const byCaption = new Map<string, Record<StudentGroup, Tally>>();
  let taggedUndergradVotes = 0;

  for (const vote of votes) {
    const perCaption = byCaption.get(vote.caption_id) ?? { undergrad: newTally(), grad: newTally() };
    byCaption.set(vote.caption_id, perCaption);
    addVote(perCaption[vote.group], vote);

    const style = styleOf(vote.caption_id);
    const subject = subjectOf(vote.caption_id);
    for (const [kind, tagId] of [
      ["style", style],
      ["subject", subject],
    ] as const) {
      if (tagId === undefined) continue;
      const perTag = byTag[kind].get(tagId) ?? { undergrad: newTally(), grad: newTally() };
      byTag[kind].set(tagId, perTag);
      addVote(perTag[vote.group], vote);
      const captionSet = captionsPerTag[kind].get(tagId) ?? new Set();
      captionSet.add(vote.caption_id);
      captionsPerTag[kind].set(tagId, captionSet);
    }
    if (vote.group === "undergrad") {
      if (style !== undefined) taggedUndergradVotes += 1;
      if (style !== undefined && subject !== undefined) {
        const key = `${style}:${subject}`;
        const tally = byPair.get(key) ?? newTally();
        byPair.set(key, tally);
        addVote(tally, vote);
      }
    }
  }

  const tagRows = (kind: "style" | "subject"): AudienceTagRow[] =>
    [...byTag[kind]]
      .flatMap(([tagId, tallies]) => {
        const tag = tags.get(tagId);
        const undergrad = tagStats(tallies.undergrad);
        if (!tag || !undergrad || undergrad.votes < MIN_TAG_VOTES) return [];
        const grad = tallies.grad.votes >= MIN_TAG_VOTES ? tagStats(tallies.grad) : null;
        return [
          {
            tag_id: tagId,
            name: tag.name,
            description: tag.description,
            captions: captionsPerTag[kind].get(tagId)?.size ?? 0,
            undergrad,
            grad,
          },
        ];
      })
      .sort((a, b) => b.undergrad.lift - a.undergrad.lift);

  const pairs: AudiencePairRow[] = [...byPair]
    .flatMap(([key, tally]) => {
      const [styleId, subjectId] = key.split(":").map(Number);
      const stats = tagStats(tally);
      const style = tags.get(styleId);
      const subject = tags.get(subjectId);
      if (!stats || !style || !subject || stats.votes < MIN_PAIR_VOTES || stats.lift <= 0 || !stats.clear) return [];
      return [{ style: style.name, subject: subject.name, undergrad: stats }];
    })
    .sort((a, b) => b.undergrad.lift - a.undergrad.lift)
    .slice(0, PAIR_COUNT);

  // Memes, ranked by undergrad lift pulled toward zero for small samples.
  const shrunk = (tally: Tally) => (tally.upvotes - tally.expected) / (tally.votes + SHRINK_VOTES);
  const memeCandidates = [...byCaption].filter(([, tallies]) => tallies.undergrad.votes >= MIN_MEME_VOTES);
  const ranked = [...memeCandidates].sort(([, a], [, b]) => shrunk(b.undergrad) - shrunk(a.undergrad));
  const topIds = ranked.slice(0, EXAMPLE_COUNT).map(([id]) => id);
  const flopIds = ranked
    .slice(-EXAMPLE_COUNT)
    .reverse()
    .map(([id]) => id)
    .filter((id) => !topIds.includes(id));

  const liftGap = (tallies: Record<StudentGroup, Tally>) => liftOf(tallies.undergrad) - liftOf(tallies.grad);
  const splitIds = [...byCaption]
    .filter(([, tallies]) => tallies.undergrad.votes >= MIN_SPLIT_VOTES && tallies.grad.votes >= MIN_SPLIT_VOTES)
    .filter(([, tallies]) => liftGap(tallies) >= SPLIT_MIN_GAP)
    .sort(([, a], [, b]) => liftGap(b) - liftGap(a))
    .slice(0, EXAMPLE_COUNT)
    .map(([id]) => id);

  const exampleImageIds = [...new Set([...topIds, ...flopIds, ...splitIds].flatMap((id) => captions.get(id)?.image_id ?? []))];
  const images = await fetchImages(supabase, exampleImageIds);

  const toMeme = (captionId: string): AudienceMeme => {
    const caption = captions.get(captionId);
    const image = caption?.image_id ? images.get(caption.image_id) : undefined;
    const tallies = byCaption.get(captionId) ?? { undergrad: newTally(), grad: newTally() };
    const style = styleOf(captionId);
    const subject = subjectOf(captionId);
    return {
      caption_id: captionId,
      text: caption?.content?.trim() ?? "",
      image_url: image?.url ?? null,
      image_description: image?.image_description ?? null,
      style: style !== undefined ? (tags.get(style)?.name ?? null) : null,
      subject: subject !== undefined ? (tags.get(subject)?.name ?? null) : null,
      undergrad: { votes: tallies.undergrad.votes, rate: tallies.undergrad.upvotes / Math.max(1, tallies.undergrad.votes) },
      grad:
        tallies.grad.votes >= MIN_SPLIT_VOTES
          ? { votes: tallies.grad.votes, rate: tallies.grad.upvotes / tallies.grad.votes }
          : null,
    };
  };

  return {
    groups,
    captions_voted: captionIds.length,
    tagged_vote_share: groups.undergrad.votes > 0 ? taggedUndergradVotes / groups.undergrad.votes : 0,
    styles: tagRows("style"),
    subjects: tagRows("subject"),
    pairs,
    top_memes: topIds.map(toMeme),
    flops: flopIds.map(toMeme),
    undergrad_more: splitIds.map(toMeme),
  };
};
