// page-review: lets people signed in with GitHub point at parts of a page and leave comments,
// and lets the site owner see them all together and turn groups of them into GitHub issues.
//
// Files in public/ (review.js, dashboard.html, index.html) are served as they are. This Worker
// answers everything else:
//
// Sign-in (a full-page round trip through GitHub, then back to the page the reader was on):
//   GET  /auth/login?return=URL[&owner=1]  -> to GitHub. owner=1 also asks for permission to open
//                                             issues in public repos (used by the dashboard).
//   GET  /auth/callback                    -> back from GitHub; sends the reader to return URL
//                                             with ?prv_code=... added.
//   POST /auth/exchange {code}             -> { token, user }. The page keeps the token.
//   POST /auth/logout
//   GET  /auth/dev?login=NAME&return=URL   -> signs in as anyone, only on localhost with DEV_AUTH=1.
//
// Reviewers (Authorization: Bearer TOKEN where signed in):
//   GET    /api/page?site=&page=  -> { presets, me, share, comments }
//   POST   /api/comments          -> body { site, page, url, pageTitle, section, anchor, blockKey,
//                                     label, kudos, feedback, note }; responds { comment }
//   DELETE /api/comments/ID       -> your own comment (the owner can delete any)
//   GET    /api/book?site=        -> { me, chapters: { PAGE: { status, reviewers, accuracy, pedagogy } } }
//                                    for books that release chapters one at a time. The owner also gets who.
//   POST   /api/reviews           -> { site, page, accuracy, pedagogy }: "I've reviewed this chapter"
//   POST   /api/reviews/undo      -> { site, page }: takes that back
//
// The owner only:
//   GET  /api/dashboard           -> { presets, me, share, canMakeIssues, comments, users }
//   POST /api/settings            -> { share: true|false }: may reviewers see each other's comments
//   POST /api/moderate            -> { action: "clear"|"block"|"unblock", login }
//   POST /api/comments/delete     -> { ids }: deletes those comments at once; responds { deleted }
//   POST /api/book/status         -> { site, page, status: "draft"|"review" }: releases a chapter, or takes it back
//   POST /api/issues              -> { repo, title, body, ids }: opens an issue, links the comments
//   POST /api/issues/refresh      -> checks linked issues for being closed (also runs hourly)

import { KUDOS, FEEDBACK } from "./presets.js";

const DAY = 24 * 60 * 60 * 1000;
const SESSION_LIFETIME = 90 * DAY;
const STATE_LIFETIME = 15 * 60 * 1000;
const CODE_LIFETIME = 2 * 60 * 1000;
const RATE_WINDOW = 10 * 60 * 1000;
const RATE_LIMIT = 40; // comments per person per RATE_WINDOW
const KUDOS_IDS = new Set(KUDOS.map((k) => k.id));
const FEEDBACK_IDS = new Set(FEEDBACK.map((f) => f.id));
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Values pasted into the Cloudflare dashboard often pick up spaces at either end.
const clientId = (env) => (env.GITHUB_CLIENT_ID || "").trim();
const clientSecret = (env) => (env.GITHUB_CLIENT_SECRET || "").trim();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env, url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
      const response = await route(request, env, url);
      for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
      return response;
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e.stack || e);
      return json({ ok: false, error: status === 500 ? "Something went wrong on the server." : e.message }, status, cors);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshIssues(env));
  },
};

