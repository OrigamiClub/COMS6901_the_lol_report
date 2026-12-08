-- What a tagging run covers. 'studies' = study memes (one study via study_id, or all
-- studies when study_id is null). 'student_votes' = memes voted on (caption_votes) by
-- people who answered the undergraduate demographic question.
alter table public.meme_tagging_runs
  add column scope text not null default 'studies'
    check (scope in ('studies', 'student_votes'));

create index meme_tagging_runs_scope_idx on public.meme_tagging_runs (scope);
