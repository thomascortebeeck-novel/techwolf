// techwolf — Account Insight Engine: local web interface.
// Two surfaces (ADR-0009): a PUBLIC webinar signup (Acquisition) and an ADMIN console.
// The app orchestrates the AI skills via the local `claude` CLI (ADR-0008): a signup
// auto-fires analysis; "create assets" fires asset generation. Both are non-blocking.
// "Publish" PREPARES a ready-to-send email; a human transmits it (ADR-0002).
// Asset approval is the human-in-the-loop gate over the tone review (ADR-0006).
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
import { runAnalyse, runAssets } from "../lib/orchestrator.mjs";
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
    ${nav("dashboard", "/dashboard", "Dashboard")}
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
  analysing: 1,
  analysed: 2,
  assets_building: 3,
  assets_ready: 4,
  approved: 5,
  published: 5,
  error: -1,
};

function stepper(status) {
  const idx = STEP_ORDER[status] ?? 0;
  return `<ol class="stepper">${STEPPER.map((s, i) => {
    const cls = i < idx ? "done" : i === idx ? "current" : "";
    return `<li class="${cls}"><span class="dot"></span>${esc(s.label)}</li>`;
  }).join("")}</ol>`;
}

// ============================================================
// PUBLIC — webinar signup (Acquisition)
// ============================================================

// ---------- 1. GET / — webinar landing ----------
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

// ---------- 2. POST /subscribe ----------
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

// ---------- 3. GET /thanks/:slug ----------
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
// ADMIN console (operator cockpit)
// ============================================================

