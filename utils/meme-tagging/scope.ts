/** What a tagging run covers. Shared by the server and the run panel (no server-only imports). */
export type TaggingScope = { kind: "studies"; studyId: number | null } | { kind: "student_votes" };

export const STUDENT_VOTES_SCOPE_KEY = "student-votes";
export const ALL_STUDIES_SCOPE_KEY = "all";

export const scopeOfRun = (run: { scope: string; study_id: number | null }): TaggingScope =>
  run.scope === "student_votes" ? { kind: "student_votes" } : { kind: "studies", studyId: run.study_id };

/** Picker value: `all`, a study id, or `student-votes`. */
export const scopeKey = (scope: TaggingScope) =>
  scope.kind === "student_votes"
    ? STUDENT_VOTES_SCOPE_KEY
    : scope.studyId === null
      ? ALL_STUDIES_SCOPE_KEY
      : scope.studyId.toString();

export const parseScopeKey = (key: string): TaggingScope => {
  if (key === STUDENT_VOTES_SCOPE_KEY) return { kind: "student_votes" };
  const studyId = Number.parseInt(key, 10);
  return { kind: "studies", studyId: Number.isInteger(studyId) && studyId > 0 ? studyId : null };
};

export const scopeLabel = (scope: TaggingScope) =>
  scope.kind === "student_votes"
    ? "memes students voted on"
    : scope.studyId === null
      ? "all studies"
      : `study #${scope.studyId}`;

export const scopeHref = (scope: TaggingScope) =>
  scope.kind === "student_votes"
    ? `/tagging?scope=${STUDENT_VOTES_SCOPE_KEY}`
    : scope.studyId === null
      ? "/tagging"
      : `/tagging?studyId=${scope.studyId}`;
