-- Randy's own Trading Desk comments, saved hourly by the rsotc-comments-run edge function (pg_cron job rsotc-comments-hourly, minute 17).
-- Service role only: RLS is on with no policies, and anon/authenticated have no grants.
-- Applied as migration rsotc_comments_table. rsotc_comment_calls (rsotc_comment_calls.sql) sorts the sentences; the RSOTC setup alerts task reads
-- rows where reviewed_at is null and sets reviewed_at / review_note when it is done with a comment.
create table if not exists public.rsotc_comments (
  comment_id    bigint primary key,                 -- the site's comment id
  post_id       bigint not null,                    -- the post it sits under (the number in rsotc_posts.guid ?p=<id>)
  post_guid     text,
  post_link     text,
  post_title    text,
  link          text,                               -- the comment's own link
  parent_id     bigint,
  parent_author text,
  parent_text   text,                               -- the first 500 characters of the comment he answered
  author_name   text not null,                      -- 'rsotc' (Randy); other authors are not stored
  posted_at     timestamptz not null,
  content_html  text,
  content_text  text not null,
  content_hash  text,                               -- sha256 of content_html; a change sets edited_at and clears reviewed_at
  image_urls    text[] not null default '{}',       -- chart attachments (from the media library, matched to the comment by time) plus any in the text
  first_seen    timestamptz not null default now(),
  fetched_at    timestamptz not null default now(),
  edited_at     timestamptz,
  reviewed_at   timestamptz,
  review_note   text
);
create index if not exists rsotc_comments_posted_idx on public.rsotc_comments (posted_at desc);
create index if not exists rsotc_comments_post_idx on public.rsotc_comments (post_id);
alter table public.rsotc_comments enable row level security;
revoke all on public.rsotc_comments from anon, authenticated;