async function route(request, env, url) {
  const { pathname } = url;
  const method = request.method;
  if (pathname === "/auth/login" && method === "GET") return authLogin(env, url);
  if (pathname === "/auth/callback" && method === "GET") return authCallback(env, url);
  if (pathname === "/auth/dev" && method === "GET") return authDev(env, url);
  if (pathname === "/auth/exchange" && method === "POST") return authExchange(request, env);
  if (pathname === "/auth/logout" && method === "POST") return authLogout(request, env);

  if (pathname === "/api/page" && method === "GET") return getPage(request, env, url);
  if (pathname === "/api/comments" && method === "POST") return postComment(request, env, url);
  const del = pathname.match(/^\/api\/comments\/([\w-]+)$/);
  if (del && method === "DELETE") return deleteComment(request, env, del[1]);

  if (pathname === "/api/book" && method === "GET") return getBook(request, env, url);
  if (pathname === "/api/book/status" && method === "POST") return postStatus(request, env);
  if (pathname === "/api/reviews" && method === "POST") return postReview(request, env);
  if (pathname === "/api/reviews/undo" && method === "POST") return undoReview(request, env);

  if (pathname === "/api/dashboard" && method === "GET") return getDashboard(request, env);
  if (pathname === "/api/settings" && method === "POST") return postSettings(request, env);
  if (pathname === "/api/moderate" && method === "POST") return postModerate(request, env);
  if (pathname === "/api/comments/delete" && method === "POST") return deleteComments(request, env);
  if (pathname === "/api/issues" && method === "POST") return postIssue(request, env, url);
  if (pathname === "/api/issues/refresh" && method === "POST") {
    await requireOwner(request, env);
    return json({ ok: true, ...(await refreshIssues(env)) });
  }
  if (env.ASSETS) return env.ASSETS.fetch(request);
  throw new HttpError(404, "Not found.");
}

// ---------- origins and responses ----------

function allowedOrigins(env, url) {
  const list = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  list.push(url.origin); // the dashboard
  return list;
}

function corsHeaders(request, env, url) {
  const origin = request.headers.get("Origin");
  if (!origin || !allowedOrigins(env, url).includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function checkReturnUrl(env, url, value) {
  let target;
  try {
    target = new URL(value);
  } catch {
    throw new HttpError(400, "That return address isn't a URL.");
  }
  if (!allowedOrigins(env, url).includes(target.origin)) {
    throw new HttpError(400, "This site isn't set up to use page-review. Add its origin to ALLOWED_ORIGINS.");
  }
  return target;
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "The request body isn't JSON.");
  }
}

// ---------- tokens ----------

function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The owner's GitHub token is stored encrypted with a key derived from the OAuth client secret.
async function tokenKey(env) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(clientSecret(env) || "dev"), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(16), info: new TextEncoder().encode("page-review gh_token") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

async function encryptToken(env, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(env), new TextEncoder().encode(token));
  const all = new Uint8Array(12 + sealed.byteLength);
  all.set(iv);
  all.set(new Uint8Array(sealed), 12);
  return btoa(String.fromCharCode(...all));
}

async function decryptToken(env, stored) {
  const all = Uint8Array.from(atob(stored), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await tokenKey(env), all.slice(12));
  return new TextDecoder().decode(plain);
}

// ---------- sign-in ----------

function isOwner(env, login) {
  return !!login && login.toLowerCase() === (env.OWNER_LOGIN || "").toLowerCase();
}

function isLocalDev(env, url) {
  return env.DEV_AUTH === "1" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

async function authLogin(env, url) {
  const target = checkReturnUrl(env, url, url.searchParams.get("return") || "");
  const owner = url.searchParams.get("owner") === "1";
  if (!clientId(env)) throw new HttpError(500, "GITHUB_CLIENT_ID isn't set.");
  const state = randomToken(18);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_temp WHERE created < ?").bind(now - STATE_LIFETIME),
    env.DB.prepare("INSERT INTO auth_temp (key, kind, data, created) VALUES (?, 'state', ?, ?)")
      .bind(state, JSON.stringify({ ret: target.href, owner }), now),
  ]);
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", clientId(env));
  gh.searchParams.set("redirect_uri", `${url.origin}/auth/callback`);
  gh.searchParams.set("state", state);
  gh.searchParams.set("scope", owner ? "public_repo" : "");
  return Response.redirect(gh.href, 302);
}

