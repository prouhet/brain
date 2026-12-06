-- Randy's video chapter lists, read in code (Dec 6, 2026). Applied as migration rsotc_video_calls.
-- Each Swing Trade Ideas / analysis post lists its video as chapter lines:  "• 02:33 Some Name (TICK) – Daily : Bearish/Short bias. …"
-- Randy puts his own stance in the wording ("active official trade", "objective entry", "on radar, holding off", "Commentary"), so the stance
-- can be read by rule instead of being re-decided by a model every hour. Nothing here stores post text: it reads rsotc_posts and returns
-- a stance word, a side, a timestamp and a link per ticker per chapter line.
--
--   rsotc_chapter_stance(text)  -> commentary | watch | closed | live | entry | bias | other
--       commentary  he says it is context ("Commentary", "displayed to highlight")
--       watch       he is not in it: on radar, holding off, waiting for, not a trade
--       closed      the prior trade is over and no new entry is offered
--       live        an active or official trade, or an official target hit just now
--       entry       an objective entry is on offer (a setup that is ready to take)
--       bias        a view with no trade wording (bullish, bearish): this is the passing mention
--       other       anything else
--   rsotc_chapter_side(text)    -> long | short | null   (first of bearish/short/bullish/long in the first 90 characters)
--   rsotc_video_calls(days)     -> one row per chapter line per ticker in the name part, newest posts first

create or replace function public.rsotc_chapter_stance(d text)
returns text language sql immutable set search_path = public as $fn$
  select case
    when d is null or btrim(d) = '' then 'other'
    when d ~* 'commentary|displayed to highlight|for context' then 'commentary'
    when d ~* 'holding off|on radar|waiting for|wait for|before considering|^\s*neutral|watching for|not yet (an? )?(official|active)|\m(no|not|without|isn''t|aren''t)\M( (an?|any|currently|yet))* ((active|official|current) )*trades?\M|would not be (an? )?(official|active)|won''t trade|not trading' then 'watch'
    when d ~* 'prior (official )?((long|short) )?trade (was )?(closed|stopped)|closed at (t[1-5]|target)|booked (profits|gains)|stopped out|trade completed|completed (the )?trade|should be closed out|clipped the (max )?stop'
         and d !~* 'objective|re-?entry' then 'closed'
    when d ~* '\m(active|official)\M (\S+ ){0,2}(trade|short|long)\M|hitting (the )?(final )?(official )?(target )?t[1-5]|\mofficial target' then 'live'
    when d ~* 'objective (long |short )?(re-?)?entry|objective (shorting|buying) (area|zone)|(long|short) re-?entry|re-?entry (zone|area)|offer(s|ing) an objective' then 'entry'
    when d ~* 'bias|bearish|bullish|short-leaning|long-leaning' then 'bias'
    else 'other' end;
$fn$;

create or replace function public.rsotc_chapter_side(d text)
returns text language sql immutable set search_path = public as $fn$
  select case lower((regexp_match(left(coalesce(d, ''), 90), '\m(bearish|short|bullish|long)\M', 'i'))[1])
           when 'bearish' then 'short' when 'short' then 'short'
           when 'bullish' then 'long'  when 'long'  then 'long' end;
$fn$;

create or replace function public.rsotc_video_calls(days int default 14)
returns table (post_guid text, link text, post_at timestamptz, pos bigint, ts text, ticker text, tf text, stance text, side text)
language sql stable set search_path = public as $fn$
  with lines as (
    select p.guid, p.link, p.published_at, l.n, l.line
      from public.rsotc_posts p
      cross join lateral regexp_split_to_table(coalesce(p.content_text, ''), E'\n') with ordinality as l(line, n)
     where p.published_at > now() - make_interval(days => days)
  ), parsed as (
    select guid, link, published_at, n,
           regexp_match(line, '^\s*[•*\-]?\s*(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+?)\s+[–—-]\s+([^:]{1,60}?)\s*:\s*(.*)$') m
      from lines
  )
  select pr.guid, pr.link, pr.published_at, pr.n, pr.m[1], t.ticker, left(pr.m[3], 30),
         public.rsotc_chapter_stance(pr.m[4]), public.rsotc_chapter_side(pr.m[4])
    from parsed pr
    cross join lateral (
      select (x)[1] as ticker from regexp_matches(pr.m[2], '\(([A-Z$/][A-Z0-9.]{0,6})\)', 'g') x
      union all
      select 'ANT' where pr.m[2] ~* '^anthropic\M' and pr.m[2] !~ '\('
    ) t
   where pr.m is not null;
$fn$;

revoke all on function public.rsotc_chapter_stance(text), public.rsotc_chapter_side(text), public.rsotc_video_calls(int) from public, anon, authenticated;
grant execute on function public.rsotc_chapter_stance(text), public.rsotc_chapter_side(text), public.rsotc_video_calls(int) to service_role;
