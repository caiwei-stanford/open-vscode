// The Tasks tab of the team-git web view (job 00066): index.html loads this file if present and passes its helpers.
// Kept apart from index.html so index.html stays under 100 KB; without this file, or on a team-git without
// resources/tasks/TASKS.md, the page has no Tasks tab and works as before.
// Reads resources/tasks/TASKS.md from git (GitHub/GitLab API online, build.py locally), keeps all lists strictly in
// page memory (never localStorage or sessionStorage), escapes all text (never raw HTML), allows only http, https, and
// evernote:///view/... links, and updates on page load or when Refresh is pressed (no background polling).
window.TeamGitTasks = function (v) {
  "use strict";
  const {state, render, esc, toast, decodeBase64Utf8, getToken} = v;

  const REL = "resources/tasks/TASKS.md";
  const COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "gray"];
  const PREVIEW = 6;
  const SHA_RE = /^[0-9a-f]{40,64}$/i;
  const GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
  const NOTE_URL = /^evernote:\/\/\/view\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/;
  const TOKEN_RE = /\[((?:[^[\]]|\[[^[\]]*\])+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|evernote:[^\s<>"]+|(?:https?:\/\/|www\.)[^\s<>"]+/gi;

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
  gap: 8px 12px; margin: 0 0 10px;
}
.tasks-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
  font-size: 0.9em; color: var(--muted); overflow-wrap: anywhere;
}
.tasks-actions { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.tasks-err { font-size: 0.88em; color: var(--warn); }
.tasks-colors { display: flex; flex-wrap: wrap; gap: 5px 14px; align-items: center; margin: 0 0 10px; }
.tcolor { display: inline-flex; align-items: center; gap: 5px; font-variant-numeric: tabular-nums; }
.tswatch {
  width: 14px; height: 14px; border-radius: 50%; display: inline-block; box-sizing: border-box; flex: none;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--wash, transparent) 55%, var(--bg));
}
.tswatch:not([data-tint]) { background: var(--card-bg); }
.tcolor .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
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
.tnotes, .tfrom, .titems, .tdone-head { max-width: 780px; }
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
.tcard.tflash { animation: truvist-tflash 1.6s ease-out; }
@keyframes truvist-tflash {
  0%, 35% { box-shadow: 0 0 0 3px var(--focus); }
  100% { box-shadow: 0 0 0 3px transparent; }
}
@media (min-width: 600px) {
  .tasks-grid > .tcard.open { grid-column: 1 / -1; }
}
@media (max-width: 520px) {
  .tasks-grid { grid-template-columns: 1fr; }
  .tchk { width: 18px; height: 18px; margin-top: 1px; }
  .tpreview .tchk { margin-top: 0; }
  .ticon { min-width: 32px; min-height: 32px; margin: -6px 0; padding: 4px; }
  .ticon svg { width: 18px; height: 18px; }
  .titem { gap: 8px; padding: 6px 2px; }
  .tpreview li { gap: 7px; padding: 5px 0; }
  .tfrom-link { padding: 3px 2px; }
}
`;
    document.head.appendChild(style);
  }

  // Deterministic fallback id matching TruVist src/tasks.js freshId(seen, 'n' + c.at).
  function freshId(seen, seed) {
    if (seed && !seen.has(seed)) { return seed; }
    let k = 0;
    while (seen.has(`x${k}`)) { k++; }
    return `x${k}`;
  }

  function orderCard(card) {
    card.items = [...card.items.filter((i) => !i.done), ...card.items.filter((i) => i.done)];
    return card;
  }

  // Parse TASKS.md identically to TruVist src/tasks.js:parse().
  function parse(text) {
    const cards = [];
    const preamble = [];
    let archived = false;
    let card = null;
    let n = 0;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const top = /^#(?!#)\s*(.*?)\s*$/.exec(raw);
      if (top) {
        if (/^archived$/i.test(top[1])) { archived = true; card = null; }
        continue;
      }
      const head = /^##(?!#)\s*(.*?)\s*(?:<!--(.*?)-->)?\s*$/.exec(raw);
      if (head) {
        const meta = Object.create(null);
        for (const part of String(head[2] || "").split(/[;,]/)) {
          const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(part);
          if (m) { meta[m[1].toLowerCase()] = m[2]; }
        }
        card = {
          id: /^[a-z0-9]{1,12}$/i.test(meta.id || "") ? meta.id.toLowerCase() : "",
          title: line(head[1]),
          color: COLORS.includes(meta.color) ? meta.color : "",
          archived,
          notes: [],
          items: [],
          at: n++,
        };
        cards.push(card);
        continue;
      }
      const item = /^\s*[-*+]\s+(?:\[([ xX])\]\s*)?(.*)$/.exec(raw);
      if (card && item) {
        const linked = /^(.*?)\s*<!--\s*to\s*:\s*([a-z0-9]{1,12})\s*-->\s*$/i.exec(item[2]);
        const itemText = line(linked ? linked[1] : item[2]);
        if (itemText || item[1] !== undefined) {
          card.items.push({
            text: itemText,
            done: !!item[1] && item[1] !== " ",
            ...(linked ? {to: linked[2].toLowerCase()} : {}),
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
    for (const c of cards) {
      if (!c.id || seen.has(c.id)) { c.id = freshId(seen, `n${c.at}`); }
      seen.add(c.id);
      delete c.at;
      orderCard(c);
    }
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
    } else if (/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(s)) {
      candidate = `https://${s}`;
    } else {
      return null;
    }
    try {
      const u = new URL(candidate);
      if (u.protocol !== "http:" && u.protocol !== "https:") { return null; }
      if (!u.hostname || u.hostname === "." || u.hostname === "..") { return null; }
      return candidate;
    } catch (e) {
      return null;
    }
  }

  // Strips sentence-ending punctuation, closing quotes/backticks, and unmatched closing brackets from bare URLs.
  function trimUrlPunct(raw) {
    let url = String(raw || "");
    let tail = "";
    const pairs = {")": "(", "]": "[", "}": "{"};
    while (url.length) {
      const last = url[url.length - 1];
      if (/[.,;:!?'`’”]/.test(last)) {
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

  // Single-pass safe formatter for an item's text:
  // - [name](evernote:///view/...) -> plain name inline + Evernote icon after text (never shows address)
  // - bare evernote:///view/...    -> omitted from text + Evernote icon after text (never shows address)
  // - [name](http/https/www...)    -> clickable web link showing name, tooltip = href
  // - bare http/https/www...       -> clickable web link (trailing punctuation stripped), tooltip = href
  // - any other scheme or HTML     -> strictly escaped plain text
  function formatItemText(text) {
    const src = String(text == null ? "" : text);
    const notes = [];
    const tokens = [];
    let from = 0;
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(src)) !== null) {
      const idx = m.index;
      const whole = m[0];
      if (idx > from) {
        tokens.push({kind: "text", val: src.slice(from, idx)});
      }
      if (m[1] !== undefined && m[2] !== undefined) {
        const name = m[1];
        const target = m[2];
        if (name.trim() && NOTE_URL.test(target)) {
          tokens.push({kind: "text", val: name});
          notes.push({name: name.trim(), url: target});
        } else {
          const href = name.trim() ? safeWebUrl(target) : null;
          if (href) {
            tokens.push({kind: "web", label: name, href});
          } else {
            tokens.push({kind: "text", val: whole});
          }
        }
      } else if (/^evernote:/i.test(whole)) {
        const prev = idx > 0 ? src[idx - 1] : "";
        const nextCh = src[idx + whole.length] || "";
        let {url, tail} = trimUrlPunct(whole);
        if ((prev && /[A-Za-z0-9_.@/-]/.test(prev)) || nextCh === "<" || !NOTE_URL.test(url)) {
          tokens.push({kind: "text", val: whole});
        } else {
          const openFor = {"`": "`", "'": "'", "”": "“", "’": "‘"};
          const lastTk = tokens[tokens.length - 1];
          if (tail && openFor[tail[0]] && lastTk && lastTk.kind === "text" && lastTk.val.endsWith(openFor[tail[0]])) {
            lastTk.val = lastTk.val.slice(0, -1);
            tail = tail.slice(1);
          }
          notes.push({name: "", url});
          tokens.push({kind: "gap"});
          if (tail) { tokens.push({kind: "text", val: tail}); }
        }
      } else {
        const prev = idx > 0 ? src[idx - 1] : "";
        if (prev && /[A-Za-z0-9_.@/-]/.test(prev)) {
          tokens.push({kind: "text", val: whole});
        } else {
          const {url, tail} = trimUrlPunct(whole);
          const href = safeWebUrl(url);
          if (href) {
            tokens.push({kind: "web", label: url, href});
            if (tail) { tokens.push({kind: "text", val: tail}); }
          } else {
            tokens.push({kind: "text", val: whole});
          }
        }
      }
      from = idx + whole.length;
    }
    if (from < src.length) {
      tokens.push({kind: "text", val: src.slice(from)});
    }
    // Collapse redundant spaces around stripped bare Evernote addresses.
    let html = "";
    let plain = "";
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      if (tk.kind === "gap") {
        const next = tokens[i + 1];
        if (plain.endsWith(" ") && next && next.kind === "text" && next.val.startsWith(" ")) {
          next.val = next.val.slice(1);
        } else if (!plain && next && next.kind === "text") {
          next.val = next.val.replace(/^\s+/, "");
        }
        continue;
      }
      if (tk.kind === "text") {
        let val = tk.val;
        if (tokens[i + 1] && tokens[i + 1].kind === "gap" && i + 2 === tokens.length) {
          val = val.replace(/\s+$/, "");
        }
        html += esc(val);
        plain += val;
      } else if (tk.kind === "web") {
        html += `<a class="tweb" href="${esc(tk.href)}" target="_blank" rel="noopener noreferrer" title="${esc(tk.href)}">${esc(tk.label)}</a>`;
        plain += tk.label;
      }
    }
    return {html, plain: plain.trim(), notes};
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
  async function fetchTasks(apiCfg, client) {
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
        const res = await fetchTasks(state.api, state.api.client);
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

  function jumpToList(targetId) {
    const d = state.data;
    if (!d || d.tasksMd == null || !targetId) { return; }
    const model = getModel(d.tasksMd);
    const dest = model.cards.find((c) => c.id === targetId);
    if (!dest) { return; }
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
      const jump = closest("[data-tjump]");
      if (jump) {
        if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
        if (typeof ev.stopPropagation === "function") { ev.stopPropagation(); }
        if (jump.classList && jump.classList.contains("gone")) { return; }
        jumpToList(jump.dataset ? jump.dataset.tjump : "");
        return;
      }
      const actBtn = closest("[data-tasks-action]");
      if (actBtn) {
        const act = actBtn.dataset ? actBtn.dataset.tasksAction : "";
        const d = state.data;
        if (act === "expand" && d && d.tasksMd != null) {
          getModel(d.tasksMd).cards.filter((c) => !c.archived).forEach((c) => openCards.add(c.id));
          render();
        } else if (act === "collapse") {
          openCards.clear();
          archivedOpen = false;
          render();
        }
        return;
      }
      const toggle = closest("[data-tcard-toggle]");
      if (toggle) {
        const id = toggle.dataset ? toggle.dataset.tcardToggle : "";
        if (!id) { return; }
        if (openCards.has(id)) { openCards.delete(id); } else { openCards.add(id); }
        render();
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
      lastError = "";
      lastDataRef = d;
    }
    const model = getModel(d.tasksMd);
    const cards = model.cards;
    const active = cards.filter((c) => !c.archived);
    const archived = cards.filter((c) => c.archived);
    const byId = new Map(cards.map((c) => [c.id, c]));
    const named = (c) => (c.title ? `“${c.title}”` : "an untitled list");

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
      const tip = name ? `Open the note “${name}” in Evernote` : "Open note in Evernote";
      return `<a class="ticon tnote" href="${esc(url)}" title="${esc(tip)}" aria-label="${esc(tip)}">${EVERNOTE_ICON}</a>`;
    }).join("");

    const jumpIcon = (i) => {
      if (!i.to) { return ""; }
      const dest = byId.get(i.to);
      const tip = dest ? `Go to the list ${named(dest)}${dest.archived ? ", under Archived" : ""}` : "The list this item linked to was deleted";
      return `<button type="button" class="ticon tjump${dest ? "" : " gone"}" data-tjump="${esc(i.to)}" title="${esc(tip)}" aria-label="${esc(tip)}"${dest ? "" : " disabled"}>${LINK_ICON}</button>`;
    };

    const isRedLink = (i, c) => {
      if (!i.to || i.to === c.id) { return false; }
      const dest = byId.get(i.to);
      return Boolean(dest && dest.color === "red");
    };

    const renderCard = (c) => {
      const isOpen = openCards.has(c.id);
      const openItems = c.items.filter((i) => !i.done);
      const doneItems = c.items.filter((i) => i.done);
      const done = doneItems.length;
      const shown = openItems.slice(0, PREVIEW);
      const titleHtml = c.title ? esc(c.title) : `<span class="muted">Untitled</span>`;

      const renderRow = (i, cls) => {
        const fmt = formatItemText(i.text);
        const label = fmt.plain || (fmt.notes.length ? "Evernote note" : "Task item");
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
        moreHtml = `<div class="more">${notesHtml}${fromHtml}${openHtml}${doneHtml}</div>`;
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

    const bar = `<div class="tasks-bar">`
      + `<div class="tasks-meta">`
      + changedHtml
      + `<span>View-only · press Refresh to update</span>`
      + (lastError ? `<span class="tasks-err">Last refresh failed: ${esc(lastError)}</span>` : "")
      + `</div>`
      + `<div class="tasks-actions">`
      + `<button type="button" class="btn sec small" data-tasks-action="expand">Expand all</button>`
      + `<button type="button" class="btn sec small" data-tasks-action="collapse">Collapse all</button>`
      + `</div></div>`;

    const tally = [...COLORS, ""].map((name) => [name, active.filter((c) => c.color === name).length]).filter(([, n]) => n);
    const colorsHtml = tally.length
      ? `<div class="tasks-colors muted small">${tally.map(([name, n]) => `<span class="tcolor" title="${esc(`${n} ${name || "uncolored"} list${n === 1 ? "" : "s"} on the board`)}">`
        + `<span class="tswatch"${name ? ` data-tint="${name}"` : ""} aria-hidden="true"></span>${n}<span class="sr">&nbsp;${esc(name || "uncolored")}</span></span>`).join("")}</div>`
      : "";

    const bodyHtml = active.length
      ? `<div class="tasks-grid">${active.map(renderCard).join("")}</div>`
      : `<p class="muted">No active lists in <code>TASKS.md</code>.</p>`;

    const archivedHtml = archived.length
      ? `<details class="tarchived" data-tasks-archived${archivedOpen ? " open" : ""}>`
        + `<summary class="tarchived-head"><strong>Archived</strong> <span class="count">${archived.length}</span></summary>`
        + `<div class="tasks-grid">${archived.map(renderCard).join("")}</div>`
        + `</details>`
      : "";

    return `<div class="tasks-wrap">${bar}${colorsHtml}${bodyHtml}${archivedHtml}</div>`;
  }

  return {
    REL, COLORS, PREVIEW, NOTE_URL,
    parse, formatItemText, safeWebUrl, trimUrlPunct,
    fetchTasks, refreshTasks, renderTasksTab, jumpToList,
  };
};