async function authCallback(env, url) {
  const state = url.searchParams.get("state") || "";
  const row = await env.DB.prepare("SELECT data, created FROM auth_temp WHERE key = ? AND kind = 'state'").bind(state).first();
  if (!row || Date.now() - row.created > STATE_LIFETIME) {
    return messagePage("That sign-in link has expired. Go back to the page and try signing in again.", 400);
  }
  await env.DB.prepare("DELETE FROM auth_temp WHERE key = ?").bind(state).run();
  const { ret, owner } = JSON.parse(row.data);
  if (url.searchParams.get("error")) return Response.redirect(ret, 302); // they said no on GitHub

  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId(env),
      client_secret: clientSecret(env),
      code: url.searchParams.get("code"),
      redirect_uri: `${url.origin}/auth/callback`,
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token) return messagePage("GitHub didn't let us sign you in. Go back to the page and try again.", 400);

  const user = await github(tokenData.access_token, "GET", "/user");
  const keepToken = owner && isOwner(env, user.login) && (tokenData.scope || "").split(",").includes("public_repo");
  const code = await startSession(env, { login: user.login, name: user.name, avatar: user.avatar_url }, keepToken ? tokenData.access_token : null);
  return redirectWithCode(ret, code);
}

async function authDev(env, url) {
  if (!isLocalDev(env, url)) throw new HttpError(404, "Not found.");
  const target = checkReturnUrl(env, url, url.searchParams.get("return") || "");
  const login = (url.searchParams.get("login") || "reviewer").replace(/[^\w-]/g, "").slice(0, 39) || "reviewer";
  const code = await startSession(env, { login, name: login, avatar: `https://github.com/${login}.png?size=80` }, null);
  return redirectWithCode(target.href, code);
}

