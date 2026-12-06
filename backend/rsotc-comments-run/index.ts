/**
 * rsotc-comments-run: keeps Randy Phinney's OWN comments under his Right Side of the Chart (RSOTC) posts in rsotc_comments.
 *
 * Why: Randy answers member questions in the comments of his Trading Desk posts and puts real trade information there
 * (new shorting zones, target hits, "an objective entry here", updated levels with a chart image). The member RSS feed does not carry
 * comments, so Act and the alerts task never saw them. Dave's Dec 6, 2026 plan, step 4: count Randy's comments as a source.
 *
 * Called by pg_cron (job "rsotc-comments-hourly") with header x-rsotc-key = vault secret rsotc_trigger_key, same as rsotc-feed-run.
 *  1. Takes the posts stored in rsotc_posts for the last WINDOW_DAYS days (post id = the number in the guid "...?p=225441").
 *  2. For each post asks the site's REST API for its comments: wp-json/wp/v2/comments?post=<id>&memberkey=<vault rsotc_member_key>.
 *     (The site-wide list without ?post= stops at Nov 23 and refuses ?author=, so it is always asked post by post.)
 *  3. Keeps only Randy's comments (author_name "rsotc") plus the first 500 characters of the comment he was answering.
 *     Other members' comments are never stored on their own.
 *  4. Inserts new ones; if Randy edited one (text changed) updates it and clears reviewed_at.
 * The weekday Claude task "RSOTC setup alerts" reads new rows (reviewed_at is null) next to the video chapter lines.
 *
 * Paid member content: it stays in Dave's own database (rsotc_comments is service-role only), never shared.
 * Query options: ?dry=1 reports without writing; ?days=N widens the window (default 10, max 60); ?post=<id> checks one post.
 * Created Dec 6 2026.
 */

const SB_URL = Deno.env.get("SUPABASE_URL") || "https://rzkrydqtgmuyeaipronh.supabase.co";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const COMMENTS_URL = "https://rightsideofthechart.com/wp-json/wp/v2/comments";
const MEDIA_URL = "https://rightsideofthechart.com/wp-json/wp/v2/media";
const WINDOW_DAYS = 10;
const MAX_POSTS = 40;
const PER_PAGE = 100;
const MAX_PAGES = 3;
const PARENT_CHARS = 500;
const PAUSE_MS = 250;

const SBH = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// deno-lint-ignore no-explicit-any
async function sb(path: string, opts: RequestInit = {}): Promise<any> {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...opts,
    headers: { ...SBH, ...((opts.headers as Record<string, string>) || {}) },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path.split("?")[0]}: HTTP ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function secret(name: string): Promise<string> {
  const v = await sb("rpc/rsotc_secret", { method: "POST", body: JSON.stringify({ p_name: name }) });
  return typeof v === "string" ? v : "";
}

