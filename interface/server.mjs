// techwolf — Account Insight Engine: local web interface.
// Two surfaces (ADR-0009): a PUBLIC webinar signup (Acquisition) and an ADMIN console.
// ADR-0010: the admin splits into two symmetric scopes — ACCOUNTS and MARKET — under
// /admin/accounts/* and /admin/market/*, each with its cockpit, dashboard, and learn.
// The app orchestrates the AI skills via the local `claude` CLI (ADR-0008): a signup
// auto-fires account analysis; a Market "Analyse" click fires market analysis. Both
// non-blocking. "Publish" PREPARES output (email / LinkedIn post); a human transmits it
// (ADR-0002). Asset approval is the human-in-the-loop gate over the tone review (ADR-0006).
import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { paths, slugify, ROOT } from "../lib/paths.mjs";
import { appendEvent, readEvents, bandFor } from "../lib/store.mjs";
import {
  addSubscription,
  listWithStatus,
  getSubscription,
  getStatus,
  setStatus,
  STATUS,
  removeSubscription,
  clearAllSubscriptions,
} from "../lib/subscriptions.mjs";
import {
  listMarketsWithStatus,
  getMarket,
  getMarketStatus,
  setMarketStatus,
  resetMarket,
} from "../lib/markets.mjs";
import {
  runAnalyse,
  runAssets,
  runAnalyseMarket,
  runAssetsMarket,
} from "../lib/orchestrator.mjs";
import { buildEmail } from "../lib/email.mjs";
import { runLearn } from "../lib/learn.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.urlencoded({ extended: true }));

// Static, read-only mounts.
app.use("/static", express.static(path.join(__dirname, "public")));
app.use("/output", express.static(path.join(ROOT, "output"))); // .eml, images reachable