async function startSession(env, user, ghToken) {
  const now = Date.now();
  const token = randomToken();
  const code = randomToken(18);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (login, name, avatar, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (login) DO UPDATE SET name = excluded.name, avatar = excluded.avatar, last_seen = excluded.last_seen`,
    ).bind(user.login, user.name || null, user.avatar || null, now, now),
    env.DB.prepare("DELETE FROM sessions WHERE expires < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, login, created, expires, gh_token) VALUES (?, ?, ?, ?, ?)")
      .bind(await sha256(token), user.login, now, now + SESSION_LIFETIME, ghToken ? await encryptToken(env, ghToken) : null),
    env.DB.prepare("DELETE FROM auth_temp WHERE created < ?").bind(now - STATE_LIFETIME),
    env.DB.prepare("INSERT INTO auth_temp (key, kind, data, created) VALUES (?, 'code', ?, ?)")
      .bind(code, JSON.stringify({ token }), now),
  ]);
  return code;
}

function redirectWithCode(ret, code) {
  const target = new URL(ret);
  target.searchParams.set("prv_code", code);
  return Response.redirect(target.href, 302);
}

async function authExchange(request, env) {
  const { code } = await body(request);
  const row = await env.DB.prepare("SELECT data, created FROM auth_temp WHERE key = ? AND kind = 'code'").bind(String(code || "")).first();
  if (!row || Date.now() - row.created > CODE_LIFETIME) throw new HttpError(400, "That sign-in has expired. Please sign in again.");
  await env.DB.prepare("DELETE FROM auth_temp WHERE key = ?").bind(String(code)).run();
  const { token } = JSON.parse(row.data);
  const session = await sessionFor(env, token);
  return json({ ok: true, token, user: session && userJson(env, session) });
}

async function authLogout(request, env) {
  const token = bearer(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true });
}

function messagePage(message, status) {
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>page-review</title>
<body style="font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1rem">
<p>${message}</p></body>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ---------- sessions ----------

function bearer(request) {
  const h = request.headers.get("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

async function sessionFor(env, token) {
  if (!token) return null;
  return env.DB.prepare(
    `SELECT s.login, s.gh_token, u.name, u.avatar, u.blocked, u.accuracy, u.pedagogy FROM sessions s JOIN users u ON u.login = s.login
     WHERE s.token_hash = ? AND s.expires > ?`,
  ).bind(await sha256(token), Date.now()).first();
}

async function currentUser(request, env) {
  return sessionFor(env, bearer(request));
}

async function requireUser(request, env) {
  const s = await currentUser(request, env);
  if (!s) throw new HttpError(401, "Please sign in with GitHub first.");
  return s;
}

async function requireOwner(request, env) {
  const s = await requireUser(request, env);
  if (!isOwner(env, s.login)) throw new HttpError(403, "Only the site owner can do that.");
  return s;
}

function userJson(env, s) {
  return { login: s.login, name: s.name, avatar: s.avatar, owner: isOwner(env, s.login), blocked: !!s.blocked };
}

// ---------- comments ----------

async function getShare(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'share'").first();
  return !row || row.value === "1";
}

function commentJson(row, me) {
  return {
    id: row.id,
    created: row.created,
    login: row.login,
    avatar: row.avatar,
    mine: !!me && row.login === me.login,
    site: row.site,
    page: row.page,
    url: row.url,
    pageTitle: row.page_title,
    section: row.section,
    anchor: JSON.parse(row.anchor),
    blockKey: row.block_key,
    label: row.label,
    kudos: JSON.parse(row.kudos),
    feedback: JSON.parse(row.feedback),
    note: row.note,
    issue: row.issue_number ? { repo: row.issue_repo, number: row.issue_number, state: row.issue_state } : null,
  };
}

const COMMENT_SELECT = "SELECT c.*, u.avatar FROM comments c LEFT JOIN users u ON u.login = c.login";

async function getPage(request, env, url) {
  const site = url.searchParams.get("site") || "";
  const page = url.searchParams.get("page") || "";
  const me = await currentUser(request, env);
  const share = await getShare(env);
  const owner = me && isOwner(env, me.login);
  let comments = [];
  if (me) {
    const query = owner || share
      ? env.DB.prepare(`${COMMENT_SELECT} WHERE c.site = ? AND c.page = ? ORDER BY c.created`).bind(site, page)
      : env.DB.prepare(`${COMMENT_SELECT} WHERE c.site = ? AND c.page = ? AND c.login = ? ORDER BY c.created`).bind(site, page, me.login);
    comments = (await query.all()).results.map((r) => commentJson(r, me));
  }
  return json({
    ok: true, presets: { kudos: KUDOS, feedback: FEEDBACK }, me: me && userJson(env, me), share, comments,
    chapter: await chapterFor(env, site, page, me),
  });
}

function text(value, max) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, max) : null;
}

async function postComment(request, env, url) {
  const me = await requireUser(request, env);
  if (me.blocked) throw new HttpError(403, "Commenting is turned off for this account.");
  const b = await body(request);

  const site = text(b.site, 140);
  if (!site || !REPO_RE.test(site)) throw new HttpError(400, "The page didn't say which repo it belongs to.");
  const page = text(b.page, 400);
  if (!page) throw new HttpError(400, "The page didn't say which page this is.");
  let pageUrl;
  try {
    pageUrl = new URL(b.url);
  } catch {
    throw new HttpError(400, "The page address is missing.");
  }
  if (!allowedOrigins(env, url).includes(pageUrl.origin)) throw new HttpError(400, "This site isn't set up to use page-review.");
  const anchor = JSON.stringify(b.anchor ?? null);
  if (!b.anchor || typeof b.anchor !== "object" || anchor.length > 6000) throw new HttpError(400, "The spot you picked couldn't be saved.");
  const blockKey = text(b.blockKey, 600) || "page";
  const kudos = [...new Set(Array.isArray(b.kudos) ? b.kudos : [])].filter((k) => KUDOS_IDS.has(k));
  const feedback = [...new Set(Array.isArray(b.feedback) ? b.feedback : [])].filter((f) => FEEDBACK_IDS.has(f));
  const note = text(b.note, 4000);
  if (!kudos.length && !feedback.length && !note) throw new HttpError(400, "Pick a button or write a note first.");

  const now = Date.now();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE login = ? AND created > ?").bind(me.login, now - RATE_WINDOW).first();
  if (recent.n >= RATE_LIMIT) throw new HttpError(429, "That's a lot of comments in a few minutes. Please wait a little and try again.");

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO comments (id, created, login, site, page, url, page_title, section, anchor, block_key, label, kudos, feedback, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, now, me.login, site, page, pageUrl.href.slice(0, 1000), text(b.pageTitle, 300), text(b.section, 300), anchor,
    blockKey, text(b.label, 400), JSON.stringify(kudos), JSON.stringify(feedback), note).run();
  const row = await env.DB.prepare(`${COMMENT_SELECT} WHERE c.id = ?`).bind(id).first();
  return json({ ok: true, comment: commentJson(row, me) });
}

async function deleteComment(request, env, id) {
  const me = await requireUser(request, env);
  const row = await env.DB.prepare("SELECT login FROM comments WHERE id = ?").bind(id).first();
  if (!row) return json({ ok: true });
  if (row.login !== me.login && !isOwner(env, me.login)) throw new HttpError(403, "You can only delete your own comments.");
  await env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

// ---------- books: releasing chapters, and who has reviewed them ----------

// Comments use the whole address (/my-book/#heaps); chapters use the part after the #.
const chapterName = (page) => page.slice(page.indexOf("#") + 1);

// What the review panel needs to offer "I've reviewed this chapter". Null unless the chapter is released.
async function chapterFor(env, site, page, me) {
  const name = chapterName(page);
  const row = await env.DB.prepare("SELECT status FROM chapters WHERE site = ? AND page = ?").bind(site, name).first();
  if (!row || row.status !== "review") return null;
  const mine = me && await env.DB.prepare("SELECT accuracy, pedagogy FROM reviews WHERE site = ? AND page = ? AND login = ?")
    .bind(site, name, me.login).first();
  const roles = mine || me;
  return { page: name, reviewed: !!mine, accuracy: !!roles?.accuracy, pedagogy: !!roles?.pedagogy };
}

async function getBook(request, env, url) {
  const site = url.searchParams.get("site") || "";
  const me = await currentUser(request, env);
  const owner = !!me && isOwner(env, me.login);
  const [status, reviews] = await env.DB.batch([
    env.DB.prepare("SELECT page, status FROM chapters WHERE site = ?").bind(site),
    env.DB.prepare(
      `SELECT r.page, r.login, r.accuracy, r.pedagogy FROM reviews r JOIN users u ON u.login = r.login
       WHERE r.site = ? AND u.blocked = 0 ORDER BY r.created`,
    ).bind(site),
  ]);
  const chapters = {};
  for (const r of status.results) {
    chapters[r.page] = { status: r.status, reviewers: 0, accuracy: 0, pedagogy: 0, ...(owner ? { who: [] } : {}) };
  }
  for (const r of reviews.results) {
    const c = chapters[r.page];
    if (!c || isOwner(env, r.login)) continue;
    c.reviewers += 1;
    c.accuracy += r.accuracy;
    c.pedagogy += r.pedagogy;
    if (owner) c.who.push({ login: r.login, accuracy: !!r.accuracy, pedagogy: !!r.pedagogy });
  }
  return json({ ok: true, me: me && userJson(env, me), chapters });
}

function sitePage(b) {
  const site = text(b.site, 140);
  const page = text(b.page, 200);
  if (!site || !REPO_RE.test(site) || !page) throw new HttpError(400, "Say which chapter of which site.");
  return { site, page };
}

async function postStatus(request, env) {
  await requireOwner(request, env);
  const b = await body(request);
  const { site, page } = sitePage(b);
  if (b.status !== "draft" && b.status !== "review") throw new HttpError(400, "A chapter is either a draft or out for review.");
  await env.DB.prepare(
    `INSERT INTO chapters (site, page, status, changed) VALUES (?, ?, ?, ?)
     ON CONFLICT (site, page) DO UPDATE SET status = excluded.status, changed = excluded.changed`,
  ).bind(site, page, b.status, Date.now()).run();
  return json({ ok: true, status: b.status });
}

async function postReview(request, env) {
  const me = await requireUser(request, env);
  if (me.blocked) throw new HttpError(403, "Reviewing is turned off for this account.");
  if (isOwner(env, me.login)) throw new HttpError(400, "These counts are for outside reviewers, so yours isn't added.");
  const b = await body(request);
  const { site, page } = sitePage(b);
  const accuracy = b.accuracy === true ? 1 : 0;
  const pedagogy = b.pedagogy === true ? 1 : 0;
  if (!accuracy && !pedagogy) throw new HttpError(400, "Pick accuracy, pedagogy or both first.");
  const row = await env.DB.prepare("SELECT status FROM chapters WHERE site = ? AND page = ?").bind(site, page).first();
  if (!row || row.status !== "review") throw new HttpError(400, "This chapter isn't out for review yet.");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reviews (site, page, login, accuracy, pedagogy, created) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (site, page, login) DO UPDATE SET accuracy = excluded.accuracy, pedagogy = excluded.pedagogy, created = excluded.created`,
    ).bind(site, page, me.login, accuracy, pedagogy, Date.now()),
    env.DB.prepare("UPDATE users SET accuracy = ?, pedagogy = ? WHERE login = ?").bind(accuracy, pedagogy, me.login),
  ]);
  return json({ ok: true, chapter: { page, reviewed: true, accuracy: !!accuracy, pedagogy: !!pedagogy } });
}

