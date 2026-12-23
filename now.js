// The Now tab of the team-git web view (job 00056): index.html loads this file if present and passes its helpers.
// Kept apart from index.html so index.html stays under 100 KB; without this file, the page has no Now tab.
// Reads the minimal JSON snapshot published by TruVist to refs/truvist/now (now.json), keeps it in memory only,
// renders every snapshot string strictly as escaped plain text, and refreshes every minute while on screen.
window.TeamGitNow = function (v) {
  "use strict";
  const {state, render, esc, chip, toast, decodeBase64Utf8, getToken} = v;

  const REF = "refs/truvist/now";
  const FILE = "now.json";
  const STALE_MS = 10 * 60 * 1000;
  const POLL_MS = 60 * 1000;
  const RESUME_MIN_MS = 15 * 1000;
  const SHA_RE = /^[0-9a-f]{40,64}$/;
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
  const ALLOWED_STATES = new Set(["asks", "done", "tool", "runs", "error", "interrupted", "stopped", "working"]);
  const SECTION_KEYS = ["sec:working", "sec:needsYou", "sec:toAdd", "sec:toReview", "sec:othersToReview"];
  const STATE_META = Object.assign(Object.create(null), {
    asks: {label: "asks", title: "Waiting for your answer"},
    done: {label: "done", title: "Turn finished"},
    tool: {label: "waits for permission", title: "Waiting on a quick tool call or permission"},
    runs: {label: "waits on a run", title: "Waiting on a long-running command or agent"},
    error: {label: "error", title: "Stopped on an error"},
    interrupted: {label: "interrupted", title: "Turn was interrupted"},
    stopped: {label: "stopped midway", title: "Quiet for over 10 minutes without finishing"},
    working: {label: "working", title: "Active now"},
  });
  const str = (x) => (typeof x === "string" ? x : "");

  let pollTimer = null;
  let polling = false;
  let lastFetchAt = 0;
  let lastError = "";
  let visBound = false;
  let clickBound = false;
  const openFolds = new Set();
  const closedSections = new Set();

  // Inject self-contained Now tab styles once (only when running in a browser DOM).
  function injectStyles() {
    if (typeof document === "undefined" || !document.head || !document.createElement) { return; }
    if (document.getElementById("truvist-now-style")) { return; }
    const style = document.createElement("style");
    style.id = "truvist-now-style";
    style.textContent = `
.now-wrap { max-width: 920px; }
.now-bar {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 8px 12px; margin: 0 0 12px;
}
.now-bar-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
  font-size: 0.9em; color: var(--muted);
}
.now-bar-actions { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.now-stale {
  padding: 10px 12px; margin: 0 0 14px; border-radius: 6px;
  border: 1px solid var(--danger); border-left: 4px solid var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, var(--bg));
  color: var(--fg); font-size: 0.94em; overflow-wrap: anywhere;
}
.now-stale strong { color: var(--danger); }
.now-err { font-size: 0.88em; color: var(--warn); }
.now-sec { margin: 0 0 8px; }
.now-sec[open] { margin-bottom: 18px; }
.now-sec > summary.now-sec-head {
  cursor: pointer; list-style: none; padding: 6px 4px; margin: 4px 0 0;
  border-radius: 6px; font-size: 1.12em; font-weight: 600;
  display: flex; align-items: center; gap: 7px; color: var(--fg);
  user-select: none; -webkit-user-select: none;
}
.now-sec:first-of-type > summary.now-sec-head { margin-top: 0; }
.now-sec > summary.now-sec-head:hover { background: var(--hover); }
.now-sec > summary.now-sec-head:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.now-sec > summary.now-sec-head::-webkit-details-marker { display: none; }
.now-sec > summary.now-sec-head::before {
  content: "\\25B8"; display: inline-block; width: 0.9em; font-size: 0.85em; color: var(--muted);
}
.now-sec[open] > summary.now-sec-head::before { content: "\\25BE"; }
.now-sec-body { margin-top: 6px; }
.now-key {
  display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 2px 0 8px;
  font-size: 0.85em; color: var(--muted);
}
.now-key > span { display: inline-flex; align-items: center; gap: 5px; }
.now-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.now-item {
  display: flex; gap: 9px; align-items: flex-start; padding: 8px 10px; min-width: 0;
  border: 1px solid var(--border); border-radius: 6px; background: var(--card-bg);
  overflow-wrap: anywhere;
}
.now-item.recent { opacity: 0.78; padding-top: 6px; padding-bottom: 6px; }
.now-dot {
  flex: none; width: 10px; height: 10px; border-radius: 50%; margin-top: 5px;
  background: var(--muted);
}
.now-key .now-dot { margin-top: 0; }
.now-state-asks .now-dot { background: #bc4c00; }
.now-state-done .now-dot { background: #0969da; }
.now-state-tool .now-dot, .now-state-runs .now-dot { background: #bf8700; }
.now-state-error .now-dot, .now-state-stopped .now-dot { background: #cf222e; }
.now-state-working .now-dot { background: #1a7f37; }
:root[data-theme="dark"] .now-state-asks .now-dot { background: #e8833a; }
:root[data-theme="dark"] .now-state-done .now-dot { background: #58a6ff; }
:root[data-theme="dark"] .now-state-tool .now-dot, :root[data-theme="dark"] .now-state-runs .now-dot { background: #e0a84a; }
:root[data-theme="dark"] .now-state-error .now-dot, :root[data-theme="dark"] .now-state-stopped .now-dot { background: #f47067; }
:root[data-theme="dark"] .now-state-working .now-dot { background: #5cbf8a; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .now-state-asks .now-dot { background: #e8833a; }
  :root:not([data-theme="light"]) .now-state-done .now-dot { background: #58a6ff; }
  :root:not([data-theme="light"]) .now-state-tool .now-dot, :root:not([data-theme="light"]) .now-state-runs .now-dot { background: #e0a84a; }
  :root:not([data-theme="light"]) .now-state-error .now-dot, :root:not([data-theme="light"]) .now-state-stopped .now-dot { background: #f47067; }
  :root:not([data-theme="light"]) .now-state-working .now-dot { background: #5cbf8a; }
}
.now-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.now-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 7px; min-width: 0; }
.now-where { font-weight: 500; }
.now-name { font-weight: 650; }
.now-sub { font-size: 0.9em; color: var(--muted); }
.now-purpose { font-size: 0.9em; color: var(--muted); }
.now-age {
  flex: none; min-width: 2.3em; padding: 1px 5px; border-radius: 4px; text-align: center;
  font-size: 0.82em; font-weight: 600; font-variant-numeric: tabular-nums;
  background: var(--badge-bg); color: var(--badge-fg); margin-top: 1px;
}
.now-fold { margin-top: 8px; }
.now-fold > summary {
  cursor: pointer; list-style: none; padding: 5px 2px; font-size: 0.95em;
  display: flex; align-items: center; gap: 6px; color: var(--fg);
}
.now-fold > summary::-webkit-details-marker { display: none; }
.now-fold > summary::before { content: "\\25B8"; display: inline-block; width: 0.9em; color: var(--muted); }
.now-fold[open] > summary::before { content: "\\25BE"; }
.now-fold > .now-list { margin-top: 6px; }
`;
    document.head.appendChild(style);
  }

  function isValidSnapshot(obj) {
    return Boolean(obj && typeof obj === "object" && !Array.isArray(obj)
      && obj.version === 1 && obj.sections && typeof obj.sections === "object" && !Array.isArray(obj.sections));
  }

  // Relative duration in a few words, matching TruVist src/inbox.js.
  function agoShort(ms, nowMs) {
    if (!Number.isFinite(ms)) { return ""; }
    const m = Math.max(0, Math.round((nowMs - ms) / 60000));
    if (m < 1) { return "just now"; }
    if (m < 60) { return `${m} min`; }
    const h = Math.round(m / 60);
    if (h < 48) { return `${h} h`; }
    return `${Math.round(h / 24)} days`;
  }

  function agoPhrase(ms, nowMs) {
    const s = agoShort(ms, nowMs);
    return !s ? "" : (s === "just now" ? s : `${s} ago`);
  }

  function daysSinceDate(ymd, nowMs) {
    const m = DATE_RE.exec(String(ymd || ""));
    if (!m) { return null; }
    const t = new Date(nowMs);
    const today = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    const then = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Math.max(0, Math.round((today - then) / 86400000));
  }

  function formatStamp(ms) {
    if (!Number.isFinite(ms)) { return "unknown time"; }
    try {
      return new Date(ms).toLocaleString([], {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false});
    } catch (e) {
      return new Date(ms).toISOString();
    }
  }

  // Fetches the latest snapshot JSON from GitHub (refs/truvist/now -> contents/now.json?ref=<sha>),
  // GitLab, or local server mode. Never writes anything to browser storage.
  async function fetchSnapshot(apiCfg) {
    const bust = Date.now();
    if (!apiCfg) {
      const r = await fetch(`${FILE}?_=${bust}`, {cache: "no-store"});
      if (r.status === 404) { return null; }
      if (!r.ok) { throw new Error(`HTTP ${r.status} reading ${FILE}`); }
      const snap = await r.json();
      if (isValidSnapshot(snap)) { lastFetchAt = bust; lastError = ""; return snap; }
      return null;
    }
    const token = getToken(apiCfg.provider, apiCfg.host);
    if (apiCfg.provider === "gitlab") {
      const host = apiCfg.host || "gitlab.com";
      const headers = token ? {"PRIVATE-TOKEN": token} : {};
      const url = `https://${host}/api/v4/projects/${encodeURIComponent(apiCfg.repo)}/repository/files/${encodeURIComponent(FILE)}/raw?ref=${encodeURIComponent(REF)}&_=${bust}`;
      const r = await fetch(url, {headers});
      if (r.status === 404) { return null; }
      if (r.status === 401 || r.status === 403) { throw Object.assign(new Error(`GitLab authentication required (${r.status})`), {auth: true}); }
      if (!r.ok) { throw new Error(`GitLab API error ${r.status} reading ${REF}`); }
      const snap = JSON.parse(await r.text());
      if (isValidSnapshot(snap)) { lastFetchAt = bust; lastError = ""; return snap; }
      return null;
    }
    if (!GH_REPO_RE.test(str(apiCfg.repo))) { return null; }
    // GitHub REST API: cache-busting query on git/ref avoids 60 s browser reuse without adding CORS headers;
    // contents/now.json?ref=<commitSha> is immutable per commit SHA.
    const apiBase = `https://api.github.com/repos/${apiCfg.repo}`;
    const headers = {Accept: "application/vnd.github+json", ...(token ? {Authorization: `Bearer ${token}`} : {})};
    const refUrl = `${apiBase}/git/ref/truvist/now?_=${bust}`;
    const refRes = await fetch(refUrl, {headers});
    if (refRes.status === 404) { return null; }
    if (refRes.status === 401 || refRes.status === 403) { throw Object.assign(new Error(`GitHub authentication required (${refRes.status})`), {auth: true}); }
    if (!refRes.ok) { throw new Error(`GitHub API error ${refRes.status} reading ${REF}`); }
    const refData = await refRes.json();
    const sha = refData && refData.object && typeof refData.object.sha === "string" ? refData.object.sha.trim() : "";
    if (!SHA_RE.test(sha)) { return null; }

    const fileUrl = `${apiBase}/contents/${encodeURIComponent(FILE)}?ref=${encodeURIComponent(sha)}`;
    const fileRes = await fetch(fileUrl, {headers});
    if (fileRes.status === 404) { return null; }
    if (fileRes.status === 401 || fileRes.status === 403) { throw Object.assign(new Error(`GitHub authentication required (${fileRes.status})`), {auth: true}); }
    if (!fileRes.ok) { throw new Error(`GitHub API error ${fileRes.status} reading ${FILE}`); }
    const fileData = await fileRes.json();
    if (!fileData || typeof fileData.content !== "string") { return null; }
    const snap = JSON.parse(decodeBase64Utf8(fileData.content));
    if (isValidSnapshot(snap)) { lastFetchAt = bust; lastError = ""; return snap; }
    return null;
  }

  async function refreshNow(manual = false) {
    const d = state.data;
    if (!d || !d.atlas || polling) { return; }
    if (!state.api && d.source !== "server") {
      if (manual) { render(); }
      return;
    }
    polling = true;
    try {
      const snap = await fetchSnapshot(state.api || null);
      lastFetchAt = Date.now();
      if (state.data !== d) { return; }
      if (snap) {
        d.now = snap;
        lastError = "";
      }
      if (state.tab === "now") { render(); }
      if (manual && toast) { toast(snap ? "Now snapshot refreshed." : "No Now snapshot found."); }
    } catch (err) {
      lastFetchAt = Date.now();
      lastError = err && err.message ? err.message : "Could not refresh snapshot";
      if (state.data === d && state.tab === "now") { render(); }
    } finally {
      polling = false;
    }
  }

  function isVisible() {
    return typeof document === "undefined" || document.visibilityState !== "hidden";
  }

  function stopTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function onVisibility() {
    if (!isVisible()) {
      stopTimer();
      return;
    }
    if (state.tab === "now" && state.data && state.data.now) {
      if (Date.now() - lastFetchAt >= RESUME_MIN_MS) { refreshNow(false); }
      syncTimer();
    }
  }

  function syncTimer() {
    if (!visBound && typeof document !== "undefined" && typeof document.addEventListener === "function") {
      visBound = true;
      document.addEventListener("visibilitychange", onVisibility);
    }
    const active = state.tab === "now" && state.data && isValidSnapshot(state.data.now) && isVisible();
    if (!active) {
      stopTimer();
      return;
    }
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (state.tab !== "now" || !isVisible()) { stopTimer(); return; }
        refreshNow(false);
      }, POLL_MS);
    }
  }

  function arr(list) { return Array.isArray(list) ? list : []; }

  function safeStateClass(st) {
    return ALLOWED_STATES.has(st) ? `now-state-${st}` : "now-state-other";
  }

  function renderSessionItem(c, nowMs, isWorking) {
    if (!c || typeof c !== "object") { return ""; }
    const st = str(c.state);
    const meta = (ALLOWED_STATES.has(st) && STATE_META[st]) || {label: st, title: ""};
    const label = str(c.stateLabel) || meta.label;
    const recent = Boolean(isWorking && c.recent);
    const sinceStr = str(c.since);
    const sinceMs = sinceStr ? Date.parse(sinceStr) : NaN;
    const when = recent
      ? (Number.isFinite(sinceMs) ? `active ${agoPhrase(sinceMs, nowMs)}` : "")
      : agoShort(sinceMs, nowMs);
    const teamGit = str(c.teamGit);
    const session = str(c.session);
    const job = str(c.job);
    const whereHtml = `<span class="now-where">${esc(teamGit)}</span>`;
    const nameHtml = session ? `<span class="now-name">${esc(session)}</span>` : "";
    const stateParts = [label ? esc(label) : "", when ? esc(when) : ""].filter(Boolean).join(" · ");
    const jobHtml = job ? `<div class="now-sub">Job ${esc(job)}</div>` : "";
    const cls = recent ? "now-item recent" : `now-item ${safeStateClass(st)}`;
    return `<li class="${cls}">`
      + `<span class="now-dot" title="${esc(meta.title || label)}"></span>`
      + `<div class="now-main">`
      + `<div class="now-line">${whereHtml}${nameHtml}${stateParts ? `<span class="now-sub">${stateParts}</span>` : ""}</div>`
      + jobHtml
      + `</div></li>`;
  }

  function renderAddItem(c, nowMs) {
    if (!c || typeof c !== "object") { return ""; }
    const sinceStr = str(c.since);
    const sinceMs = sinceStr ? Date.parse(sinceStr) : NaN;
    const written = Number.isFinite(sinceMs) ? `written ${agoPhrase(sinceMs, nowMs)}` : "";
    const teamGit = str(c.teamGit);
    const session = str(c.session);
    const stateLabel = str(c.stateLabel);
    const title = str(c.title);
    const whereHtml = `<span class="now-where">${esc(teamGit)}</span>`;
    const sessionHtml = session ? `<span class="now-name">${esc(session)}</span>` : "";
    const stateHtml = !session && stateLabel ? `<span class="now-sub">${esc(stateLabel)}</span>` : "";
    const titleHtml = title ? `<div class="now-purpose">${esc(title)}</div>` : "";
    return `<li class="now-item">`
      + `<div class="now-main">`
      + `<div class="now-line">${whereHtml}${sessionHtml}${stateHtml}${written ? `<span class="now-sub">${esc(written)}</span>` : ""}</div>`
      + titleHtml
      + `</div></li>`;
  }

  function renderReviewItem(c, nowMs, kind) {
    if (!c || typeof c !== "object") { return ""; }
    const sinceStr = str(c.since);
    const days = daysSinceDate(sinceStr, nowMs);
    const ageLabel = days == null ? "?" : `${days}d`;
    const colorStr = str(c.color);
    const color = HEX_RE.test(colorStr) ? colorStr : "#64748B";
    const head = [str(c.teamGit), str(c.job)].filter(Boolean).join(" ");
    const owner = str(c.owner);
    const pausedUntil = str(c.pausedUntil);
    const waitsUntil = str(c.waitsUntil);
    const status = str(c.status);
    const purpose = str(c.purpose);
    const meta = [
      sinceStr ? `since ${sinceStr}` : "",
      owner ? `by ${owner}` : "",
      kind === "paused" && pausedUntil ? `paused until ${pausedUntil}` : "",
      kind === "wait" && waitsUntil ? `waits until ${waitsUntil}` : "",
    ].filter(Boolean).join(" · ");
    return `<li class="now-item">`
      + `<span class="now-age" title="${esc(sinceStr ? `Since ${sinceStr}` : "No date")}">${esc(ageLabel)}</span>`
      + `<div class="now-main">`
      + `<div class="now-line"><span class="now-name">${esc(head)}</span>${chip(status, color)}`
      + (meta ? `<span class="now-sub">${esc(meta)}</span>` : "")
      + `</div>`
      + (purpose ? `<div class="now-purpose">${esc(purpose)}</div>` : "")
      + `</div></li>`;
  }

  function renderKey(items) {
    const present = Object.keys(STATE_META).filter((k) => items.some((x) => x && x.state === k));
    if (!present.length) { return ""; }
    return `<div class="now-key">${present.map((k) => `<span class="${safeStateClass(k)}"><span class="now-dot"></span>${esc(STATE_META[k].label)}</span>`).join("")}</div>`;
  }

  function bindActions() {
    if (clickBound || typeof document === "undefined" || typeof document.getElementById !== "function") { return; }
    const app = document.getElementById("app");
    if (!app || typeof app.addEventListener !== "function") { return; }
    clickBound = true;
    app.addEventListener("click", (ev) => {
      const btn = ev.target && typeof ev.target.closest === "function" ? ev.target.closest("[data-now-action]") : null;
      if (!btn || state.tab !== "now") { return; }
      const act = btn.dataset ? btn.dataset.nowAction : "";
      if (act === "expand") {
        closedSections.clear();
        render();
      } else if (act === "collapse") {
        SECTION_KEYS.forEach((k) => closedSections.add(k));
        openFolds.clear();
        render();
      }
    });
  }

  function renderFold(key, label, itemsHtml, count) {
    if (!count) { return ""; }
    const isOpen = openFolds.has(key) ? " open" : "";
    return `<details class="now-fold" data-now-fold="${esc(key)}"${isOpen}>`
      + `<summary><strong>${esc(label)}</strong> <span class="count">${count}</span></summary>`
      + `<ul class="now-list">${itemsHtml}</ul></details>`;
  }

  function renderSection(key, title, count, bodyHtml) {
    const isOpen = closedSections.has(key) ? "" : " open";
    return `<details class="now-sec" data-now-fold="${esc(key)}"${isOpen}>`
      + `<summary class="now-sec-head"><span class="now-sec-title" role="heading" aria-level="2">${esc(title)}</span>`
      + ` <span class="count">${count}</span></summary>`
      + `<div class="now-sec-body">${bodyHtml}</div>`
      + `</details>`;
  }

  function renderNowTab(d, now) {
    injectStyles();
    bindActions();
    const snap = d && d.now;
    if (!isValidSnapshot(snap)) {
      return `<p class="muted">No Now snapshot is available.</p>`;
    }
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    const genStr = str(snap.generatedAt);
    const genMs = genStr ? Date.parse(genStr) : NaN;
    const ageMs = Number.isFinite(genMs) ? Math.max(0, nowMs - genMs) : Infinity;
    const stale = !Number.isFinite(genMs) || ageMs > STALE_MS;
    const staleAgeText = ageMs > STALE_MS && Math.round(ageMs / 60000) <= 10
      ? "over 10 min ago"
      : agoPhrase(genMs, nowMs);

    const secs = snap.sections || {};
    const workingAll = arr(secs.working);
    const activeWorking = workingAll.filter((c) => c && !c.recent);
    const recentWorking = workingAll.filter((c) => c && c.recent);

    const needsAll = arr(secs.needsYou);
    const pressing = needsAll.filter((c) => c && !c.folded);
    const finished = needsAll.filter((c) => c && c.folded);

    const toAdd = arr(secs.toAdd);

    const reviewAll = arr(secs.toReview);
    const mineReview = reviewAll.filter((c) => c && !c.folded);
    const pausedReview = reviewAll.filter((c) => c && c.folded);

    const othersAll = arr(secs.othersToReview);
    const othersReview = othersAll.filter((c) => c && !c.folded);
    const waitReview = othersAll.filter((c) => c && c.folded);

    const staleBanner = stale
      ? `<div class="now-stale" role="alert"><strong>Out of date:</strong> `
        + (Number.isFinite(genMs)
          ? `this snapshot was made ${esc(staleAgeText)} (${esc(formatStamp(genMs))}), which is over 10 minutes old. TruVist on your Mac may not be running or publishing.`
          : `this snapshot has no valid timestamp and may be out of date.`)
        + `</div>`
      : "";

    const bar = `<div class="now-bar">`
      + `<div class="now-bar-meta">`
      + `<span>Snapshot made <strong>${esc(formatStamp(genMs))}</strong>${Number.isFinite(genMs) ? ` (${esc(agoPhrase(genMs, nowMs))})` : ""}</span>`
      + `<span>View-only · updates every minute</span>`
      + (lastError ? `<span class="now-err">Last refresh failed: ${esc(lastError)}</span>` : "")
      + `</div>`
      + `<div class="now-bar-actions">`
      + `<button type="button" class="btn sec small" data-now-action="expand">Expand all</button>`
      + `<button type="button" class="btn sec small" data-now-action="collapse">Collapse all</button>`
      + `</div>`
      + `</div>`;

    const workingHtml = (activeWorking.length || recentWorking.length)
      ? `<ul class="now-list">${[...activeWorking, ...recentWorking].map((c) => renderSessionItem(c, nowMs, true)).join("")}</ul>`
      : `<p class="muted">No session is working now, or was in the last half hour.</p>`;

    const needsHtml = (pressing.length
      ? `<ul class="now-list">${pressing.map((c) => renderSessionItem(c, nowMs, false)).join("")}</ul>`
      : `<p class="muted">No session waits for you.</p>`)
      + renderFold("finished", "Finished", finished.map((c) => renderSessionItem(c, nowMs, false)).join(""), finished.length);

    const addHtml = toAdd.length
      ? `<ul class="now-list">${toAdd.map((c) => renderAddItem(c, nowMs)).join("")}</ul>`
      : `<p class="muted">No prompt waits to be given.</p>`;

    const reviewHtml = (mineReview.length
      ? `<ul class="now-list">${mineReview.map((c) => renderReviewItem(c, nowMs, "mine")).join("")}</ul>`
      : `<p class="muted">No job waits for review.</p>`)
      + renderFold("paused", "Paused", pausedReview.map((c) => renderReviewItem(c, nowMs, "paused")).join(""), pausedReview.length);

    const othersBody = (othersReview.length
      ? `<ul class="now-list">${othersReview.map((c) => renderReviewItem(c, nowMs, "others")).join("")}</ul>`
      : `<p class="muted">No job of another human's agent waits for review.</p>`)
      + renderFold("wait", "Wait for others", waitReview.map((c) => renderReviewItem(c, nowMs, "wait")).join(""), waitReview.length);

    const othersSection = (othersReview.length || waitReview.length)
      ? renderSection("sec:othersToReview", "Others' jobs to review", othersReview.length, othersBody)
      : "";

    return `<div class="now-wrap">`
      + staleBanner
      + bar
      + renderSection("sec:working", "Working", activeWorking.length, workingHtml)
      + renderSection("sec:needsYou", "Needs you", pressing.length, renderKey(needsAll) + needsHtml)
      + renderSection("sec:toAdd", "To add", toAdd.length, addHtml)
      + renderSection("sec:toReview", "To review", mineReview.length, reviewHtml)
      + othersSection
      + `</div>`;
  }

  function trackFold(key, isOpen) {
    if (typeof key !== "string" || !key) { return; }
    if (key.startsWith("sec:")) {
      if (isOpen) { closedSections.delete(key); } else { closedSections.add(key); }
      return;
    }
    if (isOpen) { openFolds.add(key); } else { openFolds.delete(key); }
  }

  return {
    REF, FILE, STALE_MS, POLL_MS,
    isValidSnapshot, fetchSnapshot, refreshNow, renderNowTab, syncTimer, stopTimer, trackFold,
  };
};
