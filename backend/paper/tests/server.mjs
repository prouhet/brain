import http from "node:http";
globalThis.Deno = { env: { get: (k) => ({ BRIEF_PAGE_KEY: "testkey_testkey_testkey_1234", SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "y" })[k] }, serve: (h) => { globalThis.__handler = h; } };
await import("/tmp/papertest/index_bundle.ts");
const realNow = Date.now.bind(Date);
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString();
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/__time") { const ms = Number(JSON.parse(body).ms); Date.now = ms ? () => ms : realNow; res.end("ok"); return; }
  if (u.pathname === "/__db") { const t = JSON.parse(body).t; res.setHeader("content-type","application/json"); res.end(JSON.stringify(globalThis.__db.tables[t] || [])); return; }
  const r = await globalThis.__handler(new Request("http://x/paper" + u.search, { method: req.method, body: req.method === "GET" || req.method === "HEAD" ? undefined : body, headers: { "content-type": "application/json" } }));
  res.statusCode = r.status; r.headers.forEach((v, k) => res.setHeader(k, v)); res.end(await r.text());
}).listen(8787, "127.0.0.1", () => console.log("listening"));
