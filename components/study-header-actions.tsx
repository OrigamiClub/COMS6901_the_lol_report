import Link from "next/link";

import { AiTagMenu } from "@/components/ai-tag-menu";

type StudyHeaderActionsProps = {
  studyId: number;
  /** Hide the link to the page you are already on. */
  current?: "study-overview" | "humor-tags" | "tagging";
};

/** Studies from this ID on use the newer swipe interface, whose main page is the new-style report. */
export const NEW_STYLE_MIN_STUDY_ID = 7;

const buttonClass = "app-button inline-flex rounded-lg px-3 py-2 text-sm font-medium transition";

/**
 * Header buttons shared by per-study pages: back to the study's main page (new-style report for study 7+,
 * study detail for older studies) and Home, with the AI tag pages (this study's humor tags, tagging scoped to
 * it, Writing for Sidechat) in one dropdown.
 */
export function StudyHeaderActions({ studyId, current }: StudyHeaderActionsProps) {
  const aiItems = [
    {
      key: "humor-tags",
      title: "Humor tags",
      description: "This study's votes by AI humor style and subject",
      href: `/study/${studyId}/humor-tags`,
    },
    { key: "tagging", title: "Tag this study", description: "Run AI tagging on this study", href: `/tagging?studyId=${studyId}` },
    { key: "sidechat", title: "Writing for Sidechat", description: "What undergrads upvote, by AI tag", href: "/reports/sidechat" },
  ].filter((item) => item.key !== current);

  return (
    <div className="flex flex-wrap items-start gap-2">
      {current !== "study-overview" ? (
        <Link
          href={`/study/${studyId}/${studyId >= NEW_STYLE_MIN_STUDY_ID ? "new-style-report" : "study-detail"}`}
          className={buttonClass}
        >
          Study #{studyId}
        </Link>
      ) : null}
      <Link href="/" className={buttonClass}>
        Home
      </Link>
      <AiTagMenu items={aiItems} label="AI tags" />
    </div>
  );
}
