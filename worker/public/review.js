// page-review: point at part of a page and leave a comment, signed in with GitHub.
//
// Add this to a page, right before </body>:
//   <script src="https://page-review.chelseatroy.workers.dev/review.js" defer
//           data-repo="chelseatroy/my-repo"></script>
// Optional attributes:
//   data-repo   the repo the site is built from. Defaults to the one GitHub Pages implies:
//               chelseatroy.github.io/my-repo/ -> chelseatroy/my-repo.
//   data-page   "path" (the default) or "path+hash", for sites that show each page at its own #hash.
//   data-root   a CSS selector for the part of the page people comment on. Defaults to main.
//   data-blocks extra CSS selectors for things people can point at as a whole, like ".card".
//
// It adds a "Review" button. In review mode, people select text or use the + beside a paragraph,
// figure or demo to comment. Highlights are drawn with the CSS Custom Highlight API, so the
// page's own HTML is never rewritten; the panel lives in a shadow root, so styles don't mix.
(() => {
  if (window.__pageReview) return;
  window.__pageReview = true;

  const script = document.currentScript;
  const API = new URL(script.src).origin;
  const cfg = {
    site: script.dataset.repo || guessRepo(),
    pageMode: script.dataset.page || "path",
    root: script.dataset.root || null,
    blocks: script.dataset.blocks || "",
  };
  const TOKEN_KEY = "page-review-token";
  const OPEN_KEY = "page-review-open";
  const CONTAINERS = "[data-walk], .embed, figure, .predict, .quiz, .py, table, pre, blockquote";
  const LEAVES = "p, li, h1, h2, h3, h4, h5, h6, img, svg, canvas, iframe, video, dt, dd";
  const SKIP_TEXT = "script, style, noscript, textarea, svg, .katex-mathml, #page-review-host";
  const HIGHLIGHTS = ["prv-feedback", "prv-kudos", "prv-draft", "prv-focus", "prv-heat-1", "prv-heat-2", "prv-heat-3", "prv-heat-4"];
  const BLOCK_CLASSES = ["prv-block-feedback", "prv-block-kudos", "prv-block-draft", "prv-block-focus", "prv-block-hover"];

  let token = localStorage.getItem(TOKEN_KEY);
  let me = null;
  let presets = { kudos: [], feedback: [] };
  let share = true;
  let comments = [];
  let chapter = null; // set when this page is a book chapter that's out for review
  let loadedPage = null;
  let reviewing = false; // review mode: highlights and pointing tools on
  let panelOpen = false;
  let target = null; // what the comment being written points at
  let hovered = null; // the block the + handle is beside
  let heat = false;
  let focusId = null;
  let flagged = new Set(); // elements we've added block classes to

  function guessRepo() {
    const host = location.hostname;
    if (host.endsWith(".github.io")) {
      const user = host.split(".")[0];
      const first = location.pathname.split("/").filter(Boolean)[0];
      return first && !first.includes(".") ? `${user}/${first}` : `${user}/${host}`;
    }
    return `local/${host || "file"}`;
  }

  function pageKey() {
    const path = location.pathname.replace(/index\.html?$/, "");
    return cfg.pageMode === "path+hash" ? `${path}#${location.hash.slice(1)}` : path;
  }

  function root() {
    return (cfg.root && document.querySelector(cfg.root)) || document.querySelector("main, [role=main], article") || document.body;
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

  // ---------- talking to the server ----------

  async function api(path, options = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(API + path, { ...options, headers });
    } catch {
      throw new Error("Couldn't reach the review server. Check your connection and try again.");
    }
    const data = await response.json().catch(() => ({ ok: false, error: "The review server didn't answer properly." }));
    if (response.status === 401 && token) signedOut();
    if (!response.ok || !data.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  function signedOut() {
    token = null;
    me = null;
    localStorage.removeItem(TOKEN_KEY);
  }

  function signIn() {
    sessionStorage.setItem(OPEN_KEY, "1");
    location.href = `${API}/auth/login?return=${encodeURIComponent(cleanUrl().href)}`;
  }

  async function signOut() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {}
    signedOut();
    comments = [];
    render();
    announce();
  }

  // Tells the page that who's signed in, or a chapter's review count, has changed.
  function announce() {
    window.dispatchEvent(new CustomEvent("page-review:change"));
  }

  // The page address without our sign-in and focus parameters.
  function cleanUrl() {
    const u = new URL(location.href);
    u.searchParams.delete("prv_code");
    u.searchParams.delete("prv_focus");
    return u;
  }

  async function load() {
    const key = pageKey();
    const data = await api(`/api/page?site=${encodeURIComponent(cfg.site)}&page=${encodeURIComponent(key)}`);
    presets = data.presets;
    me = data.me;
    share = data.share;
    comments = data.comments;
    chapter = data.chapter || null;
    loadedPage = key;
  }

  // ---------- finding text again ----------

  function textIndex(r) {
    const nodes = [];
    const map = new Map();
    let text = "";
    const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && !n.parentElement.closest(SKIP_TEXT) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const entry = { node: n, start: text.length };
      nodes.push(entry);
      map.set(n, entry);
      text += n.data;
    }
    return { nodes, map, text };
  }

  // Where a range boundary falls in the index's text.
  function posOf(idx, container, offset) {
    const e = idx.map.get(container);
    if (e) return e.start + Math.min(offset, container.data.length);
    const probe = document.createRange();
    probe.setStart(container, offset);
    for (const n of idx.nodes) if (probe.comparePoint(n.node, 0) >= 0) return n.start;
    return idx.text.length;
  }

  function entryAt(idx, pos, preferEnd) {
    let lo = 0, hi = idx.nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const s = idx.nodes[mid].start;
      if (s < pos || (!preferEnd && s === pos)) lo = mid;
      else hi = mid - 1;
    }
    return idx.nodes[lo];
  }

  function rangeAt(idx, start, end) {
    if (!idx.nodes.length || end <= start) return null;
    const a = entryAt(idx, start, false);
    const b = entryAt(idx, end, true);
    const range = document.createRange();
    range.setStart(a.node, Math.min(start - a.start, a.node.data.length));
    range.setEnd(b.node, Math.min(end - b.start, b.node.data.length));
    return range;
  }

  function commonEnd(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
    return n;
  }
  function commonStart(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  }

  function findQuote(idx, a) {
    if (!a.exact) return null;
    const t = idx.text;
    let best = null, bestScore = -Infinity, tries = 0;
    for (let i = t.indexOf(a.exact); i !== -1 && tries < 500; i = t.indexOf(a.exact, i + 1), tries++) {
      const score = commonEnd(t.slice(Math.max(0, i - 40), i), a.prefix || "") +
        commonStart(t.slice(i + a.exact.length, i + a.exact.length + 40), a.suffix || "") -
        Math.abs(i - (a.pos || 0)) / 10000;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best === null ? null : rangeAt(idx, best, best + a.exact.length);
  }

  // ---------- finding blocks again ----------

  function blockFor(el, r) {
    if (!el || el.nodeType !== 1 || !r.contains(el) || el.closest("#page-review-host")) return null;
    const containers = cfg.blocks ? `${cfg.blocks}, ${CONTAINERS}` : CONTAINERS;
    const c = el.closest(containers);
    if (c && c !== r && r.contains(c)) return c;
    let leaf = el.closest(LEAVES);
    if (leaf && leaf.tagName.toLowerCase() === "svg") while (leaf.parentElement?.closest("svg")) leaf = leaf.parentElement.closest("svg");
    return leaf && leaf !== r && r.contains(leaf) ? leaf : null;
  }

  function cssPath(el, r) {
    const parts = [];
    for (let e = el; e && e !== r; e = e.parentElement) {
      const tag = e.tagName.toLowerCase();
      let n = 1;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === e.tagName) n++;
      parts.unshift(`${tag}:nth-of-type(${n})`);
    }
    return parts.join(" > ");
  }

  // Figures (SVG, canvas, images, frames) often animate, so their text isn't a stable way to
  // recognize them. They're found by their place in the page instead, and other blocks are
  // recognized by their text without the text inside any figures they contain.
  const MEDIA = /^(svg|canvas|img|iframe|video)$/;

  function stableText(el) {
    if (MEDIA.test(el.tagName.toLowerCase())) return clean(el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || "");
    let text = "";
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest("svg, canvas, script, style, .katex-mathml") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) text += n.data;
    return clean(text);
  }

  function describeBlock(b, r) {
    return {
      tag: b.tagName.toLowerCase(),
      id: b.id || null,
      walk: b.dataset?.walk || null,
      embed: b.dataset?.embed || null,
      path: cssPath(b, r),
      text: clip(stableText(b), 120),
    };
  }

  function blockKey(d) {
    if (d.id) return `#${d.id}`;
    if (d.walk) return `walk:${d.walk}`;
    if (d.embed) return `embed:${d.embed}`;
    if (MEDIA.test(d.tag) || !d.text) return `${d.tag}@${d.path}`;
    return `${d.tag}:${d.text.slice(0, 80)}`;
  }

  function findBlock(d, r) {
    if (!d) return null;
    const q = (sel) => {
      try {
        return r.querySelector(sel);
      } catch {
        return null;
      }
    };
    if (d.id) {
      const el = document.getElementById(d.id);
      if (el && r.contains(el)) return el;
    }
    if (d.walk) return q(`[data-walk="${CSS.escape(d.walk)}"]`);
    if (d.embed) return q(`[data-embed="${CSS.escape(d.embed)}"]`);
    const head = d.text.replace(/…$/, "").slice(0, 40);
    const media = MEDIA.test(d.tag);
    if (d.path) {
      const el = q(`:scope > ${d.path}`);
      if (el && el.tagName.toLowerCase() === d.tag && (media || !head || stableText(el).startsWith(head))) return el;
    }
    if (!media && head.length >= 10) {
      for (const el of r.querySelectorAll(d.tag)) if (stableText(el).startsWith(head)) return el;
    }
    return null;
  }

  function labelFor(b) {
    const tag = b.tagName.toLowerCase();
    const words = clip(stableText(b), 70);
    if (b.dataset?.walk) return `Walkthrough “${b.dataset.walk}”`;
    if (b.matches(".embed")) return "Embedded demo";
    if (b.matches(".predict")) return `Prediction card “${clip(words, 50)}”`;
    if (b.matches(".quiz")) return `Quiz “${clip(words, 50)}”`;
    if (b.matches(".py")) return "Python cell";
    if (/^h[1-6]$/.test(tag)) return `Heading “${words}”`;
    if (tag === "figure") return words ? `Figure “${clip(words, 50)}”` : "Figure";
    if (tag === "img") return b.alt ? `Image “${clip(b.alt, 50)}”` : "Image";
    if (tag === "svg" || tag === "canvas") return "Figure";
    if (tag === "table") return "Table";
    if (tag === "pre") return `Code “${clip(words, 40)}”`;
    if (tag === "iframe") return "Embedded page";
    if (tag === "li") return `List item “${words}”`;
    return words ? `Paragraph “${words}”` : "This part of the page";
  }

  function sectionFor(node, r) {
    let section = null;
    for (const h of r.querySelectorAll("h1, h2, h3")) {
      if (h === node || h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) section = h;
      else break;
    }
    return section ? clip(clean(section.textContent), 120) : null;
  }

  function pageTitle(r) {
    const h1 = r.querySelector("h1");
    return clip(clean(h1 ? h1.textContent : document.title), 200);
  }

  // Works out where each comment points on the page as it is now.
  function resolveAll() {
    const r = root();
    const idx = textIndex(r);
    for (const c of comments) {
      c._range = null;
      c._block = null;
      if (c.anchor.kind === "text") c._range = findQuote(idx, c.anchor);
      if (!c._range) c._block = findBlock(c.anchor.block, r);
      c._pos = c._range ? posOf(idx, c._range.startContainer, c._range.startOffset)
        : c._block ? posOf(idx, c._block, 0) : Infinity;
    }
  }

  // ---------- drawing highlights ----------

  const docStyle = document.createElement("style");
  docStyle.textContent = `
    ::highlight(prv-feedback) { background-color: rgba(255, 176, 32, 0.38); }
    ::highlight(prv-kudos) { background-color: rgba(52, 190, 120, 0.32); }
    ::highlight(prv-draft) { background-color: rgba(64, 112, 255, 0.32); }
    ::highlight(prv-focus) { background-color: rgba(64, 112, 255, 0.5); }
    ::highlight(prv-heat-1) { background-color: rgba(255, 196, 0, 0.3); }
    ::highlight(prv-heat-2) { background-color: rgba(255, 150, 0, 0.42); }
    ::highlight(prv-heat-3) { background-color: rgba(255, 96, 0, 0.5); }
    ::highlight(prv-heat-4) { background-color: rgba(230, 40, 0, 0.55); }
    .prv-block-feedback { outline: 2px dashed rgba(230, 140, 0, 0.95) !important; outline-offset: 4px; }
    .prv-block-kudos { outline: 2px dashed rgba(30, 160, 95, 0.95) !important; outline-offset: 4px; }
    .prv-block-draft, .prv-block-focus { outline: 3px solid rgba(64, 112, 255, 0.9) !important; outline-offset: 4px; }
    .prv-block-hover { outline: 2px solid rgba(64, 112, 255, 0.55) !important; outline-offset: 4px; }
    [data-prv-heat="1"] { outline: 3px solid rgba(255, 196, 0, 0.8) !important; outline-offset: 4px; }
    [data-prv-heat="2"] { outline: 3px solid rgba(255, 150, 0, 0.85) !important; outline-offset: 4px; }
    [data-prv-heat="3"] { outline: 4px solid rgba(255, 96, 0, 0.9) !important; outline-offset: 4px; }
    [data-prv-heat="4"] { outline: 5px solid rgba(230, 40, 0, 0.9) !important; outline-offset: 4px; }
    @media (min-width: 1100px) { html.prv-panel-open body { margin-right: 380px !important; } }
  `;

  const kindOf = (c) => (c.feedback.length || !c.kudos.length ? "feedback" : "kudos");
  const settled = (c) => c.issue && c.issue.state !== "open";

  function flagBlock(el, cls) {
    el.classList.add(cls);
    flagged.add(el);
  }

  function paint() {
    const hl = window.CSS && CSS.highlights;
    if (hl) for (const name of HIGHLIGHTS) hl.delete(name);
    for (const el of flagged) {
      el.classList.remove(...BLOCK_CLASSES);
      el.removeAttribute("data-prv-heat");
    }
    flagged = new Set();
    if (!reviewing) return;

    const groups = Object.fromEntries(HIGHLIGHTS.map((n) => [n, []]));
    const visible = comments.filter((c) => !settled(c) && (c._range || c._block));
    if (heat) {
      const spots = new Map();
      for (const c of visible) {
        // Comments on the same paragraph or figure add up, even when they select different words.
        if (!spots.has(c.blockKey)) spots.set(c.blockKey, []);
        spots.get(c.blockKey).push(c);
      }
      for (const [, list] of spots) {
        const level = Math.min(4, list.filter((c) => kindOf(c) === "feedback").length);
        if (!level) continue;
        for (const c of list) {
          if (kindOf(c) !== "feedback") continue;
          if (c._range) groups[`prv-heat-${level}`].push(c._range);
          else {
            c._block.setAttribute("data-prv-heat", String(level));
            flagged.add(c._block);
          }
        }
      }
    } else {
      for (const c of visible) {
        if (c._range) groups[`prv-${kindOf(c)}`].push(c._range);
        else flagBlock(c._block, `prv-block-${kindOf(c)}`);
      }
    }
    if (target) {
      if (target.range) groups["prv-draft"].push(target.range);
      else if (target.el) flagBlock(target.el, "prv-block-draft");
    }
    const focused = focusId && comments.find((c) => c.id === focusId);
    if (focused?._range) groups["prv-focus"].push(focused._range);
    else if (focused?._block) flagBlock(focused._block, "prv-block-focus");
    if (hl) for (const [name, ranges] of Object.entries(groups)) if (ranges.length) hl.set(name, new Highlight(...ranges));
  }

  // ---------- the panel ----------

  const host = document.createElement("div");
  host.id = "page-review-host";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  button { font: inherit; cursor: pointer; }
  .launcher { position: fixed; right: 18px; bottom: 18px; z-index: 2147483000; display: flex; gap: 6px; }
  .launcher button { border: 0; border-radius: 999px; padding: 10px 16px; font-size: 14px; font-weight: 600;
    background: #1f3fa8; color: #fff; box-shadow: 0 4px 14px rgba(20, 30, 80, 0.28); }
  .launcher button:hover { background: #2a50c8; }
  .launcher .count { background: rgba(255, 255, 255, 0.22); border-radius: 999px; padding: 1px 8px; margin-left: 6px; font-size: 12px; }
  .panel { position: fixed; top: 0; right: 0; bottom: 0; width: 370px; z-index: 2147483001; background: #fff; color: #1b1f2a;
    border-left: 1px solid #dfe3ec; box-shadow: -8px 0 28px rgba(20, 30, 80, 0.12); display: flex; flex-direction: column; font-size: 14px; line-height: 1.45; }
  .panel[hidden], [hidden] { display: none !important; }
  header { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid #e8ebf2; }
  header h2 { font-size: 15px; margin: 0; flex: 1; }
  .icon { border: 0; background: none; color: #5b6478; font-size: 18px; line-height: 1; padding: 4px 6px; border-radius: 6px; }
  .icon:hover { background: #eef1f7; color: #1b1f2a; }
  .body { overflow-y: auto; padding: 14px; display: grid; gap: 16px; align-content: start; flex: 1; }
  .who { display: flex; align-items: center; gap: 8px; color: #5b6478; font-size: 13px; }
  .who img { width: 22px; height: 22px; border-radius: 50%; }
  .who .spacer { flex: 1; }
  .link { border: 0; background: none; color: #1f3fa8; padding: 0; text-decoration: underline; font-size: 13px; }
  .primary { border: 0; border-radius: 8px; padding: 9px 14px; background: #1f3fa8; color: #fff; font-weight: 600; }
  .primary:disabled { background: #a9b4d6; cursor: default; }
  .secondary { border: 1px solid #cfd5e3; border-radius: 8px; padding: 8px 12px; background: #fff; color: #1b1f2a; }
  .help { color: #5b6478; margin: 0; }
  .signin { display: grid; gap: 10px; }
  .signin p { margin: 0; }
  .gh { display: inline-flex; align-items: center; justify-content: center; gap: 8px; background: #1b1f2a; }
  form { display: grid; gap: 12px; border: 1px solid #dfe3ec; border-radius: 12px; padding: 12px; background: #f8f9fc; }
  .target { font-size: 13px; color: #3a4256; border-left: 3px solid #4070ff; padding: 2px 0 2px 10px; }
  .target b { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #5b6478; }
  .group-label { font-size: 12px; font-weight: 700; color: #3a4256; margin: 0 0 6px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { border: 1px solid #cfd5e3; background: #fff; color: #1b1f2a; border-radius: 999px; padding: 5px 10px; font-size: 13px; }
  .chip.kudos[aria-pressed="true"] { background: #dff5e9; border-color: #2a9d63; color: #11633b; }
  .chip.feedback[aria-pressed="true"] { background: #fff1d6; border-color: #d98a00; color: #7a4a00; }
  textarea { width: 100%; min-height: 72px; resize: vertical; border: 1px solid #cfd5e3; border-radius: 8px; padding: 8px; font-size: 14px; }
  label.note { display: grid; gap: 6px; font-size: 12px; font-weight: 700; color: #3a4256; }
  .row { display: flex; gap: 8px; align-items: center; }
  .error { color: #b3261e; margin: 0; font-size: 13px; }
  .list h3 { font-size: 13px; margin: 0 0 8px; color: #3a4256; display: flex; gap: 8px; align-items: center; }
  .list h3 span { flex: 1; }
  .owner { display: flex; gap: 12px; align-items: center; font-size: 13px; color: #3a4256; margin-bottom: 8px; flex-wrap: wrap; }
  .owner a { color: #1f3fa8; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  li { border: 1px solid #e3e7f0; border-radius: 10px; padding: 9px 10px; display: grid; gap: 5px; cursor: pointer; background: #fff; }
  li:hover { border-color: #9fb0e6; }
  li.focus { border-color: #4070ff; box-shadow: 0 0 0 2px rgba(64, 112, 255, 0.2); }
  .meta { display: flex; gap: 6px; align-items: center; font-size: 12px; color: #5b6478; }
  .meta img { width: 18px; height: 18px; border-radius: 50%; }
  .meta b { color: #1b1f2a; }
  .meta .spacer { flex: 1; }
  .where { font-size: 12px; color: #5b6478; }
  .lost { font-size: 12px; color: #8a5a00; }
  .tags { display: flex; flex-wrap: wrap; gap: 4px; }
  .tag { font-size: 11.5px; border-radius: 999px; padding: 1px 8px; }
  .tag.kudos { background: #dff5e9; color: #11633b; }
  .tag.feedback { background: #fff1d6; color: #7a4a00; }
  .note-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .badge { font-size: 11px; border-radius: 999px; padding: 1px 7px; background: #eef1f7; color: #3a4256; text-decoration: none; }
  .badge.fixed { background: #dff5e9; color: #11633b; }
  .chapter { display: grid; gap: 8px; border: 1px solid #dfe3ec; border-radius: 12px; padding: 12px; background: #f8f9fc; }
  .chapter .group-label { margin: 0; }
  .role { display: flex; gap: 8px; align-items: baseline; }
  .done { margin: 0; color: #11633b; font-weight: 600; }
  .empty { color: #5b6478; font-size: 13px; margin: 0; }
  .floating { position: fixed; z-index: 2147483002; border: 0; border-radius: 999px; background: #1f3fa8; color: #fff;
    box-shadow: 0 3px 10px rgba(20, 30, 80, 0.3); font-size: 13px; font-weight: 600; padding: 6px 12px; }
  .handle { width: 28px; height: 28px; padding: 0; font-size: 18px; line-height: 28px; text-align: center; }
  .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147483003; background: #1b1f2a; color: #fff;
    border-radius: 10px; padding: 10px 14px; font-size: 14px; max-width: min(90vw, 420px); }
  @media (max-width: 640px) {
    .panel { top: auto; width: 100%; height: 72vh; border-left: 0; border-top: 1px solid #dfe3ec; border-radius: 14px 14px 0 0; }
  }
</style>
<div class="launcher"><button type="button" class="go"></button></div>
<aside class="panel" hidden aria-label="Review this page">
  <header>
    <h2>Review this page</h2>
    <button type="button" class="icon minimize" title="Hide the panel and keep reviewing" aria-label="Hide the panel">–</button>
    <button type="button" class="icon stop" title="Stop reviewing" aria-label="Stop reviewing">×</button>
  </header>
  <div class="body"></div>
</aside>
<button type="button" class="floating sel" hidden>💬 Comment</button>
<button type="button" class="floating handle" hidden title="Comment on this" aria-label="Comment on this">+</button>
<div class="toast" hidden role="status"></div>`;

  const $ = (s) => shadow.querySelector(s);
  const launcher = $(".go");
  const panel = $(".panel");
  const panelBody = $(".body");
  const selButton = $(".sel");
  const handle = $(".handle");
  const toastEl = $(".toast");

  let toastTimer;
  function toast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), 3500);
  }

  function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(t).toLocaleDateString();
  }

  const presetLabel = (kind, id) => (presets[kind].find((p) => p.id === id) || { label: id }).label;

  function render() {
    const open = comments.filter((c) => !settled(c)).length;
    launcher.innerHTML = reviewing
      ? `✎ Reviewing${open ? `<span class="count">${open}</span>` : ""}`
      : "✎ Review this page";
    launcher.title = reviewing ? "Show the review panel" : "Leave comments on this page";
    panel.hidden = !panelOpen;
    document.documentElement.classList.toggle("prv-panel-open", panelOpen);
    if (panelOpen) renderPanel();
    paint();
  }

  function renderPanel() {
    const parts = [];
    if (!me) {
      parts.push(`<div class="signin">
        <p>Select any text, or use the <b>+</b> beside a paragraph or figure, to say what works and what doesn't.</p>
        <p class="help">Sign in with GitHub so the author knows who said what and can reply. The site sees only your public GitHub name and picture.</p>
        <button type="button" class="primary gh signin-go">${GITHUB_MARK} Sign in with GitHub</button>
      </div>`);
    } else {
      parts.push(`<div class="who"><img src="${esc(me.avatar)}" alt=""><span>@${esc(me.login)}</span><span class="spacer"></span><button type="button" class="link signout">Sign out</button></div>`);
      if (me.blocked) parts.push(`<p class="error">Commenting is turned off for this account.</p>`);
      else if (target) parts.push(composeHtml());
      else parts.push(`<p class="help">Select any text, or use the <b>+</b> beside a paragraph, figure or demo, to leave a comment.</p>`);
      if (chapter && !me.owner && !me.blocked) parts.push(chapterHtml());
      parts.push(listHtml());
    }
    panelBody.innerHTML = parts.join("");
    if (target) {
      const ta = panelBody.querySelector("textarea");
      ta.value = target.note || "";
      updateSave();
    }
  }

  function composeHtml() {
    const chips = (kind) => presets[kind].map((p) =>
      `<button type="button" class="chip ${kind}" data-kind="${kind}" data-id="${esc(p.id)}" aria-pressed="${target[kind].has(p.id)}">${esc(p.label)}</button>`).join("");
    return `<form class="compose">
      <div class="target"><b>Commenting on</b>${esc(target.label)}</div>
      <div><p class="group-label">Kudos</p><div class="chips">${chips("kudos")}</div></div>
      <div><p class="group-label">Feedback</p><div class="chips">${chips("feedback")}</div></div>
      <label class="note">Anything else? (optional)<textarea maxlength="4000" placeholder="What would make this better? What worked?"></textarea></label>
      <div class="row"><button type="submit" class="primary save">Save</button><button type="button" class="secondary cancel">Cancel</button></div>
      <p class="error" hidden></p>
    </form>`;
  }

  // Reviewers say what they review for, then mark the chapter as reviewed. Each is counted on the contents page.
  function chapterHtml() {
    const box = (role, label, about) => `<label class="role"><input type="checkbox" class="role-box" data-role="${role}" ${chapter[role] ? "checked" : ""}>
      <span><b>${label}</b> ${about}</span></label>`;
    return `<section class="chapter">
      <p class="group-label">I'm reviewing this chapter for</p>
      ${box("accuracy", "Accuracy:", "is it correct?")}
      ${box("pedagogy", "Pedagogy:", "does it teach well?")}
      ${chapter.reviewed
        ? `<p class="done">✓ You've reviewed this chapter. Thank you!</p><div><button type="button" class="link unreview">Undo</button></div>`
        : `<div><button type="button" class="primary reviewed" ${chapter.accuracy || chapter.pedagogy ? "" : "disabled"}>I've reviewed this chapter</button></div>`}
    </section>`;
  }

  async function sendReview(path, message) {
    try {
      const data = await api(path, {
        method: "POST",
        body: JSON.stringify({ site: cfg.site, page: chapter.page, accuracy: chapter.accuracy, pedagogy: chapter.pedagogy }),
      });
      chapter = data.chapter;
      toast(message);
      announce();
    } catch (e) {
      toast(e.message);
    }
    renderPanel();
  }

  function listHtml() {
    const sorted = [...comments].sort((a, b) => a._pos - b._pos || a.created - b.created);
    const owner = me?.owner
      ? `<div class="owner"><label><input type="checkbox" class="heat" ${heat ? "checked" : ""}> Heat map</label>
          <a href="${API}/dashboard" target="_blank" rel="noopener">All comments ↗</a></div>`
      : "";
    const title = me?.owner || share ? "Comments on this page" : "Your comments on this page";
    if (!sorted.length) return `<section class="list"><h3><span>${title}</span></h3>${owner}<p class="empty">None yet.</p></section>`;
    const items = sorted.map((c) => {
      const tags = [...c.kudos.map((k) => `<span class="tag kudos">${esc(presetLabel("kudos", k))}</span>`),
        ...c.feedback.map((f) => `<span class="tag feedback">${esc(presetLabel("feedback", f))}</span>`)].join("");
      const issue = c.issue
        ? `<a class="badge ${c.issue.state === "fixed" ? "fixed" : ""}" href="https://github.com/${esc(c.issue.repo)}/issues/${c.issue.number}" target="_blank" rel="noopener">${
          c.issue.state === "fixed" ? "Fixed ✓" : c.issue.state === "closed" ? "Closed" : "In issue"} #${c.issue.number}</a>`
        : "";
      const canDelete = c.mine || me?.owner;
      return `<li data-id="${esc(c.id)}" class="${c.id === focusId ? "focus" : ""}">
        <div class="meta">${c.avatar ? `<img src="${esc(c.avatar)}" alt="">` : ""}<b>@${esc(c.login)}</b><span>${ago(c.created)}</span><span class="spacer"></span>${issue}</div>
        <div class="where">${esc(clip(c.label || "", 90))}</div>
        ${c._range || c._block ? "" : `<div class="lost">This part of the page has changed, so it can't be highlighted any more.</div>`}
        ${tags ? `<div class="tags">${tags}</div>` : ""}
        ${c.note ? `<p class="note-text">${esc(c.note)}</p>` : ""}
        ${canDelete ? `<div><button type="button" class="link delete" data-id="${esc(c.id)}">Delete</button></div>` : ""}
      </li>`;
    }).join("");
    return `<section class="list"><h3><span>${title} (${sorted.length})</span></h3>${owner}<ul>${items}</ul></section>`;
  }

  function updateSave() {
    const save = panelBody.querySelector(".save");
    if (!save || !target) return;
    target.note = panelBody.querySelector("textarea").value;
    save.disabled = !(target.kudos.size || target.feedback.size || target.note.trim());
  }

  panelBody.addEventListener("click", async (e) => {
    const t = e.target.closest("button, input, li, a");
    if (!t) return;
    if (t.matches(".signin-go")) return signIn();
    if (t.matches(".signout")) return signOut();
    if (t.matches(".chip")) {
      const set = target[t.dataset.kind];
      set.has(t.dataset.id) ? set.delete(t.dataset.id) : set.add(t.dataset.id);
      t.setAttribute("aria-pressed", String(set.has(t.dataset.id)));
      return updateSave();
    }
    if (t.matches(".cancel")) {
      target = null;
      return render();
    }
    if (t.matches(".role-box")) {
      const before = { ...chapter };
      chapter[t.dataset.role] = t.checked;
      if (!chapter.reviewed) return renderPanel();
      if (!chapter.accuracy && !chapter.pedagogy) {
        chapter = before;
        renderPanel();
        return toast("Pick at least one, or use Undo to take your review back.");
      }
      return sendReview("/api/reviews", "Saved.");
    }
    if (t.matches(".reviewed")) return sendReview("/api/reviews", "Thank you! Your review is counted.");
    if (t.matches(".unreview")) return sendReview("/api/reviews/undo", "Your review is no longer counted.");
    if (t.matches(".heat")) {
      heat = t.checked;
      return paint();
    }
    if (t.matches(".delete")) {
      e.stopPropagation();
      if (!confirm("Delete this comment?")) return;
      try {
        await api(`/api/comments/${encodeURIComponent(t.dataset.id)}`, { method: "DELETE" });
        comments = comments.filter((c) => c.id !== t.dataset.id);
        render();
      } catch (err) {
        toast(err.message);
      }
      return;
    }
    if (t.matches("li")) focusComment(t.dataset.id, true);
  });
  panelBody.addEventListener("input", (e) => {
    if (e.target.matches("textarea")) updateSave();
  });
  panelBody.addEventListener("submit", async (e) => {
    e.preventDefault();
    const save = panelBody.querySelector(".save");
    const err = panelBody.querySelector(".error");
    save.disabled = true;
    save.textContent = "Saving…";
    try {
      const { comment } = await api("/api/comments", {
        method: "POST",
        body: JSON.stringify({
          site: cfg.site,
          page: pageKey(),
          url: cleanUrl().href,
          pageTitle: pageTitle(root()),
          section: target.section,
          anchor: target.anchor,
          blockKey: target.blockKey,
          label: target.label,
          kudos: [...target.kudos],
          feedback: [...target.feedback],
          note: target.note,
        }),
      });
      comments.push(comment);
      target = null;
      resolveAll();
      render();
      toast(comment.feedback.length || comment.note ? "Thanks! Your comment is saved." : "Thanks! Kudos saved.");
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      save.textContent = "Save";
      save.disabled = false;
    }
  });

  launcher.addEventListener("click", () => (reviewing ? showPanel() : startReviewing()));
  $(".minimize").addEventListener("click", () => {
    panelOpen = false;
    render();
  });
  $(".stop").addEventListener("click", stopReviewing);

  function showPanel() {
    panelOpen = true;
    render();
  }

  async function startReviewing(focus) {
    reviewing = true;
    panelOpen = true;
    sessionStorage.setItem(OPEN_KEY, "1");
    panelBody.innerHTML = `<p class="help">Loading…</p>`;
    panel.hidden = false;
    try {
      await load();
    } catch (e) {
      panelBody.innerHTML = `<p class="error">${esc(e.message)}</p>`;
      return;
    }
    resolveAll();
    render();
    if (focus) focusComment(focus, true);
  }

  function stopReviewing() {
    reviewing = false;
    panelOpen = false;
    target = null;
    hovered = null;
    focusId = null;
    sessionStorage.removeItem(OPEN_KEY);
    selButton.hidden = true;
    handle.hidden = true;
    render();
  }

  function focusComment(id, scroll) {
    focusId = id;
    const c = comments.find((x) => x.id === id);
    if (panelOpen) renderPanel();
    paint();
    if (scroll && c) {
      const el = c._block || c._range?.startContainer.parentElement;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    shadow.querySelector(`li[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // ---------- pointing at things ----------

  function beginComment(t) {
    if (!me) {
      showPanel();
      return toast("Sign in with GitHub to leave a comment.");
    }
    target = { ...t, kudos: new Set(), feedback: new Set(), note: "" };
    selButton.hidden = true;
    handle.hidden = true;
    focusId = null;
    showPanel();
    panelBody.querySelector(".compose")?.scrollIntoView({ block: "nearest" });
  }

  function textTarget(range) {
    const r = root();
    const idx = textIndex(r);
    const start = posOf(idx, range.startContainer, range.startOffset);
    const end = posOf(idx, range.endContainer, range.endOffset);
    const exact = idx.text.slice(start, end);
    if (!clean(exact)) return null;
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const block = blockFor(startEl, r);
    const blockDesc = block ? describeBlock(block, r) : null;
    return {
      range: rangeAt(idx, start, end),
      anchor: { kind: "text", exact: exact.slice(0, 2000), prefix: idx.text.slice(Math.max(0, start - 40), start), suffix: idx.text.slice(end, end + 40), pos: start, block: blockDesc },
      blockKey: blockDesc ? blockKey(blockDesc) : `text:${clean(exact).slice(0, 80)}`,
      label: `“${clip(clean(exact), 140)}”`,
      section: sectionFor(startEl, r),
    };
  }

  function blockTarget(el) {
    const r = root();
    const d = describeBlock(el, r);
    return { el, anchor: { kind: "block", block: d }, blockKey: blockKey(d), label: labelFor(el), section: sectionFor(el, r) };
  }

  function currentSelectionRange() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const r = root();
    if (!r.contains(range.commonAncestorContainer)) return null;
    if (!clean(range.toString())) return null;
    return range;
  }

  function placeSelectionButton() {
    const range = reviewing && currentSelectionRange();
    if (!range) {
      selButton.hidden = true;
      return;
    }
    const rects = range.getClientRects();
    const last = rects[rects.length - 1] || range.getBoundingClientRect();
    selButton.hidden = false;
    const w = selButton.offsetWidth;
    selButton.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, last.right - w / 2))}px`;
    selButton.style.top = `${Math.min(window.innerHeight - 40, last.bottom + 8)}px`;
  }

  selButton.addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
  selButton.addEventListener("click", () => {
    const range = currentSelectionRange();
    const t = range && textTarget(range);
    if (!t) return;
    document.getSelection().removeAllRanges();
    beginComment(t);
  });

  function placeHandle() {
    if (!reviewing || !hovered || !hovered.isConnected) {
      handle.hidden = true;
      return;
    }
    const rect = hovered.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      handle.hidden = true;
      return;
    }
    handle.hidden = false;
    const left = rect.left >= 44 ? rect.left - 38 : rect.left + 4;
    handle.style.left = `${left}px`;
    handle.style.top = `${Math.max(4, rect.top)}px`;
  }

  function onPointer(e) {
    if (!reviewing || e.composedPath().includes(host)) return;
    const b = blockFor(e.target, root());
    if (b && b !== hovered) {
      hovered = b;
      placeHandle();
    }
  }
  document.addEventListener("pointermove", onPointer, { passive: true });
  document.addEventListener("pointerdown", onPointer, { passive: true });

  handle.addEventListener("mouseenter", () => {
    if (hovered && !target) {
      flagBlock(hovered, "prv-block-hover");
    }
  });
  handle.addEventListener("mouseleave", () => hovered?.classList.remove("prv-block-hover"));
  handle.addEventListener("click", () => {
    if (hovered) beginComment(blockTarget(hovered));
  });

  // Clicking highlighted text shows its comments.
  document.addEventListener("click", (e) => {
    if (!reviewing || e.composedPath().includes(host) || currentSelectionRange()) return;
    const hit = comments.filter((c) => c._range && [...c._range.getClientRects()].some((r) =>
      e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (hit.length) {
      panelOpen = true;
      render();
      focusComment(hit[0].id, false);
    }
  });

  let selTimer;
  document.addEventListener("selectionchange", () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(placeSelectionButton, 150);
  });
  let frame = 0;
  const reposition = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      placeSelectionButton();
      placeHandle();
    });
  };
  window.addEventListener("scroll", reposition, { passive: true, capture: true });
  window.addEventListener("resize", reposition);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && reviewing && target) {
      target = null;
      render();
    }
  });

  // Pages that swap content in place (like a book that shows each chapter at its own #hash)
  // need the comments looked up again.
  let changeTimer;
  function contentChanged() {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(async () => {
      if (!reviewing) return;
      if (pageKey() !== loadedPage) {
        target = null;
        focusId = null;
        hovered = null;
        try {
          await load();
        } catch (e) {
          return toast(e.message);
        }
      }
      if (target?.range && !target.range.startContainer.isConnected) target = null;
      if (target?.el && !target.el.isConnected) target = null;
      resolveAll();
      render();
    }, 400);
  }
  window.addEventListener("hashchange", contentChanged);
  window.addEventListener("popstate", contentChanged);
  const QUIET = "svg, canvas, [data-walk], .py, .embed, #page-review-host"; // these change all the time on their own
  new MutationObserver((records) => {
    if (!reviewing) return;
    if (records.some((m) => {
      const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      return el && !el.closest(QUIET);
    })) contentChanged();
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  const GITHUB_MARK = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`;

  // ---------- start ----------

  async function start() {
    document.head.appendChild(docStyle);
    document.body.appendChild(host);
    render();
    const params = new URLSearchParams(location.search);
    const code = params.get("prv_code");
    const focus = params.get("prv_focus");
    if (code || focus) history.replaceState(history.state, "", cleanUrl().href);
    if (code) {
      try {
        const data = await api("/auth/exchange", { method: "POST", body: JSON.stringify({ code }) });
        token = data.token;
        localStorage.setItem(TOKEN_KEY, token);
        announce();
      } catch (e) {
        toast(e.message);
      }
    }
    if (code || focus || sessionStorage.getItem(OPEN_KEY)) {
      // Let the page draw its own content first.
      setTimeout(() => startReviewing(focus), 600);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
