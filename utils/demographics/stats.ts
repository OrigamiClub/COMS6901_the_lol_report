/**
 * Pure helpers for comparing study participants by their demographic answers. Used on the server (like-rate
 * gaps) and in the browser, so nothing here touches Supabase.
 */

export const chunk = <T,>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
};

/** Answers given by fewer people than this (among those compared) are pooled into "Other". */
export const MIN_ANSWER_PEOPLE = 5;
/** At most this many answers keep their own color; the rest join "Other". */
export const MAX_ANSWER_BUCKETS = 7;
export const OTHER_BUCKET = "Other answers";
/** Per joke: answer groups with fewer viewers than this are shown but not compared. */
export const MIN_JOKE_GROUP_VIEWERS = 5;
/** Per joke: gaps are called "likely real" when the adjusted p-value (q) is under this. */
export const JOKE_Q_THRESHOLD = 0.1;
/** Shuffling stops early once this many shuffles produce a spread at least as large as the real one. */
const EARLY_STOP_MATCHES = 20;
/** Shuffles used for the chance checks. */
export const PERMUTATIONS = 2000;
/** A gap is called "unlikely to be chance" when shuffled answers produce one as big less often than this. */
export const SIGNIFICANCE = 0.05;

/** Small seeded random generator, so the chance check gives the same answer on every load. */
const seededRandom = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};


/**
 * The answer groups to compare for one question: answers with enough people keep their own group
 * (years in order, otherwise largest first) and the rest are pooled into "Other answers".
 */
export const bucketAnswers = (answers: (string | null)[]) => {
  const counts = new Map<string, number>();
  for (const answer of answers) if (answer) counts.set(answer, (counts.get(answer) ?? 0) + 1);
  const numeric = [...counts.keys()].every((answer) => /^\d+$/.test(answer));
  const kept = [...counts.entries()]
    .filter(([, count]) => count >= MIN_ANSWER_PEOPLE)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ANSWER_BUCKETS)
    .map(([answer]) => answer);
  if (numeric) kept.sort((a, b) => Number(a) - Number(b));
  const pooled = [...counts.keys()].some((answer) => !kept.includes(answer));
  const buckets = pooled ? [...kept, OTHER_BUCKET] : kept;
  const bucketOf = (answer: string | null) => {
    if (!answer) return null;
    const index = kept.indexOf(answer);
    return index === -1 ? kept.length : index;
  };
  return { buckets, bucketOf };
};

export type LikeRateRow = { bucket: number; people: number; liked: number; seen: number; rate: number };

export type LikeRateGap = {
  rows: LikeRateRow[];
  /** Pooled rate of everyone who answered. */
  overall: number;
  answered: number;
  /** Highest minus lowest answer group's rate. */
  gap: number;
  /** Share of shuffles (answers reassigned at random) with a spread at least this big; null with one group. */
  pValue: number | null;
};

/**
 * Like rate (captions liked ÷ captions seen) for each answer group, and how often randomly reassigning the
 * same answers to the same people gives as much spread between groups. Spread = the groups' squared
 * differences from the overall rate, weighted by captions seen.
 */
