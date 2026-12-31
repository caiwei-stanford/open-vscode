// The Now tab of the team-git web view (jobs 00056 and 00061): index.html loads this file if present and passes its
// helpers. Kept apart from index.html so index.html stays under 100 KB; without this file, the page has no Now tab.
// Reads the minimal JSON snapshot published by TruVist to refs/truvist/now (now.json), keeps it in memory only,
// renders every snapshot string strictly as escaped plain text, and updates on page load or when Refresh is pressed.
window.TeamGitNow = function (v) {
  "use strict";
  const {state, render, esc, chip, toast, decodeBase64Utf8, getToken} = v;

  const REF = "refs/truvist/now";
  const FILE = "now.json";
  const STALE_MS = 10 * 60 * 1000;
  const SHA_RE = /^[0-9a-f]{40,64}$/;
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const GH_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
  const CLAIMED_COLOR = "#2563EB";
  const JOB_CLAIMED_RE = /,\s*job claimed$/i;
  const JOB_PLACED_RE = /,\s*job (in [^,]+)$/i;
  const ALLOWED_STATES = new Set(["asks", "done", "tool", "runs", "error", "interrupted", "stopped", "working"]);
  const KNOWN_SECTIONS = new Set(["working", "needsYou", "toAdd", "toReview", "othersToReview"]);
  const DEFAULT_SECTION_KEYS = ["sec:working", "sec:needsYou", "sec:toAdd", "sec:toReview", "sec:othersToReview"];
  // State labels and descriptions aligned with TruVist src/inbox.js.
  const STATE_META = Object.assign(Object.create(null), {
    asks: {label: "asks", title: "The agent ended its turn with a question, or with questions higher up in its message, or saying what it waits for from you, or asks in Claude Code's question box"},
    done: {label: "done", title: "The agent ended its turn: read what it says, and answer if there is more to do"},
    tool: {label: "waits for permission", title: "A quick tool call (an edit, a read, a fetch) has had no answer for over a minute and a half, or a command or an agent for over an hour: most likely a permission to give"},
    runs: {label: "waits on a run", title: "A command or an agent has run for over a minute and a half with no result yet, or still runs in the background, for up to an hour after it started: most likely a long run; if it waits for your permission instead, open the session"},
    error: {label: "error", title: "An error stopped the agent's turn"},
    interrupted: {label: "interrupted", title: "The turn was interrupted, and waits for the next prompt"},
    stopped: {label: "stopped midway", title: "The turn has been quiet for over ten minutes without ending: the window may have closed, or the session stopped"},
    working: {label: "working", title: "Active in the last minutes"},
  });
  const str = (x) => (typeof x === "string" ? x : "");
  const isObj = (x) => Boolean(x && typeof x === "object" && !Array.isArray(x));

  let refreshing = false;
  let lastError = "";
  let clickBound = false;
  let renderedSectionKeys = DEFAULT_SECTION_KEYS.slice();
  const openFolds = new Set();
  const closedSections = new Set();
  const openInfo = new Set();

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
.now-info-btn {
  flex: none; width: 22px; height: 22px; padding: 0; margin-left: 2px;
  border-radius: 50%; border: 1px solid var(--border); background: transparent;
  color: var(--muted); font-size: 0.78em; font-weight: 600; line-height: 1;
  display: inline-flex; align-items: center; justify-content: center;
}
.now-info-btn:hover, .now-info-btn[aria-expanded="true"] {
  background: var(--badge-bg); color: var(--fg); border-color: var(--focus);
}
.now-hint {
  margin: 0 0 8px; padding: 6px 9px; border-radius: 5px;
  border-left: 2px solid var(--border); background: var(--bg-subtle);
  font-size: 0.86em; color: var(--muted); line-height: 1.42; overflow-wrap: anywhere;
}
.now-fold > .now-hint { margin: 4px 0 6px; }
.now-key {
  display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 2px 0 8px;
  font-size: 0.85em; color: var(--muted);
}
.now-key > span { display: inline-flex; align-items: center; gap: 5px; cursor: help; }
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
.now-state { text-decoration: underline dotted; text-underline-offset: 2px; cursor: help; }
.now-job-line {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 7px;
  font-size: 0.9em; min-width: 0;
}
.now-job-name { color: var(--fg); }
.now-quiet { font-weight: 600; font-size: 0.9em; color: var(--fg); cursor: help; }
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
    return Boolean(isObj(obj) && obj.version === 1 && isObj(obj.sections));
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

  // Turns an unknown future group or section identifier (e.g. "wait_for_ci", "antigravitySessions") into plain words.
  function formatLabel(raw) {
    const clean = str(raw)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) { return "Other"; }
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
  }

  // Splits TruVist's compound stateLabel (", job claimed" or ", job in To review / Paused / Wait for others")
  // so line 1 stays clean and the job gets its own chip line below.
  function parseStateLabel(rawLabel, fallback) {
    const text = str(rawLabel).trim();
    if (!text) { return {base: fallback, jobKind: "", place: ""}; }
    if (JOB_CLAIMED_RE.test(text)) {
      return {base: text.replace(JOB_CLAIMED_RE, "").trim() || fallback, jobKind: "claimed", place: ""};
    }
    const pm = JOB_PLACED_RE.exec(text);
    if (pm) {
      return {base: text.replace(JOB_PLACED_RE, "").trim() || fallback, jobKind: "placed", place: pm[1]};
    }
    return {base: text, jobKind: "", place: ""};
  }

  function jobHeading(job) {
    return job.includes("; ") ? `Jobs ${job}` : `Job ${job}`;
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
      if (isValidSnapshot(snap)) { lastError = ""; return snap; }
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
      if (isValidSnapshot(snap)) { lastError = ""; return snap; }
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
    if (isValidSnapshot(snap)) { lastError = ""; return snap; }
    return null;
  }

  async function refreshNow(manual = false) {
    const d = state.data;
    if (!d || !d.atlas || refreshing) { return; }
    if (!state.api && d.source !== "server") {
      if (manual) { render(); }
      return;
    }
    refreshing = true;
    try {
      const snap = await fetchSnapshot(state.api || null);
      if (state.data !== d) { return; }
      if (snap) {
        d.now = snap;
        lastError = "";
      }
      if (state.tab === "now") { render(); }
      if (manual && toast) { toast(snap ? "Now snapshot refreshed." : "No Now snapshot found."); }
    } catch (err) {
      lastError = err && err.message ? err.message : "Could not refresh snapshot";
      if (state.data === d && state.tab === "now") { render(); }
    } finally {
      refreshing = false;
    }
  }

  // Kept as no-ops for index.html compatibility: Now updates only on page reload or when Refresh is pressed.
  function stopTimer() {}
  function syncTimer() {}

  function arr(list) { return Array.isArray(list) ? list : []; }

  function safeStateClass(st) {
    return ALLOWED_STATES.has(st) ? `now-state-${st}` : "now-state-other";
  }

  // Indexes review cards by teamGit + job so settled asking sessions under Finished can show the job's status chip.
  function buildReviewIndex(reviewItems, othersItems) {
    const idx = new Map();
    for (const r of [...reviewItems, ...othersItems]) {
      if (!isObj(r) || str(r.group).trim() === "claimed") { continue; }
      const tg = str(r.teamGit).trim();
      const job = str(r.job).trim();
      const st = str(r.status).trim();
      if (!tg || !job || !st) { continue; }
      const col = HEX_RE.test(str(r.color)) ? str(r.color) : "#64748B";
      const key = `${tg}\0${job}`;
      if (!idx.has(key)) { idx.set(key, {status: st, color: col}); }
    }
    return idx;
  }

  function lookupReviewStatus(reviewIndex, teamGit, jobText) {
    if (!reviewIndex || !jobText) { return null; }
    const parts = jobText.split(/;\s*/).reverse();
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) { continue; }
      const m = /^(.*?)\s+\(in\s+([^()]+)\)$/.exec(trimmed);
      const targetTeam = m ? m[2].trim() : teamGit;
      const targetJob = m ? m[1].trim() : trimmed;
      const found = reviewIndex.get(`${targetTeam}\0${targetJob}`);
      if (found) { return found; }
    }
    return null;
  }

  function renderSessionItem(c, nowMs, isWorking, reviewIndex, forHours) {
    if (!isObj(c)) { return ""; }
    const st = str(c.state);
    const meta = (ALLOWED_STATES.has(st) && STATE_META[st]) || {label: st, title: ""};
    const parsed = parseStateLabel(c.stateLabel, meta.label);
    const recent = Boolean(isWorking && c.recent);
    const sinceStr = str(c.since);
    const sinceMs = sinceStr ? Date.parse(sinceStr) : NaN;
    const when = recent
      ? (Number.isFinite(sinceMs) ? `active ${agoPhrase(sinceMs, nowMs)}` : "")
      : agoShort(sinceMs, nowMs);
    const teamGit = str(c.teamGit);
    const session = str(c.session);
    const job = str(c.job);
    const tip = meta.title || parsed.base;
    const whereHtml = `<span class="now-where">${esc(teamGit)}</span>`;
    const nameHtml = session ? `<span class="now-name">${esc(session)}</span>` : "";
    const stateSpan = parsed.base ? `<span class="now-state" title="${esc(tip)}">${esc(parsed.base)}</span>` : "";
    const stateParts = [stateSpan, when ? esc(when) : ""].filter(Boolean).join(" · ");

    let jobHtml = "";
    if (parsed.jobKind === "claimed") {
      const claimedTip = `Its agent has claimed this job and is not working on it now. It stays on this card while this session is listed here; once quiet for ${forHours}, it moves to To review, under Claimed jobs`;
      jobHtml = `<div class="now-job-line">`
        + `<span title="${esc(claimedTip)}">${chip("claimed", CLAIMED_COLOR)}</span>`
        + (job ? `<span class="now-job-name">${esc(jobHeading(job))}</span>` : "")
        + `</div>`;
    } else if (parsed.jobKind === "placed") {
      const placedTip = "Its agent has given the job back, so its question waits with the job, not in Needs you";
      const match = lookupReviewStatus(reviewIndex, teamGit, job);
      if (match) {
        jobHtml = `<div class="now-job-line">`
          + `<span title="${esc(placedTip)}">${chip(match.status, match.color)}</span>`
          + (job ? `<span class="now-job-name">${esc(jobHeading(job))}</span>` : "")
          + `<span class="now-sub">${esc(parsed.place)}</span>`
          + `</div>`;
      } else {
        jobHtml = `<div class="now-job-line">`
          + `<span title="${esc(placedTip)}">${chip(parsed.place, "#64748B")}</span>`
          + (job ? `<span class="now-job-name">${esc(jobHeading(job))}</span>` : "")
          + `</div>`;
      }
    } else if (job) {
      jobHtml = `<div class="now-sub">${esc(jobHeading(job))}</div>`;
    }

    const cls = recent ? "now-item recent" : `now-item ${safeStateClass(st)}`;
    return `<li class="${cls}">`
      + `<span class="now-dot" title="${esc(tip)}"></span>`
      + `<div class="now-main">`
      + `<div class="now-line">${whereHtml}${nameHtml}${stateParts ? `<span class="now-sub">${stateParts}</span>` : ""}</div>`
      + jobHtml
      + `</div></li>`;
  }

  function renderAddItem(c, nowMs) {
    if (!isObj(c)) { return ""; }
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
    if (!isObj(c)) { return ""; }
    const sinceStr = str(c.since);
    const days = daysSinceDate(sinceStr, nowMs);
    const ageLabel = days == null ? "?" : `${days}d`;
    const colorStr = str(c.color);
    const color = HEX_RE.test(colorStr) ? colorStr : "#64748B";
    const head = [str(c.teamGit), str(c.job)].filter(Boolean).join(" ");
    const owner = str(c.owner);
    const pausedUntil = str(c.pausedUntil);
    const waitsUntil = str(c.waitsUntil);
    const rawStatus = str(c.status);
    const purpose = str(c.purpose);

    const isClaimedCard = kind === "claimed";
    const chipLabel = isClaimedCard && /^claimed\b/i.test(rawStatus) ? "claimed" : rawStatus;
    const quietText = isClaimedCard
      ? (days == null ? "quiet, with no date"
        : days === 0 ? "last heard of today"
        : `quiet for ${days} day${days === 1 ? "" : "s"}`)
      : "";
    const ageTip = isClaimedCard
      ? (sinceStr ? `Its latest progress entry, or its status.md, is of ${sinceStr}` : "Neither its progress.md nor its status.md gives a date")
      : (sinceStr ? `Its status.md dates it ${sinceStr}` : "Its status.md gives no date");
    const quietTip = "Its agent has claimed it, and that agent's session is not listed above, or is there for another job. This card stays, however long the job is quiet, until the job is on that session's card, its status changes, or you set it aside";

    const meta = [
      !isClaimedCard && sinceStr ? `since ${sinceStr}` : "",
      owner ? `by ${owner}` : "",
      pausedUntil ? `paused until ${pausedUntil}` : "",
      waitsUntil ? `waits until ${waitsUntil}` : "",
    ].filter(Boolean).join(" · ");

    return `<li class="now-item">`
      + `<span class="now-age" title="${esc(ageTip)}">${esc(ageLabel)}</span>`
      + `<div class="now-main">`
      + `<div class="now-line"><span class="now-name">${esc(head)}</span>${chip(chipLabel, color)}`
      + (quietText ? `<span class="now-quiet" title="${esc(quietTip)}">${esc(quietText)}</span>` : "")
      + (meta ? `<span class="now-sub">${esc(meta)}</span>` : "")
      + `</div>`
      + (purpose ? `<div class="now-purpose">${esc(purpose)}</div>` : "")
      + `</div></li>`;
  }

  // Fallback renderer for items in an unknown future section so newer snapshots never hide cards.
  function renderGenericItem(c, nowMs, reviewIndex, forHours) {
    if (!isObj(c)) { return ""; }
    if (str(c.state) || str(c.stateLabel)) {
      return renderSessionItem(c, nowMs, false, reviewIndex, forHours);
    }
    if (str(c.status)) {
      return renderReviewItem(c, nowMs, "extra");
    }
    if (str(c.title) || str(c.session)) {
      return renderAddItem(c, nowMs);
    }
    let parts = [str(c.teamGit), str(c.name), str(c.label), str(c.job), str(c.purpose), str(c.since)].map((s) => s.trim()).filter(Boolean);
    if (!parts.length) {
      parts = Object.values(c).map(str).map((s) => s.trim()).filter(Boolean);
    }
    if (!parts.length) { return ""; }
    return `<li class="now-item"><div class="now-main"><div class="now-line"><span class="now-name">${esc(parts[0])}</span>`
      + (parts.length > 1 ? `<span class="now-sub">${esc(parts.slice(1).join(" · "))}</span>` : "")
      + `</div></div></li>`;
  }

  // Collects items with unknown group names into ordered [groupName, items] pairs without touching Object.prototype.
  function groupByExtra(items) {
    const groups = new Map();
    for (const c of items) {
      const g = str(c.group).trim();
      if (!g) { continue; }
      if (!groups.has(g)) { groups.set(g, []); }
      groups.get(g).push(c);
    }
    return [...groups.entries()];
  }

  function renderKey(items) {
    const seen = new Map();
    for (const k of Object.keys(STATE_META)) {
      if (items.some((x) => isObj(x) && x.state === k)) {
        seen.set(k, {cls: safeStateClass(k), label: STATE_META[k].label, title: STATE_META[k].title});
      }
    }
    // Include unknown future states present in the snapshot so they are never invisible in the key.
    for (const x of items) {
      if (!isObj(x)) { continue; }
      const st = str(x.state).trim();
      if (!st || seen.has(st)) { continue; }
      const parsed = parseStateLabel(x.stateLabel, st);
      const lbl = parsed.base || st;
      seen.set(st, {cls: safeStateClass(st), label: lbl, title: lbl});
    }
    if (!seen.size) { return ""; }
    return `<div class="now-key">${[...seen.values()].map((m) => `<span class="${m.cls}" title="${esc(m.title)}"><span class="now-dot"></span>${esc(m.label)}</span>`).join("")}</div>`;
  }

  function bindActions() {
    if (clickBound || typeof document === "undefined" || typeof document.getElementById !== "function") { return; }
    const app = document.getElementById("app");
    if (!app || typeof app.addEventListener !== "function") { return; }
    clickBound = true;
    app.addEventListener("click", (ev) => {
      if (state.tab !== "now") { return; }
      const infoBtn = ev.target && typeof ev.target.closest === "function" ? ev.target.closest("[data-now-info]") : null;
      if (infoBtn) {
        if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
        if (typeof ev.stopPropagation === "function") { ev.stopPropagation(); }
        const key = infoBtn.dataset ? infoBtn.dataset.nowInfo : "";
        if (key) {
          if (openInfo.has(key) && !closedSections.has(key)) {
            openInfo.delete(key);
          } else {
            openInfo.add(key);
            closedSections.delete(key);
          }
          render();
        }
        return;
      }
      const btn = ev.target && typeof ev.target.closest === "function" ? ev.target.closest("[data-now-action]") : null;
      if (!btn) { return; }
      const act = btn.dataset ? btn.dataset.nowAction : "";
      if (act === "expand") {
        closedSections.clear();
        render();
      } else if (act === "collapse") {
        renderedSectionKeys.forEach((k) => closedSections.add(k));
        openFolds.clear();
        openInfo.clear();
        render();
      }
    });
  }

  function renderFold(key, label, itemsHtml, count, hint) {
    if (!count) { return ""; }
    const isOpen = openFolds.has(key) ? " open" : "";
    const titleAttr = hint ? ` title="${esc(hint)}"` : "";
    const hintHtml = hint ? `<p class="now-hint">${esc(hint)}</p>` : "";
    return `<details class="now-fold" data-now-fold="${esc(key)}"${isOpen}>`
      + `<summary${titleAttr}><strong>${esc(label)}</strong> <span class="count">${count}</span></summary>`
      + hintHtml
      + `<ul class="now-list">${itemsHtml}</ul></details>`;
  }

  function renderSection(key, title, count, bodyHtml, hint) {
    const isOpen = closedSections.has(key) ? "" : " open";
    const infoOpen = Boolean(hint && !closedSections.has(key) && openInfo.has(key));
    const infoBtn = hint
      ? `<button type="button" class="now-info-btn" data-now-info="${esc(key)}" aria-expanded="${infoOpen ? "true" : "false"}" aria-label="About ${esc(title)}" title="${esc(hint)}">?</button>`
      : "";
    const hintHtml = infoOpen ? `<p class="now-hint">${esc(hint)}</p>` : "";
    return `<details class="now-sec" data-now-fold="${esc(key)}"${isOpen}>`
      + `<summary class="now-sec-head"><span class="now-sec-title" role="heading" aria-level="2">${esc(title)}</span>`
      + ` <span class="count">${count}</span>${infoBtn}</summary>`
      + `<div class="now-sec-body">${hintHtml}${bodyHtml}</div>`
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

    const hoursRaw = Number(snap.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.max(1, Math.min(24 * 14, Math.round(hoursRaw))) : 24;
    const lastHours = hours === 1 ? "hour" : `${hours} hours`;
    const forHours = hours === 1 ? "an hour" : `${hours} hours`;

    const secs = snap.sections || {};

    const workingAll = arr(secs.working).filter(isObj);
    const workingExtraItems = workingAll.filter((c) => str(c.group).trim());
    const workingPlain = workingAll.filter((c) => !str(c.group).trim());
    const activeWorking = workingPlain.filter((c) => !c.recent);
    const recentWorking = workingPlain.filter((c) => c.recent);

    const needsAll = arr(secs.needsYou).filter(isObj);
    const needsExtraItems = needsAll.filter((c) => str(c.group).trim());
    const needsPlain = needsAll.filter((c) => !str(c.group).trim());
    const pressing = needsPlain.filter((c) => !c.folded);
    const finished = needsPlain.filter((c) => c.folded);

    const addAll = arr(secs.toAdd).filter(isObj);
    const addExtraItems = addAll.filter((c) => str(c.group).trim());
    const addPlain = addAll.filter((c) => !str(c.group).trim());
    const toAdd = addPlain.filter((c) => !c.folded);
    const foldedAdd = addPlain.filter((c) => c.folded);

    const reviewAll = arr(secs.toReview).filter(isObj);
    // Claimed jobs not on their session's card are marked group: "claimed"; any other non-empty group goes to a fold of its own.
    const isClaimedGroup = (c) => str(c.group).trim() === "claimed" && !(c.folded && str(c.pausedUntil));
    const isOtherGroup = (c) => { const g = str(c.group).trim(); return Boolean(g && g !== "claimed"); };
    const claimedReview = reviewAll.filter(isClaimedGroup);
    const reviewExtraItems = reviewAll.filter(isOtherGroup);
    const reviewPlain = reviewAll.filter((c) => !isClaimedGroup(c) && !isOtherGroup(c));
    const mineReview = reviewPlain.filter((c) => !c.folded);
    const pausedReview = reviewPlain.filter((c) => c.folded);

    const othersAll = arr(secs.othersToReview).filter(isObj);
    const othersExtraItems = othersAll.filter((c) => str(c.group).trim());
    const othersPlain = othersAll.filter((c) => !str(c.group).trim());
    const othersReview = othersPlain.filter((c) => !c.folded);
    const waitReview = othersPlain.filter((c) => c.folded);

    const reviewIndex = buildReviewIndex(reviewAll, othersAll);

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
      + `<span>View-only · press Refresh to update</span>`
      + (lastError ? `<span class="now-err">Last refresh failed: ${esc(lastError)}</span>` : "")
      + `</div>`
      + `<div class="now-bar-actions">`
      + `<button type="button" class="btn sec small" data-now-action="expand">Expand all</button>`
      + `<button type="button" class="btn sec small" data-now-action="collapse">Collapse all</button>`
      + `</div>`
      + `</div>`;

    const workingExtraFolds = groupByExtra(workingExtraItems)
      .map(([g, list]) => renderFold(`extra:working:${g}`, formatLabel(g), list.map((c) => renderSessionItem(c, nowMs, true, reviewIndex, forHours)).join(""), list.length))
      .join("");
    const workingHtml = ((activeWorking.length || recentWorking.length)
      ? `<ul class="now-list">${[...activeWorking, ...recentWorking].map((c) => renderSessionItem(c, nowMs, true, reviewIndex, forHours)).join("")}</ul>`
      : `<p class="muted">No session is working now, or was in the last half hour.</p>`)
      + workingExtraFolds;

    const needsExtraFolds = groupByExtra(needsExtraItems)
      .map(([g, list]) => renderFold(`extra:needsYou:${g}`, formatLabel(g), list.map((c) => renderSessionItem(c, nowMs, false, reviewIndex, forHours)).join(""), list.length))
      .join("");
    const finishedHint = `Ended their turn with no question, or with one on a job given back for review, and hold no active claimed job. Each leaves once given a new prompt or after ${forHours} quiet.`;
    const needsHtml = (pressing.length
      ? `<ul class="now-list">${pressing.map((c) => renderSessionItem(c, nowMs, false, reviewIndex, forHours)).join("")}</ul>`
      : `<p class="muted">No session waits for you.</p>`)
      + renderFold("finished", "Finished", finished.map((c) => renderSessionItem(c, nowMs, false, reviewIndex, forHours)).join(""), finished.length, finishedHint)
      + needsExtraFolds;

    const addExtraFolds = groupByExtra(addExtraItems)
      .map(([g, list]) => renderFold(`extra:toAdd:${g}`, formatLabel(g), list.map((c) => renderAddItem(c, nowMs)).join(""), list.length))
      .join("");
    const addHtml = (toAdd.length
      ? `<ul class="now-list">${toAdd.map((c) => renderAddItem(c, nowMs)).join("")}</ul>`
      : `<p class="muted">No prompt waits to be given.</p>`)
      + renderFold("extra:toAdd:more", "More", foldedAdd.map((c) => renderAddItem(c, nowMs)).join(""), foldedAdd.length)
      + addExtraFolds;

    const claimedHint = "Your agents' claimed jobs whose session is not listed above (or holds another job), longest quiet first. Each stays, however long quiet, until on its session's card, its status changes, or you set it aside in VS Code.";
    const pausedHint = "Jobs you paused as not a priority now, soonest back first. Each returns after 30 days (or earlier if a claimed job's status changes).";
    const reviewExtraFolds = groupByExtra(reviewExtraItems)
      .map(([g, list]) => renderFold(`extra:toReview:${g}`, formatLabel(g), list.map((c) => renderReviewItem(c, nowMs, "extra")).join(""), list.length))
      .join("");
    const reviewHtml = (mineReview.length
      ? `<ul class="now-list">${mineReview.map((c) => renderReviewItem(c, nowMs, "mine")).join("")}</ul>`
      : `<p class="muted">No job waits for review.</p>`)
      + renderFold("claimed", "Claimed jobs", claimedReview.map((c) => renderReviewItem(c, nowMs, "claimed")).join(""), claimedReview.length, claimedHint)
      + renderFold("paused", "Paused", pausedReview.map((c) => renderReviewItem(c, nowMs, "paused")).join(""), pausedReview.length, pausedHint)
      + reviewExtraFolds;

    const waitHint = "Jobs set to wait for someone else to take them up. Each returns once its status or latest progress entry changes, or after 7 days.";
    const othersExtraFolds = groupByExtra(othersExtraItems)
      .map(([g, list]) => renderFold(`extra:othersToReview:${g}`, formatLabel(g), list.map((c) => renderReviewItem(c, nowMs, "extra")).join(""), list.length))
      .join("");
    const othersOwners = [...new Set(othersReview.map((r) => str(r.owner).trim()).filter(Boolean))].join(", ");
    const othersHint = `${othersReview.length
      ? `Jobs whose agent is another human's${othersOwners ? ` (${othersOwners})` : ""}, for them to review.`
      : "No job of another human's agent waits for review."}${waitReview.length ? " Folded below: jobs set to wait for others." : ""}`;
    const othersBody = (othersReview.length
      ? `<ul class="now-list">${othersReview.map((c) => renderReviewItem(c, nowMs, "others")).join("")}</ul>`
      : `<p class="muted">No job of another human's agent waits for review.</p>`)
      + renderFold("wait", "Wait for others", waitReview.map((c) => renderReviewItem(c, nowMs, "wait")).join(""), waitReview.length, waitHint)
      + othersExtraFolds;

    const workingHint = `Sessions at work: active in the last 10 min, or waiting on a long run${recentWorking.length
      ? `; then, in grey, the ${recentWorking.length === 1 ? "one" : recentWorking.length} active in the last half hour that ${recentWorking.length === 1 ? "is" : "are"} not working now, with ${recentWorking.length === 1 ? "its" : "their"} state`
      : ""}.`;
    const needsHint = `Claude Code sessions active in the last ${lastHours} whose agent stopped for you, longest waiting first. Each leaves once it works again or after ${forHours} quiet. A claimed job stays on its session's card; claimed jobs without a session here are in To review. Antigravity's conversations are not read.`;
    const addHint = "Prompts agents wrote for you to give to a session, oldest first. Each leaves once sent in that session (or marked done in VS Code).";
    const reviewTailNames = [
      claimedReview.length ? "claimed jobs not on their session's card above" : "",
      pausedReview.length ? "paused jobs" : "",
    ].filter(Boolean).join(", and ");
    const reviewHint = `Your partially finished or needs-a-human jobs across tracked team-gits, oldest first.${reviewTailNames ? ` Folded below: ${reviewTailNames}.` : ""}`;

    const sectionKeys = ["sec:working", "sec:needsYou", "sec:toAdd", "sec:toReview"];
    let othersSection = "";
    if (othersAll.length) {
      sectionKeys.push("sec:othersToReview");
      othersSection = renderSection("sec:othersToReview", "Others' jobs to review", othersReview.length, othersBody, othersHint);
    }

    // Any unknown future top-level section array in snapshot.sections is still rendered so nothing is hidden.
    let extraSectionsHtml = "";
    for (const secName of Object.keys(secs)) {
      if (KNOWN_SECTIONS.has(secName) || !Array.isArray(secs[secName])) { continue; }
      const items = secs[secName].filter(isObj);
      if (!items.length) { continue; }
      const secKey = `sec:extra:${secName}`;
      sectionKeys.push(secKey);
      const grouped = items.filter((c) => str(c.group).trim());
      const plain = items.filter((c) => !str(c.group).trim());
      const mainItems = plain.filter((c) => !c.folded);
      const foldedItems = plain.filter((c) => c.folded);
      const mainHtml = mainItems.length
        ? `<ul class="now-list">${mainItems.map((c) => renderGenericItem(c, nowMs, reviewIndex, forHours)).join("")}</ul>`
        : "";
      const foldedHtml = renderFold(`extra:${secName}:more`, "More", foldedItems.map((c) => renderGenericItem(c, nowMs, reviewIndex, forHours)).join(""), foldedItems.length);
      const groupedHtml = groupByExtra(grouped)
        .map(([g, list]) => renderFold(`extra:${secName}:${g}`, formatLabel(g), list.map((c) => renderGenericItem(c, nowMs, reviewIndex, forHours)).join(""), list.length))
        .join("");
      extraSectionsHtml += renderSection(secKey, formatLabel(secName), mainItems.length || items.length, mainHtml + foldedHtml + groupedHtml);
    }
    renderedSectionKeys = sectionKeys;

    return `<div class="now-wrap">`
      + staleBanner
      + bar
      + renderSection("sec:working", "Working", activeWorking.length, workingHtml, workingHint)
      + renderSection("sec:needsYou", "Needs you", pressing.length, renderKey(needsAll) + needsHtml, needsHint)
      + renderSection("sec:toAdd", "To add", toAdd.length, addHtml, addHint)
      + renderSection("sec:toReview", "To review", mineReview.length, reviewHtml, reviewHint)
      + othersSection
      + extraSectionsHtml
      + `</div>`;
  }

  function trackFold(key, isOpen) {
    if (typeof key !== "string" || !key) { return; }
    if (key.startsWith("sec:")) {
      if (isOpen) { closedSections.delete(key); } else { closedSections.add(key); openInfo.delete(key); }
      return;
    }
    if (isOpen) { openFolds.add(key); } else { openFolds.delete(key); }
  }

  return {
    REF, FILE, STALE_MS,
    isValidSnapshot, fetchSnapshot, refreshNow, renderNowTab, syncTimer, stopTimer, trackFold,
  };
};