// ---------- helpers ----------

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function titleCaseFromSlug(slug) {
  return String(slug)
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function readFileSafe(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function readJsonSafe(p) {
  const raw = readFileSafe(p);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function existsSafe(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/** Display company name: prefer the subscription record, else de-slugify. */
function companyName(slug) {
  const sub = getSubscriptionSafe(slug);
  if (sub && sub.company) return sub.company;
  return titleCaseFromSlug(slug);
}

function getSubscriptionSafe(slug) {
  try {
    return getSubscription(slug);
  } catch {
    return null;
  }
}

function getStatusSafe(slug) {
  try {
    return getStatus(slug);
  } catch {
    return { status: STATUS.SUBSCRIBED, updatedAt: null };
  }
}

/** Display market label: prefer the registry record, else de-slugify. */
function marketLabel(slug) {
  const m = getMarketSafe(slug);
  if (m && m.label) return m.label;
  return titleCaseFromSlug(slug);
}

function getMarketSafe(slug) {
  try {
    return getMarket(slug);
  } catch {
    return null;
  }
}

function getMarketStatusSafe(slug) {
  try {
    return getMarketStatus(slug);
  } catch {
    return { status: STATUS.QUEUED, updatedAt: null };
  }
}

const WEBINAR_DEFAULT = "Make skills work: AI & your workforce";

// ---------- branded page shell ----------

function shell({ title, body, refresh = false, activeNav = "" }) {
  const nav = (key, href, label) =>
    `<a href="${href}"${activeNav === key ? ' class="active"' : ""}>${label}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ""}
<title>${esc(title)}</title>
<link rel="preconnect" href="https://api.fontshare.com" crossorigin>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://api.fontshare.com/v2/css?f[]=general-sans@400,500,600,700&display=swap" rel="stylesheet">
<link href="https://fonts.googleapis.com/css2?family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/static/style.css">
</head>
<body>
<header class="site-header">
  <a class="brand wordmark" href="/">Techw<span class="dot" aria-hidden="true"></span>lf</a>
  <nav class="site-nav">
    ${nav("webinar", "/", "Webinar")}
    ${nav("admin", "/admin", "Admin")}
  </nav>
  <a class="btn btn-pill nav-cta" href="/admin">Let's talk</a>
</header>
<main>
${body}
</main>
<footer class="site-footer">
  <span class="footer-brand wordmark">Techw<span class="dot" aria-hidden="true"></span>lf</span>
  <span class="footer-tag">The data layer for the AI era of work</span>
</footer>
</body>
</html>`;
}

// ---------- status helpers ----------

const STATUS_LABELS = {
  subscribed: "Subscribed",
  queued: "Queued",
  analysing: "Analysing",
  analysed: "Analysed",
  assets_building: "Building assets",
  assets_ready: "Assets ready",
  approved: "Approved",
  published: "Published",
  error: "Error",
};

function statusBadge(status) {
  const s = String(status || "subscribed");
  return `<span class="badge badge-${esc(s)}">${esc(STATUS_LABELS[s] || s)}</span>`;
}

const STEPPER = [
  { key: "subscribed", label: "Subscribed" },
  { key: "analysing", label: "Analysing" },
  { key: "analysed", label: "Brief ready" },
  { key: "assets_building", label: "Building" },
  { key: "assets_ready", label: "Assets ready" },
  { key: "published", label: "Published" },
];
const STEP_ORDER = {
  subscribed: 0,
  queued: 0,
  analysing: 1,
  analysed: 2,
  assets_building: 3,
  assets_ready: 4,
  approved: 5,
  published: 5,
  error: -1,
};

function stepper(status, firstLabel) {
  const idx = STEP_ORDER[status] ?? 0;
  return `<ol class="stepper">${STEPPER.map((s, i) => {
    const cls = i < idx ? "done" : i === idx ? "current" : "";
    const label = i === 0 && firstLabel ? firstLabel : s.label;
    return `<li class="${cls}"><span class="dot"></span>${esc(label)}</li>`;
  }).join("")}</ol>`;
}

// Tab switcher shown at the top of both admin tabs (ADR-0010).
function adminTabs(active) {
  const tab = (key, href, label) =>
    `<a href="${href}" class="admin-tab${active === key ? " active" : ""}">${label}</a>`;
  return `<div class="admin-tabs">
    ${tab("accounts", "/admin/accounts", "Accounts")}
    ${tab("market", "/admin/market", "Market")}
  </div>`;
}

function waitingCard(message, hint) {
  return `<div class="card waiting">
    <div class="spinner" aria-hidden="true"></div>
    <p class="waiting-msg">${esc(message)}</p>
    <p class="muted">${esc(hint)}</p>
    <p class="muted small">This page refreshes automatically.</p>
  </div>`;
}

// Small italic note describing a job's cadence/trigger type.
function cadence(text) {
  return `<p class="cadence muted small" style="font-style:italic;margin-top:8px">${esc(text)}</p>`;
}

// Render the review.json flags table (shared by account + market review panels).
function flagsTable(review) {
  const flags = Array.isArray(review?.flags) ? review.flags : Array.isArray(review) ? review : [];
  if (flags.length === 0) {
    return `<p class="ok-note">No flags raised by the tone &amp; claim-discipline review.</p>`;
  }
  return `<table class="data-table flags">
    <thead><tr><th>Rule</th><th>Severity</th><th>Message</th><th>Fix</th></tr></thead>
    <tbody>${flags
      .map((f) => {
        const sev = String(f.severity || "").toLowerCase();
        const cls = sev === "error" ? "row-error" : sev === "warning" || sev === "warn" ? "row-warn" : "";
        return `<tr class="${cls}">
          <td class="mono small">${esc(f.rule || f.issue || "")}</td>
          <td><span class="sev sev-${esc(sev)}">${esc(f.severity || "")}</span></td>
          <td>${esc(f.message || f.issue || "")}</td>
          <td>${esc(f.suggested_fix || f.suggestedFix || f.fix || "")}</td>
        </tr>`;
      })
      .join("")}</tbody>
  </table>`;
}

// Scope-filtered engagement dashboard, folded into each admin tab (ADR-0010).
// Engagement dashboard (folded into each admin tab). Per-lead scoring + bands
// (Cold <50 / Warm 50–100 / Strong >100), engaged-leads headline metric, channel
// breakdown, a communication-type filter, and the learn summaries (ADR-0009/0010).
function dashboardBlock(scope, learnAction, filter = "all") {
  const isMkt = scope === "market";
  const base = isMkt ? "/admin/market" : "/admin/accounts";
  const outFor = isMkt ? paths.marketOutput : paths.output;
  const nameFor = isMkt ? marketLabel : companyName;

  let events = [];
  try { events = readEvents().filter((e) => (e.scope || "account") === scope); } catch {}
  const channels = [...new Set(events.map((e) => e.utm?.utm_source).filter(Boolean))];
  const fev = filter === "all" ? events : events.filter((e) => (e.utm?.utm_source || "") === filter);

  // Per-lead aggregation = the scoring system per company/market.
  const byCo = {};
  for (const e of fev) {
    const c = e.company || "unknown";
    (byCo[c] ||= { slug: c, score: 0, views: 0, conv: 0, sources: {} });
    byCo[c].score += Number(e.score) || 0;
    if (e.type === "page_view") byCo[c].views++;
    if (e.type === "lets_talk") byCo[c].conv++;
    const s = e.utm?.utm_content;
    if (s) byCo[c].sources[s] = (byCo[c].sources[s] || 0) + 1;
  }
  const leads = Object.values(byCo)
    .map((l) => ({ ...l, band: bandFor(l.score), topSource: Object.entries(l.sources).sort((a, b) => b[1] - a[1])[0]?.[0] || "—" }))
    .sort((a, b) => b.score - a.score);

  const engaged = leads.filter((l) => l.score >= 50).length;   // Warm+ = engaged (the headline)
  const strong = leads.filter((l) => l.score > 100).length;
  const warm = leads.filter((l) => l.score >= 50 && l.score <= 100).length;
  const cold = leads.filter((l) => l.score < 50).length;
  const conv = fev.filter((e) => e.type === "lets_talk").length;
  const views = fev.filter((e) => e.type === "page_view").length;
  const totalScore = fev.reduce((s, e) => s + (Number(e.score) || 0), 0);

  // Channel = communication type (utm_source: email / linkedin / …).
  const chan = {};
  for (const e of fev) {
    const s = e.utm?.utm_source || "(direct)";
    (chan[s] ||= { views: 0, conv: 0, score: 0 });
    if (e.type === "page_view") chan[s].views++;
    if (e.type === "lets_talk") chan[s].conv++;
    chan[s].score += Number(e.score) || 0;
  }

  const noun = isMkt ? "Market" : "Lead";
  const filterPills = channels.length
    ? `<div class="filter-pills"><span class="muted small">Channel:</span>
        <a class="pill${filter === "all" ? " active" : ""}" href="${base}">All</a>
        ${channels.map((c) => `<a class="pill${filter === c ? " active" : ""}" href="${base}?channel=${encodeURIComponent(c)}">${esc(c)}</a>`).join("")}
      </div>`
    : "";

  const leadRows = leads
    .map((l) => `<tr>
      <td><strong>${esc(nameFor(l.slug))}</strong></td>
      <td class="num">${l.views}</td>
      <td class="num">${l.conv}</td>
      <td class="num">${l.score}</td>
      <td><span class="band-tag band-${l.band.toLowerCase()}">${l.band}</span></td>
      <td>${esc(l.topSource)}</td>
    </tr>`)
    .join("");

  const chanRows = Object.entries(chan)
    .map(([c, v]) => `<tr><td>${esc(c)}</td><td class="num">${v.views}</td><td class="num">${v.conv}</td><td class="num">${v.score}</td></tr>`)
    .join("");

  const learnings = leads
    .map((l) => {
      const md = readFileSafe(path.join(outFor(l.slug), "learn-summary.md"));
      return md ? `<details class="card learn-item"><summary><strong>${esc(nameFor(l.slug))}</strong> — learnings</summary><div class="prose small">${marked.parse(md)}</div></details>` : "";
    })
    .filter(Boolean)
    .join("");

  return `<div class="panel-head" style="margin-top:2.5rem">
    <div><p class="eyebrow">Engagement</p><h2 style="margin:0">${isMkt ? "Market" : "Accounts"} dashboard</h2></div>
    <form method="post" action="${esc(learnAction)}"><button type="submit" class="btn btn-secondary btn-small">Run learn</button></form>
  </div>
  ${filterPills}
  <div class="stat-cards">
    <div class="stat-card hero-stat"><div class="stat-big band-warm">${engaged}</div><div class="stat-label">Engaged ${isMkt ? "markets" : "leads"} — Warm+ (&ge;50)</div></div>
    <div class="stat-card"><div class="stat-big band-strong">${strong}</div><div class="stat-label">Strong (&gt;100) — hand to sales</div></div>
    <div class="stat-card"><div class="stat-big">${conv}</div><div class="stat-label">"Let's talk" conversions</div></div>
    <div class="stat-card"><div class="stat-big">${views}</div><div class="stat-label">Page views</div></div>
    <div class="stat-card"><div class="stat-big">${totalScore}</div><div class="stat-label">Total engagement score</div></div>
  </div>
  <p class="muted small">Bands — Cold &lt;50 (${cold}) · Warm 50–100 (${warm}) · Strong &gt;100 (${strong}). <strong>Engaged = Warm or Strong</strong>, the headline metric.</p>
  ${leads.length
    ? `<div class="card"><h2>${isMkt ? "Market" : "Lead"} scoring</h2>
        <table class="data-table"><thead><tr><th>${noun}</th><th>Views</th><th>Conversions</th><th>Score</th><th>Band</th><th>Top source</th></tr></thead><tbody>${leadRows}</tbody></table></div>`
    : `<div class="card empty"><p>No ${esc(scope)} engagement yet.</p><p class="muted">Open a ${isMkt ? "market" : "account"} page link to record a view.</p></div>`}
  ${Object.keys(chan).length ? `<div class="card"><h2>By channel</h2>
    <table class="data-table"><thead><tr><th>Channel</th><th>Views</th><th>Conversions</th><th>Score</th></tr></thead><tbody>${chanRows}</tbody></table>
    <p class="muted small">Channel = the email link / LinkedIn post that drove the visit (utm_source).</p></div>` : ""}
  ${learnings ? `<div class="card"><h2>Learnings</h2><p class="muted small">From the learn skill, over the captured engagement. Click to expand.</p>${learnings}</div>` : ""}`;
}

// Expandable "how this was generated" — the governing SKILL.md, as context.
function skillContext(skillName) {
  const md = readFileSafe(path.join(ROOT, ".claude", "skills", skillName, "SKILL.md"));
  if (!md) return "";
  const bodyMd = md.replace(/^---\n[\s\S]*?\n---\n?/, "");
  return `<details class="skill-context card"><summary>How this was generated — the <code>${esc(skillName)}</code> skill</summary><div class="prose small">${marked.parse(bodyMd)}</div></details>`;
}

// ============================================================
// PUBLIC — webinar signup (Acquisition)
// ============================================================

// ---------- GET / — webinar landing ----------
app.get("/", (req, res) => {
  const body = `
<section class="hero">
  <div class="hero-copy">
    <p class="eyebrow">Live webinar</p>
    <h1>What AI actually does to your workforce</h1>
    <p class="subcopy">A 30-minute, evidence-led session on where the market is moving, what AI does
    to the roles you're scaling, and the one question public data can't answer about your people.</p>
    <ul class="hero-bullets">
      <li><span class="check">&#10003;</span> Where the market is moving — and how your hiring compares</li>
      <li><span class="check">&#10003;</span> What AI does to your roles: the automate / augment / human split</li>
      <li><span class="check">&#10003;</span> The skills-gap question only your own data can answer</li>
    </ul>
  </div>
  <div class="hero-card">
    <form method="post" action="/subscribe" class="signup-form">
      <p class="card-eyebrow">Save your seat</p>
      <label for="company">Company name</label>
      <input id="company" name="company" type="text" value="Bank of America" required>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" placeholder="you@company.com" required>
      <input type="hidden" name="webinar" value="${esc(WEBINAR_DEFAULT)}">
      <button type="submit" class="btn btn-pill btn-block">Save my seat</button>
      <p class="card-fineprint">We'll send the joining link to your work email.</p>
    </form>
  </div>
</section>`;
  res.send(shell({ title: "Webinar — techwolf", body, activeNav: "webinar" }));
});

// ---------- POST /subscribe ----------
app.post("/subscribe", (req, res) => {
  const company = (req.body.company || "").trim() || "Bank of America";
  const email = (req.body.email || "").trim();
  const webinar = (req.body.webinar || "").trim() || WEBINAR_DEFAULT;
  const slug = slugify(company);
  try {
    addSubscription({ company, email, webinar });
    runAnalyse(slug, company); // ADR-0008/0009: signup auto-fires analysis.
  } catch (err) {
    return res.status(500).send(
      shell({
        title: "Error",
        body: `<section class="panel"><div class="card"><p class="error">Could not register: ${esc(
          err.message
        )}</p></div></section>`,
      })
    );
  }
  res.redirect(`/thanks/${slug}`);
});

// ---------- GET /thanks/:slug ----------
app.get("/thanks/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const sub = getSubscriptionSafe(slug);
  const company = companyName(slug);
  const webinar = sub?.webinar || WEBINAR_DEFAULT;
  const body = `
<section class="confirm">
  <div class="card confirm-card">
    <p class="eyebrow">You're registered</p>
    <h1>See you at the webinar</h1>
    <p class="subcopy">Thanks${sub?.email ? `, we'll reach <strong>${esc(sub.email)}</strong>` : ""}.
    Your seat for <strong>&ldquo;${esc(webinar)}&rdquo;</strong> is saved${
    company ? ` for <strong>${esc(company)}</strong>` : ""
  }. We'll be in touch with the joining link shortly.</p>
    <p class="actions"><a class="btn btn-secondary" href="/admin">Operator: open admin console &rarr;</a></p>
  </div>
</section>`;
  res.send(shell({ title: "You're registered — techwolf", body }));
});

// ============================================================
// ADMIN console — two tabs (Accounts | Market), ADR-0010
// ============================================================

// ---------- GET /admin → Accounts tab ----------
app.get("/admin", (req, res) => res.redirect("/admin/accounts"));
// Back-compat: the old standalone dashboard now lives in the Accounts tab.
app.get("/dashboard", (req, res) => res.redirect("/admin/accounts"));

// ============================================================
// ADMIN — ACCOUNTS tab
// ============================================================

// ---------- GET /admin/accounts — subscriptions + accounts dashboard ----------
app.get("/admin/accounts", (req, res) => {
  let subs = [];
  try {
    subs = listWithStatus();
  } catch {
    subs = [];
  }

  let table;
  if (subs.length === 0) {
    table = `<div class="card empty">
      <p>No subscriptions yet.</p>
      <p class="muted">Register on the <a href="/">webinar page</a> to create the first one.</p>
    </div>`;
  } else {
    table = `<table class="data-table">
      <thead><tr><th>Company</th><th>Email</th><th>Webinar</th><th>Status</th><th>Subscribed</th><th></th></tr></thead>
      <tbody>${subs
        .map((s) => {
          const when = s.subscribedAt ? new Date(s.subscribedAt).toLocaleString() : "—";
          return `<tr>
          <td><strong>${esc(s.company)}</strong></td>
          <td class="mono">${esc(s.email || "—")}</td>
          <td>${esc(s.webinar || "—")}</td>
          <td>${statusBadge(s.status)}</td>
          <td class="mono small">${esc(when)}</td>
          <td class="row-actions" style="white-space:nowrap">
            <a class="btn btn-small" href="/admin/accounts/${esc(s.slug)}">Open &rarr;</a>
            <form method="post" action="/admin/accounts/${esc(s.slug)}/remove" style="display:inline" onsubmit="return confirm('Remove ${esc(s.company)} and its generated assets?')">
              <button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Remove</button>
            </form>
          </td>
        </tr>`;
        })
        .join("")}</tbody>
    </table>`;
  }

  const body = `
<section class="panel">
  ${adminTabs("accounts")}
  <div class="panel-head">
    <div>
      <h1>Subscriptions</h1>
      <p class="muted small">Webinar signup &rarr; analysis &rarr; assets &rarr; publish.</p>
    </div>
    <div class="action-row">
      ${
        subs.length
          ? `<form method="post" action="/admin/accounts/clean-all" style="display:inline" onsubmit="return confirm('Clean the slate? This removes ALL subscriptions, generated assets, and events. Cannot be undone.')"><button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Clean slate</button></form>`
          : ""
      }
    </div>
  </div>
  ${table}
  <p class="cadence muted small" style="font-style:italic;margin-top:14px">
    Pipeline cadence — <strong>Analysis</strong>: trigger-based (auto on signup) ·
    <strong>Assets</strong>: trigger-based (on your click, via the claude CLI) ·
    <strong>Publish</strong>: manual (you press send) ·
    <strong>Learn</strong>: manual now / daily cron in production.
  </p>
  ${dashboardBlock("account", "/admin/accounts/learn", req.query.channel || "all")}
</section>`;
  res.send(shell({ title: "Accounts — Admin", body, refresh: true, activeNav: "admin" }));
});

// ---------- accounts dashboard learn (all accounts) ----------
app.post("/admin/accounts/learn", (req, res) => {
  try {
    runLearn(null, "account");
  } catch {
    /* never crash */
  }
  res.redirect("/admin/accounts");
});

// ---------- account reset / clean-slate ----------
app.post("/admin/accounts/clean-all", (req, res) => {
  try {
    clearAllSubscriptions();
  } catch {}
  res.redirect("/admin/accounts");
});

// ---------- GET /admin/accounts/:slug — account cockpit ----------
app.get("/admin/accounts/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const sub = getSubscriptionSafe(slug);
  const status = getStatusSafe(slug);
  const state = status.status || STATUS.SUBSCRIBED;
  const company = companyName(slug);
  const dir = paths.output(slug);

  const briefMd = readFileSafe(path.join(dir, "insight-brief.md"));
  const emailMd = readFileSafe(path.join(dir, "email.md"));
  const review = readJsonSafe(path.join(dir, "review.json"));
  const hasAssets = emailMd != null && review != null;
  const hasEml = existsSafe(path.join(dir, "email.eml"));

  const head = `
  <div class="panel-head">
    <div>
      <p class="eyebrow"><a href="/admin/accounts">Accounts</a> / cockpit</p>
      <h1>${esc(company)}</h1>
      <p class="muted small">${esc(sub?.email || "")} &middot; ${esc(sub?.webinar || "")}</p>
    </div>
    ${statusBadge(state)}
  </div>
  ${stepper(state)}`;

  let panel;

  // --- error
  if (state === STATUS.ERROR) {
    const job = status.job === "assets" ? "assets" : "analyse";
    const retryAction =
      job === "assets"
        ? `/admin/accounts/${esc(slug)}/create-assets`
        : `/admin/accounts/${esc(slug)}/retry-analyse`;
    panel = `<div class="card card-error">
      <h2>Something went wrong</h2>
      <p class="error">${esc(status.error || "Unknown error.")}</p>
      <form method="post" action="${retryAction}">
        <button type="submit" class="btn">Retry ${esc(job)}</button>
      </form>
    </div>`;
  }
  // --- approved / published
  else if (state === STATUS.APPROVED || state === STATUS.PUBLISHED) {
    panel = publishPanel(slug, company, sub, status, hasEml);
  } else if (state === STATUS.ASSETS_BUILDING) {
    panel = waitingCard(
      "Building the Asset Pack",
      "asset-account is writing the nurture email and the branded landing page, then running the tone-review gate."
    );
  } else if (state === STATUS.ASSETS_READY) {
    panel = hasAssets
      ? assetReviewPanel(slug, company, emailMd, review)
      : waitingCard("Finishing the Asset Pack", "Writing the email, landing page, and review.");
  }
  // --- analysed: show the Insight Brief to approve BEFORE any assets exist
  else if (state === STATUS.ANALYSED) {
    panel =
      briefMd != null
        ? `<div class="card brief-card">
      <h2>Insight Brief</h2>
      <p class="muted">The Market + Work Intelligence sources combined into one read — review, then approve to start asset creation.</p>
      <div class="prose">${marked.parse(briefMd)}</div>
    </div>
    <form method="post" action="/admin/accounts/${esc(slug)}/create-assets" class="approve-form">
      <button type="submit" class="btn btn-pill">Approve brief &amp; create assets</button>
    </form>
    ${cadence("Trigger-based — asset generation (email + landing page) runs in the background via the claude CLI (~2–3 min).")}
    ${skillContext("analyse-account")}`
        : waitingCard("Analysing the account", "Writing the Insight Brief.");
  }
  // --- subscribed / analysing: waiting for the brief
  else {
    panel =
      waitingCard(
        "Analysing the account",
        "analyse-account is fetching Work Intelligence and reading the Market Intelligence file, then writing the Insight Brief."
      ) + cadence("Trigger-based — started automatically on webinar signup.");
  }

  const refresh = [STATUS.SUBSCRIBED, STATUS.ANALYSING, STATUS.ASSETS_BUILDING].includes(state);
  const resetControl = `<form method="post" action="/admin/accounts/${esc(slug)}/remove" style="margin-top:1.25rem" onsubmit="return confirm('Remove ${esc(company)} and its generated assets, then start over?')">
    <button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Remove this account (reset)</button>
    ${cadence("Clears the subscription, assets, and events for a clean re-test. Keeps the cached Higgsfield base.")}
  </form>`;
  const body = `<section class="panel">${head}${panel}${resetControl}</section>`;
  res.send(shell({ title: `${company} — Admin`, body, refresh, activeNav: "admin" }));
});

// Manual "Run learn" + the latest learn summary (account cockpit).
function learnCard(slug) {
  const summary = readFileSafe(path.join(paths.output(slug), "learn-summary.md"));
  return `<div class="card">
    <h2>Engagement &amp; learn</h2>
    <div class="action-row">
      <form method="post" action="/admin/accounts/${esc(slug)}/learn">
        <button type="submit" class="btn btn-secondary">Run learn</button>
      </form>
      <a class="btn btn-secondary" href="/admin/accounts" rel="noopener">Open dashboard &rarr;</a>
    </div>
    ${cadence("Manual trigger — or schedule scripts/learn.mjs as a daily cron job in production.")}
    ${summary ? `<div class="prose">${marked.parse(summary)}</div>` : `<p class="muted small">No learn summary yet — run it after some engagement is captured.</p>`}
  </div>`;
}

function assetReviewPanel(slug, company, emailMd, review) {
  return `<div class="asset-grid">
    <div class="card">
      <h2>Nurture email</h2>
      <div class="prose email-preview">${marked.parse(emailMd)}</div>
    </div>
    <div class="card">
      <h2>Landing page</h2>
      <p class="muted">The branded account page carrying the three-layer analysis.</p>
      <p><a class="btn btn-secondary" href="/account/${esc(slug)}" target="_blank" rel="noopener">Preview landing page &rarr;</a></p>
    </div>
  </div>
  <div class="card">
    <h2>Tone &amp; claim-discipline review</h2>
    ${flagsTable(review)}
  </div>
  <div class="action-row">
    <form method="post" action="/admin/accounts/${esc(slug)}/approve">
      <button type="submit" class="btn btn-pill">Approve &amp; publish</button>
    </form>
    <form method="post" action="/admin/accounts/${esc(slug)}/reject">
      <button type="submit" class="btn btn-secondary">Disapprove (rebuild)</button>
    </form>
  </div>
  ${cadence("Manual gate — approving prepares the email (you press send, ADR-0002). Disapprove re-runs asset generation.")}
  ${skillContext("asset-account")}`;
}

function publishPanel(slug, company, sub, status, hasEml) {
  const recipient = status.to || sub?.email || "";
  const result = (() => {
    try {
      return buildEmail({ company, to: recipient || undefined, port: PORT });
    } catch {
      return null;
    }
  })();

  const to = result?.to || recipient || "—";
  const subject = result?.subject || `A quick read on ${company}`;
  const accountLink =
    result?.accountLink ||
    `http://localhost:${PORT}/account/${slug}?utm_source=email&utm_medium=nurture&utm_campaign=${slug}-acquisition&utm_content=wi-score-link`;
  const gmail = result?.gmail;
  const mailto = result?.mailto;
  const emlReady = hasEml || existsSafe(path.join(paths.output(slug), "email.eml"));

  return `<div class="card notice">
    <strong>You press send.</strong> The engine prepares the email; a human transmits it (ADR-0002).
    Nothing is sent automatically.
  </div>
  ${cadence("Manual job — publishing prepares the email; the AI never transmits it.")}
  <div class="card">
    <h2>Ready-to-send email</h2>
    <p class="kv"><span>To</span><code>${esc(to)}</code></p>
    <p class="kv"><span>Subject</span><code>${esc(subject)}</code></p>
    <div class="action-row">
      ${gmail ? `<a class="btn btn-pill" href="${esc(gmail)}" target="_blank" rel="noopener">Open in Gmail</a>` : ""}
      ${mailto ? `<a class="btn btn-secondary" href="${esc(mailto)}">Open in mail client</a>` : ""}
      ${
        emlReady
          ? `<a class="btn btn-secondary" href="/output/${esc(slug)}/email.eml" download>Download .eml</a>`
          : `<span class="muted small">No email.eml on disk.</span>`
      }
    </div>
    <p class="muted small">"Open in Gmail" prefills the full email <em>copy</em>, from your logged-in Gmail (<code>thomas.cortebeeck93@gmail.com</code>). Gmail compose can't carry the inline image — for the rich version with the image, <strong>Download .eml</strong> and open it in your mail client.</p>
  </div>
  <div class="card">
    <h2>Account link</h2>
    <p class="muted">Carries the traffic-source UTM the "Let's talk" conversion inherits unchanged.</p>
    <p class="kv"><span>URL</span><code class="break">${esc(accountLink)}</code></p>
    <p><a class="btn btn-secondary" href="/account/${esc(slug)}" target="_blank" rel="noopener">Open landing page &rarr;</a></p>
  </div>`;
}

// ---------- POST /admin/accounts/:slug/create-assets ----------
app.post("/admin/accounts/:slug/create-assets", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  try {
    runAssets(slug, company);
  } catch {
    setStatusSafe(slug, STATUS.ERROR, { error: "Could not start asset generation.", job: "assets" });
  }
  res.redirect(`/admin/accounts/${slug}`);
});

// ---------- account manual learn (one account) ----------
app.post("/admin/accounts/:slug/learn", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    runLearn(slug, "account");
  } catch {
    // never crash; the cockpit just shows no summary
  }
  res.redirect(`/admin/accounts/${slug}`);
});

// ---------- account reset: remove one account ----------
app.post("/admin/accounts/:slug/remove", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    removeSubscription(slug);
  } catch {}
  res.redirect("/admin/accounts");
});