async function undoReview(request, env) {
  const me = await requireUser(request, env);
  const { site, page } = sitePage(await body(request));
  await env.DB.prepare("DELETE FROM reviews WHERE site = ? AND page = ? AND login = ?").bind(site, page, me.login).run();
  return json({ ok: true, chapter: { page, reviewed: false, accuracy: !!me.accuracy, pedagogy: !!me.pedagogy } });
}

// ---------- the owner's dashboard ----------

// Deletes many comments at once, like a whole chapter's once its fixes are in.
async function deleteComments(request, env) {
  await requireOwner(request, env);
  const { ids } = await body(request);
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string")) throw new HttpError(400, "Say which comments.");
  if (ids.length > 1000) throw new HttpError(400, "That's too many at once; pick 1,000 or fewer.");
  const stmt = env.DB.prepare("DELETE FROM comments WHERE id = ?");
  const results = await env.DB.batch(ids.map((id) => stmt.bind(id)));
  return json({ ok: true, deleted: results.reduce((n, r) => n + (r.meta?.changes || 0), 0) });
}

async function getDashboard(request, env) {
  const me = await requireOwner(request, env);
  const comments = (await env.DB.prepare(`${COMMENT_SELECT} ORDER BY c.created DESC`).all()).results.map((r) => commentJson(r, me));
  const users = (await env.DB.prepare(
    `SELECT u.login, u.name, u.avatar, u.blocked, u.last_seen, COUNT(c.id) AS comments
     FROM users u LEFT JOIN comments c ON c.login = u.login GROUP BY u.login ORDER BY comments DESC, u.last_seen DESC`,
  ).all()).results.map((u) => ({ ...u, blocked: !!u.blocked }));
  return json({
    ok: true,
    presets: { kudos: KUDOS, feedback: FEEDBACK },
    me: userJson(env, me),
    share: await getShare(env),
    canMakeIssues: !!me.gh_token || isLocalDev(env, new URL(request.url)),
    comments,
    users,
  });
}