function sameKey(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const ENT: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
};
function decode(s: string) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
function toText(html: string) {
  return decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\n• ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
// Chart images Randy attaches to a comment: uploaded files on his site, full-size version when both are present.
function imageUrls(html: string) {
  const all = [...html.matchAll(/https?:\/\/(?:www\.)?rightsideofthechart\.com\/wp-content\/uploads\/[^"'\s)<>]+?\.(?:webp|png|jpe?g|gif)/gi)]
    .map((m) => m[0]);
  const byBase = new Map<string, string>();
  for (const u of all) {
    const base = u.replace(/-\d+x\d+(?=\.\w+$)/, "");
    if (!byBase.has(base) || u === base) byBase.set(base, u);
  }
  return [...byBase.values()];
}
async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type WpComment = {
  id: number; post: number; parent: number; author?: number; author_name?: string;
  date_gmt?: string; content?: { rendered?: string }; link?: string; status?: string;
};

// Charts Randy attaches to a comment are NOT in the comment's rendered text (the site's comment-attachment plugin adds them on the page).
// They are in the media library, attached to the post, and uploaded in the same second as the comment, so they are matched by time.
type WpMedia = { id: number; date_gmt?: string; source_url?: string; post?: number };
async function postMedia(postId: number, memberKey: string): Promise<WpMedia[]> {
  try {
    const u = `${MEDIA_URL}?parent=${postId}&per_page=100&_fields=id,date_gmt,source_url,post&memberkey=${encodeURIComponent(memberKey)}`;
    const r = await fetch(u, { headers: { "User-Agent": "ReelCall RSOTC comment reader", Accept: "application/json" } });
    if (!r.ok) return [];
    const arr = await r.json();
    return Array.isArray(arr) ? arr : [];
  } catch (_e) { return []; }
}
const epoch = (s?: string) => (s ? Date.parse(`${s}Z`) / 1000 : NaN);
function commentImages(c: { date_gmt?: string }, html: string, media: WpMedia[]) {
  const t = epoch(c.date_gmt);
  const fromMedia = media.filter((m) => Math.abs(epoch(m.date_gmt) - t) <= 2).map((m) => String(m.source_url || "")).filter(Boolean);
  return [...new Set([...imageUrls(html), ...fromMedia])];
}

// All comments of one post (up to MAX_PAGES x PER_PAGE), oldest first. Throws with the HTTP status on a refusal.
async function postComments(postId: number, memberKey: string): Promise<WpComment[]> {
  const out: WpComment[] = [];
  let pages = 1;
  for (let page = 1; page <= pages && page <= MAX_PAGES; page++) {
    const u = `${COMMENTS_URL}?post=${postId}&per_page=${PER_PAGE}&page=${page}&orderby=date&order=asc` +
      `&_fields=id,post,parent,author,author_name,date_gmt,content,link,status&memberkey=${encodeURIComponent(memberKey)}`;
    const r = await fetch(u, { headers: { "User-Agent": "ReelCall RSOTC comment reader", Accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const arr = await r.json();
    if (!Array.isArray(arr)) throw new Error("not a list");
    out.push(...arr);
    pages = Number(r.headers.get("x-wp-totalpages") || "1") || 1;
    if (page < pages) await sleep(PAUSE_MS);
  }
  return out;
}

Deno.serve(async (req: Request) => {
  try {
    const url = new URL(req.url);
    const trigger = await secret("rsotc_trigger_key");
    if (!sameKey(req.headers.get("x-rsotc-key") || "", trigger)) return respond({ error: "unauthorized" }, 401);
    const dry = url.searchParams.get("dry") === "1";
    const days = Math.min(60, Math.max(1, Number(url.searchParams.get("days") ?? WINDOW_DAYS) || WINDOW_DAYS));
    const onlyPost = Number(url.searchParams.get("post") || 0) || null;

    const memberKey = await secret("rsotc_member_key");
    if (!memberKey) return respond({ error: "rsotc_member_key missing from vault" }, 500);

    const since = new Date(Date.now() - days * 86400000).toISOString();
    const posts: { guid: string; link: string; title: string; published_at: string }[] =
      (await sb(`rsotc_posts?select=guid,link,title,published_at&published_at=gte.${encodeURIComponent(since)}&order=published_at.desc&limit=${MAX_POSTS}`)) || [];
    const targets = posts
      .map((p) => ({ ...p, id: Number((p.guid.match(/[?&]p=(\d+)/) || [])[1] || 0) }))
      .filter((p) => p.id && (!onlyPost || p.id === onlyPost));

    const result = {
      dry, days, posts_checked: 0, posts_with_comments: 0, comments_seen: 0, randy_seen: 0,
      new_comments: 0, changed_comments: 0, images_updated: 0, errors: [] as string[], keyWarning: null as string | null,
    };
    let refused = 0;
    const now = new Date().toISOString();

    for (const p of targets) {
      let list: WpComment[];
      try {
        list = await postComments(p.id, memberKey);
      } catch (e) {
        const m = (e as Error).message;
        if (/HTTP 40[13]/.test(m)) refused++;
        result.errors.push(`post ${p.id}: ${m}`);
        continue;
      }
      result.posts_checked++;
      await sleep(PAUSE_MS);
      if (!list.length) continue;
      result.posts_with_comments++;
      result.comments_seen += list.length;

      const byId = new Map(list.map((c) => [c.id, c]));
      const mine = list.filter((c) => /^rsotc$/i.test(String(c.author_name || "")) && (!c.status || c.status === "approved"));
      result.randy_seen += mine.length;
      if (!mine.length) continue;
      const media = await postMedia(p.id, memberKey);
      await sleep(PAUSE_MS);

      const existing: { comment_id: number; content_hash: string; image_urls: string[] | null }[] =
        (await sb(`rsotc_comments?select=comment_id,content_hash,image_urls&post_id=eq.${p.id}`)) || [];
      const known = new Map(existing.map((e) => [Number(e.comment_id), e]));

      const fresh: Record<string, unknown>[] = [];
      for (const c of mine) {
        const html = String(c.content?.rendered ?? "");
        const text = toText(html);
        const imgs = commentImages(c, html, media);
        if (!text && !imgs.length) continue;
        const hash = await sha256(html);
        const parent = c.parent ? byId.get(c.parent) : undefined;
        const row = {
          comment_id: c.id,
          post_id: p.id,
          post_guid: p.guid,
          post_link: p.link,
          post_title: p.title,
          link: c.link ?? null,
          parent_id: c.parent || null,
          parent_author: parent ? String(parent.author_name || "") || null : null,
          parent_text: parent ? toText(String(parent.content?.rendered ?? "")).slice(0, PARENT_CHARS) || null : null,
          author_name: String(c.author_name),
          posted_at: c.date_gmt ? `${c.date_gmt}Z` : now,
          content_html: html,
          content_text: text,
          content_hash: hash,
          image_urls: imgs,
          fetched_at: now,
        };
        const prev = known.get(c.id);
        if (!prev) { fresh.push(row); result.new_comments++; }
        else if (prev.content_hash === hash) {
          // same text: only the attached charts may have been added or missed on an earlier run
          if ((prev.image_urls || []).join("|") !== imgs.join("|")) {
            result.images_updated++;
            if (!dry) {
              await sb(`rsotc_comments?comment_id=eq.${c.id}`, {
                method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ image_urls: imgs }),
              });
            }
          }
        } else {
          result.changed_comments++;
          if (!dry) {
            await sb(`rsotc_comments?comment_id=eq.${c.id}`, {
              method: "PATCH", headers: { Prefer: "return=minimal" },
              body: JSON.stringify({ ...row, comment_id: undefined, edited_at: now, reviewed_at: null }),
            });
          }
        }
      }
      if (!dry && fresh.length) {
        await sb("rsotc_comments?on_conflict=comment_id", {
          method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(fresh),
        });
      }
    }

    if (targets.length && refused === targets.length) {
      result.keyWarning = "The site refused every comments request (401/403). The member key may have been regenerated.";
    }
    return respond(result);
  } catch (err) {
    console.error("rsotc-comments-run", err);
    return respond({ error: (err as Error).message }, 500);
  }
});