// ---------- 4. GET /admin — subscription list ----------
app.get("/admin", (req, res) => {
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
            <a class="btn btn-small" href="/admin/${esc(s.slug)}">Open &rarr;</a>
            <form method="post" action="/admin/${esc(s.slug)}/remove" style="display:inline" onsubmit="return confirm('Remove ${esc(s.company)} and its generated assets?')">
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
  <div class="panel-head">
    <div>
      <p class="eyebrow">Admin console</p>
      <h1>Subscriptions</h1>
    </div>
    <div class="action-row">
      <a class="btn btn-secondary btn-small" href="/dashboard">Dashboard &rarr;</a>
      ${
        subs.length
          ? `<form method="post" action="/admin/clean-all" style="display:inline" onsubmit="return confirm('Clean the slate? This removes ALL subscriptions, generated assets, and events. Cannot be undone.')"><button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Clean slate</button></form>`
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
</section>`;
  res.send(shell({ title: "Admin — techwolf", body, refresh: true, activeNav: "admin" }));
});

// ---------- 5. GET /admin/:slug — account cockpit ----------
app.get("/admin/:slug", (req, res) => {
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
      <p class="eyebrow"><a href="/admin">Admin</a> / cockpit</p>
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
      job === "assets" ? `/admin/${esc(slug)}/create-assets` : `/admin/${esc(slug)}/retry-analyse`;
    panel = `<div class="card card-error">
      <h2>Something went wrong</h2>
      <p class="error">${esc(status.error || "Unknown error.")}</p>
      <form method="post" action="${retryAction}">
        <button type="submit" class="btn">Retry ${esc(job)}</button>
      </form>
    </div>`;
  }
  // --- assets ready (or approved/published happens further down)
  else if (
    (state === STATUS.APPROVED || state === STATUS.PUBLISHED)
  ) {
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
    panel = briefMd != null
      ? `<div class="card brief-card">
      <h2>Insight Brief</h2>
      <p class="muted">The Market + Work Intelligence sources combined into one read — review, then approve to start asset creation.</p>
      <div class="prose">${marked.parse(briefMd)}</div>
    </div>
    <form method="post" action="/admin/${esc(slug)}/create-assets" class="approve-form">
      <button type="submit" class="btn btn-pill">Approve brief &amp; create assets</button>
    </form>
    ${cadence("Trigger-based — asset generation (email + landing page) runs in the background via the claude CLI (~2–3 min).")}`
      : waitingCard("Analysing the account", "Writing the Insight Brief.");
  }
  // --- subscribed / analysing: waiting for the brief
  else {
    panel = waitingCard(
      "Analysing the account",
      "analyse-account is fetching Work Intelligence and reading the Market Intelligence file, then writing the Insight Brief."
    ) + cadence("Trigger-based — started automatically on webinar signup.");
  }

  const refresh = [STATUS.SUBSCRIBED, STATUS.ANALYSING, STATUS.ASSETS_BUILDING].includes(state);
  const resetControl = `<form method="post" action="/admin/${esc(slug)}/remove" style="margin-top:1.25rem" onsubmit="return confirm('Remove ${esc(company)} and its generated assets, then start over?')">
    <button type="submit" class="btn btn-small" style="background:var(--red);color:#fff">Remove this account (reset)</button>
    ${cadence("Clears the subscription, assets, and events for a clean re-test. Keeps the cached Higgsfield base.")}
  </form>`;
  const body = `<section class="panel">${head}${panel}${learnCard(slug)}${resetControl}</section>`;
  res.send(shell({ title: `${company} — Admin`, body, refresh, activeNav: "admin" }));
});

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

// Manual "Run learn" + the latest learn summary. Learn is manual in the demo
// (or a daily cron in production).
function learnCard(slug) {
  const summary = readFileSafe(path.join(paths.output(slug), "learn-summary.md"));
  return `<div class="card">
    <h2>Engagement &amp; learn</h2>
    <div class="action-row">
      <form method="post" action="/admin/${esc(slug)}/learn">
        <button type="submit" class="btn btn-secondary">Run learn</button>
      </form>
      <a class="btn btn-secondary" href="/dashboard" target="_blank" rel="noopener">Open dashboard &rarr;</a>
    </div>
    ${cadence("Manual trigger — or schedule scripts/learn.mjs as a daily cron job in production.")}
    ${summary ? `<div class="prose">${marked.parse(summary)}</div>` : `<p class="muted small">No learn summary yet — run it after some engagement is captured.</p>`}
  </div>`;
}

function assetReviewPanel(slug, company, emailMd, review) {
  const flags = Array.isArray(review?.flags) ? review.flags : Array.isArray(review) ? review : [];
  let flagsTable;
  if (flags.length === 0) {
    flagsTable = `<p class="ok-note">No flags raised by the tone &amp; claim-discipline review.</p>`;
  } else {
    flagsTable = `<table class="data-table flags">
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
    ${flagsTable}
  </div>
  <div class="action-row">
    <form method="post" action="/admin/${esc(slug)}/approve">
      <button type="submit" class="btn btn-pill">Approve &amp; publish</button>
    </form>
    <form method="post" action="/admin/${esc(slug)}/reject">
      <button type="submit" class="btn btn-secondary">Disapprove (rebuild)</button>
    </form>
  </div>
  ${cadence("Manual gate — approving prepares the email (you press send, ADR-0002). Disapprove re-runs asset generation.")}`;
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
  const accountLink = result?.accountLink ||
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
  </div>
  <div class="card">
    <h2>Account link</h2>
    <p class="muted">Carries the traffic-source UTM the "Let's talk" conversion inherits unchanged.</p>
    <p class="kv"><span>URL</span><code class="break">${esc(accountLink)}</code></p>
    <p><a class="btn btn-secondary" href="/account/${esc(slug)}" target="_blank" rel="noopener">Open landing page &rarr;</a></p>
  </div>`;
}

// ---------- 6. POST /admin/:slug/create-assets ----------
app.post("/admin/:slug/create-assets", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  try {
    runAssets(slug, company);
  } catch {
    setStatusSafe(slug, STATUS.ERROR, { error: "Could not start asset generation.", job: "assets" });
  }
  res.redirect(`/admin/${slug}`);
});

// ---------- manual learn (deterministic, no AI) ----------
app.post("/admin/:slug/learn", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    runLearn(slug);
  } catch {
    // never crash; the cockpit just shows no summary
  }
  res.redirect(`/admin/${slug}`);
});

// ---------- reset: remove one account / clean the whole slate (repeatable testing) ----------
app.post("/admin/:slug/remove", (req, res) => {
  const slug = slugify(req.params.slug);
  try { removeSubscription(slug); } catch {}
  res.redirect("/admin");
});