// ---------- account retry analyse (error recovery) ----------
app.post("/admin/accounts/:slug/retry-analyse", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  try {
    runAnalyse(slug, company);
  } catch {
    setStatusSafe(slug, STATUS.ERROR, { error: "Could not restart analysis.", job: "analyse" });
  }
  res.redirect(`/admin/accounts/${slug}`);
});

// ---------- POST /admin/accounts/:slug/approve ----------
app.post("/admin/accounts/:slug/approve", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  try {
    const dir = paths.output(slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "approved.json"),
      JSON.stringify({ approvedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
    const result = buildEmail({ company, port: PORT }); // PREPARES the email (ADR-0002), never sends.
    setStatusSafe(slug, STATUS.PUBLISHED, { to: result?.to });
  } catch (err) {
    return res.status(500).send(
      shell({
        title: "Error",
        body: `<section class="panel"><div class="card"><p class="error">Approve failed: ${esc(
          err.message
        )}</p></div></section>`,
      })
    );
  }
  res.redirect(`/admin/accounts/${slug}`);
});

// ---------- POST /admin/accounts/:slug/reject ----------
app.post("/admin/accounts/:slug/reject", (req, res) => {
  const slug = slugify(req.params.slug);
  setStatusSafe(slug, STATUS.ANALYSED, { job: "analyse" });
  res.redirect(`/admin/accounts/${slug}`);
});

function setStatusSafe(slug, status, extra) {
  try {
    setStatus(slug, status, extra);
  } catch {
    /* ignore */
  }
}

function setMarketStatusSafe(slug, status, extra) {
  try {
    setMarketStatus(slug, status, extra);
  } catch {
    /* ignore */
  }
}

// ============================================================
// ADMIN — MARKET tab (mirrors Accounts), ADR-0010
// ============================================================

// ---------- GET /admin/market — markets list + market dashboard ----------
app.get("/admin/market", (req, res) => {
  let markets = [];
  try {
    markets = listMarketsWithStatus();
  } catch {
    markets = [];
  }

  let table;
  if (markets.length === 0) {
    table = `<div class="card empty">
      <p>No markets discovered yet.</p>
      <p class="muted">Add a <code>data/&lt;sector&gt;-market-intelligence.md</code> file to register one.</p>
    </div>`;
  } else {
    table = `<table class="data-table market-table">
      <thead><tr><th>Market</th><th>Region</th><th>Status</th><th></th></tr></thead>
      <tbody>${markets
        .map((m) => {
          return `<tr>
          <td><strong>${esc(m.label || m.slug)}</strong></td>
          <td>${esc(m.region || "—")}</td>
          <td>${statusBadge(m.status)}</td>
          <td class="row-actions" style="white-space:nowrap">
            <form method="post" action="/admin/market/${esc(m.slug)}/analyse" style="display:inline">
              <button type="submit" class="btn btn-small">Analyse</button>
            </form>
            <a class="btn btn-small" href="/admin/market/${esc(m.slug)}">Open &rarr;</a>
            <form method="post" action="/admin/market/${esc(m.slug)}/reset" style="display:inline" onsubmit="return confirm('Reset ${esc(m.label || m.slug)} and its generated assets?')">
              <button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Reset</button>
            </form>
          </td>
        </tr>`;
        })
        .join("")}</tbody>
    </table>`;
  }

  const body = `
<section class="panel">
  ${adminTabs("market")}
  <div class="panel-head">
    <div>
      <h1>Markets</h1>
      <p class="muted small">Sector radars from Market Intelligence &rarr; landing page + LinkedIn post.</p>
    </div>
  </div>
  ${table}
  <p class="cadence muted small" style="font-style:italic;margin-top:14px">
    Pipeline cadence — <strong>Analysis</strong>: trigger-based (on your click) ·
    <strong>Assets</strong>: trigger-based (on your click, via the claude CLI) ·
    <strong>Publish</strong>: manual (you post to LinkedIn) ·
    <strong>Learn</strong>: manual now / daily cron in production.
  </p>
  ${dashboardBlock("market", "/admin/market/learn", req.query.channel || "all")}
</section>`;
  res.send(shell({ title: "Market — Admin", body, refresh: true, activeNav: "admin" }));
});

// ---------- market dashboard learn (all markets) ----------
app.post("/admin/market/learn", (req, res) => {
  try {
    runLearn(null, "market");
  } catch {
    /* never crash */
  }
  res.redirect("/admin/market");
});

// ---------- GET /admin/market/:slug — market cockpit ----------
app.get("/admin/market/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const status = getMarketStatusSafe(slug);
  const state = status.status || STATUS.QUEUED;
  const label = marketLabel(slug);
  const market = getMarketSafe(slug);
  const dir = paths.marketOutput(slug);

  const briefMd = readFileSafe(path.join(dir, "market-brief.md"));
  const postMd = readFileSafe(path.join(dir, "linkedin-post.md"));
  const review = readJsonSafe(path.join(dir, "review.json"));
  const hasImage = existsSafe(path.join(dir, "market-image.png"));
  const imgTag = hasImage
    ? `<img class="account-hero-image" style="display:block;width:100%;max-width:780px;margin:18px 0 0;border-radius:14px" src="/output/market/${encodeURIComponent(slug)}/market-image.png" alt="${esc(label)} — market read">`
    : "";

  const head = `
  <div class="panel-head">
    <div>
      <p class="eyebrow"><a href="/admin/market">Market</a> / cockpit</p>
      <h1>${esc(label)}</h1>
      <p class="muted small">${esc(market?.region || "")}${market?.sector ? ` &middot; ${esc(market.sector)}` : ""}</p>
    </div>
    ${statusBadge(state)}
  </div>
  ${stepper(state, "Queued")}`;

  let panel;

  // --- error
  if (state === STATUS.ERROR) {
    panel = `<div class="card card-error">
      <h2>Something went wrong</h2>
      <p class="error">${esc(status.error || "Unknown error.")}</p>
      <form method="post" action="/admin/market/${esc(slug)}/analyse">
        <button type="submit" class="btn">Retry analyse</button>
      </form>
    </div>`;
  }
  // --- approved / published: publish panel
  else if (state === STATUS.APPROVED || state === STATUS.PUBLISHED) {
    panel = marketPublishPanel(slug, label, postMd, imgTag);
  } else if (state === STATUS.ASSETS_BUILDING) {
    panel = waitingCard(
      "Building the Market Asset Pack",
      "asset-market is writing the branded sector landing page and the LinkedIn post, then running the tone-review gate."
    );
  } else if (state === STATUS.ASSETS_READY) {
    panel = marketAssetReviewPanel(slug, label, postMd, review, imgTag);
  }
  // --- analysed: show the Market Insight Brief to approve
  else if (state === STATUS.ANALYSED && briefMd != null) {
    panel = `<div class="card brief-card">
      <h2>Market Insight Brief</h2>
      <p class="muted">The most interesting, publishable insights from the Market Intelligence file — review, then approve to start asset creation.</p>
      <div class="prose">${marked.parse(briefMd)}</div>
    </div>
    <form method="post" action="/admin/market/${esc(slug)}/create-assets" class="approve-form">
      <button type="submit" class="btn btn-pill">Approve brief &amp; create assets</button>
    </form>
    ${cadence("Trigger-based — asset generation (landing page + LinkedIn post) runs in the background via the claude CLI (~2–3 min).")}
    ${skillContext("analyse-market")}`;
  } else if (state === STATUS.ANALYSING) {
    panel = waitingCard(
      "Analysing the market",
      "analyse-market is reading the Market Intelligence file and writing the Market Insight Brief."
    );
  }
  // --- queued (or no brief yet): ready to analyse
  else {
    panel = `<div class="card">
      <h2>Ready to analyse</h2>
      <p class="muted">This market is discovered from its Market Intelligence file but not yet analysed. Run the analysis to write the Market Insight Brief.</p>
      <form method="post" action="/admin/market/${esc(slug)}/analyse" class="approve-form">
        <button type="submit" class="btn btn-pill">Analyse</button>
      </form>
      ${cadence("Trigger-based — markets are 1:many and operator-driven (no acquisition trigger).")}
    </div>`;
  }

  const refresh = [STATUS.ANALYSING, STATUS.ASSETS_BUILDING].includes(state);
  const resetControl = `<form method="post" action="/admin/market/${esc(slug)}/reset" style="margin-top:1.25rem" onsubmit="return confirm('Reset ${esc(label)} and its generated assets, then start over?')">
    <button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Remove this market (reset)</button>
    ${cadence("Clears the generated assets, status, and events for a clean re-test. Keeps the cached Higgsfield base.")}
  </form>`;
  const body = `<section class="panel">${head}${panel}${resetControl}</section>`;
  res.send(shell({ title: `${label} — Market`, body, refresh, activeNav: "admin" }));
});