async function postSettings(request, env) {
  await requireOwner(request, env);
  const b = await body(request);
  if (typeof b.share === "boolean") {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('share', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .bind(b.share ? "1" : "0").run();
  }
  return json({ ok: true, share: await getShare(env) });
}

async function postModerate(request, env) {
  const me = await requireOwner(request, env);
  const { action, login } = await body(request);
  if (!login || typeof login !== "string") throw new HttpError(400, "Say whose comments.");
  if (isOwner(env, login) && action !== "clear") throw new HttpError(400, "You can't block yourself.");
  if (action === "clear") {
    const r = await env.DB.prepare("DELETE FROM comments WHERE login = ?").bind(login).run();
    return json({ ok: true, deleted: r.meta.changes });
  }
  if (action === "block" || action === "unblock") {
    await env.DB.prepare("UPDATE users SET blocked = ? WHERE login = ?").bind(action === "block" ? 1 : 0, login).run();
    return json({ ok: true });
  }
  throw new HttpError(400, `Unknown action ${action}.`);
}

async function github(token, method, path, payload) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "page-review",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(payload ? { "Content-Type": "application/json" } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError(502, `GitHub said: ${data.message || response.status}`);
  return data;
}

async function postIssue(request, env, url) {
  const me = await requireOwner(request, env);
  const b = await body(request);
  const repo = text(b.repo, 140);
  if (!repo || !REPO_RE.test(repo)) throw new HttpError(400, "Which repo should the issue go in?");
  const title = text(b.title, 250);
  if (!title) throw new HttpError(400, "The issue needs a title.");
  const issueBody = text(b.body, 60000) || "";
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 200);
  if (!ids.length) throw new HttpError(400, "Pick at least one comment.");

  let issue;
  if (me.gh_token) {
    issue = await github(await decryptToken(env, me.gh_token), "POST", `/repos/${repo}/issues`, { title, body: issueBody });
  } else if (isLocalDev(env, url)) {
    issue = { number: 1000 + Math.floor(Math.random() * 9000), html_url: `https://github.com/${repo}/issues` };
  } else {
    throw new HttpError(403, "Sign in to the dashboard again so it can open issues for you.");
  }
  await env.DB.batch(ids.map((id) =>
    env.DB.prepare("UPDATE comments SET issue_repo = ?, issue_number = ?, issue_state = 'open' WHERE id = ?").bind(repo, issue.number, id)));
  return json({ ok: true, number: issue.number, url: issue.html_url });
}

