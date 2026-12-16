// The Atlas of the team-git web view: index.html loads this file, if it is there, and gives it its helpers.
// Kept apart from index.html so that each file stays under 100 KB; without it, the page has no Atlas tab.
window.TeamGitAtlas = function (v) {
  "use strict";
  const {DAYS, QUIET_DAYS, STATUS_ORDER, STATUS_COLORS, state, render, esc, plain, scanTables, parseRepoSpec, makeApiClient,
    dayStartMs, parseJobsMd, mapPool, statusDateSec, parseMessagesMd, perDay, perWeek, renderSpark, renderWeeksTable, ago, chip} = v;

  // A team-git that lists the projects it oversees in TRACKED_LIST has an Atlas tab next to Board, with a card for
  // each project: built by build.py from the local clones, or read online, project by project, with the viewer's
  // own tokens. A team-git without that list has no Atlas. Nothing about the projects is written into this file.
  const TRACKED_LIST = "resources/analytics/tracked_team_gits.md";
  const ATLAS_GROUPS = [["team-gits", "Team-gits"], ["papers", "Papers"], ["repos", "Repositories"]];

  // The projects in the list, in its order; tables are told apart by their headers (see build.py's parse_tracked)
  function parseTrackedList(text) {
    const projects = [], papers = [];
    for (const t of scanTables(text)) {
      const hdr = t.header.map((h) => plain(h).toLowerCase());
      const cell = (row, name) => { const k = hdr.indexOf(name); return k >= 0 && k < row.length ? plain(row[k]) : ""; };
      if (hdr[0] === "team-git" && hdr.includes("url")) {
        for (const r of t.rows) {
          if (cell(r, "team-git")) {
            projects.push({group: "team-gits", kind: "team-git", label: cell(r, "team-git"), url: cell(r, "url"), path: cell(r, "read through"), summary: ""});
          }
        }
      } else if (hdr[0] === "team-git" && hdr[1] === "label") {
        for (const r of t.rows) { papers.push([cell(r, "team-git"), cell(r, "label"), cell(r, "overleaf project")]); }
      } else if (hdr[0] === "label" && hdr[1] === "summary") {
        const repo = hdr.includes("repository");
        for (const r of t.rows) {
          const label = cell(r, "label");
          if (label) {
            projects.push({group: repo ? "repos" : "papers", kind: repo ? "repo" : "paper", label,
              url: cell(r, repo ? "repository" : "overleaf project"), path: repo ? cell(r, "read through") : `.paper/${label}.git`, summary: cell(r, "summary")});
          }
        }
      }
    }
    for (const p of projects) {
      p.key = `${p.group}:${p.label}`;
      const name = p.url ? p.url.replace(/\/+$/, "").replace(/\.git$/, "").split("/").pop() : "";
      p.papers = papers.filter(([owner, , url]) => p.kind === "team-git" && url && (owner === p.label || owner === name)).map(([, label, url]) => ({label, url}));
    }
    return projects;
  }

  // A project's repository on GitHub or GitLab, which the API can read; null for others, such as Overleaf
  function atlasSpec(p) {
    const m = /^https?:\/\/([^/]+)\//i.exec(p.url || "");
    if (!m) { return null; }
    const host = m[1].toLowerCase();
    if (host !== "github.com" && !host.includes("gitlab")) { return null; }
    return parseRepoSpec(p.url, host);
  }

  // What a team-git is, from the paragraph under the title of its README.md, as TruVist says it
  function describeReadme(text, max = 200) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const heading = (l) => /^\s{0,3}#{1,6}(\s|$)/.test(l);
    const quote = (l) => /^\s*>/.test(l);
    const clean = (l) => plain(l).replace(/<[^>]*>/g, "").replace(/\\(?=\s|$)/g, "").replace(/\s+/g, " ").trim();
    let i = 0;
    while (i < lines.length && (!lines[i].trim() || /^\s{0,3}#(\s|$)/.test(lines[i]) || /^\s*(<|!\[|\[!\[|([-*_])\2{2,}\s*$)/.test(lines[i]))) { i += 1; }
    if (i >= lines.length || heading(lines[i]) || /^\s*([-*+]\s|\d+[.)]\s|\|)/.test(lines[i])) { return ""; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !heading(lines[i]) && !quote(lines[i])) { para.push(lines[i]); i += 1; }
    let s = clean(para.join(" "));
    if (s.endsWith(":")) {
      while (i < lines.length && !lines[i].trim()) { i += 1; }
      const title = i < lines.length && quote(lines[i]) ? clean(lines[i].replace(/^\s*>\s?/, "")) : "";
      if (title) { s = `${s} “${title}”`; }
    }
    s = s.replace(/^This repository is (?:the|a) team (?:record|git) for\s+/i, "");
    const end = /[.!?](?=\s+[A-Z“"(])/.exec(s);
    if (end) { s = s.slice(0, end.index + 1); }
    if (s.length > max) { const cut = s.lastIndexOf(" ", max - 1); s = `${s.slice(0, cut > max / 2 ? cut : max - 1)}…`; }
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  function atlasFromList(text) {
    const projects = parseTrackedList(text).map((p) => ({...p, done: false, readable: false, note: "", hasGit: false, lastCommit: null, daily: [], jobs: [], unread: 0, readme: null}));
    return projects.length ? {source: "api", list: TRACKED_LIST, projects, started: false} : null;
  }

  // One project's card, read online: its JOBS.md, MESSAGES.md and README.md, its commits, and its outstanding jobs
  async function loadAtlasProject(p, now) {
    const spec = atlasSpec(p);
    if (!spec) {
      p.note = p.url ? "" : "No remote: shown on the local page only (build.py).";
      return;
    }
    const client = makeApiClient({...spec, branch: "main"});
    const where = spec.provider === "gitlab" ? "GitLab" : "GitHub";
    const sinceIso = new Date(dayStartMs(now, DAYS + 1)).toISOString();
    try {
      let commits;
      if (p.kind === "team-git") {
        const [jobsMd, messagesMd, readme, cs] = await Promise.all([
          client.readFile("JOBS.md"), client.readFile("MESSAGES.md").catch(() => null),
          client.readFile("README.md").catch(() => null), client.commitsSince(sinceIso).catch(() => []),
        ]);
        if (jobsMd == null) { p.note = `Could not read ${spec.repo}: does your ${where} token reach it?`; return; }
        commits = cs;
        const quietSince = dayStartMs(now, QUIET_DAYS) / 1000;
        const pending = parseJobsMd(jobsMd).jobs.filter((j) => j.section !== "finished");
        await mapPool(pending, 4, async (j) => {
          const [st, chg] = await Promise.all([
            client.readFile(`${j.rel}/status.md`).catch(() => null),
            j.status === "claimed" ? client.lastCommitFor(`${j.rel}/`).catch(() => null) : Promise.resolve(null),
          ]);
          j.created = statusDateSec(st, false);
          j.changed = chg;
          j.quiet = j.status === "claimed" && commits.length > 0 && (chg || 0) < quietSince;
        });
        p.jobs = pending;
        p.unread = parseMessagesMd(messagesMd).inbox.filter((m) => m.status === "new").length;
        p.readme = readme ? readme.slice(0, 2000) : null;
      } else {
        commits = await client.commitsSince(sinceIso);
      }
      p.readable = true;
      p.hasGit = true;
      p.daily = perDay(commits.map((c) => c.time), now);
      if (commits[0]) {
        p.lastCommit = {time: commits[0].time, hash: commits[0].hash, subject: commits[0].subject};
      } else {
        const t = await client.lastCommitFor("").catch(() => null);
        p.lastCommit = t ? {time: t, hash: "", subject: ""} : null;
      }
      p.webBase = client.webBase;
      p.provider = spec.provider;
    } catch (err) {
      p.note = err && err.auth ? `Needs a ${where} token that can read ${spec.repo}.` : `Could not read ${spec.repo}: ${err ? err.message : "error"}`;
    }
  }

  function ensureAtlasLoaded(d) {
    const a = d.atlas;
    if (!a || a.source !== "api" || a.started) { return; }
    a.started = true;
    const now = new Date();
    mapPool(a.projects, 6, async (p) => {
      await loadAtlasProject(p, now);
      p.done = true;
      if (state.data === d && state.tab === "atlas") { render(); }
    });
  }

  function atlasBoardHref(spec) {
    const parts = [`repo=${spec.provider}:${spec.repo}`];
    if (spec.provider === "gitlab" && spec.host !== "gitlab.com") { parts.push(`host=${spec.host}`); }
    return `${window.location.pathname}#${parts.join("&")}`;
  }

  function renderAtlasCard(p, now) {
    const open = state.openAtlas.has(p.key);
    const spec = atlasSpec(p);
    const loading = p.done === false;
    const desc = p.kind === "team-git" ? describeReadme(p.readme) : p.summary;
    const rank = (s) => (STATUS_ORDER.indexOf(s) + 1 || 50);
    const jobs = (p.jobs || []).slice().sort((a, b) => rank(a.status) - rank(b.status) || String(a.number).localeCompare(String(b.number)));
    const colorOf = (j) => (/^#[0-9A-Fa-f]{6}$/.test(j.statusColor || "") ? j.statusColor : (STATUS_COLORS[j.status] || "#64748B"));
    const count = (st) => jobs.filter((j) => j.status === st).length;
    const quiet = jobs.filter((j) => j.quiet).length;
    const flags = [
      count("needs a human") ? `<span class="flag waiting">${count("needs a human")} waiting on a human</span>` : "",
      quiet ? `<span class="flag quiet" title="Claimed, with no commit touching its folder for ${QUIET_DAYS}+ days">${quiet} quiet</span>` : "",
      count("partially finished") ? `<span class="flag partial">${count("partially finished")} partially finished</span>` : "",
      p.unread ? `<span class="flag unread">${p.unread} new ${p.unread === 1 ? "message" : "messages"}</span>` : "",
    ].filter(Boolean).join("");
    const created = jobs.map((j) => j.created).filter((x) => x != null);
    const commits = (p.daily || []).reduce((x, y) => x + y, 0);
    const what = p.kind === "paper" ? "edit" : "commit";
    const activity = p.readable && p.hasGit
      ? `<div class="atlas-activity">${renderSpark(p.daily, now)}<span class="muted small">${commits} ${commits === 1 ? what : `${what}s`} in 4 weeks${p.lastCommit && p.lastCommit.time ? `; last ${esc(ago(p.lastCommit.time, now))}` : ""}</span></div>`
      : "";
    const meta = p.kind === "team-git" && p.readable
      ? [`${jobs.length} outstanding ${jobs.length === 1 ? "job" : "jobs"}`, created.length ? `oldest opened ${esc(ago(Math.min(...created), now))}` : ""].filter(Boolean).join(" · ")
      : "";
    const blocks = jobs.length
      ? `<div class="jblocks">${jobs.map((j) => `<span class="jblock" style="background:${colorOf(j)}" title="${esc(`${j.number} ${j.shortName}: ${j.statusLabel || j.status}`)}"></span>`).join("")}</div>`
      : "";
    const note = loading ? `<div class="note">Reading…</div>` : (p.note ? `<div class="note">${esc(p.note)}</div>` : "");
    let more = "";
    if (open) {
      const list = jobs.length
        ? `<h4>Outstanding jobs</h4><ul class="atlas-jobs">${jobs.map((j) => `<li>${chip(j.statusLabel || j.status, colorOf(j))}<span class="num">${esc(j.number)}</span><span class="name" title="${esc(j.purpose || "")}">${esc(j.shortName)}</span>`
          + `<span class="muted small">${[j.agent ? esc(j.agent) : "", j.changed != null ? `changed ${esc(ago(j.changed, now))}` : ""].filter(Boolean).join(" · ")}</span></li>`).join("")}</ul>`
        : (p.kind === "team-git" && p.readable ? `<p class="muted small">No outstanding jobs.</p>` : "");
      const weeks = p.daily && p.daily.length === DAYS ? renderWeeksTable({commits: perWeek(p.daily)}, now) : "";
      const last = p.lastCommit && p.lastCommit.subject ? `<h4>Last ${what}</h4><p class="small">${p.lastCommit.hash ? `<code>${esc(p.lastCommit.hash)}</code> ` : ""}${esc(p.lastCommit.subject)}</p>` : "";
      const base = p.webBase || (spec ? `https://${spec.host}/${spec.repo}` : "");
      const gitlab = spec && spec.provider === "gitlab";
      const links = [
        spec && p.kind === "team-git" ? `<a href="${esc(atlasBoardHref(spec))}" target="_blank" rel="noopener noreferrer">Open its Board</a>` : "",
        base && p.kind === "team-git" ? `<a href="${esc(`${base}${gitlab ? "/-" : ""}/blob/main/JOBS.md`)}" target="_blank" rel="noopener noreferrer">JOBS.md</a>` : "",
        p.url && /^https:\/\//i.test(p.url) ? `<a href="${esc(p.url.replace(/\.git$/, ""))}" target="_blank" rel="noopener noreferrer">${p.kind === "paper" ? "Overleaf" : "Repository"}</a>` : "",
        ...p.papers.filter((x) => /^https:\/\//i.test(x.url)).map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Paper${x.label ? ` (${esc(x.label)})` : ""}</a>`),
      ].filter(Boolean).join(" · ");
      more = `<div class="more">${list}${weeks ? `<h4>Weeks</h4>${weeks}` : ""}${last}${links ? `<div class="card-actions">${links}</div>` : ""}</div>`;
    }
    return `<article class="card atlas${open ? " open" : ""}" data-atlas-card="${esc(p.key)}">`
      + `<div class="card-head" data-toggle-atlas="${esc(p.key)}" tabindex="0" role="button" aria-expanded="${open}">`
      + `<div class="card-title"><span class="name">${esc(p.label)}</span><span class="chev" aria-hidden="true"></span></div>`
      + (desc ? `<div class="purpose">${esc(desc)}</div>` : "")
      + blocks + activity
      + (meta ? `<div class="meta">${meta}</div>` : "")
      + (flags ? `<div class="flags">${flags}</div>` : "")
      + note
      + `</div>${more}</article>`;
  }

  function renderAtlasTab(d, now) {
    const a = d.atlas;
    ensureAtlasLoaded(d);
    const ps = a.projects;
    const teamGits = ps.filter((p) => p.kind === "team-git" && p.readable);
    const jobs = teamGits.reduce((n, p) => n + p.jobs.length, 0);
    const waiting = teamGits.reduce((n, p) => n + p.jobs.filter((j) => j.status === "needs a human").length, 0);
    const quiet = teamGits.reduce((n, p) => n + p.jobs.filter((j) => j.quiet).length, 0);
    const unread = teamGits.reduce((n, p) => n + (p.unread || 0), 0);
    const reading = ps.filter((p) => p.done === false).length;
    const totals = `<div class="totals"><span><strong>${ps.length}</strong> ${ps.length === 1 ? "project" : "projects"}</span>`
      + `<span>· ${jobs} outstanding ${jobs === 1 ? "job" : "jobs"}</span><span>· ${waiting} waiting on a human</span>`
      + `<span>· ${quiet} quiet</span><span>· ${unread} new ${unread === 1 ? "message" : "messages"}</span>`
      + (reading ? `<span class="muted">· reading ${ps.length - reading} of ${ps.length}…</span>` : "")
      + `</div>`;
    const toolbar = `<div class="toolbar"><span class="muted small">From ${a.source === "build" ? "the local clones" : "each repository, with your tokens"}, as listed in <code>${esc(a.list || TRACKED_LIST)}</code></span><span class="spacer"></span>`
      + `<label class="check-line small" title="Expand opened cards to double their collapsed width"><input type="checkbox" id="doubleWideChk"${state.doubleWide ? " checked" : ""}> Double width when expanded</label>`
      + `<button type="button" class="btn sec small" id="expandAllBtn">Expand all</button>`
      + `<button type="button" class="btn sec small" id="collapseAllBtn">Collapse all</button></div>`;
    const groups = ATLAS_GROUPS.map(([key, title]) => {
      const list = ps.filter((p) => p.group === key);
      return list.length
        ? `<section class="atlas-group"><h3>${esc(title)} <span class="count">${list.length}</span></h3>`
          + `<div class="atlas-grid${state.doubleWide ? " double-wide" : ""}">${list.map((p) => renderAtlasCard(p, now)).join("")}</div></section>`
        : "";
    }).join("");
    return totals + toolbar + groups;
  }

  return {TRACKED_LIST, parseTrackedList, atlasFromList, describeReadme, renderAtlasTab};
};