// Manual "Run learn" + the latest learn summary (market cockpit).
function marketLearnCard(slug) {
  const summary = readFileSafe(path.join(paths.marketOutput(slug), "learn-summary.md"));
  return `<div class="card">
    <h2>Engagement &amp; learn</h2>
    <div class="action-row">
      <form method="post" action="/admin/market/${esc(slug)}/learn">
        <button type="submit" class="btn btn-secondary">Run learn</button>
      </form>
      <a class="btn btn-secondary" href="/admin/market" rel="noopener">Open dashboard &rarr;</a>
    </div>
    ${cadence("Manual trigger — or schedule scripts/learn.mjs as a daily cron job in production.")}
    ${summary ? `<div class="prose">${marked.parse(summary)}</div>` : `<p class="muted small">No learn summary yet — run it after some engagement is captured.</p>`}
  </div>`;
}

function marketAssetReviewPanel(slug, label, postMd, review, imgTag) {
  return `<div class="asset-grid">
    <div class="card">
      <h2>LinkedIn post</h2>
      ${postMd != null ? `<div class="prose email-preview">${marked.parse(postMd)}</div>` : `<p class="muted">No LinkedIn post on disk yet.</p>`}
    </div>
    <div class="card">
      <h2>Landing page</h2>
      <p class="muted">The branded sector page the LinkedIn post links to.</p>
      ${imgTag}
      <p style="margin-top:14px"><a class="btn btn-secondary" href="/market/${esc(slug)}" target="_blank" rel="noopener">Preview landing page &rarr;</a></p>
    </div>
  </div>
  <div class="card">
    <h2>Tone &amp; claim-discipline review</h2>
    ${flagsTable(review)}
  </div>
  <div class="action-row">
    <form method="post" action="/admin/market/${esc(slug)}/approve">
      <button type="submit" class="btn btn-pill">Approve &amp; publish</button>
    </form>
    <form method="post" action="/admin/market/${esc(slug)}/reject">
      <button type="submit" class="btn btn-secondary">Disapprove (rebuild)</button>
    </form>
  </div>
  ${cadence("Manual gate — approving publishes the page and prepares the LinkedIn post (you post it). Disapprove returns to the brief.")}
  ${skillContext("asset-market")}`;
}

