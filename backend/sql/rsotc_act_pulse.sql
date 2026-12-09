-- Is Act up to date with Randy? (Dec 8, 2026). Applied as migration rsotc_act_pulse.
-- Dave asked why Act didn't show "Randy's current discussions". The pipeline was fine; Randy had simply not posted since Mon Dec 7, but
-- Act never said so, so a quiet day looked like a broken page. This gives the page what it needs to say so:
--
--   rsotc_act_pulse(days) -> jsonb
--     newest_post        the latest post stored (title, published_at, link)
--     posts              posts from the last `days` days, newest first (max 12): title, link, published_at, video?, read? and the
--                        ticker tags on the post (his own category tags: BWB, $VIX, /ZW ...), so the page can show what he went over
--     last_feed_check    when the 30-minute feed job last ran (pg_cron), and last_comment_check for the hourly comments job
--     check_overdue      true when a check should have run in the last 90 minutes (the jobs only run 12:00-03:59 UTC) and has not
--     waiting            posts / comments from the last 3 days that the update task has not read yet, and how old the oldest is
--     setups_updated_at  the last time any setup row changed
-- Reads only; writes nothing. Security definer because it reads the cron schema; only the service role may call it.

create or replace function public.rsotc_act_pulse(days int default 5)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare
  d int := greatest(1, least(coalesce(days, 5), 30));
  hr int := extract(hour from (now() at time zone 'utc'))::int;
  in_window boolean := (hr >= 12 or hr <= 3);
  v_feed timestamptz; v_comm timestamptz;
  v_newest jsonb; v_posts jsonb; v_wp int; v_wc int; v_old timestamptz; v_setups timestamptz;
begin
  select max(r.start_time) into v_feed from cron.job_run_details r join cron.job j on j.jobid = r.jobid
   where j.jobname = 'rsotc-feed-every-30-min' and r.status = 'succeeded' and r.start_time > now() - interval '3 days';
  select max(r.start_time) into v_comm from cron.job_run_details r join cron.job j on j.jobid = r.jobid
   where j.jobname = 'rsotc-comments-hourly' and r.status = 'succeeded' and r.start_time > now() - interval '3 days';

  select jsonb_build_object('title', title, 'published_at', published_at, 'link', link)
    into v_newest from rsotc_posts order by published_at desc nulls last limit 1;

  select coalesce(jsonb_agg(x order by (x->>'published_at') desc), '[]'::jsonb) into v_posts from (
    select jsonb_build_object(
      'title', p.title, 'link', p.link, 'published_at', p.published_at,
      'video', coalesce(array_length(p.youtube_ids, 1), 0) > 0,
      'read', p.reviewed_at is not null,
      'tickers', coalesce((select jsonb_agg(c order by c) from unnest(p.categories) c where c ~ '^[$/]?[A-Z][A-Z0-9.]{0,5}$'), '[]'::jsonb)
    ) as x
    from rsotc_posts p where p.published_at > now() - make_interval(days => d)
    order by p.published_at desc limit 12
  ) q;

  select count(*), min(published_at) into v_wp, v_old from rsotc_posts
   where reviewed_at is null and published_at > now() - interval '3 days';
  select count(*) into v_wc from rsotc_comments where reviewed_at is null and posted_at > now() - interval '3 days';
  select max(updated_at) into v_setups from rsotc_setups;

  return jsonb_build_object(
    'now', now(),
    'newest_post', v_newest,
    'posts', v_posts,
    'last_feed_check', v_feed,
    'last_comment_check', v_comm,
    'check_overdue', in_window and (v_feed is null or v_feed < now() - interval '90 minutes'),
    'waiting', jsonb_build_object('posts', coalesce(v_wp, 0), 'comments', coalesce(v_wc, 0), 'oldest', v_old),
    'setups_updated_at', v_setups
  );
end
$fn$;

revoke all on function public.rsotc_act_pulse(int) from public, anon, authenticated;
grant execute on function public.rsotc_act_pulse(int) to service_role;
