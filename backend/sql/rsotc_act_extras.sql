-- rsotc_act_extras(prices, only_ids): what the Act page and the insights function need beside the board, per setup id.
-- Applied as migrations rsotc_act_extras, rsotc_act_extras_randy_label, rsotc_act_extras_completed, rsotc_act_extras_video and rsotc_act_extras_comments.
-- This file is the current definition. It needs rsotc_video_calls and rsotc_comment_calls (see rsotc_video_calls.sql, rsotc_comment_calls.sql).
--   first / last  the day Randy first called the setup and the day he last touched it (from its history)
--   ladder        the price-line text from rsotc_ladder
--   read          Jev's label for his latest note (table rsotc_setup_reads); `current` is false once the setup has changed since
--   rt            how Randy's own site files the setup. Category names and a date only, never any post text.
--                   active  the setup's source post, or a later post tagged with its ticker, is under Active Trades (Short, Long, Long-term)
--                   setup   same, but only under his Long / Short / Long-term Setups lists
--                   video   not filed on his site (yet), but in his latest video chapter line OR his own comment (last 14 days; sentence-level,
--                           rsotc_comment_calls) about the ticker he calls it an active trade or offers an objective entry, on the same side as the
--                           setup. Adds sub ('live' or 'entry'), via ('video' or 'comment'), ts (mm:ss in the video; null for a comment) and link
--                           (the post, or the comment). Act lists these, labelled "From his video" or "From his comment".
--                   idea    none of the above: a view or a passing mention in a video or weekly list. Act leaves these out.
--                   done    the latest such post is under Completed Trades (direction-matched) and NOT also under Active Trades or the setups
--                           lists. Randy files a target-hit post under both Active and Completed while the trade runs and moves it to Completed
--                           only when the trade is over, so Completed-only means finished. Act leaves these out.
--                 Ticker tags are matched only for posts published since the setup was first seen (minus a day), so an old closed trade of the
--                 same ticker never marks a newer one. The video rule only ever lifts an `idea`; it never overrides active, setup or done.
create or replace function public.rsotc_act_extras(prices jsonb default '{}'::jsonb, only_ids uuid[] default null)
returns jsonb language sql stable set search_path = public as $fn$
  with h as (
    select s.id,
           case when jsonb_typeof(s.history) = 'array' then s.history else '[]'::jsonb end hist
      from public.rsotc_setups s
     where only_ids is null or s.id = any(only_ids)
  ), vc as materialized (
    select ticker, stance, side, post_at, pos, ts, link, 'video'::text as via
      from public.rsotc_video_calls(14)
     where stance in ('live', 'entry', 'watch', 'closed')
    union all
    select ticker, stance, side, posted_at, comment_id * 100 + idx, null::text, link, 'comment'::text
      from public.rsotc_comment_calls(14)
     where stance in ('live', 'entry', 'watch', 'closed')
  )
  select coalesce(jsonb_object_agg(s.id::text, jsonb_build_object(
    'first', (select min(d) from (
                select x->>'at' d from jsonb_array_elements(h.hist) x where x->>'at' ~ '^\d{4}-\d{2}-\d{2}$'
                union all
                select to_char(s.first_seen at time zone 'America/Chicago', 'YYYY-MM-DD')) q),
    'last',  (select max(x->>'at') from jsonb_array_elements(h.hist) x where x->>'at' ~ '^\d{4}-\d{2}-\d{2}$'),
    'ladder', public.rsotc_ladder(s, nullif(prices->>s.ticker, '')::numeric),
    'read',  (select jsonb_build_object('label', r.label, 'conf', r.confidence, 'at', r.read_at, 'current', r.read_at >= s.updated_at)
                from public.rsotc_setup_reads r where r.setup_id = s.id),
    'rt',    (select jsonb_build_object('kind', q.kind, 'at', to_char(q.rt_at at time zone 'America/Chicago', 'YYYY-MM-DD'))
                     || case when q.kind = 'video' then jsonb_build_object('sub', q.v_stance, 'ts', q.v_ts, 'link', q.v_link, 'via', q.v_via) else '{}'::jsonb end
                from (select
                        case when dn.ts is not null and dn.ts > greatest(coalesce(a.ts, '-infinity'::timestamptz), coalesce(t.ts, '-infinity'::timestamptz)) then 'done'
                             when a.ts is not null then 'active'
                             when t.ts is not null then 'setup'
                             when v.stance in ('live', 'entry') and v.side = s.direction then 'video'
                             else 'idea' end kind,
                        case when dn.ts is not null and dn.ts > greatest(coalesce(a.ts, '-infinity'::timestamptz), coalesce(t.ts, '-infinity'::timestamptz)) then dn.ts
                             when a.ts is not null or t.ts is not null then coalesce(a.ts, t.ts)
                             when v.stance in ('live', 'entry') and v.side = s.direction then v.post_at
                             else null end rt_at,
                        v.stance v_stance, v.ts v_ts, v.link v_link, v.via v_via
                   from (select max(p.published_at) ts
                           from public.rsotc_posts p
                          where exists (select 1 from unnest(p.categories) c
                                         where lower(c) = any (array['active trades - short','active trades - long','long-term trades- active']))
                            and (p.guid = s.post_guid or (s.ticker = any (p.categories) and p.published_at >= s.first_seen - interval '1 day'))) a,
                        (select max(p.published_at) ts
                           from public.rsotc_posts p
                          where exists (select 1 from unnest(p.categories) c
                                         where lower(c) = any (array['long setups','short setups','long-term trades- setups']))
                            and (p.guid = s.post_guid or (s.ticker = any (p.categories) and p.published_at >= s.first_seen - interval '1 day'))) t,
                        (select max(p.published_at) ts
                           from public.rsotc_posts p
                          where exists (select 1 from unnest(p.categories) c
                                         where lower(c) = any (case when s.direction = 'short' then array['completed trades - short','long-term trades- completed']
                                                                    else array['completed trades - long','long-term trades- completed'] end))
                            and not exists (select 1 from unnest(p.categories) c
                                             where lower(c) = any (array['active trades - short','active trades - long','long-term trades- active','long setups','short setups','long-term trades- setups']))
                            and (p.guid = s.post_guid or (s.ticker = any (p.categories) and p.published_at >= s.first_seen - interval '1 day'))) dn
                   left join lateral (select vc.stance, vc.side, vc.post_at, vc.ts, vc.link, vc.via
                                        from vc where vc.ticker = s.ticker
                                       order by vc.post_at desc, vc.pos desc limit 1) v on true) q)
  )), '{}'::jsonb)
  from public.rsotc_setups s join h on h.id = s.id;
$fn$;