function marketPublishPanel(slug, label, postMd, imgTag) {
  return `<div class="card notice">
    <strong>You post this to LinkedIn.</strong> The engine drafts the post and the page; a human publishes
    the LinkedIn post (no automated posting). The landing page is already live.
  </div>
  ${cadence("Manual job — the AI never posts to LinkedIn.")}
  <div class="card">
    <h2>Landing page — LIVE</h2>
    <p class="muted">The branded sector page is live and ready to receive traffic.</p>
    ${imgTag}
    <p class="kv" style="margin-top:14px"><span>URL</span><code class="break">http://localhost:${PORT}/market/${esc(slug)}</code></p>
    <p><a class="btn btn-secondary" href="/market/${esc(slug)}" target="_blank" rel="noopener">Open landing page &rarr;</a></p>
  </div>
  <div class="card">
    <h2>LinkedIn post — ready to publish</h2>
    <p class="muted">Copy this and post it to LinkedIn. The post links to the live landing page above.</p>
    ${postMd != null ? `<div class="prose email-preview">${marked.parse(postMd)}</div>` : `<p class="muted">No LinkedIn post on disk.</p>`}
  </div>`;
}

// ---------- POST /admin/market/:slug/analyse ----------
app.post("/admin/market/:slug/analyse", (req, res) => {
  const slug = slugify(req.params.slug);
  const label = marketLabel(slug);
  try {
    runAnalyseMarket(slug, label);
  } catch {
    setMarketStatusSafe(slug, STATUS.ERROR, { error: "Could not start market analysis.", job: "analyse" });
  }
  res.redirect(`/admin/market/${slug}`);
});

