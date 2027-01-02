# Brain backend (Supabase edge functions)

The server side of the pages in this repo (`brief.html`, `act.html`, `gems.html`). Each folder is one Supabase
edge function, written for Deno. This is a **backup and a place to read the code**, not something GitHub Pages runs.
Functions are deployed to the Brain's Supabase project by pasting the files in (dashboard or MCP) or with the CLI.

## What each function does

| Folder | What it does | Files |
|---|---|---|
| `morning-brief` | The 5:30 AM brief: picks and ranks the day, emails it, and serves the brief page its data (check off, add, move, snooze, Drop filtering) | `index.ts` |
| `morning-email` | What the 5:30 AM job now calls (since Nov 26). Asks `morning-brief` to build the brief without emailing it, adds a Calm-style top (Open today's page button, Pinned, each project's next task, quick wins, coming up), and sends the email. Falls back to the plain `morning-brief` email if anything fails | `index.ts`, `top.ts` |
| `brief-pastdue` | The "Past due" review on the brief: keep, snooze, drop, undo | `index.ts` |
| `brief-markets` | The Markets cards: TSP brief, Hard Asset brief, RSOTC card, and the "by bet" view | `index.ts`, `board.ts`, `bets.ts`, `parse.ts` |
| `fitness-history` | Read-only feed of the saved workout logs, for the exercise list on the brief's workout card and the progress page (`workout.html`) | `index.ts` |
| `brief-fromdoreen` | The "From Doreen" hand-off lane (accept, push back, done) | `index.ts`, `handoff.ts` |
| `brief-videos` | Saved-videos card: turns what he watched into tasks and filing suggestions | `index.ts` |
| `brief-ask` | The "Ask the Brain" box on the brief | `index.ts` |
| `brief-lanes` | The Calm view: projects with gates, quick wins, thank-yous, coming up, categories, Sunday view; and grouping new items into a project (`suggest`, `group`, `ungroup`); checking off one round of a repeating project task (`cycle`) | `index.ts`, `lanes.ts`, `focus.ts` |
| `brief-focus` | Pinned and Your day (focus) cards | `index.ts`, `focus.ts` |
| `hn-gems` | Hacker News "Overlooked gems" tool behind `gems.html` | `index.ts`, `hn.ts`, `search.ts`, `taste.ts`, `topics.ts` |
| `rsotc-act` | The Act page: RSOTC setups, size, ETF stand-ins | `index.ts`, `quotes.ts`, `size.ts`, `vehicles.ts` |
| `insights` | The AI read on two pages: "Today's read" on Act (shortlist, three sorting rules, step plan and what changed, all worked out in code from the Act board; a short written read that is checked so it never picks a setup or predicts a price) and "Your briefing" on Gems (a synopsis of the posts on screen, points worth knowing, and links to the ones to open in full). Act is "fresh first" (v1.4): setups Randy hasn't updated in 2+ weeks, or whose note Jev reads as played out or off (table `rsotc_setup_reads`), are counted apart and left out of the shortlists and the read. Act lists and counts only Randy's own trades (v1.7): things he only mentioned in passing (a view in a video, a comment or his weekly list) are left out, not deleted, and counted in `counts.ideas` outside `counts.total`. v1.8 lifts one case: a setup he calls a live trade, or offers an objective entry on, in a video or in one of his own Trading Desk comments (since Dec 6) but has not filed on his site yet stays in as `kind: video` (`counts.video`; `rt.via` says `video` or `comment`; tagged "From his video" or "From his comment" on the page; SQL in `backend/sql/rsotc_video_calls.sql`, which sorts each chapter line of the last 14 days, and `backend/sql/rsotc_comment_calls.sql`, a plainer word-matching sorter for comment sentences); `rsotc_act_extras` (SQL in `backend/sql/rsotc_act_extras.sql`) returns a per-setup `rt` label (category and date only) that both the page and this function use. A trade Randy has moved to Completed Trades (and not also under Active Trades, since he files target-hit posts under both while a trade runs) is left out too, counted in `counts.done`. v1.9: a ready setup Randy is already in (a target marked hit, or the price 3% or more past his entry on the profit side) is counted in `counts.running`, kept out of `counts.ready`, the shortlists and the ready rows (a price past its stop or next target still shows under Heads up), and shown on Act in its own "Already running" group; reward vs. risk and stop size are measured from the price once it is past his entry (`from_price` on each row), not from his entry. The page runs the same rule (`runOf` in `act.html`). Never changes a task, setup, plan or saved post | `index.ts`, `insight.ts` |
| `paper` | The Paper page (`paper.html`): a fictional $30,000 practice account that behaves like a Schwab cash account (shares and ETFs only, no margin, no short selling), plus a fictional TSP sleeve. Everything is simulated from Yahoo 5-minute bars each time it is called (no cron): market, limit, stop and stop-limit orders, Day/GTC, bracket (buy + stop + target) and OCO sells, change/cancel, cash and share reservation. Records the discipline of every trade (stop set and kept, sized by the 1% rule, entry within 1% of Randy's, exit planned), R-multiples, stats, a "ready for real money?" checklist and a lessons log. It never places a real order and never touches a real account. Actions (POST, `?key=`): `state`, `quote`, `quotes` (up to 8 symbols: price, today's and 3-day change, 3-day range), `preview`, `place`, `cancel`, `change`, `lesson`, `rules`, `reset` (needs confirm `RESET`), `tsp`, `tsp_setup`, `tsp_move`, `tsp_cancel`. Tables `paper_*` (SQL in `backend/sql/paper.sql`; RLS on with no policies, service role only). Deploy limit: the deploy tool takes at most 64 KB of files in one call, so the function is deployed as ONE esbuild bundle made by `backend/paper/build.sh` (not the four source files) | `index.ts`, `engine.ts`, `bars.ts`, `tsp.ts`, `build.sh` |
| `rsotc-ladders` | Small helper for Act: Randy's stop/entry/T1-T3 line and the date he first called each setup | `index.ts` |
| `rsotc-pulse` | Small helper for Act: "Randy's latest" strip (his newest post, when the 30-minute feed check last ran, anything of his still waiting to be read, and the tickers he tagged on each recent post) so a quiet day doesn't look like a broken page | `index.ts` |
| `rsotc-vol` | Small helper for Act's "As an option" box: how much a plain stock or ETF has really been moving (realized volatility, last 20 and last 60 trading days, % a year) from Yahoo's daily closes, so the page can set it beside the IV Dave types and beside Randy's stop (a typical day = rv20 ÷ √252). Read-only, kept 6 hours per ticker, up to 20 tickers a call, futures and indexes skipped; a bar that drops to a third or doubles gives no number. Past movement only: no forecast, no pick | `index.ts`, `vol.ts` |
| `rsotc-comments-run` | Saves Randy's own Trading Desk comments (account `rsotc`) into `rsotc_comments`: his replies under the posts of the last 10 days, the comment he answered (500 characters), and the chart images he attached (WordPress keeps those in the media library, so they are matched to the comment by time). Run hourly at :17 by pg_cron (job `rsotc-comments-hourly`) with the `x-rsotc-key` header from Vault `rsotc_trigger_key`; it reads the site with the member key from Vault `rsotc_member_key`. `?dry=1` shows what it would do, `?days=N` and `?post=<id>` narrow it. Edited comments come back with `reviewed_at` null. The RSOTC setup alerts task reads the new rows (the table is service-role only) | `index.ts` |