app.post("/admin/clean-all", (req, res) => {
  try { clearAllSubscriptions(); } catch {}
  res.redirect("/admin");
});

// ---------- retry analyse (error recovery) ----------
app.post("/admin/:slug/retry-analyse", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  try {
    runAnalyse(slug, company);
  } catch {
    setStatusSafe(slug, STATUS.ERROR, { error: "Could not restart analysis.", job: "analyse" });
  }
  res.redirect(`/admin/${slug}`);
});

// ---------- 7. POST /admin/:slug/approve ----------
app.post("/admin/:slug/approve", (req, res) => {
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
  res.redirect(`/admin/${slug}`);
});

// ---------- 8. POST /admin/:slug/reject ----------
app.post("/admin/:slug/reject", (req, res) => {
  const slug = slugify(req.params.slug);
  setStatusSafe(slug, STATUS.ANALYSED, { job: "analyse" });
  res.redirect(`/admin/${slug}`);
});

function setStatusSafe(slug, status, extra) {
  try {
    setStatus(slug, status, extra);
  } catch {
    /* ignore */
  }
}

// ============================================================
// LANDING + capture (Activation)
// ============================================================

// ---------- 9. GET /account/:slug ----------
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
    appendEvent({ type: "page_view", company: slug, utm, referrer });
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

// ---------- 10. POST /lets-talk/:slug ----------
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
    appendEvent({ type: "lets_talk", company: slug, utm, visitId: req.body.visitId || null });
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
    <p class="actions"><a class="btn btn-secondary" href="/dashboard">See it on the dashboard &rarr;</a></p>
  </div>
</section>`;
  res.send(shell({ title: "Talk soon — techwolf", body }));
});

// ============================================================
// DASHBOARD
// ============================================================

// ---------- 11. GET /dashboard ----------
app.get("/dashboard", (req, res) => {
  let events = [];
  try {
    events = readEvents();
  } catch {
    events = [];
  }

  const total = events.reduce((sum, e) => sum + (Number(e.score) || 0), 0);
  const band = bandFor(total);

  let attribution = null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "lets_talk") {
      attribution = events[i].utm?.utm_content || "(no traffic source)";
      break;
    }
  }

  const rows = events
    .slice()
    .reverse()
    .map((e) => {
      const time = e.ts ? new Date(e.ts).toLocaleString() : "";
      const source = e.utm?.utm_content || "—";
      return `<tr>
        <td class="mono small">${esc(time)}</td>
        <td><span class="evt evt-${esc(e.type)}">${esc(e.type)}</span></td>
        <td>${esc(e.company || "—")}</td>
        <td class="num">${esc(e.score ?? 0)}</td>
        <td>${esc(source)}</td>
      </tr>`;
    })
    .join("");

  const body = `
<section class="panel">
  <div class="panel-head">
    <div>
      <p class="eyebrow">Engagement</p>
      <h1>Dashboard</h1>
    </div>
    <a class="btn btn-secondary btn-small" href="/admin">&larr; Admin</a>
  </div>
  <div class="stat-cards">
    <div class="stat-card">
      <div class="stat-big">${esc(total)}</div>
      <div class="stat-label">Total engagement score</div>
    </div>
    <div class="stat-card">
      <div class="stat-big band-${esc(band.toLowerCase())}">${esc(band)}</div>
      <div class="stat-label">Band</div>
    </div>
    <div class="stat-card wide">
      <div class="stat-big stat-text">${attribution ? esc(attribution) : "—"}</div>
      <div class="stat-label">Attribution — winning traffic source${
        attribution ? "" : " (no conversion yet)"
      }</div>
    </div>
  </div>
  ${
    events.length === 0
      ? `<div class="card empty"><p>No events yet.</p><p class="muted">Open an account page link to record a page_view.</p></div>`
      : `<div class="card"><h2>Events</h2>
    <table class="data-table events">
      <thead><tr><th>Time</th><th>Type</th><th>Company</th><th>Score</th><th>Traffic source</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
  }
</section>`;
  res.send(shell({ title: "Dashboard — techwolf", body, refresh: true, activeNav: "dashboard" }));
});

app.listen(PORT, () => {
  console.log(`techwolf interface on http://localhost:${PORT}`);
});