// ---------- POST /admin/market/:slug/create-assets ----------
app.post("/admin/market/:slug/create-assets", (req, res) => {
  const slug = slugify(req.params.slug);
  const label = marketLabel(slug);
  try {
    runAssetsMarket(slug, label);
  } catch {
    setMarketStatusSafe(slug, STATUS.ERROR, { error: "Could not start market asset generation.", job: "assets" });
  }
  res.redirect(`/admin/market/${slug}`);
});

// ---------- POST /admin/market/:slug/approve ----------
app.post("/admin/market/:slug/approve", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    const dir = paths.marketOutput(slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "approved.json"),
      JSON.stringify({ approvedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
    setMarketStatusSafe(slug, STATUS.PUBLISHED);
  } catch (err) {
    return res.status(500).send(
      shell({
        title: "Error",
        body: `<section class="panel"><div class="card"><p class="error">Approve failed: ${esc(
          err.message
        )}</p></div></section>`,
      })
    );
  }
  res.redirect(`/admin/market/${slug}`);
});

// ---------- POST /admin/market/:slug/reject ----------
app.post("/admin/market/:slug/reject", (req, res) => {
  const slug = slugify(req.params.slug);
  setMarketStatusSafe(slug, STATUS.ANALYSED, { job: "analyse" });
  res.redirect(`/admin/market/${slug}`);
});