export const compareLikeRates = (
  people: { bucket: number | null; liked: number; seen: number }[],
  bucketCount: number,
  seed = 1,
  permutations = PERMUTATIONS,
  /** Groups with fewer people than this are shown but left out of the gap and the chance check. */
  minPeople = 1,
): LikeRateGap => {
  const groupSizes = new Map<number, number>();
  for (const person of people) {
    if (person.bucket !== null && person.seen > 0) groupSizes.set(person.bucket, (groupSizes.get(person.bucket) ?? 0) + 1);
  }
  const allAnswered = people.filter((person) => person.bucket !== null && person.seen > 0);
  const answered = allAnswered.filter((person) => (groupSizes.get(person.bucket as number) ?? 0) >= minPeople);
  const liked = answered.reduce((sum, person) => sum + person.liked, 0);
  const seen = answered.reduce((sum, person) => sum + person.seen, 0);
  const overall = seen > 0 ? liked / seen : 0;

  // Typed arrays reused across shuffles: this runs thousands of times per joke and grouping.
  const likedOf = Float64Array.from(answered, (person) => person.liked);
  const seenOf = Float64Array.from(answered, (person) => person.seen);
  const likedBy = new Float64Array(bucketCount);
  const seenBy = new Float64Array(bucketCount);
  const spread = (labels: Int32Array) => {
    likedBy.fill(0);
    seenBy.fill(0);
    for (let index = 0; index < labels.length; index += 1) {
      const bucket = labels[index] as number;
      likedBy[bucket] = (likedBy[bucket] as number) + (likedOf[index] as number);
      seenBy[bucket] = (seenBy[bucket] as number) + (seenOf[index] as number);
    }
    let total = 0;
    for (let bucket = 0; bucket < bucketCount; bucket += 1) {
      const groupSeen = seenBy[bucket] as number;
      if (groupSeen > 0) {
        const difference = (likedBy[bucket] as number) / groupSeen - overall;
        total += groupSeen * difference * difference;
      }
    }
    return total;
  };

  const labels = Int32Array.from(answered, (person) => person.bucket as number);
  const rows: LikeRateRow[] = [];
  for (let bucket = 0; bucket < bucketCount; bucket += 1) {
    const members = allAnswered.filter((person) => person.bucket === bucket);
    if (members.length === 0) continue;
    const groupLiked = members.reduce((sum, person) => sum + person.liked, 0);
    const groupSeen = members.reduce((sum, person) => sum + person.seen, 0);
    rows.push({ bucket, people: members.length, liked: groupLiked, seen: groupSeen, rate: groupLiked / groupSeen });
  }
  const compared = rows.filter((row) => row.people >= minPeople);
  const rates = compared.map((row) => row.rate);
  const gap = rates.length > 1 ? Math.max(...rates) - Math.min(...rates) : 0;
  if (compared.length < 2) return { rows, overall, answered: allAnswered.length, gap, pValue: null };

  const observed = spread(labels);
  const random = seededRandom(seed);
  const shuffled = Int32Array.from(labels);
  let asLarge = 0;
  for (let round = 0; round < permutations; round += 1) {
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      const kept = shuffled[index] as number;
      shuffled[index] = shuffled[other] as number;
      shuffled[other] = kept;
    }
    if (spread(shuffled) >= observed - 1e-12) asLarge += 1;
    // Sequential stopping (Besag–Clifford): once enough shuffles match the real spread, p is clearly large and
    // more shuffles only refine a number nobody acts on.
    if (asLarge >= EARLY_STOP_MATCHES) {
      return { rows, overall, answered: allAnswered.length, gap, pValue: asLarge / (round + 1) };
    }
  }
  return { rows, overall, answered: allAnswered.length, gap, pValue: (asLarge + 1) / (permutations + 1) };
};

/**
 * Benjamini–Hochberg adjusted p-values (q-values): when many jokes are tested at once, flagging those under q
 * keeps the expected share of false alarms among the flagged ones at about q.
 */
export const adjustForManyTests = (pValues: (number | null)[]): (number | null)[] => {
  const tested = pValues
    .map((value, index) => ({ value, index }))
    .filter((entry): entry is { value: number; index: number } => entry.value !== null)
    .sort((a, b) => a.value - b.value);
  const adjusted: (number | null)[] = pValues.map(() => null);
  let running = 1;
  for (let rank = tested.length; rank >= 1; rank -= 1) {
    const entry = tested[rank - 1] as { value: number; index: number };
    running = Math.min(running, (entry.value * tested.length) / rank);
    adjusted[entry.index] = running;
  }
  return adjusted;
};

export const formatPValue = (value: number) => (value < 0.001 ? "p < 0.001" : `p = ${value.toFixed(3)}`);
