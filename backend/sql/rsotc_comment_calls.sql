-- Randy's own comments, read in code (Dec 6, 2026). Applied as migration rsotc_comment_calls.
-- He answers member questions under his posts and often adds a shorting zone, a target hit or "an objective short entry" there. The
-- hourly edge function rsotc-comments-run stores his comments (table rsotc_comments); this sorts each sentence that names a ticker
-- the way rsotc_chapter_stance sorts a video chapter line, so a comment can count as a source for Act.
--
--   rsotc_comment_stance(text) -> live | entry | closed | watch | other
--       live    an active or official trade, an official target, a target hit ("hit T2"), "still short"
--       entry   an objective entry, a shorting zone or a re-shorting zone is on offer
--       closed  the trade is over (booked, stopped out, covered at a target) and no new entry is offered
--       watch   he is not in it: radar, holding off, waiting for, "not short the stock", "extra selective"
--       other   anything else (a view, a chart, a general answer)
--   rsotc_comment_side(text)   -> long | short | null   (first side word in the sentence; "long-term" is not a side)
--   rsotc_comment_calls(days)  -> one row per sentence per known ticker, newest comments first. Known tickers = those on rsotc_setups
--                                 or in the last 60 days of video chapter lines, written bare or with $ or /; a $cashtag is also accepted.
-- Nothing here stores text: it reads rsotc_comments and returns the sentence it sorted (the caller keeps it private).
-- Like the chapter sorter it is a word match on Randy's own wording and can misread a sentence; the alerts task reads the full comment.

create or replace function public.rsotc_comment_stance(d text)
returns text language sql immutable set search_path = public as $fn$
  select case
    when d is null or btrim(d) = '' then 'other'
    when d ~* 'individual investment advice|don''t have a (half-decent|read)|not sure how to answer|i can''t provide' then 'other'
    when d ~* 'holding off|on (my )?radar|waiting for|wait for|before considering|not yet (an? )?(official|active)|haven''t added|not (short|long) (the stock|it)|\m(no|not|without|isn''t|aren''t)\M( (an?|any|currently|yet))* ((active|official|current) )*trades?\M|won''t (short|trade)|not trading' then 'watch'
    -- he is only about to add it: a trade once he does, an entry on offer if he calls it objective now
    when d ~* '(likely|may|might|could|plan to|planning to|going to|will|getting close to|close to|considering|if/when|when) add(ing)?\M' then
         case when d ~* 'objective' then 'entry' else 'watch' end
    when d ~* 'prior (official )?((long|short) )?trade (was )?(closed|stopped)|closed (at|out)|booked (profits|gains)|stopped out|trade completed|covered (at|my|the)|took profits?|should be closed out|clipped the (max )?stop'
         and d !~* 'objective|re-?entry|re-?shorting' then 'closed'
    when d ~* '\m(active|official)\M (\S+ ){0,2}(trade|short|long)\M|\mhit (the )?(final |official )?t[1-5]\M|\mt[1-5] (was )?(hit|reached)|\mofficial target|\mwe(''re| are) (still )?(short|long)\M|\mstill (short|long)\M' then 'live'
    when d ~* 'objective (long |short )?(re-?)?entry|objective (shorting|buying) (area|zone)|re-?shorting zone|(long|short) re-?entry|re-?entry (zone|area)|offer(s|ing)? an objective|(shorting|buying) zone' then 'entry'
    else 'other' end
  from (select replace(replace(d, '’', ''''), '‘', '''') as d) x;
$fn$;

create or replace function public.rsotc_comment_side(d text)
returns text language sql immutable set search_path = public as $fn$
  select case when w ~ '^(re-?shorting|shorting|shorts?|bearish)$' then 'short'
              when w in ('bullish', 'buying', 'long') then 'long' end
    from (select lower((regexp_match(coalesce(d, ''), '\m(re-?shorting|shorting|shorts?|bearish|bullish|buying|long)\M(?!-)', 'i'))[1]) as w) x;
$fn$;

create or replace function public.rsotc_comment_calls(days int default 14)
returns table (comment_id bigint, post_id bigint, link text, posted_at timestamptz, idx int, ticker text, stance text, side text, sentence text)
language sql stable set search_path = public as $fn$
  with known as (
    select distinct on (bare) bare, canon from (
      select ltrim(upper(t), '$/') as bare, t as canon, rk from (
        select ticker as t, 1 as rk from public.rsotc_setups
        union all select ticker, 2 from public.rsotc_video_calls(60)
      ) a where t is not null
    ) b order by bare, rk, canon
  ), sent as (
    select c.comment_id, c.post_id, c.link, c.posted_at, s.n::int as idx, btrim(s.sentence) as sentence
      from public.rsotc_comments c
      cross join lateral regexp_split_to_table(c.content_text, E'(?:[.!?]+\\s+)|\\n+') with ordinality as s(sentence, n)
     where c.posted_at > now() - make_interval(days => days)
  ), tok as (
    select s.comment_id, s.post_id, s.link, s.posted_at, s.idx, s.sentence, m[1] as raw
      from sent s
      cross join lateral regexp_matches(s.sentence, $re$(?:^|[\s(,;])([$/]?[A-Z][A-Z0-9.]{0,5})(?=$|[\s),;:.'’])$re$, 'g') m
  )
  select distinct on (t.comment_id, t.idx, coalesce(k.canon, ltrim(t.raw, '$/')))
         t.comment_id, t.post_id, t.link, t.posted_at, t.idx,
         coalesce(k.canon, ltrim(t.raw, '$/')) as ticker,
         public.rsotc_comment_stance(t.sentence), public.rsotc_comment_side(t.sentence), t.sentence
    from tok t
    left join known k on k.bare = ltrim(t.raw, '$/')
   where (k.canon is not null and (length(ltrim(t.raw, '$/')) >= 2 or left(t.raw, 1) in ('$', '/')))
      or (k.canon is null and left(t.raw, 1) = '$' and length(t.raw) between 3 and 6)
   order by t.comment_id, t.idx, coalesce(k.canon, ltrim(t.raw, '$/')), t.posted_at desc;
$fn$;

revoke all on function public.rsotc_comment_stance(text), public.rsotc_comment_side(text), public.rsotc_comment_calls(int) from public, anon, authenticated;
grant execute on function public.rsotc_comment_stance(text), public.rsotc_comment_side(text), public.rsotc_comment_calls(int) to service_role;