// ---------- market manual learn (one market) ----------
app.post("/admin/market/:slug/learn", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    runLearn(slug, "market");
  } catch {
    // never crash
  }
  res.redirect(`/admin/market/${slug}`);
});

// ---------- POST /admin/market/:slug/reset ----------
app.post("/admin/market/:slug/reset", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    resetMarket(slug);
  } catch {}
  res.redirect("/admin/market");
});

// ============================================================
// ACCOUNT LANDING + capture (Activation)
// ============================================================

// ---------- GET /account/:slug ----------
app.get("/account/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  const dir = paths.output(slug);

  const utm = {
    utm_source: req.query.utm_source || "",
    utm_medium: req.query.utm_medium || "",
    utm_campaign: req.query.utm_campaign || "",
    utm_content: req.query.utm_content || "",
    utm_term: req.query.utm_term || "",
  };
  const referrer = req.get("referer") || req.get("referrer") || null;

  try {
    appendEvent({ type: "page_view", scope: "account", company: slug, utm, referrer });
  } catch {
    // never crash the page on an event-write failure
  }

  const visitId = crypto.randomUUID();
  const hiddenUtm = Object.entries(utm)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("\n      ");

  const letsTalk = `
  <section class="lets-talk-cta">
    <p class="eyebrow">The reason to talk</p>
    <h2>Schedule a call</h2>
    <p class="subcopy">Fifteen minutes on what your Work Intelligence score means for the roles you're scaling.</p>
    <form method="post" action="/lets-talk/${esc(slug)}" class="lets-talk-form">
      ${hiddenUtm}
      <input type="hidden" name="visitId" value="${esc(visitId)}">
      <button type="submit" class="btn btn-pill btn-lg">Let's talk</button>
    </form>
  </section>`;

  // Hero data-in-image (PNG composited by asset-account), shown if present.
  const accountImg = existsSafe(path.join(dir, "account-image.png"))
    ? `<img class="account-hero-image" style="display:block;width:100%;max-width:780px;margin:28px 0 0;border-radius:14px" src="/output/${encodeURIComponent(slug)}/account-image.png" alt="${esc(company)} — Work Intelligence">`
    : "";

  const customHtml = readFileSafe(path.join(dir, "account-page.html"));
  let body;
  if (customHtml != null) {
    body = `
  <section class="account-hero">
    <p class="eyebrow">Account read</p>
    <h1>${esc(company)}</h1>
    <p class="subcopy">Where AI is reshaping the work — and the one question worth a conversation.</p>
    ${accountImg}
  </section>
  <section class="layer-cards">${customHtml}</section>
  ${letsTalk}`;
  } else {
    body = `
  <section class="account-hero">
    <p class="eyebrow">Account read</p>
    <h1>${esc(company)}</h1>
    <p class="subcopy">A short, account-specific read on where AI is reshaping the work.</p>
    ${accountImg}
  </section>
  ${letsTalk}`;
  }
  res.send(shell({ title: `${company} — your account read`, body }));
});

