import "server-only";

import type { DemographicGapQuestion } from "@/components/demographic-gaps";
import type { DemographicGrouping, DemographicItemSet, DemographicJoke } from "@/components/demographic-jokes";
import { UNDERGRAD_QUESTION_ID, type DemographicAnswers } from "@/utils/demographics/answers";
import {
  adjustForManyTests,
  bucketAnswers,
  compareLikeRates,
  MIN_JOKE_GROUP_VIEWERS,
  OTHER_BUCKET,
} from "@/utils/demographics/stats";

/** One joke (image + caption) and the distinct people who saw and liked it. */
export type JokeAudience = {
  caption_id: string;
  image_id?: string | null;
  text: string;
  image_url: string | null;
  image_description: string | null;
  viewer_ids: string[];
  liker_ids: string[];
};

/** Captions seen and liked by one person, for the all-jokes-together like rates. */
export type PersonTotals = { profile_id: string; seen: number; liked: number };

/** A way to pool jokes into tags (e.g. by caption tag); `tagOf` returns null for jokes without one. */
export type TagSetSource = {
  key: string;
  label: string;
  tagOf: (audience: JokeAudience) => { name: string; description: string | null } | null;
};

const UNDERGRAD_EVER_KEY = "undergrad-ever";
/** Relabeled answer to the undergrad question (see ANSWER_LABELS in answers.ts). */
const NEVER_UNDERGRAD = "Never undergrad";

/** Shuffles per joke for the per-joke chance check. */
const JOKE_PERMUTATIONS = 1000;

/**
 * Ways to split participants: each survey question combined with undergrad status ("SEAS · Current undergrad"),
 * then each question alone. Answers or combinations with few participants are pooled into "Other answers".
 * School + undergrad status comes first, then undergrad status alone.
 */
const buildGroupingSources = (demographics: DemographicAnswers, participantIds: string[]) => {
  const answerOf = (profileId: string, questionId: number) =>
    demographics.answersByProfile.get(profileId)?.get(questionId) ?? null;
  const undergradQuestion = demographics.questions.find((question) => question.id === UNDERGRAD_QUESTION_ID);
  const sources = [
    // Two sides: anyone who has been a Columbia undergrad vs never (mostly grad students). The default view.
    ...(undergradQuestion
      ? [
          {
            key: UNDERGRAD_EVER_KEY,
            label: "Undergrad (current or former) vs never",
            description: `Groups split "${undergradQuestion.text}" into two sides: current or former undergrads vs never undergrads`,
            questionText: "",
            seed: 90,
            single: false,
            answerFor: (profileId: string) => {
              const answer = answerOf(profileId, UNDERGRAD_QUESTION_ID);
              if (!answer) return null;
              return answer === NEVER_UNDERGRAD ? NEVER_UNDERGRAD : "Current or former undergrad";
            },
          },
        ]
      : []),
    ...(undergradQuestion
      ? demographics.questions
          .filter((question) => question.id !== UNDERGRAD_QUESTION_ID)
          .map((question) => ({
            key: `q${question.id}-q${UNDERGRAD_QUESTION_ID}`,
            label: `${question.label} + undergrad status`,
            description: `Groups combine "${question.text}" with "${undergradQuestion.text}"`,
            questionText: "",
            seed: 100 + question.id,
            single: false,
            answerFor: (profileId: string) => {
              const first = answerOf(profileId, question.id);
              const second = answerOf(profileId, UNDERGRAD_QUESTION_ID);
              return first && second ? `${first} · ${second}` : null;
            },
          }))
      : []),
    ...demographics.questions.map((question) => ({
      key: `q${question.id}`,
      label: question.label,
      description: `Groups are answers to "${question.text}"`,
      questionText: question.text,
      seed: question.id,
      single: true,
      answerFor: (profileId: string) => answerOf(profileId, question.id),
    })),
  ]
    .map((source) => ({ ...source, ...bucketAnswers(participantIds.map(source.answerFor)) }))
    .filter((source) => source.buckets.length >= 2);
  // Undergrad vs never first (the most asked-for split), then undergrad status, school + undergrad status, the rest.
  const rank = (key: string) =>
    key === UNDERGRAD_EVER_KEY
      ? 0
      : key === `q${UNDERGRAD_QUESTION_ID}`
        ? 1
        : key === `q4-q${UNDERGRAD_QUESTION_ID}`
          ? 2
          : 3;
  return sources
    .map((source) => {
      const sizes = source.buckets.map(() => 0);
      for (const profileId of participantIds) {
        const bucket = source.bucketOf(source.answerFor(profileId));
        if (bucket !== null) sizes[bucket] = (sizes[bucket] ?? 0) + 1;
      }
      return { ...source, sizes };
    })
    .filter((source) => {
      // Drop splits that are mostly "Other answers" (too many small answers to compare, e.g. major).
      const otherIndex = source.buckets.indexOf(OTHER_BUCKET);
      if (otherIndex === -1) return true;
      const other = source.sizes[otherIndex] ?? 0;
      const largestNamed = Math.max(0, ...source.sizes.filter((_, index) => index !== otherIndex));
      return other <= largestNamed && source.buckets.length - 1 >= 2;
    })
    .sort((a, b) => rank(a.key) - rank(b.key));
};

/**
 * Every joke's like rate per demographic group, for every grouping, with a per-joke shuffle test adjusted for
 * testing all the jokes (Benjamini–Hochberg); plus like rates of all jokes together per survey question.
 */
