# Paper tests

Not run by Supabase; run by hand on a workspace. They use hard-coded `/tmp/papertest` and `/home/claude/brain` paths, so copy them there (or edit the paths) first.

- `engine.test.mjs` (37 checks) and `tsp.test.mjs` (10): the pure order, trade, stats and TSP logic.
- `fakedb.mjs`: a small in-memory stand-in for the Supabase client.
- `integ.test.mjs` (11): the real `index.ts` against the fake database and real Yahoo data. Run with `NODE_USE_ENV_PROXY=1 node --experimental-strip-types integ.test.mjs`.
- `server.mjs`: serves the real function on 127.0.0.1:8787 with the fake database and a fake clock (`/__time`), for the page test.
- `test_paper.py` (36 checks, Playwright): the whole page against that server, at phone width light and dark and at 900 wide.
