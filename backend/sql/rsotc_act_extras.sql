-- rsotc_act_extras(prices, only_ids): what the Act page and the insights function need beside the board, per setup id.
-- Applied as migrations rsotc_act_extras, rsotc_act_extras_randy_label and rsotc_act_extras_completed. This file is the current definition.
--   first / last  the day Randy first called the setup and the day he last touched it (from its history)
--   ladder        the price-line text from rsotc_ladder
--   read          Jev's label for his latest note (table rsotc_setup_reads); `current` is false once the setup has changed since
--   rt            how Randy's own site files the setup. Category names and a date only, never any post text.
--                   active  the setup's source post, or a later post tagged with its ticker, is under Active Trades (Short, Long, Long-term)
--                   setup   same, but only under his Long / Short / Long-term Setups lists
--                   idea    neither: a video or weekly-list mention. Act leaves these out.
--                   done    the latest such post is under Completed Trades (direction-matched) and NOT also under Active Trades or the setups
--                           lists. Randy files a target-hit post under both Active and Completed while the trade runs and moves it to Completed
--                           only when the trade is over, so Completed-only means finished. Act leaves these out.
--                 Ticker tags are matched only for posts published since the setup was first seen (minus a day), so an old closed trade of the
--                 same ticker never marks a newer one.
create or replace function public.rsotc_act_extras(prices jsonb default '{}'::jsonb, only_ids uuid[] default null)
returns jsonb language sql stable set search_path = public as $fn$
  with h as (
    select s.id,
           case when jsonb_typeof(s.history) = 'array' then s.history else '[]'::jsonb end hist
      from public.rsotc_setups s
     where only_ids is null or s.id = any(only_ids)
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
    'rt',    (select jsonb_build_object(
                       'kind', case when dn.ts is not null and dn.ts > greatest(coalesce(a.ts, '-infinity'::timestamptz), coalesce(t.ts, '-infinity'::timestamptz)) then 'done'
                                    when a.ts is not null then 'active'
                                    when t.ts is not null then 'setup'
                                    else 'idea' end,
                       'at',   to_char((case when dn.ts is not null and dn.ts > greatest(coalesce(a.ts, '-infinity'::timestamptz), coalesce(t.ts, '-infinity'::timestamptz)) then dn.ts
                                             else coalesce(a.ts, t.ts) end) at time zone 'America/Chicago', 'YYYY-MM-DD'))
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
                         and (p.guid = s.post_guid or (s.ticker = any (p.categories) and p.published_at >= s.first_seen - interval '1 day'))) dn)
  )), '{}'::jsonb)
  from public.rsotc_setups s join h on h.id = s.id;
$fn$;
