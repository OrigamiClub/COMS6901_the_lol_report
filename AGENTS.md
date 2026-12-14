# AGENTS.md

## Project Overview
- Project: `the-lol-report`
- Current status: Next.js App Router scaffold with Supabase Google auth + `profiles.is_superadmin` route protection.
- Goal: build a modern Next.js app with Tailwind CSS and Supabase-backed data/auth.

## Current Stack
- Next.js `16.1.6`
- React `19.2.4`
- TypeScript `^5`
- Tailwind CSS `^4` with `@tailwindcss/postcss`
- Recharts `^3.8.0`
- d3-force `^3` (joke map collision)
- ESLint `^9` with `eslint-config-next`

## Repository Layout
- `app/`: App Router pages and layout.
- `app/page.tsx`: Dashboard. Featured card for the latest non-hidden study plus a grid of the next 9 (`components/dashboard-study-card.tsx`: dates, captions, participants, like rate, a quick link to the joke map of the study report), a jump-to-study search over all studies (`components/study-jump-form.tsx`), a `?showHidden=1` toggle for `studies.is_hidden` test studies, a "Writing for Sidechat" card, and one More reports menu with an "AI tags" group (humor tags, AI meme tagging). Card numbers come from the `study_summaries` view (security-invoker; distinct participant×caption seen/liked with the same-session like rule).
- `app/login/page.tsx`: Google-only login route (public).
- `app/auth/callback/route.ts`: OAuth callback + `profiles.is_superadmin` gate.
- `app/reports/sidechat/page.tsx`: "Writing for Sidechat" report for meme makers (linked from the top of the dashboard). A checklist collapsed to a one-line summary once studies are picked (GET `?study=<id>&study=<id>`; default the 3 newest non-hidden study 7+ studies with at least 20 participants) picks studies to combine; jokes and viewers/likers come from `utils/demographics/study-likes.ts` (same-session like rule; a joke in several studies counts once, as does each person per joke). Shows participant/joke counts, the same joke map and joke cards as the study report (`components/demographic-jokes.tsx` with `briefTitle`, which adds a "Copy results for a chatbot" button whose plain-text brief covers the current grouping: groups, and every joke with image description, caption, overall and per-group like rates, and gap verdict), and the collapsed overall like rates by demographic. A "Show" picker swaps individual jokes for jokes pooled by AI tag (caption tag, image tag, or caption + image tag; current tag set only via `fetchActivePrimaryTags`, newest run per item, untagged jokes left out with a coverage note linking to tagging): each tag is a circle labeled with its name and overall rate, rates are likes ÷ views of its jokes, and the chance check shuffles people with all their views of the tag (`buildJokeAnalysis` `tagSets`).
- `app/reports/study-comparison/page.tsx`: Protected report page that compares two studies (`?studyA=<id>&studyB=<id>`) using caption coverage, vote-derived metrics, overlap counts, and deltas in an on-page comparison table.
- `app/reports/new-style-report/page.tsx`: Redirect helper that resolves a selected or latest study ID 7+ into the new study interface report route.
- `app/reports/study-detail/page.tsx`: Redirect helper that resolves a selected or latest study into the study detail route.
- `app/study/[id]/engagement-risk/page.tsx`: Protected report page that scores per-user participation risk for a selected study (`/study/<id>/engagement-risk?minVotes=<n>`) using voting speed/read-load, leave-one-out consensus agreement, vote monotony, and polarity extremity.
- `app/study/[id]/new-style-report/page.tsx`: Protected main report for the newer study interface used by study IDs 7+ (`/study/<id>/new-style-report?minUserNavigationEvents=<n>`), focused on how each joke went over with different demographic groups. Sections: overview numbers; "Which groups each joke landed with" (`components/demographic-jokes.tsx`, `d3-force` collision only; with two groups each thumbnail's left-right position is fixed at its gap and collisions move it only vertically, with more groups the pull to the target is strong (0.8) so nudging can't flip a joke to the wrong side, anchor `#joke-breakdown`, the main section): a "Groups" picker (default two sides: current or former undergrads vs never undergrads; then undergrad status alone, School + undergrad status, other questions combined with undergrad status, and each question alone; splits where "Other answers" is the largest group are dropped), a joke map with one anchor per group on an outer ring ("Other answers" gets no anchor or legend entry) and each joke as a numbered thumbnail (whole image, `preserveAspectRatio` meet, number below it) placed by the sum of group directions weighted by each group's like rate minus the groups' average (middle = liked equally, toward a group = liked more by it; distance ≈ gap, dashed rings at 10/25/50 pts; group rates shrunk toward the joke's rate with 5 pseudo-viewers; groups with under 5 viewers of a joke don't pull it), thumbnail size = overall like rate, line thickness = that group's like rate (both stretched over the study's observed range on a log-odds scale, since rates bunch near 50%), thumbnail borders a `color-mix` blend of the groups that liked the joke more than the groups' average (weighted by how much more, fading to gray near the middle; full color at a 25-pt gap), always solid, with width growing with the chance check's strength (`evidenceWidth`: thin at q ≥ 0.5, thickest at q ≤ 0.01, log scale) (up to 1,000 shuffles of viewers' groups, stopping early after 20 matches, Benjamini–Hochberg across jokes, q < 0.1), groups are hearts on the ring; size, brightness, saturation and opacity use the stretched popularity raised to `POPULARITY_SHARPNESS` (1.8; thumbnails 11–38 half-width) so only the best-liked jokes stand out; thumbnails fade with overall like rate (image only, borders keep true colors); hovering or clicking a group (on the map or legend) gives every joke a halo in that group's color whose strength falls off with distance from it plus a heart / sad face above it (group above / below the groups' average for that joke); hovering or clicking a thumbnail highlights its lines with a heart or sad face on each, and clicking shows its card; card bars use the same hearts (vs everyone's rate); then "Every joke" cards (image + caption, bars for the most and least keen groups with an "All N groups" toggle, gap and chance label, "Show on map"), sortable (clearest gaps first = likely-real then biggest gap, most/least liked, study order), first 12 shown; "Overall like rates by demographic" (collapsed by default; `components/demographic-gaps.tsx`, anchor `#demographic-gaps`, with a "Demographic marker" picker to show all markers or just one): all jokes together, like rate (captions liked ÷ seen, same-session rule) per answer to each survey question, with a chance check (up to 2,000 shuffles, stopping early after 20 matches) ("clear gap" under p 0.05; badges say only "Clear gap"/"Could be chance", the p-value sits in the detail line). Answers or combinations with fewer than 5 participants in the study are pooled into "Other answers"; each person's latest answer counts. The header is the study name and window with a study picker; overview cards are participants, answered the survey, and like rate. Caption and user breakdown tables sit in a collapsed "More study details", which holds the minimum-navigation-events filter and opens itself after that filter submits. No AI tags are used on this page. The joke map fills a full-width panel (min(72vh, 42rem) tall): a ResizeObserver matches the SVG viewBox to the panel's shape (width ÷ height clamped to 1.2–2.2), the group ring stretches into an oval horizontally, thumbnails grow up to 30% on wide panels, side labels keep a fixed margin and thumbnails are clamped inside the panel; below 40rem wide it scrolls sideways.
- `app/reports/weekly-study-summary/page.tsx`: Protected report page for weekly study analytics from `studies` + caption/vote mappings. Uses lightweight study-level aggregates to chart weighted score, caption volume, vote volume, and votes-per-caption across the loaded study window (`?limit=<n>`).
- `app/study/[id]/study-detail/page.tsx`: Protected report page that shows basic vote-level detail for one study (`/study/<id>/study-detail`), including overall vote totals, vote distribution, vote timing summary, and caption-level vote coverage.
- `app/study/[id]/vote-timing/page.tsx`: Protected report page that shows each user's elapsed first-vote-to-last-vote span for a selected study (`/study/<id>/vote-timing?minVotes=<n>`), with KPI cards and an on-page timing table.
- `app/study/[id]/user-upvote-rate/page.tsx`: Protected report page that shows per-user upvote percentage for a selected study (`/study/<id>/user-upvote-rate`), sorted by upvote percentage descending with user-level vote counts.
- `app/study/[id]/selected-user-report/page.tsx`: Protected report page that starts with no selected users and lets you add/remove profiles through a searchable modal to calculate a combined upvote percentage for only the chosen subset (`/study/<id>/selected-user-report?userId=<profile>&userId=<profile>`).
- `components/study-header-actions.tsx`: Shared header buttons on every `/study/<id>/...` page and on `/tagging?studyId=<id>`: back to that study's main page (`/study/<id>/new-style-report` for study 7+, `/study/<id>/study-detail` for older studies), Home, and an "AI tags" dropdown (its humor-tags report, the tagging page pre-scoped to the study); the current page's own link is hidden.
- `app/tagging/page.tsx` + `app/tagging/actions.ts`: Protected admin page for AI meme tagging. Drafts subject-matter (image) and humor-style (caption) taxonomies with Gemini, lets superadmins edit/approve tags, and runs batched tagging into `image_meme_tags` / `caption_meme_tags`, either over every study, scoped to one study (`meme_tagging_runs.study_id`; `?studyId=<id>` selects the scope), or over memes students voted on (`meme_tagging_runs.scope = 'student_votes'`, `?scope=student-votes`: captions in `caption_votes` from people who answered the undergraduate question). Scope keys and labels live in `utils/meme-tagging/scope.ts`; study-based reports only use runs with `scope = 'studies'`. The run panel always shows the latest run for the selected scope (changing the picker updates the URL), lists runs in progress for other scopes, and starting a run only cancels a running run with the same scope. The scope picker labels each study with its latest run status (tagged / in progress / not tagged); while a run loops in the tab, closing the tab or following an in-app link asks for confirmation and leaving pauses the run; run notes show image thumbnails. Logic lives in `utils/meme-tagging/`.
- `app/study/[id]/humor-tags/page.tsx`: Protected report page comparing outcomes for one study (`/study/<id>/humor-tags`) by each caption's primary AI humor-style tag and its image's primary subject tag. Shows like rate (same-session liked views ÷ `study_caption_navigation_events` views, matching the new-style report) when view data exists, and upvote rate/vote distribution only when the study recorded more than one vote value; using the latest completed tagging run that covers that study (scoped to it or to all studies).
- `app/api/profile-search/route.ts`: Authenticated route handler used by the selected-user-report modal to search the `profiles` table by name, email, or id.
- `app/actions/auth.ts`: server actions for sign-in/sign-out.
- `utils/supabase/`: shared Supabase server/client/proxy helpers.
- `utils/demographics/`: `answers.ts` (server-only: demographic questions with short labels and each person's latest answers) `stats.ts` (pure: answer bucketing, like-rate gap permutation test, Benjamini–Hochberg adjustment), `colors.ts` (answer-group colors shared by the joke map, cards, and bars), `joke-analysis.ts` (server-only: groupings, per-joke results, overall gaps; shared by the study report and Sidechat page), and `study-likes.ts` (server-only: jokes, viewers, and likers across several studies).
- `utils/meme-tagging/`: AI tagging schemas, prompts (`PROMPT_VERSION`), Gemini calls, Supabase queries, batch runner, and humor-tags report aggregation.
- `supabase/migrations/`: SQL migrations applied to the loldb project (`hcyvpvfiraidvefsnveo`).
- `proxy.ts`: global route protection (Next.js 16 proxy). `utils/supabase/proxy.ts` skips `/auth/callback` entirely (checking a stale session there added a cookie deletion to the response that sets the new session, forcing a second sign-in) and carries any cookies it wrote, such as clearing an expired session, onto its redirects.
- `amplify.yml`: AWS Amplify Hosting build spec for SSR deployment.
- `public/`: static assets.
- `next.config.ts`: Next.js config.
- `tsconfig.json`: TypeScript config.
- `eslint.config.mjs`: lint config.

## Local Development
1. Install dependencies:
```bash
npm install
```
2. Start dev server:
```bash
npm run dev
```
3. Production build:
```bash
npm run build
```
4. Run lint:
```bash
npm run lint
```

## Conventions
- Prefer Server Components by default in `app/`; add `'use client'` only when needed.
- Keep TypeScript strict and avoid `any` unless necessary.
- Store secrets in `.env.local`; never commit secrets.
- Use small, focused components and keep business logic out of page files when possible.

## Testing
- No test framework is configured yet.
- Add tests as features are introduced (unit + integration where appropriate).

## Setup and commands
- Required env vars in `.env.local`: `NEXT_PUBLIC_SUPABASE_URL`, either `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_GOOGLE_CLIENT_ID`; `NEXT_PUBLIC_SITE_URL` can be used for callback origin fallback. Optional server-only `GOOGLE_GENERATIVE_AI_API_KEY` enables AI meme tagging; `MEME_TAGGING_MODEL` overrides the default `gemini-3.8-flash`.
- Google OAuth/Supabase redirect allowlists must include the deployed callback URLs (`https://stats.humorstudy.org/auth/callback`, `https://stats.slightlyhumorous.org/auth/callback`) plus the local callback URL for whichever dev port is used.
- OAuth callback redirects must prefer `NEXT_PUBLIC_SITE_URL` over request-derived origins because Amplify SSR can expose internal localhost origins in route handlers.
- Install/run: `npm install`, `npm run dev`; lint: `npm run lint`; build: `npm run build`.
- AWS hosting uses the committed `amplify.yml` build spec plus console-managed Amplify GitHub App connections. Staging is `the-lol-report-staging` from the `staging` branch to `stats.slightlyhumorous.org`; production is `the-lol-report-production` from `main` to `stats.humorstudy.org`. Setup notes live in `README.md`.
- Public routes: `/login` and `/auth/callback`; all others require an authenticated user whose matching `profiles` row has `is_superadmin = true`.
- To pre-approve a superadmin who hasn't signed in yet, insert their lowercase email into `superadmin_email_invites`; `handle_new_user()` (on `auth.users` insert) creates their profile with `is_superadmin = true` on first sign-in and stamps `accepted_datetime_utc`. Existing users are promoted by updating `profiles.is_superadmin` directly.

## Authentication sessions
- Auth cookies are scoped to this app and Supabase project using `getSupabaseAuthCookieOptions`; browser, server, and proxy clients must use the same options.
- Ordinary logout and auth cleanup use `signOut({ scope: "local" })` so other apps remain signed in.
- Existing shared auth cookies are not imported; users sign in once per app after this change.

## Supabase schema
- The latest database types live in src/types/supabase.ts
- This is generated by running npm run supabase:types
- The user does not want to use a SUPABASE_ROLE_KEY.  All actions should use the logged-in user's JWT key.

## Conventions and reminders
- Use the shared Supabase client helpers (`createClient`) for server/client contexts instead of instantiating ad hoc.
- Update the public route allowlist in `utils/supabase/proxy.ts` whenever adding unauthenticated pages.
- Tailwind v4 uses CSS-driven tokens; add design tokens in `src/app/globals.css` rather than a config file.
- Do not crop caption images—render them fully (object-contain) and adjust layout instead of cutting off any part of the image.
- COMMANDMENT: Caption text must sit immediately under its image with nothing in between. No badges/pills/buttons may intrude.
- COMMANDMENT: Never let UI overlap—avoid stacking divs so badges, buttons, or bars cover image or caption.
- COMMANDMENT: Before finishing work, run `npm run build` and resolve build errors.
- Keep this doc updated when adding routes, changing auth flow, or adjusting environment requirements.
