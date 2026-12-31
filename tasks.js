// The Tasks tab of the team-git web view (jobs 00066 and 00068): index.html loads this file if present and passes its
// helpers. Kept apart from index.html so index.html stays under 100 KB; without this file, or on a team-git without
// resources/tasks/TASKS.md, the page has no Tasks tab and works as before.
// Reads resources/tasks/TASKS.md from git (GitHub/GitLab API online, build.py locally), keeps all lists and UI state
// strictly in page memory (never localStorage or sessionStorage), escapes all text (never raw HTML), allows only
// http, https, and evernote:///view/... links, and updates on page load or when Refresh is pressed (no polling).
window.TeamGitTasks = function (v) {
  "use strict";
  const {state, render, esc, toast, decodeBase64Utf8, getToken, repoFileUrl} = v;

  const REL = "resources/tasks/TASKS.md";
  const COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "gray"];
  const PREVIEW = 6;
  const SHA_RE = /^[0-9a-f]{40,64}$/i;
  const GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

  // Link grammar aligned with TruVist src/tasks.js (commit fd573ba):
  // - Named Evernote links [name](evernote:///view/...); if name itself is a NOTE_URL, treated as bare icon
  // - Bare Evernote links evernote:///view/... (with strict post-boundary check against traversal/query suffixes)
  // - Named web links [name](http/https/www...) with balanced parens up to depth 3
  // - Bare web links http/https/www... stopping at quotes, dashes, CJK punctuation, and comma/semicolon/pipe before another URL
  const NOTE = String.raw`evernote:\/\/\/view(?:\/(?!evernote:)[A-Za-z0-9]+(?:[_-]+[A-Za-z0-9]+)*)+\/?`;
  const NAMED_NOTE = String.raw`evernote:\/\/\/view(?:\/[A-Za-z0-9_-]+)+\/?`;
  const NOTE_URL = new RegExp(`^${NAMED_NOTE}$`);
  const START = String.raw`(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|[Ww][Ww][Ww]\.)`;
  const inPairs = (char, pairs, depth) => (depth ? `(?:${[char, ...pairs.map(([a, b]) => `\\${a}${inPairs(char, pairs, depth - 1)}*\\${b}`)].join("|")})` : char);
  const NAMED = `${START}${inPairs(String.raw`[^\s\p{C}<>"\x60\\()]`, ["()"], 3)}+`;
  const BARE = `${START}${inPairs(String.raw`(?![,;|](?:${START}|evernote:))[^\s\p{C}<>"\x60\\()\[\]（）【】「」『』《》〈〉«»‹›。，、；：！？“”‘’—–…]`, ["()", "[]"], 3)}+`;
  const LINK_RE = new RegExp(
    String.raw`\[(?<name>(?:[^[\]]|\[[^[\]]*\])*)\]\((?:(?<note>${NAMED_NOTE})|(?<web>${NAMED}))\)`
    + String.raw`|(?<![A-Za-z0-9_])(?<bareNote>${NOTE})`
    + String.raw`|(?<bareWeb>(?<![A-Za-z0-9_]|[.\/@-](?=[Ww]))${BARE})`,
    "gu",
  );

  // Two-link chain icon matching TruVist src/icons.js LINK_ICON (for item-to-list links).
  const LINK_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + `<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7L8 4.3"/>`
    + `<path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7L8 11.7"/></svg>`;
  // Self-contained Evernote-green silhouette icon (never exposes the evernote:/// address).
  const EVERNOTE_ICON = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">`
    + `<path fill="currentColor" fill-rule="evenodd" d="M2.1 4.5 5 1.6v2.5a.4.4 0 0 1-.4.4H2.1zm3.7-3.3c.8-.3 1.9-.3 2.6.1.4.2.6.5.7.9 1.5.1 3.1.4 4.1 1.1.8.6 1.1 1.5 1.2 2.8.1 1.9.1 4.1-.1 5.8-.2 1.7-1.1 2.9-2.8 3.2-1.4.2-2.9-.4-3.3-1.6-.4-1.2.3-2.5 1.4-2.8.8-.2 1.7.1 2 .8.1.3-.1.6-.4.7-.4.1-.7-.2-.8-.4-.2-.2-.6-.2-.9 0-.4.3-.5.9-.3 1.4.3.7 1.2 1 2 .8.9-.2 1.4-.9 1.4-1.9 0-.7-.1-1.3-.5-1.7-.5-.5-1.3-.7-2.2-1-1-.3-1.7-.8-2-1.6-.2.7-.5 1.6-1.1 2-.9.6-2.4.4-3.5-.4-1.2-.9-1.9-2.5-2-4.6 0-.7.4-1.2 1.1-1.2h2.6c.6 0 1-.4 1-1V1.8c0-.3.1-.5.4-.6zm4.5 6.6a.95.65 0 1 0 1.9 0 .95.65 0 1 0-1.9 0z"/></svg>`;

  const line = (s) => String(s == null ? "" : s).replace(/[\r\n\t]+/g, " ").replace(/<!--|-->/g, "").replace(/\s+/g, " ").trim().slice(0, 2000);

  // Page-memory-only UI state (never written to localStorage or sessionStorage).
  const openCards = new Set();
  let archivedOpen = false;
  let query = "";
  let colorFilter = null; // null = all colors, "" = uncolored, or color name in COLORS
  let jumpOrigin = null;  // {to, from} after following a list link
  let lastDataRef = null;
  let cachedText = null;
  let cachedModel = null;
  let refreshing = false;
  let lastError = "";
  let eventsBound = false;

  function injectStyles() {
    if (typeof document === "undefined" || !document.head || !document.createElement) { return; }
    if (document.getElementById("truvist-tasks-style")) { return; }
    const style = document.createElement("style");
    style.id = "truvist-tasks-style";
    style.textContent = `
.tasks-wrap { min-width: 0; }
.tasks-bar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 8px 12px; margin: 0 0 8px;
}
.tasks-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px;
  font-size: 0.9em; color: var(--muted); overflow-wrap: anywhere;
}
.tasks-actions { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.tasks-err { font-size: 0.88em; color: var(--warn); }
.tasks-toolbar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 0 0 8px;
}
.tasks-toolbar input[type="search"] {
  font: inherit; color: var(--fg); background: var(--bg-subtle);
  border: 1px solid var(--border); border-radius: 4px; padding: 5px 9px;
  min-width: 200px; flex: 0 1 280px;
}
.tasks-toolbar input[type="search"]:focus { outline: 1px solid var(--focus); border-color: var(--focus); }
.tasks-colors { display: flex; flex-wrap: wrap; gap: 5px 6px; align-items: center; margin: 0 0 10px; }
.tcolor-btn {
  display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums;
  padding: 3px 8px; min-height: 28px; border-radius: 14px;
  border: 1px solid var(--border); background: var(--bg-subtle); color: var(--muted);
  font-size: 0.88em; cursor: pointer;
}
.tcolor-btn:hover { color: var(--fg); background: var(--hover); }
.tcolor-btn.active {
  border-color: var(--focus); color: var(--fg); font-weight: 600;
  box-shadow: 0 0 0 1px var(--focus); background: var(--bg);
}
.tcolor-btn:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.tswatch {
  width: 13px; height: 13px; border-radius: 50%; display: inline-block; box-sizing: border-box; flex: none;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--wash, transparent) 55%, var(--bg));
}
.tswatch:not([data-tint]) { background: var(--card-bg); }
.tcolor-btn .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.tasks-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
  gap: 10px; align-items: start;
}
.tcard[data-tint="red"], .tswatch[data-tint="red"] { --wash: #CF222E; }
.tcard[data-tint="orange"], .tswatch[data-tint="orange"] { --wash: #BC4C00; }
.tcard[data-tint="yellow"], .tswatch[data-tint="yellow"] { --wash: #BF8700; }
.tcard[data-tint="green"], .tswatch[data-tint="green"] { --wash: #1A7F37; }
.tcard[data-tint="teal"], .tswatch[data-tint="teal"] { --wash: #1B9AAA; }
.tcard[data-tint="blue"], .tswatch[data-tint="blue"] { --wash: #0969DA; }
.tcard[data-tint="purple"], .tswatch[data-tint="purple"] { --wash: #8250DF; }
.tcard[data-tint="pink"], .tswatch[data-tint="pink"] { --wash: #D63384; }
.tcard[data-tint="brown"], .tswatch[data-tint="brown"] { --wash: #8B5A2B; }
.tcard[data-tint="gray"], .tswatch[data-tint="gray"] { --wash: #6E7781; }
:root[data-theme="dark"] .tcard[data-tint="red"], :root[data-theme="dark"] .tswatch[data-tint="red"] { --wash: #F47067; }
:root[data-theme="dark"] .tcard[data-tint="orange"], :root[data-theme="dark"] .tswatch[data-tint="orange"] { --wash: #E8833A; }
:root[data-theme="dark"] .tcard[data-tint="yellow"], :root[data-theme="dark"] .tswatch[data-tint="yellow"] { --wash: #E0A84A; }
:root[data-theme="dark"] .tcard[data-tint="green"], :root[data-theme="dark"] .tswatch[data-tint="green"] { --wash: #5CBF8A; }
:root[data-theme="dark"] .tcard[data-tint="teal"], :root[data-theme="dark"] .tswatch[data-tint="teal"] { --wash: #39B8C8; }
:root[data-theme="dark"] .tcard[data-tint="blue"], :root[data-theme="dark"] .tswatch[data-tint="blue"] { --wash: #58A6FF; }
:root[data-theme="dark"] .tcard[data-tint="purple"], :root[data-theme="dark"] .tswatch[data-tint="purple"] { --wash: #B083F0; }
:root[data-theme="dark"] .tcard[data-tint="pink"], :root[data-theme="dark"] .tswatch[data-tint="pink"] { --wash: #EC6CB9; }
:root[data-theme="dark"] .tcard[data-tint="brown"], :root[data-theme="dark"] .tswatch[data-tint="brown"] { --wash: #C08B5C; }
:root[data-theme="dark"] .tcard[data-tint="gray"], :root[data-theme="dark"] .tswatch[data-tint="gray"] { --wash: #9DA5B4; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .tcard[data-tint="red"], :root:not([data-theme="light"]) .tswatch[data-tint="red"] { --wash: #F47067; }
  :root:not([data-theme="light"]) .tcard[data-tint="orange"], :root:not([data-theme="light"]) .tswatch[data-tint="orange"] { --wash: #E8833A; }
  :root:not([data-theme="light"]) .tcard[data-tint="yellow"], :root:not([data-theme="light"]) .tswatch[data-tint="yellow"] { --wash: #E0A84A; }
  :root:not([data-theme="light"]) .tcard[data-tint="green"], :root:not([data-theme="light"]) .tswatch[data-tint="green"] { --wash: #5CBF8A; }
  :root:not([data-theme="light"]) .tcard[data-tint="teal"], :root:not([data-theme="light"]) .tswatch[data-tint="teal"] { --wash: #39B8C8; }
  :root:not([data-theme="light"]) .tcard[data-tint="blue"], :root:not([data-theme="light"]) .tswatch[data-tint="blue"] { --wash: #58A6FF; }
  :root:not([data-theme="light"]) .tcard[data-tint="purple"], :root:not([data-theme="light"]) .tswatch[data-tint="purple"] { --wash: #B083F0; }
  :root:not([data-theme="light"]) .tcard[data-tint="pink"], :root:not([data-theme="light"]) .tswatch[data-tint="pink"] { --wash: #EC6CB9; }
  :root:not([data-theme="light"]) .tcard[data-tint="brown"], :root:not([data-theme="light"]) .tswatch[data-tint="brown"] { --wash: #C08B5C; }
  :root:not([data-theme="light"]) .tcard[data-tint="gray"], :root:not([data-theme="light"]) .tswatch[data-tint="gray"] { --wash: #9DA5B4; }
}
.tcard[data-tint] {
  background: color-mix(in srgb, var(--wash) 14%, var(--card-bg));
  border-color: color-mix(in srgb, var(--wash) 32%, var(--border));
}
.tcard .card-head { gap: 2px; }
.tcard .card-title { align-items: center; }
.tcard .card-title .name { font-weight: 600; flex: 1 1 0; min-width: 0; overflow-wrap: anywhere; }
.tcard .card-title .count { flex: none; margin-left: 4px; font-variant-numeric: tabular-nums; }
.tpreview { list-style: none; margin: 0; padding: 0 10px 8px; cursor: pointer; }
.tpreview li { display: flex; align-items: center; gap: 6px; padding: 2px 0; min-width: 0; }
.tpreview li .ttext { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 0 1 auto; }
.tcard.open > .tpreview { display: none; }
.tcard .more { padding: 8px 10px 10px; }
.tback-bar, .tnotes, .tfrom, .titems, .tdone-head { max-width: 780px; }
.tback-bar { margin: 0 0 8px; }
.tback-btn {
  display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 12px;
  border: 1px solid var(--border); background: var(--bg); color: var(--link);
  font-size: 0.88em; font-weight: 500; cursor: pointer; max-width: 100%; overflow-wrap: anywhere;
}
.tback-btn:hover { background: var(--hover); text-decoration: underline; }
.tnotes { margin: 0 0 8px; overflow-wrap: anywhere; }
.tfrom { margin: 0 0 8px; line-height: 1.55; }
.tfrom-link {
  background: none; border: none; padding: 1px 2px; color: var(--link); font: inherit;
  text-decoration: none; border-radius: 3px; cursor: pointer;
}
.tfrom-link:hover { text-decoration: underline; background: var(--hover); }
.titems { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.titem { display: flex; align-items: flex-start; gap: 7px; padding: 3px 2px; border-radius: 4px; min-width: 0; }
.titem:hover { background: var(--hover); }
.titem .ttext { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; line-height: 1.45; }
.titem.done .ttext { text-decoration: line-through; color: var(--muted); }
.tred-link > .ttext { font-weight: 700; }
.tchk {
  flex: none; width: 15px; height: 15px; margin: 3px 0 0; padding: 0;
  accent-color: var(--focus); cursor: default; opacity: 0.9;
}
.tpreview .tchk { margin-top: 0; }
.ticon {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  min-width: 24px; min-height: 24px; margin: -2px 0; padding: 2px; border: none; border-radius: 4px;
  background: transparent; text-decoration: none; vertical-align: middle; line-height: 1;
}
.ticon:hover { background: var(--hover); text-decoration: none; }
.ticon:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.ticon.tjump { color: var(--link); }
.ticon.tjump.gone { color: var(--muted); opacity: 0.48; cursor: default; }
.ticon.tjump.gone:hover { background: transparent; }
.ticon.tnote { color: #1A9E3F; }
:root[data-theme="dark"] .ticon.tnote { color: #3CC864; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .ticon.tnote { color: #3CC864; }
}
.tweb { color: var(--link); text-decoration: underline; text-underline-offset: 2px; overflow-wrap: anywhere; }
.tdone-head {
  margin: 10px 0 4px; padding-top: 7px; border-top: 1px solid var(--border-soft);
}
.tarchived { margin-top: 18px; }
.tarchived > summary.tarchived-head {
  cursor: pointer; list-style: none; padding: 6px 4px; border-radius: 6px;
  font-size: 1.05em; display: flex; align-items: center; gap: 7px; color: var(--fg);
  user-select: none; -webkit-user-select: none;
}
.tarchived > summary.tarchived-head:hover { background: var(--hover); }
.tarchived > summary.tarchived-head::-webkit-details-marker { display: none; }
.tarchived > summary.tarchived-head::before {
  content: "\\25B8"; display: inline-block; width: 0.9em; font-size: 0.85em; color: var(--muted);
}
.tarchived[open] > summary.tarchived-head::before { content: "\\25BE"; }
.tarchived > .tasks-grid { margin-top: 8px; }
.tasks-foot { display: flex; justify-content: flex-end; margin-top: 14px; }
.tcard.tflash { animation: truvist-tflash 1.6s ease-out; }
@keyframes truvist-tflash {
  0%, 35% { box-shadow: 0 0 0 3px var(--focus); }
  100% { box-shadow: 0 0 0 3px transparent; }
}
@media (min-width: 600px) {
  .tasks-grid > .tcard.open { grid-column: 1 / -1; }
}
@media (max-width: 520px) {
  .tasks-toolbar input[type="search"] { min-width: 0; flex: 1 1 100%; }
  .tcolor-btn { min-height: 32px; padding: 4px 10px; }
  .tasks-grid { grid-template-columns: 1fr; }
  .tchk { width: 18px; height: 18px; margin-top: 1px; }
  .tpreview .tchk { margin-top: 0; }
  .ticon { min-width: 32px; min-height: 32px; margin: -6px 0; padding: 4px; }
  .ticon svg { width: 18px; height: 18px; }
  .titem { gap: 8px; padding: 6px 2px; }
  .tpreview li { gap: 7px; padding: 5px 0; }
  .tfrom-link { padding: 3px 2px; }
  .tback-btn { min-height: 32px; padding: 5px 11px; }
}
`;
    document.head.appendChild(style);
  }

  // Minimal synchronous SHA-1 (UTF-8 -> 40-char lowercase hex) so fallback card ids match TruVist fd573ba parse().
  function sha1Hex(str) {
    const bytes = typeof TextEncoder === "function"
      ? new TextEncoder().encode(String(str == null ? "" : str))
      : Uint8Array.from(unescape(encodeURIComponent(String(str == null ? "" : str))), (ch) => ch.charCodeAt(0));
    const len = bytes.length;
    const total = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(total);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, Math.floor(len / 0x20000000), false);
    dv.setUint32(total - 4, (len << 3) >>> 0, false);
    let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    const w = new Int32Array(80);
    const rol = (x, n) => ((x << n) | (x >>> (32 - n))) | 0;
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) { w[i] = dv.getInt32(off + i * 4, false); }
      for (let i = 16; i < 80; i++) { w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1); }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i = 0; i < 80; i++) {
        const f = i < 20 ? ((b & c) | (~b & d)) : i < 40 ? (b ^ c ^ d) : i < 60 ? ((b & c) | (b & d) | (c & d)) : (b ^ c ^ d);
        const k = i < 20 ? 0x5A827999 : i < 40 ? 0x6ED9EBA1 : i < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
        const t = (rol(a, 5) + f + e + k + w[i]) | 0;
        e = d; d = c; c = rol(b, 30); b = a; a = t;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    return [h0, h1, h2, h3, h4].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }

  function orderCard(card) {
    card.items = [...card.items.filter((i) => !i.done), ...card.items.filter((i) => i.done)];
    return card;
  }

  // Parse TASKS.md identically to TruVist src/tasks.js:parse() (commit fd573ba).
  function parse(text) {
    const cards = [];
    const preamble = [];
    let archived = false;
    let card = null;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const top = /^#(?!#)\s*(.*?)\s*$/.exec(raw);
      if (top) {
        if (/^archived$/i.test(top[1])) { archived = true; card = null; }
        continue;
      }
      if (/^##(?!#)/.test(raw)) {
        const rest = raw.slice(2).trim();
        let titlePart = rest;
        let commentPart = "";
        if (rest.endsWith("-->")) {
          const ci = rest.indexOf("<!--");
          if (ci >= 0 && ci + 4 <= rest.length - 3) {
            titlePart = rest.slice(0, ci).trim();
            commentPart = rest.slice(ci + 4, -3);
          }
        }
        const meta = Object.create(null);
        for (const part of commentPart.split(/[;,]/)) {
          const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(part);
          if (m) { meta[m[1].toLowerCase()] = m[2]; }
        }
        card = {
          id: /^[a-z0-9]{1,12}$/i.test(meta.id || "") ? meta.id.toLowerCase() : "",
          title: line(titlePart),
          color: COLORS.includes(meta.color) ? meta.color : "",
          archived,
          notes: [],
          items: [],
        };
        cards.push(card);
        continue;
      }
      const item = /^\s*[-*+]\s+(?:\[([ xX])\]\s*)?(.*)$/.exec(raw);
      if (card && item) {
        const linked = /\s*<!--\s*to\s*:\s*([a-z0-9]{1,12})\s*-->\s*$/i.exec(item[2]);
        const itemText = line(linked ? item[2].slice(0, linked.index) : item[2]);
        if (itemText || item[1] !== undefined) {
          card.items.push({
            text: itemText,
            done: !!item[1] && item[1] !== " ",
            ...(linked ? {to: linked[1].toLowerCase()} : {}),
          });
        }
        continue;
      }
      if (card) {
        if (raw.trim()) { card.notes.push(raw.replace(/\s+$/, "")); }
      } else if (!archived && raw.trim()) {
        preamble.push(raw.replace(/\s+$/, ""));
      }
    }
    const seen = new Set();
    const without = cards.filter((c) => {
      const has = !!c.id && !seen.has(c.id);
      if (has) { seen.add(c.id); }
      return !has;
    });
    for (const c of without) {
      const isOnly = !without.some((o) => o !== c && o.title === c.title);
      const known = isOnly ? c.title : `${c.title}\n${c.items.length ? c.items[0].text : ""}`;
      let n = 0;
      do { c.id = sha1Hex(`${known} ${n++}`).slice(0, 8); } while (seen.has(c.id));
      seen.add(c.id);
    }
    cards.forEach(orderCard);
    return {preamble: preamble.join("\n"), cards};
  }

  function getModel(mdText) {
    if (mdText === cachedText && cachedModel) { return cachedModel; }
    cachedText = mdText;
    cachedModel = parse(mdText);
    return cachedModel;
  }

  // Validates http://, https://, and www. web addresses only (rejects http:///... and dot-only hosts).
  function safeWebUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || /[\x00-\x1f\x7f\s<>"]/.test(s)) { return null; }
    let candidate;
    if (/^https?:\/\/[^/\\]/i.test(s)) {
      candidate = s;
    } else if (/^www\.[^\s\p{C}<>"`\\/?#]+\.[^\s\p{C}<>"`\\/?#]+/iu.test(s)) {
      candidate = `https://${s}`;
    } else {
      return null;
    }
    try {
      const u = new URL(candidate);
      if (u.protocol !== "http:" && u.protocol !== "https:") { return null; }
      if (!u.hostname || /^\.+$/.test(u.hostname)) { return null; }
      return candidate;
    } catch (e) {
      return null;
    }
  }

  // Strips trailing sentence punctuation, closing quotes/backticks, and unmatched '}' from bare web URLs.
  function trimUrlPunct(raw) {
    let url = String(raw || "");
    let tail = "";
    const pairs = {")": "(", "]": "[", "}": "{"};
    while (url.length) {
      const last = url[url.length - 1];
      if (/[.,;:!?'*~`’”]/.test(last)) {
        tail = last + tail;
        url = url.slice(0, -1);
        continue;
      }
      if (pairs[last]) {
        const openCh = pairs[last];
        let openN = 0, closeN = 0;
        for (let i = 0; i < url.length; i++) {
          if (url[i] === openCh) { openN++; }
          else if (url[i] === last) { closeN++; }
        }
        if (closeN > openN) {
          tail = last + tail;
          url = url.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return {url, tail};
  }

  // Single-pass safe formatter aligned with TruVist src/tasks.js:linksOf() (commit fd573ba):
  // - [name](evernote:///view/...) -> plain name inline + Evernote icon (if name is a NOTE_URL, treated as bare icon)
  // - bare evernote:///view/...    -> omitted (with enclosing (), [], <>, quotes/backticks) + Evernote icon
  // - [name](http/https/www...)    -> clickable web link showing name, tooltip = href
  // - bare http/https/www...       -> clickable web link (trailing punctuation stripped), tooltip = href
  // - any other scheme, malformed evernote URL, or HTML -> strictly escaped plain text
  function formatItemText(text) {
    const written = String(text == null ? "" : text);
    const webs = [];
    const notes = [];
    let shown = "";
    let from = 0;
    LINK_RE.lastIndex = 0;
    for (let m = LINK_RE.exec(written); m; m = LINK_RE.exec(written)) {
      const {name, note, web, bareNote, bareWeb} = m.groups;
      // Reject malformed bare Evernote URLs with traversal/double-slash/query/fragment/percent/tag suffixes,
      // while allowing valid punctuation continuations like `- draft` or trailing sentence `.` (TruVist fd573ba).
      if (bareNote) {
        const after = written.slice(m.index + bareNote.length);
        const adjacentNote = bareNote.endsWith("/") && /^evernote:\/\/\/view\//.test(after);
        const badAfter = bareNote.endsWith("/")
          ? /^(?:\.\.|\.(?:\/)|[/?#<%]|[-_][A-Za-z0-9]|[A-Za-z0-9])/.test(after)
          : /^(?:\/\.\.?(?:\/|$)|\/[/?#<%]|\/\/|[?#<%]|[-_][A-Za-z0-9])/.test(after);
        if (!adjacentNote && badAfter) {
          const skip = (/^(?:(?![,;|](?:https?:\/\/|www\.|evernote:))[^\s<>()[\]"'`])*/i.exec(written.slice(m.index)) || [bareNote])[0].length;
          LINK_RE.lastIndex = m.index + Math.max(skip, bareNote.length);
          continue;
        }
      }
      const named = Boolean(name && name.trim() && !(note && NOTE_URL.test(name.trim())));
      const address = web || (bareWeb && trimUrlPunct(bareWeb).url);
      const href = address ? safeWebUrl(address) : (note || bareNote);
      if (!href || (web && !named)) {
        // Not a valid link (e.g. empty name or invalid URL); scan inside for any valid inner address.
        LINK_RE.lastIndex = m.index + 1;
        continue;
      }
      let at = m.index;
      let end = at + (bareWeb ? address.length : m[0].length);
      if (!named && !address) {
        // Strip enclosing brackets/quotes around a bare Evernote link, plus redundant surrounding space.
        while (at > from && ["()", "[]", "<>", "``", "''", '""', "“”", "‘’"].includes(written.slice(at - 1, at) + written.slice(end, end + 1))) {
          at -= 1;
          end += 1;
        }
        if (at > from && written[at - 1] === " " && /^(?:$|[\s.,;:!?'"…)\]}»”’）】」』》。，、；：！？])/.test(written.slice(end, end + 1))) {
          at -= 1;
        } else if (!shown && at === from && written[end] === " ") {
          end += 1;
        }
      }
      shown += written.slice(from, at);
      if (address) {
        const label = named ? name : address;
        webs.push({at: shown.length, n: label.length, url: href});
        shown += label;
      } else if (named) {
        shown += name;
        notes.push({name: name.trim(), url: href});
      } else {
        notes.push({name: "", url: href});
      }
      from = end;
      LINK_RE.lastIndex = end;
    }
    shown += written.slice(from);

    let html = "";
    let pos = 0;
    for (const {at, n, url} of webs) {
      html += esc(shown.slice(pos, at))
        + `<a class="tweb" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(url)}">${esc(shown.slice(at, at + n))}</a>`;
      pos = at + n;
    }
    html += esc(shown.slice(pos));
    return {html, plain: shown.trim(), shown, webs, notes};
  }

  function agoPhrase(sec, nowMs) {
    if (!Number.isFinite(sec)) { return ""; }
    const m = Math.max(0, Math.round((nowMs - sec * 1000) / 60000));
    if (m < 1) { return "just now"; }
    if (m < 60) { return `${m} min ago`; }
    const h = Math.round(m / 60);
    if (h < 48) { return `${h} h ago`; }
    return `${Math.round(h / 24)} days ago`;
  }

  function formatStamp(sec) {
    if (!Number.isFinite(sec)) { return ""; }
    try {
      return new Date(sec * 1000).toLocaleString([], {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false});
    } catch (e) {
      return new Date(sec * 1000).toISOString();
    }
  }

  // Fetches resources/tasks/TASKS.md and its latest commit timestamp via GitHub/GitLab API.
  // Uses commits?path=...&_=<ts> -> contents?ref=<sha> so Refresh gets new commits without 60s CDN cache lag.
  async function fetchTasks(apiCfg) {
    if (!apiCfg) { return null; }
    const token = getToken(apiCfg.provider, apiCfg.host);
    const branch = apiCfg.branch || "main";
    const bust = Date.now();

    if (apiCfg.provider === "gitlab") {
      const host = apiCfg.host || "gitlab.com";
      const apiBase = `https://${host}/api/v4/projects/${encodeURIComponent(apiCfg.repo)}`;
      const headers = token ? {"PRIVATE-TOKEN": token} : {};
      let sha = "";
      let changed = null;
      const cUrl = `${apiBase}/repository/commits?ref_name=${encodeURIComponent(branch)}&path=${encodeURIComponent(REL)}&per_page=1&_=${bust}`;
      const cr = await fetch(cUrl, {headers}).catch(() => null);
      if (cr && (cr.status === 401 || cr.status === 403)) {
        throw Object.assign(new Error(`GitLab authentication required (${cr.status})`), {auth: true});
      }
      if (cr && cr.ok) {
        const arr = await cr.json().catch(() => null);
        if (Array.isArray(arr) && arr.length) {
          const id = typeof arr[0].id === "string" ? arr[0].id.trim() : "";
          if (SHA_RE.test(id)) { sha = id; }
          const ts = Math.floor(Date.parse(arr[0].committed_date || arr[0].created_at) / 1000);
          if (Number.isFinite(ts)) { changed = ts; }
        }
      }
      const ref = sha || branch;
      const fUrl = `${apiBase}/repository/files/${encodeURIComponent(REL)}/raw?ref=${encodeURIComponent(ref)}&_=${bust}`;
      const fr = await fetch(fUrl, {headers});
      if (fr.status === 404) { return null; }
      if (fr.status === 401 || fr.status === 403) {
        throw Object.assign(new Error(`GitLab authentication required (${fr.status})`), {auth: true});
      }
      if (!fr.ok) {
        throw new Error(`GitLab API error ${fr.status} reading ${REL}`);
      }
      return {tasksMd: await fr.text(), tasksChanged: changed};
    }

    if (!GH_REPO_RE.test(String(apiCfg.repo || ""))) { return null; }
    const apiBase = `https://api.github.com/repos/${apiCfg.repo}`;
    const headers = {Accept: "application/vnd.github+json", ...(token ? {Authorization: `Bearer ${token}`} : {})};
    let sha = "";
    let changed = null;
    const cUrl = `${apiBase}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(REL)}&per_page=1&_=${bust}`;
    const cr = await fetch(cUrl, {headers}).catch(() => null);
    if (cr && (cr.status === 401 || cr.status === 403)) {
      throw Object.assign(new Error(`GitHub authentication required (${cr.status})`), {auth: true});
    }
    if (cr && cr.ok) {
      const arr = await cr.json().catch(() => null);
      if (Array.isArray(arr) && arr.length) {
        const s = typeof arr[0].sha === "string" ? arr[0].sha.trim() : "";
        if (SHA_RE.test(s)) { sha = s; }
        const iso = (arr[0].commit && arr[0].commit.committer && arr[0].commit.committer.date)
          || (arr[0].commit && arr[0].commit.author && arr[0].commit.author.date) || "";
        const ts = Math.floor(Date.parse(iso) / 1000);
        if (Number.isFinite(ts)) { changed = ts; }
      }
    }
    const encPath = REL.split("/").map(encodeURIComponent).join("/");
    const fUrl = sha
      ? `${apiBase}/contents/${encPath}?ref=${encodeURIComponent(sha)}`
      : `${apiBase}/contents/${encPath}?ref=${encodeURIComponent(branch)}&_=${bust}`;
    const fr = await fetch(fUrl, {headers});
    if (fr.status === 404) { return null; }
    if (fr.status === 401 || fr.status === 403) {
      throw Object.assign(new Error(`GitHub authentication required (${fr.status})`), {auth: true});
    }
    if (!fr.ok) {
      throw new Error(`GitHub API error ${fr.status} reading ${REL}`);
    }
    const data = await fr.json();
    if (data && typeof data.content === "string") {
      return {tasksMd: decodeBase64Utf8(data.content), tasksChanged: changed};
    }
    throw new Error(`Unexpected GitHub API response reading ${REL}`);
  }

  async function refreshTasks(manual) {
    const d = state.data;
    if (!d || refreshing) { return; }
    refreshing = true;
    try {
      if (state.api) {
        const res = await fetchTasks(state.api);
        if (state.data !== d) { return; }
        if (res && res.tasksMd != null) {
          d.tasksMd = res.tasksMd;
          d.tasksChanged = res.tasksChanged;
          d.generatedAt = new Date().toISOString();
          lastError = "";
        } else {
          d.tasksMd = null;
          d.tasksChanged = null;
          lastError = "";
        }
        render();
        if (manual && toast) { toast(res ? "Tasks refreshed." : "No TASKS.md found."); }
        return;
      }
      if (d.source === "server") {
        const r = await fetch("data.json", {cache: "no-store"});
        if (!r.ok) { throw new Error(`HTTP ${r.status} reading data.json`); }
        const next = await r.json();
        if (state.data === d) {
          state.data = next;
          lastDataRef = next;
          lastError = "";
          render();
          if (manual && toast) { toast("Tasks refreshed."); }
        }
        return;
      }
      if (d.source === "relative-http") {
        const r = await fetch(`../../${REL}`, {cache: "no-store"});
        if (state.data !== d) { return; }
        if (r.status === 404) {
          d.tasksMd = null;
          d.tasksChanged = null;
          lastError = "";
          render();
          if (manual && toast) { toast("No TASKS.md found."); }
          return;
        }
        if (!r.ok) { throw new Error(`HTTP ${r.status} reading ${REL}`); }
        d.tasksMd = await r.text();
        d.generatedAt = new Date().toISOString();
        lastError = "";
        render();
        if (manual && toast) { toast("Tasks refreshed."); }
      }
    } catch (err) {
      lastError = err && err.message ? err.message : "Could not refresh tasks";
      if (state.data === d && state.tab === "tasks") { render(); }
    } finally {
      refreshing = false;
    }
  }

  function cardMatchesQuery(c, q) {
    if (!q) { return true; }
    if ((c.title || "").toLowerCase().includes(q)) { return true; }
    if (c.notes.some((n) => n.toLowerCase().includes(q))) { return true; }
    return c.items.some((i) => formatItemText(i.text).plain.toLowerCase().includes(q));
  }

  function jumpToList(targetId, fromId = "", isBack = false) {
    const d = state.data;
    if (!d || d.tasksMd == null || !targetId) { return; }
    const model = getModel(d.tasksMd);
    const dest = model.cards.find((c) => c.id === targetId);
    if (!dest) { return; }
    // Ensure destination card is never hidden behind an active color or search filter.
    if (colorFilter !== null && dest.color !== colorFilter) { colorFilter = null; }
    const q = query.trim().toLowerCase();
    if (q && !cardMatchesQuery(dest, q)) { query = ""; }
    if (isBack) {
      jumpOrigin = null;
    } else if (fromId && fromId !== dest.id && model.cards.some((c) => c.id === fromId)) {
      jumpOrigin = {to: dest.id, from: fromId};
    } else {
      jumpOrigin = null;
    }
    openCards.add(dest.id);
    if (dest.archived) { archivedOpen = true; }
    render();
    if (typeof document === "undefined" || typeof document.querySelector !== "function") { return; }
    const escId = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(dest.id) : dest.id;
    const card = document.querySelector(`[data-tcard="${escId}"]`);
    if (card) {
      if (typeof card.scrollIntoView === "function") { card.scrollIntoView({behavior: "smooth", block: "center"}); }
      if (card.classList) {
        card.classList.remove("tflash");
        card.classList.add("tflash");
        setTimeout(() => card.classList.remove("tflash"), 1700);
      }
    }
  }

  function bindEvents() {
    if (eventsBound || typeof document === "undefined" || typeof document.getElementById !== "function") { return; }
    const app = document.getElementById("app");
    if (!app || typeof app.addEventListener !== "function") { return; }
    eventsBound = true;
    app.addEventListener("click", (ev) => {
      if (state.tab !== "tasks") { return; }
      const closest = ev.target && typeof ev.target.closest === "function" ? (sel) => ev.target.closest(sel) : () => null;
      if (closest("a.tweb, a.tnote")) {
        if (typeof ev.stopPropagation === "function") { ev.stopPropagation(); }
        return;
      }
      const backBtn = closest("[data-tjump-back]");
      if (backBtn) {
        if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
        if (typeof ev.stopPropagation === "function") { ev.stopPropagation(); }
        jumpToList(backBtn.dataset ? backBtn.dataset.tjumpBack : "", "", true);
        return;
      }
      const jump = closest("[data-tjump]");
      if (jump) {
        if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
        if (typeof ev.stopPropagation === "function") { ev.stopPropagation(); }
        if (jump.classList && jump.classList.contains("gone")) { return; }
        const srcCard = closest("[data-tcard]");
        const fromId = srcCard && srcCard.dataset ? srcCard.dataset.tcard : "";
        jumpToList(jump.dataset ? jump.dataset.tjump : "", fromId, false);
        return;
      }
      const colorBtn = closest("[data-tcolor]");
      if (colorBtn) {
        const raw = colorBtn.dataset ? colorBtn.dataset.tcolor : "";
        const val = raw === "none" ? "" : raw;
        colorFilter = colorFilter === val ? null : val;
        render();
        return;
      }
      if (closest("[data-tasks-clear]")) {
        query = "";
        colorFilter = null;
        render();
        return;
      }
      if (closest("[data-tasks-top]")) {
        if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
          window.scrollTo({top: 0, behavior: "smooth"});
        }
        return;
      }
      const actBtn = closest("[data-tasks-action]");
      if (actBtn) {
        const act = actBtn.dataset ? actBtn.dataset.tasksAction : "";
        const d = state.data;
        if (act === "expand" && d && d.tasksMd != null) {
          const q = query.trim().toLowerCase();
          getModel(d.tasksMd).cards
            .filter((c) => !c.archived && (colorFilter === null || c.color === colorFilter) && cardMatchesQuery(c, q))
            .forEach((c) => openCards.add(c.id));
          render();
        } else if (act === "collapse") {
          openCards.clear();
          archivedOpen = false;
          jumpOrigin = null;
          render();
        }
        return;
      }
      const toggle = closest("[data-tcard-toggle]");
      if (toggle) {
        const id = toggle.dataset ? toggle.dataset.tcardToggle : "";
        if (!id) { return; }
        if (openCards.has(id)) {
          openCards.delete(id);
          if (jumpOrigin && jumpOrigin.to === id) { jumpOrigin = null; }
        } else {
          openCards.add(id);
        }
        render();
      }
    });
    app.addEventListener("input", (ev) => {
      if (state.tab !== "tasks" || !ev.target || ev.target.id !== "tasksSearchInput") { return; }
      const pos = ev.target.selectionStart;
      query = ev.target.value;
      render();
      const again = document.getElementById("tasksSearchInput");
      if (again) {
        if (typeof again.focus === "function") { again.focus(); }
        try { again.setSelectionRange(pos, pos); } catch (e) {}
      }
    });
    app.addEventListener("keydown", (ev) => {
      if (state.tab !== "tasks") { return; }
      if (ev.key === "Enter" || ev.key === " ") {
        const closest = ev.target && typeof ev.target.closest === "function" ? (sel) => ev.target.closest(sel) : () => null;
        if (closest("a, button, input")) { return; }
        const t = closest("[data-tcard-toggle]");
        if (t) { ev.preventDefault(); t.click(); }
      }
    });
    app.addEventListener("toggle", (ev) => {
      if (ev.target && ev.target.dataset && ev.target.dataset.tasksArchived !== undefined) {
        archivedOpen = !!ev.target.open;
      }
    }, true);
  }

  function renderTasksTab(d, now) {
    injectStyles();
    bindEvents();
    if (!d || d.tasksMd == null) {
      return `<p class="muted">No TASKS.md found.</p>`;
    }
    if (d !== lastDataRef) {
      openCards.clear();
      archivedOpen = false;
      query = "";
      colorFilter = null;
      jumpOrigin = null;
      lastError = "";
      lastDataRef = d;
    }
    const model = getModel(d.tasksMd);
    const cards = model.cards;
    const active = cards.filter((c) => !c.archived);
    const archived = cards.filter((c) => c.archived);
    const byId = new Map(cards.map((c) => [c.id, c]));
    const named = (c) => (c.title ? `“${c.title}”` : "an untitled list");

    const q = query.trim().toLowerCase();
    const isFiltered = Boolean(q || colorFilter !== null);
    const matches = (c) => (colorFilter === null || c.color === colorFilter) && cardMatchesQuery(c, q);
    const shownActive = active.filter(matches);
    const shownArchived = archived.filter(matches);

    const linkedFrom = new Map();
    for (const c of cards) {
      for (const i of c.items) {
        if (i.to && i.to !== c.id && byId.has(i.to)) {
          const from = linkedFrom.get(i.to) || [];
          if (!from.includes(c)) { from.push(c); }
          linkedFrom.set(i.to, from);
        }
      }
    }

    const noteIcons = (notes) => notes.map(({name, url}) => {
      const tip = name ? `Open the note “${name}” in Evernote` : "Open the note in Evernote";
      return `<a class="ticon tnote" href="${esc(url)}" title="${esc(tip)}" aria-label="${esc(tip)}">${EVERNOTE_ICON}</a>`;
    }).join("");

    const jumpIcon = (i) => {
      if (!i.to) { return ""; }
      const dest = byId.get(i.to);
      const tip = dest ? `Go to the list ${named(dest)}${dest.archived ? ", under Archived" : ""}` : "The list this item linked to was deleted";
      return `<button type="button" class="ticon tjump${dest ? "" : " gone"}" data-tjump="${esc(i.to)}" title="${esc(tip)}" aria-label="${esc(tip)}"${dest ? "" : " disabled"}>${LINK_ICON}</button>`;
    };

    // Aligned with TruVist fd573ba: bold only while unchecked and linked to another red list.
    const isRedLink = (i, c) => {
      if (i.done || !i.to || i.to === c.id) { return false; }
      const dest = byId.get(i.to);
      return Boolean(dest && dest.color === "red");
    };

    const renderCard = (c) => {
      const isOpen = openCards.has(c.id);
      const openItems = c.items.filter((i) => !i.done);
      const doneItems = c.items.filter((i) => i.done);
      const done = doneItems.length;
      const previewSource = q
        ? [...openItems.filter((i) => formatItemText(i.text).plain.toLowerCase().includes(q)),
          ...openItems.filter((i) => !formatItemText(i.text).plain.toLowerCase().includes(q))]
        : openItems;
      const shown = previewSource.slice(0, PREVIEW);
      const titleHtml = c.title ? esc(c.title) : `<span class="muted">Untitled</span>`;

      const renderRow = (i, cls) => {
        const fmt = formatItemText(i.text);
        const label = fmt.plain || (fmt.notes.length ? "a note in Evernote" : "Task item");
        const redCls = isRedLink(i, c) ? " tred-link" : "";
        const textHtml = fmt.html ? `<span class="ttext">${fmt.html}</span>` : "";
        return `<li class="${cls}${redCls}">`
          + `<input type="checkbox" class="tchk" disabled${i.done ? " checked" : ""} aria-label="${esc(label)}">`
          + `${textHtml}${noteIcons(fmt.notes)}${jumpIcon(i)}</li>`;
      };

      const preview = `<ul class="tpreview" data-tcard-toggle="${esc(c.id)}">`
        + shown.map((i) => renderRow(i, "tprev-item")).join("")
        + (openItems.length > PREVIEW ? `<li class="muted small">… ${openItems.length - PREVIEW} more</li>` : "")
        + (done ? `<li class="muted small">+ ${done} checked item${done === 1 ? "" : "s"}</li>` : "")
        + (!c.items.length ? `<li class="muted small">${c.notes.length ? esc(c.notes[0]) : "No items yet"}</li>` : "")
        + `</ul>`;

      let moreHtml = "";
      if (isOpen) {
        const fromBack = jumpOrigin && jumpOrigin.to === c.id ? byId.get(jumpOrigin.from) : null;
        const backHtml = fromBack
          ? `<div class="tback-bar"><button type="button" class="tback-btn" data-tjump-back="${esc(fromBack.id)}">← Back to ${fromBack.title ? esc(fromBack.title) : "Untitled"}</button></div>`
          : "";
        const from = linkedFrom.get(c.id);
        const notesHtml = c.notes.length ? `<div class="tnotes muted small">${c.notes.map(esc).join("<br>")}</div>` : "";
        const fromHtml = from
          ? `<div class="tfrom muted small"><span>Linked from</span> ${from.map((f) => `<button type="button" class="tfrom-link" data-tjump="${esc(f.id)}" title="${esc(`Go to the list ${named(f)}`)}">${f.title ? esc(f.title) : "Untitled"}</button>`).join(", ")}</div>`
          : "";
        const openHtml = openItems.length
          ? `<ul class="titems">${openItems.map((i) => renderRow(i, "titem")).join("")}</ul>`
          : (!done ? `<p class="muted small" style="margin:2px 0 0">No items yet.</p>` : "");
        const doneHtml = done
          ? `<div class="tdone-head muted small">${done} checked item${done === 1 ? "" : "s"}</div>`
            + `<ul class="titems done">${doneItems.map((i) => renderRow(i, "titem done")).join("")}</ul>`
          : "";
        moreHtml = `<div class="more">${backHtml}${notesHtml}${fromHtml}${openHtml}${doneHtml}</div>`;
      }

      return `<article class="card tcard${isOpen ? " open" : ""}" data-tcard="${esc(c.id)}"${c.color ? ` data-tint="${c.color}"` : ""}>`
        + `<div class="card-head" data-tcard-toggle="${esc(c.id)}" tabindex="0" role="button" aria-expanded="${isOpen ? "true" : "false"}">`
        + `<div class="card-title"><span class="name">${titleHtml}</span>`
        + (c.items.length ? `<span class="count">${done}/${c.items.length}</span>` : "")
        + `<span class="chev" aria-hidden="true"></span></div></div>`
        + preview
        + moreHtml
        + `</article>`;
    };

    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    const changedSec = Number(d.tasksChanged);
    const changedHtml = Number.isFinite(changedSec) && changedSec > 0
      ? `<span><code>TASKS.md</code> last changed <strong>${esc(formatStamp(changedSec))}</strong> (${esc(agoPhrase(changedSec, nowMs))})</span>`
      : `<span><code>TASKS.md</code> (last-changed date unavailable)</span>`;
    const rawTasksUrl = typeof repoFileUrl === "function" && d.teamGit && d.teamGit.webBase
      ? repoFileUrl(d.teamGit, REL, false)
      : null;
    const tasksUrl = rawTasksUrl ? safeWebUrl(rawTasksUrl) : null;
    const repoLinkHtml = tasksUrl
      ? `<a href="${esc(tasksUrl)}" target="_blank" rel="noopener noreferrer">TASKS.md on ${d.teamGit.provider === "gitlab" ? "GitLab" : "GitHub"}</a>`
      : "";

    const bar = `<div class="tasks-bar">`
      + `<div class="tasks-meta">`
      + changedHtml
      + repoLinkHtml
      + `<span>View-only · press Refresh to update</span>`
      + (lastError ? `<span class="tasks-err">Last refresh failed: ${esc(lastError)}</span>` : "")
      + `</div>`
      + `<div class="tasks-actions">`
      + `<button type="button" class="btn sec small" data-tasks-action="expand">Expand all</button>`
      + `<button type="button" class="btn sec small" data-tasks-action="collapse">Collapse all</button>`
      + `</div></div>`;

    const filterNote = isFiltered
      ? `<span class="muted small">Showing ${shownActive.length} of ${active.length} active${archived.length ? `, ${shownArchived.length} archived` : ""}</span>`
        + `<button type="button" class="btn ghost small" data-tasks-clear>Clear</button>`
      : "";
    const toolbar = cards.length
      ? `<div class="tasks-toolbar">`
        + `<input type="search" id="tasksSearchInput" placeholder="Filter lists and items…" value="${esc(query)}" aria-label="Filter lists and items">`
        + filterNote
        + `</div>`
      : "";

    const tally = [...COLORS, ""].map((name) => [name, active.filter((c) => c.color === name).length]).filter(([, n]) => n);
    const colorsHtml = tally.length
      ? `<div class="tasks-colors">${tally.map(([name, n]) => {
        const isOn = colorFilter === name;
        const tip = isOn ? "Show all colors" : `Filter to ${n} ${name || "uncolored"} list${n === 1 ? "" : "s"}`;
        return `<button type="button" class="tcolor-btn${isOn ? " active" : ""}" data-tcolor="${esc(name || "none")}" aria-pressed="${isOn ? "true" : "false"}" title="${esc(tip)}">`
          + `<span class="tswatch"${name ? ` data-tint="${name}"` : ""} aria-hidden="true"></span>${n}<span class="sr">&nbsp;${esc(name || "uncolored")}</span></button>`;
      }).join("")}</div>`
      : "";

    const bodyHtml = shownActive.length
      ? `<div class="tasks-grid">${shownActive.map(renderCard).join("")}</div>`
      : (isFiltered
        ? `<p class="muted">No matching ${active.length ? "active " : ""}lists.${shownArchived.length ? " See Archived below." : ""}</p>`
        : `<p class="muted">No active lists in <code>TASKS.md</code>.</p>`);

    const openArch = archivedOpen || Boolean(q && shownArchived.length);
    const archivedHtml = shownArchived.length
      ? `<details class="tarchived" data-tasks-archived${openArch ? " open" : ""}>`
        + `<summary class="tarchived-head"><strong>Archived</strong> <span class="count">${shownArchived.length}</span></summary>`
        + `<div class="tasks-grid">${shownArchived.map(renderCard).join("")}</div>`
        + `</details>`
      : "";

    const footHtml = cards.length
      ? `<div class="tasks-foot"><button type="button" class="btn ghost small" data-tasks-top>↑ Top</button></div>`
      : "";

    return `<div class="tasks-wrap">${bar}${toolbar}${colorsHtml}${bodyHtml}${archivedHtml}${footHtml}</div>`;
  }

  return {
    REL, COLORS, PREVIEW, NOTE_URL,
    parse, formatItemText, safeWebUrl, trimUrlPunct,
    fetchTasks, refreshTasks, renderTasksTab, jumpToList,
  };
};