All of them are `verify_jwt = false` and check a `?key=` value against the `BRIEF_PAGE_KEY` secret instead.

## Secrets and settings

No secrets are in this repo. They live in Supabase, under the project's function secrets:

- everywhere: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BRIEF_PAGE_KEY` (optional `BRIEF_OWNER`, default `dave`)
- AI calls (`morning-brief`, `brief-ask`, `brief-videos`): `ANTHROPIC_API_KEY`, `BRIEF_MODEL`, `ASK_MODEL`, `OPENROUTER_API_KEY`
- `morning-brief` only: `BRIEF_TO`, `BRIEF_PAGE_URL`, `BRIEF_TRIGGER_KEY`, `RECAP_TRIGGER_KEY`, `GCAL_ICS_URL`, `JEV_API_KEY`, `JEV_API_URL`, `JEV_MODEL`, `POSTMARK_SERVER_TOKEN`
- `morning-email` uses the same project secrets (`BRIEF_TRIGGER_KEY`, `BRIEF_PAGE_KEY`, `POSTMARK_SERVER_TOKEN`, optional `BRIEF_TO`, `BRIEF_PAGE_URL`)
- `brief-markets` only: `DIDS_ADMIN_URL`

## Differences from what is deployed

Five lines were changed or blanked here because this repo is public. The deployed functions keep the real values.

1. `brief-markets/index.ts`: the default for `DIDS_ADMIN_URL` is empty (the real admin link is a private URL).
2. `morning-brief/index.ts`: the default for `BRIEF_TO` is empty (the deployed copy has the real address as its default).
3. `brief-lanes/lanes.ts`: the category guess for "health" uses a short generic word list. The deployed one also has condition-specific words.
4. `brief-videos/index.ts`: the `PROFILE` paragraph that tells the AI about the owner and his projects is replaced by a placeholder.
5. `morning-email/index.ts`: the default for `BRIEF_TO` is empty (same as `morning-brief`; the deployed copy has the real address).

## The 5:30 AM email

The cron job named `morning-brief` (pg_cron job 2, `30 11 * * *`) calls **`morning-email`** since Nov 26, 2026. It used to call
`morning-brief` directly; `morning-brief` is unchanged and still builds the brief and serves the page. To go back to the old
email, point the job at `morning-brief` again: `select cron.alter_job(job_id := 2, command := $$ select net.http_post(url :=
'https://<project>.supabase.co/functions/v1/morning-brief?key=' || (select decrypted_secret from vault.decrypted_secrets where
name = 'brief_trigger_key'), headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 120000); $$);`
`morning-email` can also be called with `dry=1` (skips `morning-brief`, uses a stand-in email, returns the HTML and sends nothing)
to check the new top against the live lists. Its helper `top.ts` is pure (no network) and has tests in the build workspace.

Also, a few deployed functions carry shorter header comments than the files here (the code is the same): `brief-lanes`
(which also bundles a trimmed `focus.ts` with only the helpers it uses) and `rsotc-ladders`. `morning-brief` was
byte-identical to the deployed copy (v37) before the changes above.

## Deploying

With the Supabase CLI, from this folder: `supabase functions deploy <folder> --no-verify-jwt --project-ref <your project ref>`.
Without it: paste each file of the folder into a function with the same name in the dashboard (the entry point is `index.ts`).
Put the real values back for the four lines above first, or set the secrets and let the code read them.

## Not here

- The database: tables and SQL functions these use (`thoughts`, `market_briefs`, `brief_state`, `rsotc_setups`, `rsotc_posts`, `rsotc_comments`, `rsotc_my_trades`,
  `hn_gems`, `act_plans`, `act_settings`, `daily_briefs`, `fitness_logs`, `video_digest`, `youtube_videos`; functions `rsotc_board`, `rsotc_act_extras`, `rsotc_video_calls`, `rsotc_comment_calls`, `rsotc_act_pulse`,
  `rsotc_act_etf_ladders`, `match_thoughts`) live in Supabase and are not dumped here.
- The test suites and real-data fixtures (they hold real task and trade rows).
- Older, unrelated functions in the same project (`open-brain-mcp`, `notes-api`, the transcript and video ones, and so on).
- Two temporary test copies, `brief-focus-test` and `brief-lanes-test`. They were deleted from Supabase on Nov 23, 2026.
- `brain-priorities` and `quick-capture` (the old Priorities and Capture pages' functions) were also deleted from Supabase on Nov 23, 2026, after the two pages were removed. Their source was not kept here.
