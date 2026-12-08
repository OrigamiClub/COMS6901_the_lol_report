import type { AudienceMeme, AudienceTagRow, SidechatAudienceReport } from "@/utils/student-audience/report";

/** Tags shown in each "do more" / "do less" list. */
export const BRIEF_TAG_COUNT = 3;

export const formatPoints = (value: number) => {
  const points = Math.round(value * 100);
  return `${points >= 0 ? "+" : "−"}${Math.abs(points)} pts`;
};

export const formatRate = (value: number) => `${Math.round(value * 100)}%`;

/** Favored tags: above the undergrad average and clear of chance. */
export const favoredTags = (rows: AudienceTagRow[]) =>
  rows.filter((row) => row.undergrad.lift > 0 && row.undergrad.clear).slice(0, BRIEF_TAG_COUNT);

/** Tags undergrads upvote less: below their average and clear of chance, weakest first. */
export const avoidedTags = (rows: AudienceTagRow[]) =>
  rows
    .filter((row) => row.undergrad.lift < 0 && row.undergrad.clear)
    .reverse()
    .slice(0, BRIEF_TAG_COUNT);

const tagLine = (row: AudienceTagRow) => {
  const description = row.description ? ` (${row.description})` : "";
  const grad = row.grad ? `; never undergrads ${formatPoints(row.grad.lift)}` : "";
  return `- ${row.name}${description}: undergrads ${formatPoints(row.undergrad.lift)} vs their average (${formatRate(row.undergrad.rate)} of ${row.undergrad.votes} votes)${grad}`;
};

const memeLine = (meme: AudienceMeme) => {
  const image = meme.image_description ? `[Image: ${meme.image_description.replace(/\s+/g, " ").trim()}] ` : "";
  const tags = [meme.style, meme.subject].filter(Boolean).join(" / ");
  const grad = meme.grad ? `, never undergrads ${formatRate(meme.grad.rate)} of ${meme.grad.votes}` : "";
  return `- ${image}Caption: "${meme.text}" — undergrads upvoted ${formatRate(meme.undergrad.rate)} of ${meme.undergrad.votes}${grad}${tags ? ` (${tags})` : ""}`;
};

const section = (title: string, lines: string[]) => (lines.length > 0 ? [title, ...lines, ""] : []);

/** Plain-text summary of the report, written to be pasted into a chatbot while drafting memes. */
export const buildSidechatBrief = (report: SidechatAudienceReport) => {
  const { undergrad, grad } = report.groups;
  return [
    "Columbia Sidechat meme brief (from Humor Project voting data)",
    "",
    "Audience: Sidechat is mostly current Columbia undergraduates. These results compare what current undergrads upvote with what people who were never undergraduates at Columbia upvote.",
    `Data: ${undergrad.voters} current undergrads cast ${undergrad.votes} votes and ${grad.voters} never undergrads cast ${grad.votes} votes, across ${report.captions_voted} memes (image + caption). Undergrads upvote ${formatRate(undergrad.rate)} of memes overall; never undergrads upvote ${formatRate(grad.rate)}. Differences below are percentage points versus each group's own average (adjusted for whether a vote was cast in a study or in the app), and only include differences unlikely to be chance. Caption and image tags are AI-assigned labels; each tag's description says what it means.`,
    "",
    ...section("Caption tags undergrads upvote more:", favoredTags(report.styles).map(tagLine)),
    ...section("Caption tags undergrads upvote less:", avoidedTags(report.styles).map(tagLine)),
    ...section("Image tags undergrads upvote more:", favoredTags(report.subjects).map(tagLine)),
    ...section("Image tags undergrads upvote less:", avoidedTags(report.subjects).map(tagLine)),
    ...section(
      "Best caption tag + image tag combinations with undergrads:",
      report.pairs.map(
        (pair) =>
          `- ${pair.style} + ${pair.subject}: ${formatPoints(pair.undergrad.lift)} (${formatRate(pair.undergrad.rate)} of ${pair.undergrad.votes} votes)`,
      ),
    ),
    ...section("Memes undergrads rated highest:", report.top_memes.map(memeLine)),
    ...section("Memes undergrads liked much more than never undergrads:", report.undergrad_more.map(memeLine)),
    ...section("Memes that fell flat with undergrads:", report.flops.map(memeLine)),
    "Task: Use these findings to write or improve meme captions for Columbia's Sidechat. Lean into the tags undergrads upvote more, avoid the ones they upvote less, and explain which finding each suggestion uses.",
  ].join("\n");
};
