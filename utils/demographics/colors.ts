/** Colors for answer groups, shared by the joke cards, the like-rate bars, and the participant map. */
const GROUP_COLOR_COUNT = 8;
/** Light-mode values, used as fallbacks if the theme variables aren't loaded (so dots never render black). */
const GROUP_COLOR_FALLBACKS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];
const OTHER_GROUP_FALLBACK = "#8f8e89";

/** Color for answer group `group`; anything past the eighth, or "no answer" (-1), is gray. */
export const answerColor = (group: number) =>
  group >= 0 && group < GROUP_COLOR_COUNT
    ? `var(--graph-group-${group + 1}, ${GROUP_COLOR_FALLBACKS[group] ?? OTHER_GROUP_FALLBACK})`
    : `var(--graph-group-other, ${OTHER_GROUP_FALLBACK})`;
