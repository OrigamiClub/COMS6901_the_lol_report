import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/src/types/supabase";
import { chunk } from "@/utils/demographics/stats";

type Client = SupabaseClient<Database>;

const PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 100;

/** Short names for the survey questions; any other question shows its full text. */
const QUESTION_LABELS: Record<number, string> = {
  1: "Graduation year",
  2: "Lives on campus",
  3: "Transfer student",
  4: "School",
  5: "Major",
  6: "Columbia undergrad",
};

/** Shorter answer text where the survey's wording is long. */
const ANSWER_LABELS: Record<string, string> = {
  "Yes, current undergraduate.": "Current undergrad",
  "Yes, former undergraduate.": "Former undergrad",
  "No, never an undergraduate.": "Never undergrad",
};

/** "Are you or have you ever been an undergraduate student at Columbia?" */
export const UNDERGRAD_QUESTION_ID = 6;

/** Questions shown first, in this order (undergrad status is the main audience split for Sidechat). */
const QUESTION_ORDER = [6, 4, 1, 2, 3, 5];

export type DemographicQuestion = { id: number; label: string; text: string };

export type DemographicAnswers = {
  questions: DemographicQuestion[];
  /** Profile id → question id → answer label (each person's latest answer to that question). */
  answersByProfile: Map<string, Map<number, string>>;
};

/** Every demographic question and each listed person's latest answer to it. */
export const fetchDemographicAnswers = async (
  supabase: Client,
  profileIds: string[],
): Promise<DemographicAnswers> => {
  const [{ data: questionRows, error: questionError }, { data: mappingRows, error: mappingError }] =
    await Promise.all([
      supabase.from("demographic_questions").select("id, question"),
      supabase.from("demographic_answer_question_mapping").select("id, question_id, demographic_answers(answer)"),
    ]);
  if (questionError) throw new Error(`Unable to load demographic questions: ${questionError.message}`);
  if (mappingError) throw new Error(`Unable to load demographic answers: ${mappingError.message}`);

  const mappingById = new Map(
    (mappingRows ?? []).map((row) => {
      const answer = row.demographic_answers?.answer?.trim() ?? "";
      return [row.id, { questionId: row.question_id, answer: ANSWER_LABELS[answer] ?? answer }] as const;
    }),
  );

  const answersByProfile = new Map<string, Map<number, string>>();
  for (const ids of chunk(profileIds, IN_CHUNK_SIZE)) {
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from("demographic_user_responses")
        .select("user_id, answer_question_mapping_id")
        .in("user_id", ids)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`Unable to load demographic responses: ${error.message}`);
      // Ordered by id, so a later answer to the same question replaces an earlier one.
      for (const row of data ?? []) {
        const mapping = mappingById.get(row.answer_question_mapping_id);
        if (!mapping || !mapping.answer) continue;
        const answers = answersByProfile.get(row.user_id) ?? new Map<number, string>();
        answers.set(mapping.questionId, mapping.answer);
        answersByProfile.set(row.user_id, answers);
      }
      if ((data?.length ?? 0) < PAGE_SIZE) break;
    }
  }

  const rank = (id: number) => {
    const index = QUESTION_ORDER.indexOf(id);
    return index === -1 ? QUESTION_ORDER.length + id : index;
  };
  const questions = (questionRows ?? [])
    .map((row) => ({ id: row.id, label: QUESTION_LABELS[row.id] ?? row.question, text: row.question }))
    .sort((a, b) => rank(a.id) - rank(b.id));
  return { questions, answersByProfile };
};