// ---------- POST /lets-talk/:slug ----------
app.post("/lets-talk/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  const utm = {
    utm_source: req.body.utm_source || "",
    utm_medium: req.body.utm_medium || "",
    utm_campaign: req.body.utm_campaign || "",
    utm_content: req.body.utm_content || "",
    utm_term: req.body.utm_term || "",
  };
  try {
    appendEvent({ type: "lets_talk", scope: "account", company: slug, utm, visitId: req.body.visitId || null });
  } catch {
    // swallow — thank-you still shows
  }

  const body = `
<section class="confirm">
  <div class="card confirm-card">
    <p class="eyebrow">Your call is scheduled</p>
    <h1>Talk soon.</h1>
    <p class="subcopy">We'll be in touch about ${esc(company)} shortly. This is the highest-value
    engagement signal — Activation — and it's now recorded.</p>
    <p class="actions"><a class="btn btn-secondary" href="/admin/accounts">See it on the dashboard &rarr;</a></p>
  </div>
</section>`;
  res.send(shell({ title: "Talk soon — techwolf", body }));
});

// ============================================================
// MARKET LANDING + capture (Activation), ADR-0010
// ============================================================

// ---------- GET /market/:slug ----------
app.get("/market/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const label = marketLabel(slug);
  const dir = paths.marketOutput(slug);

  const utm = {
    utm_source: req.query.utm_source || "",
    utm_medium: req.query.utm_medium || "",
    utm_campaign: req.query.utm_campaign || "",
    utm_content: req.query.utm_content || "",
    utm_term: req.query.utm_term || "",
  };
  const referrer = req.get("referer") || req.get("referrer") || null;

  try {
    appendEvent({ type: "page_view", scope: "market", company: slug, utm, referrer });
  } catch {
    // never crash the page on an event-write failure
  }

  const visitId = crypto.randomUUID();
  const hiddenUtm = Object.entries(utm)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("\n      ");

  const letsTalk = `
  <section class="lets-talk-cta">
    <p class="eyebrow">The reason to talk</p>
    <h2>Talk to us</h2>
    <p class="subcopy">Fifteen minutes on what this means for your workforce — and the one question only your own data can answer.</p>
    <form method="post" action="/market/${esc(slug)}/lets-talk" class="lets-talk-form">
      ${hiddenUtm}
      <input type="hidden" name="visitId" value="${esc(visitId)}">
      <button type="submit" class="btn btn-pill btn-lg">Let's talk</button>
    </form>
  </section>`;

  const marketImg = existsSafe(path.join(dir, "market-image.png"))
    ? `<img class="account-hero-image" style="display:block;width:100%;max-width:780px;margin:28px 0 0;border-radius:14px" src="/output/market/${encodeURIComponent(slug)}/market-image.png" alt="${esc(label)} — market read">`
    : "";

  const customHtml = readFileSafe(path.join(dir, "landing-page.html"));
  let body;
  if (customHtml != null) {
    body = `
  <section class="account-hero">
    <p class="eyebrow">Market read</p>
    <h1>${esc(label)}</h1>
    <p class="subcopy">Where the market is moving — and what AI is doing to the work.</p>
    ${marketImg}
  </section>
  <section class="layer-cards">${customHtml}</section>
  ${letsTalk}`;
  } else {
    body = `
  <section class="account-hero">
    <p class="eyebrow">Market read</p>
    <h1>${esc(label)}</h1>
    <p class="subcopy">A short, sector-specific read on where the market is moving and what AI is doing to the work.</p>
    ${marketImg}
  </section>
  ${letsTalk}`;
  }
  res.send(shell({ title: `${label} — market read`, body }));
});

// ---------- POST /market/:slug/lets-talk ----------
app.post("/market/:slug/lets-talk", (req, res) => {
  const slug = slugify(req.params.slug);
  const label = marketLabel(slug);
  const utm = {
    utm_source: req.body.utm_source || "",
    utm_medium: req.body.utm_medium || "",
    utm_campaign: req.body.utm_campaign || "",
    utm_content: req.body.utm_content || "",
    utm_term: req.body.utm_term || "",
  };
  try {
    appendEvent({ type: "lets_talk", scope: "market", company: slug, utm, visitId: req.body.visitId || null });
  } catch {
    // swallow — thank-you still shows
  }

  const body = `
<section class="confirm">
  <div class="card confirm-card">
    <p class="eyebrow">Your call is scheduled</p>
    <h1>Talk soon.</h1>
    <p class="subcopy">We'll be in touch about the ${esc(label)} market shortly. This is the highest-value
    engagement signal — Activation — and it's now recorded.</p>
    <p class="actions"><a class="btn btn-secondary" href="/admin/market">See it on the dashboard &rarr;</a></p>
  </div>
</section>`;
  res.send(shell({ title: "Talk soon — techwolf", body }));
});

app.listen(PORT, () => {
  console.log(`techwolf interface on http://localhost:${PORT}`);
});
