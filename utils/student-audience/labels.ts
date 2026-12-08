import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/src/types/supabase";

type Client = SupabaseClient<Database>;

const PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 100;

/**
 * Demographic question "Are you or have you ever been an undergraduate student at Columbia?".
 * Sidechat's audience is mostly current undergrads, so they are compared with people who were
 * never undergrads here. Former undergrads (few voters) are left out of both groups.
 */
export const UNDERGRAD_QUESTION_ID = 6;

export type StudentGroup = "undergrad" | "grad";

export const STUDENT_GROUP_LABEL: Record<StudentGroup, string> = {
  undergrad: "Current undergrads",
  grad: "Never undergrads",
};

const classifyAnswer = (answer: string): StudentGroup | null => {
  const normalized = answer.trim().toLowerCase();
  if (normalized.startsWith("yes, current")) return "undergrad";
  if (normalized.startsWith("no")) return "grad";
  return null;
};

export const chunk = <T,>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
};

/** Student group per profile id, from each person's latest answer to the undergraduate question. */
export const fetchStudentGroups = async (supabase: Client): Promise<Map<string, StudentGroup>> => {
  const { data: mappings, error: mappingError } = await supabase
    .from("demographic_answer_question_mapping")
    .select("id, demographic_answers(answer)")
    .eq("question_id", UNDERGRAD_QUESTION_ID);
  if (mappingError) throw new Error(`Unable to load demographic answers: ${mappingError.message}`);

  const groupByMapping = new Map<number, StudentGroup | null>();
  for (const mapping of mappings ?? []) {
    groupByMapping.set(mapping.id, classifyAnswer(mapping.demographic_answers?.answer ?? ""));
  }
  const mappingIds = [...groupByMapping.keys()];
  if (mappingIds.length === 0) return new Map();

  const groups = new Map<string, StudentGroup | null>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("demographic_user_responses")
      .select("user_id, answer_question_mapping_id")
      .in("answer_question_mapping_id", mappingIds)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Unable to load demographic responses: ${error.message}`);
    // Ordered by id, so a later answer replaces an earlier one.
    for (const row of data ?? []) groups.set(row.user_id, groupByMapping.get(row.answer_question_mapping_id) ?? null);
    if ((data?.length ?? 0) < PAGE_SIZE) break;
  }

  const labeled = new Map<string, StudentGroup>();
  for (const [userId, group] of groups) if (group) labeled.set(userId, group);
  return labeled;
};

export type StudentVote = {
  caption_id: string;
  profile_id: string;
  group: StudentGroup;
  up: boolean;
  /** Cast during a study rather than in the app; study votes are much more positive. */
  from_study: boolean;
};

/**
 * Every caption vote (app and study) by a labeled person, one per person and caption
 * (the latest vote wins).
 */
export const fetchStudentVotes = async (
  supabase: Client,
  groups: Map<string, StudentGroup>,
): Promise<StudentVote[]> => {
  const latest = new Map<string, StudentVote>();
  for (const ids of chunk([...groups.keys()], IN_CHUNK_SIZE)) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from("caption_votes")
        .select("caption_id, profile_id, vote_value, is_from_study")
        .in("profile_id", ids)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`Unable to load caption votes: ${error.message}`);
      for (const row of data ?? []) {
        const group = groups.get(row.profile_id);
        if (!group || row.vote_value === 0) continue;
        latest.set(`${row.profile_id}:${row.caption_id}`, {
          caption_id: row.caption_id,
          profile_id: row.profile_id,
          group,
          up: row.vote_value > 0,
          from_study: row.is_from_study === true,
        });
      }
      if ((data?.length ?? 0) < PAGE_SIZE) break;
    }
  }
  return [...latest.values()];
};
