-- Garmin history backfill state + overnight respiration (Jan 1 2027). Applied through the Supabase MCP.
-- garmin_daily itself was created earlier (one row per person per day, service role only).

create table if not exists public.garmin_backfill (
  owner        text primary key,
  next_to      date not null,
  empty_windows int not null default 0,
  done         boolean not null default false,
  oldest_day   date,
  days_saved   int not null default 0,
  lock_until   timestamptz,
  updated_at   timestamptz not null default now()
);
alter table public.garmin_backfill enable row level security;

create or replace function public.garmin_backfill_finish() returns void
language plpgsql security definer set search_path = public, cron as $$
begin
  perform cron.unschedule('garmin-backfill');
exception when others then
  null;
end $$;
revoke all on function public.garmin_backfill_finish() from public, anon, authenticated;
grant execute on function public.garmin_backfill_finish() to service_role;

alter table public.garmin_daily add column if not exists sleep_respiration numeric;

create or replace function public.garmin_fill_respiration() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.raw is not null and new.sleep_respiration is null then
    begin
      new.sleep_respiration := nullif(new.raw #>> '{sleep,averageRespirationValue}', '')::numeric;
    exception when others then
      new.sleep_respiration := null;
    end;
    if new.sleep_respiration is not null and new.sleep_respiration <= 0 then new.sleep_respiration := null; end if;
  end if;
  return new;
end $$;
revoke all on function public.garmin_fill_respiration() from public, anon, authenticated;

drop trigger if exists garmin_fill_respiration on public.garmin_daily;
create trigger garmin_fill_respiration before insert or update on public.garmin_daily
for each row execute function public.garmin_fill_respiration();

update public.garmin_daily set raw = raw where raw is not null and sleep_respiration is null;
