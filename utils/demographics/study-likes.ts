import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/src/types/supabase";
import type { JokeAudience, PersonTotals } from "@/utils/demographics/joke-analysis";
import { chunk } from "@/utils/demographics/stats";

type Client = SupabaseClient<Database>;

const PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 100;

/** Every page of a query, `PAGE_SIZE` rows at a time. */
const fetchAll = async <T,>(
  label: string,
  run: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) => {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await run(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Unable to load ${label}: ${error.message}`);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE_SIZE) return rows;
  }
};

/** The same query over chunks of ids, run in parallel. */
const fetchByChunks = async <T,>(
  label: string,
  ids: (string | number)[],
  run: (ids: (string | number)[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) => (await Promise.all(chunk(ids, IN_CHUNK_SIZE).map((ids) => fetchAll(label, (from, to) => run(ids, from, to))))).flat();

/**
 * Jokes shown in the given studies (newer interface) and who saw and liked each, using the study report's rule:
 * a view counts as liked when the same person liked that caption in the same session. A joke shown in several
 * studies is one joke; a person counts once per joke.
 */
export const fetchStudyJokeAudiences = async (
  supabase: Client,
  studyIds: number[],
): Promise<{ audiences: JokeAudience[]; people: PersonTotals[]; participantIds: string[] }> => {
  if (studyIds.length === 0) return { audiences: [], people: [], participantIds: [] };
  const mappings = await fetchAll<{ id: number; study_id: number; caption_id: string }>("study captions", (from, to) =>
    supabase
      .from("study_caption_mappings")
      .select("id, study_id, caption_id")
      .in("study_id", studyIds)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const mappingIds = mappings.map((mapping) => mapping.id);
  const [views, likes] = await Promise.all([
    fetchByChunks<{ id: number; profile_id: string; study_caption_mapping_id: number | null; session_id: string | null }>(
      "caption views",
      mappingIds,
      (ids, from, to) =>
        supabase
          .from("study_caption_navigation_events")
          .select("id, profile_id, study_caption_mapping_id, session_id")
          .in("study_caption_mapping_id", ids as number[])
          .order("id", { ascending: true })
          .range(from, to),
    ),
    fetchByChunks<{ id: number; profile_id: string; study_caption_mapping_id: number | null; session_id: string | null }>(
      "caption likes",
      mappingIds,
      (ids, from, to) =>
        supabase
          .from("study_caption_vote_events")
          .select("id, profile_id, study_caption_mapping_id, session_id")
          .in("study_caption_mapping_id", ids as number[])
          .order("id", { ascending: true })
          .range(from, to),
    ),
  ]);

  const matchKey = (row: { profile_id: string; study_caption_mapping_id: number | null; session_id: string | null }) =>
    `${row.profile_id}|${row.study_caption_mapping_id}|${row.session_id ?? "no-session"}`;
  const likedKeys = new Set(likes.filter((row) => row.study_caption_mapping_id !== null).map(matchKey));
  const captionByMapping = new Map(mappings.map((mapping) => [mapping.id, mapping.caption_id]));
  // Newest study first, then the order captions were added to it.
  const studyRank = new Map([...studyIds].sort((a, b) => b - a).map((id, index) => [id, index]));
  const captionOrder = [
    ...new Set(
      [...mappings]
        .sort((a, b) => (studyRank.get(a.study_id) ?? 0) - (studyRank.get(b.study_id) ?? 0) || a.id - b.id)
        .map((mapping) => mapping.caption_id),
    ),
  ];

  const viewers = new Map<string, Set<string>>();
  const likers = new Map<string, Set<string>>();
  for (const view of views) {
    if (view.study_caption_mapping_id === null) continue;
    const captionId = captionByMapping.get(view.study_caption_mapping_id);
    if (!captionId) continue;
    (viewers.get(captionId) ?? viewers.set(captionId, new Set()).get(captionId))?.add(view.profile_id);
    if (likedKeys.has(matchKey(view))) {
      (likers.get(captionId) ?? likers.set(captionId, new Set()).get(captionId))?.add(view.profile_id);
    }
  }

  const shownCaptionIds = captionOrder.filter((captionId) => (viewers.get(captionId)?.size ?? 0) > 0);
  const captions = await fetchByChunks<{ id: string; content: string | null; image_id: string }>(
    "captions",
    shownCaptionIds,
    (ids, from, to) =>
      supabase
        .from("captions")
        .select("id, content, image_id")
        .in("id", ids as string[])
        .order("id", { ascending: true })
        .range(from, to),
  );
  const captionById = new Map(captions.map((caption) => [caption.id, caption]));
  const images = await fetchByChunks<{ id: string; url: string | null; image_description: string | null }>(
    "images",
    [...new Set(captions.map((caption) => caption.image_id))],
    (ids, from, to) =>
      supabase
        .from("images")
        .select("id, url, image_description")
        .in("id", ids as string[])
        .order("id", { ascending: true })
        .range(from, to),
  );
  const imageById = new Map(images.map((image) => [image.id, image]));

  const audiences: JokeAudience[] = shownCaptionIds.map((captionId) => {
    const caption = captionById.get(captionId);
    const image = caption ? imageById.get(caption.image_id) : undefined;
    return {
      caption_id: captionId,
      image_id: caption?.image_id ?? null,
      text: caption?.content?.trim() || `Caption ${captionId.slice(0, 8)}`,
      image_url: image?.url ?? null,
      image_description: image?.image_description ?? null,
      viewer_ids: [...(viewers.get(captionId) ?? [])],
      liker_ids: [...(likers.get(captionId) ?? [])],
    };
  });

  const totals = new Map<string, PersonTotals>();
  for (const audience of audiences) {
    const liked = new Set(audience.liker_ids);
    for (const profileId of audience.viewer_ids) {
      const person = totals.get(profileId) ?? { profile_id: profileId, seen: 0, liked: 0 };
      person.seen += 1;
      if (liked.has(profileId)) person.liked += 1;
      totals.set(profileId, person);
    }
  }
  return { audiences, people: [...totals.values()], participantIds: [...totals.keys()] };
};

export type ActiveTag = { id: number; name: string; description: string | null };

/**
 * Primary caption (humor style) and image (subject) tag per joke from the current tag set only, so jokes tagged
 * under a retired set are left out instead of being mixed in; the newest run that tagged an item wins.
 */
export const fetchActivePrimaryTags = async (supabase: Client, captionIds: string[], imageIds: string[]) => {
  const { data: tagRows, error } = await supabase
    .from("meme_tags")
    .select("id, name, description, dimension")
    .eq("status", "active");
  if (error) throw new Error(`Unable to load tags: ${error.message}`);
  const tagById = new Map((tagRows ?? []).map((row) => [row.id, row]));
  const activeIds = [...tagById.keys()];
  const empty = { captionTag: new Map<string, ActiveTag>(), imageTag: new Map<string, ActiveTag>() };
  if (activeIds.length === 0) return empty;

  const [captionRows, imageRows] = await Promise.all([
    fetchByChunks<{ caption_id: string; meme_tag_id: number; run_id: number }>("caption tags", captionIds, (ids, from, to) =>
      supabase
        .from("caption_meme_tags")
        .select("caption_id, meme_tag_id, run_id")
        .eq("is_primary", true)
        .in("meme_tag_id", activeIds)
        .in("caption_id", ids as string[])
        .order("caption_id")
        .order("run_id")
        .range(from, to),
    ),
    fetchByChunks<{ image_id: string; meme_tag_id: number; run_id: number }>("image tags", imageIds, (ids, from, to) =>
      supabase
        .from("image_meme_tags")
        .select("image_id, meme_tag_id, run_id")
        .eq("is_primary", true)
        .in("meme_tag_id", activeIds)
        .in("image_id", ids as string[])
        .order("image_id")
        .order("run_id")
        .range(from, to),
    ),
  ]);
  /** Newest run's tag per item. */
  const latest = (rows: { key: string; meme_tag_id: number; run_id: number }[]) => {
    const best = new Map<string, { run: number; tag: ActiveTag }>();
    for (const row of rows) {
      const tag = tagById.get(row.meme_tag_id);
      const current = best.get(row.key);
      if (tag && (!current || row.run_id > current.run)) {
        best.set(row.key, { run: row.run_id, tag: { id: tag.id, name: tag.name, description: tag.description } });
      }
    }
    return new Map([...best].map(([key, value]) => [key, value.tag]));
  };
  return {
    captionTag: latest(captionRows.map((row) => ({ ...row, key: row.caption_id }))),
    imageTag: latest(imageRows.map((row) => ({ ...row, key: row.image_id }))),
  };
};