// Marks comments 'fixed' (or 'closed', when closed as not planned) once their issue closes.
async function refreshIssues(env) {
  const session = await env.DB.prepare(
    "SELECT gh_token FROM sessions WHERE login = ? COLLATE NOCASE AND gh_token IS NOT NULL AND expires > ? ORDER BY created DESC LIMIT 1",
  ).bind(env.OWNER_LOGIN || "", Date.now()).first();
  if (!session) return { checked: 0, changed: 0 };
  const token = await decryptToken(env, session.gh_token);
  const issues = (await env.DB.prepare(
    // Only open ones: a Worker on the free plan can make 50 requests per run.
    "SELECT DISTINCT issue_repo AS repo, issue_number AS number, issue_state AS state FROM comments WHERE issue_state = 'open' LIMIT 45",
  ).all()).results;
  let changed = 0;
  for (const i of issues) {
    let data;
    try {
      data = await github(token, "GET", `/repos/${i.repo}/issues/${i.number}`);
    } catch (e) {
      console.error(`Couldn't check ${i.repo}#${i.number}: ${e.message}`);
      continue;
    }
    const state = data.state === "open" ? "open" : data.state_reason === "not_planned" ? "closed" : "fixed";
    if (state !== i.state) {
      await env.DB.prepare("UPDATE comments SET issue_state = ? WHERE issue_repo = ? AND issue_number = ?").bind(state, i.repo, i.number).run();
      changed++;
    }
  }
  return { checked: issues.length, changed };
}