export const buildJokeAnalysis = ({
  demographics,
  participantIds,
  audiences,
  people,
  tagSets = [],
}: {
  demographics: DemographicAnswers;
  /** Everyone who saw at least one joke; group sizes and "Other answers" pooling are based on them. */
  participantIds: string[];
  audiences: JokeAudience[];
  people: PersonTotals[];
  /** Optional ways to pool jokes into tags, shown instead of individual jokes to reduce crowding. */
  tagSets?: TagSetSource[];
}) => {
  const sources = buildGroupingSources(demographics, participantIds);
  const groupings: DemographicGrouping[] = sources.map((source) => ({
    key: source.key,
    label: source.label,
    description: source.description,
    buckets: source.buckets,
    sizes: source.sizes,
  }));

  const shown = audiences.filter((audience) => audience.viewer_ids.length > 0);
  const resultsByGrouping = sources.map((source) => {
    const results = shown.map((audience, index) => {
      const likers = new Set(audience.liker_ids);
      return compareLikeRates(
        audience.viewer_ids.map((profileId) => ({
          bucket: source.bucketOf(source.answerFor(profileId)),
          liked: likers.has(profileId) ? 1 : 0,
          seen: 1,
        })),
        source.buckets.length,
        source.seed * 1000 + index,
        JOKE_PERMUTATIONS,
        MIN_JOKE_GROUP_VIEWERS,
      );
    });
    const qValues = adjustForManyTests(results.map((result) => result.pValue));
    return results.map((result, index) => ({ ...result, qValue: qValues[index] ?? null }));
  });
  const jokes: DemographicJoke[] = shown.map((audience, index) => ({
    caption_id: audience.caption_id,
    order: index,
    text: audience.text,
    image_url: audience.image_url,
    image_description: audience.image_description,
    viewers: audience.viewer_ids.length,
    likers: audience.liker_ids.length,
    results: resultsByGrouping.map((results) => results[index] as DemographicJoke["results"][number]),
  }));

  const gapQuestions: DemographicGapQuestion[] = sources
    .filter((source) => source.single)
    .map((source) => ({
      id: source.seed,
      label: source.label,
      text: source.questionText,
      buckets: source.buckets,
      result: compareLikeRates(
        people
          .filter((person) => person.seen > 0)
          .map((person) => ({
            bucket: source.bucketOf(source.answerFor(person.profile_id)),
            liked: person.liked,
            seen: person.seen,
          })),
        source.buckets.length,
        source.seed,
      ),
    }));

  // Tags: every view and like of the tag's jokes pooled; the chance check shuffles people (with all their views
  // of the tag's jokes) between groups, since one person's views aren't independent of each other.
  const tagViews: DemographicItemSet[] = tagSets.map((tagSet, setIndex) => {
    const byTag = new Map<string, { description: string | null; audiences: JokeAudience[] }>();
    for (const audience of shown) {
      const tag = tagSet.tagOf(audience);
      if (!tag) continue;
      const entry = byTag.get(tag.name) ?? { description: tag.description, audiences: [] };
      entry.audiences.push(audience);
      byTag.set(tag.name, entry);
    }
    const tags = [...byTag.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const totalsByTag = tags.map(([, entry]) => {
      const perPerson = new Map<string, { seen: number; liked: number }>();
      for (const audience of entry.audiences) {
        const likers = new Set(audience.liker_ids);
        for (const profileId of audience.viewer_ids) {
          const person = perPerson.get(profileId) ?? { seen: 0, liked: 0 };
          person.seen += 1;
          if (likers.has(profileId)) person.liked += 1;
          perPerson.set(profileId, person);
        }
      }
      return perPerson;
    });
    const resultsBySource = sources.map((source) => {
      const results = totalsByTag.map((perPerson, index) =>
        compareLikeRates(
          [...perPerson].map(([profileId, totals]) => ({
            bucket: source.bucketOf(source.answerFor(profileId)),
            ...totals,
          })),
          source.buckets.length,
          source.seed * 1000 + 500 + setIndex * 100 + index,
          JOKE_PERMUTATIONS,
          MIN_JOKE_GROUP_VIEWERS,
        ),
      );
      const qValues = adjustForManyTests(results.map((result) => result.pValue));
      return results.map((result, index) => ({ ...result, qValue: qValues[index] ?? null }));
    });
    const items: DemographicJoke[] = tags.map(([name, entry], index) => {
      const perPerson = totalsByTag[index] as Map<string, { seen: number; liked: number }>;
      const totals = [...perPerson.values()];
      return {
        caption_id: `${tagSet.key}:${name}`,
        order: index,
        text: name,
        image_url: null,
        image_description: entry.description,
        viewers: totals.reduce((sum, person) => sum + person.seen, 0),
        likers: totals.reduce((sum, person) => sum + person.liked, 0),
        joke_count: entry.audiences.length,
        results: resultsBySource.map((results) => results[index] as DemographicJoke["results"][number]),
      };
    });
    const tagged = tags.reduce((sum, [, entry]) => sum + entry.audiences.length, 0);
    return {
      key: tagSet.key,
      label: tagSet.label,
      kind: "tags" as const,
      items,
      note: `${tagged} of ${shown.length} jokes have a current ${tagSet.label.toLowerCase().replace(/s$/, "")}; the rest are left out.`,
    };
  });

  return { groupings, jokes, gapQuestions, tagViews };
};
