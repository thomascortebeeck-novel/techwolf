// techwolf — Account Insight Engine: local web interface.
// Per ADR-0004 this is a VIEW over the files the skills write; it never invokes skills.
// Per ADR-0005 it makes NO AI/Anthropic API calls — pure local Node.
// Per ADR-0002 "publish" prepares a ready-to-send email; a human sends it.
// Per ADR-0006 publish is gated on output/<slug>/approved.json.
import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { paths, slugify, ROOT } from "../lib/paths.mjs";
import { appendEvent, readEvents, bandFor } from "../lib/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.urlencoded({ extended: true }));

// Static, read-only mounts.
app.use("/static", express.static(path.join(__dirname, "public")));
app.use("/output", express.static(path.join(ROOT, "output"))); // images, .eml reachable

const RECIPIENT = "thomas.cortebeeck93@gmail.com";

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

/** Resolve the display company name from request.json, falling back to de-slugified title case. */
function companyName(slug) {
  const req = readJsonSafe(path.join(paths.output(slug), "request.json"));
  if (req && req.company) return req.company;
  return titleCaseFromSlug(slug);
}

/** First markdown heading text, or null. */
function firstHeading(md) {
  if (!md) return null;
  const m = md.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m);
  return m ? m[1].trim() : null;
}

function page({ title, body, refresh = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ""}
<title>${esc(title)}</title>
<link rel="stylesheet" href="/static/style.css">
</head>
<body>
<header class="site-header">
  <a class="brand" href="/">techwolf <span class="brand-sub">Account Insight Engine</span></a>
  <nav><a href="/">Acquire</a><a href="/dashboard">Dashboard</a></nav>
</header>
<main>
${body}
</main>
<footer class="site-footer">Local demo. View over files the skills write (ADR-0004). No AI API calls (ADR-0005).</footer>
</body>
</html>`;
}

function waiting(message, hint) {
  return `<div class="waiting">
  <div class="spinner" aria-hidden="true"></div>
  <p class="waiting-msg">${message}</p>
  ${hint ? `<p class="hint">${hint}</p>` : ""}
  <p class="hint muted">This page refreshes automatically.</p>
</div>`;
}

function steps(slug, active) {
  const items = [
    ["acquire", "Acquire", "/"],
    ["analysis", "Insight Brief", `/analysis/${slug}`],
    ["review", "Review Asset Pack", `/review/${slug}`],
    ["publish", "Publish", `/publish/${slug}`],
  ];
  return `<ol class="steps">${items
    .map(
      ([k, label, href]) =>
        `<li class="${k === active ? "current" : ""}"><a href="${esc(href)}">${esc(label)}</a></li>`
    )
    .join("")}</ol>`;
}

// ---------- 1. GET / — Acquisition ----------
app.get("/", (req, res) => {
  const body = `
<section class="hero">
  <h1>Acquire an account</h1>
  <p class="lead">Capture a target company. Submitting fires <code>analyse-account</code> in your
  Claude Code terminal, which writes the three-layer <strong>Insight Brief</strong> back to disk.
  This interface is a view over those files — it does not run the skill itself.</p>
  <form method="post" action="/acquire" class="card form">
    <label for="company">Company name</label>
    <input id="company" name="company" type="text" value="Bank of America" required autofocus>
    <button type="submit">Acquire account</button>
  </form>
  <p class="hint">Per the demo spine: Acquisition (this form) leads to Activation (a captured
  "Let's talk" click on the account page).</p>
</section>`;
  res.send(page({ title: "Acquire an account — techwolf", body }));
});

// ---------- 2. POST /acquire ----------
app.post("/acquire", (req, res) => {
  const company = (req.body.company || "").trim() || "Bank of America";
  const slug = slugify(company);
  try {
    const dir = paths.output(slug);
    fs.mkdirSync(dir, { recursive: true });
    const request = { company, slug, requestedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify(request, null, 2), "utf8");
  } catch (err) {
    return res
      .status(500)
      .send(page({ title: "Error", body: `<p class="error">Could not write request: ${esc(err.message)}</p>` }));
  }
  res.redirect(`/analysis/${slug}`);
});

// ---------- 3. GET /analysis/<slug> — Insight Brief ----------
app.get("/analysis/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  const briefMd = readFileSafe(path.join(paths.output(slug), "insight-brief.md"));

  let body;
  if (briefMd != null) {
    body = `${steps(slug, "analysis")}
<section>
  <h1>Insight Brief — ${esc(company)}</h1>
  <article class="prose card">${marked.parse(briefMd)}</article>
  <p class="actions"><a class="btn" href="/review/${esc(slug)}">Review the Asset Pack &rarr;</a></p>
</section>`;
  } else {
    body = `${steps(slug, "analysis")}
<section>
  <h1>Insight Brief — ${esc(company)}</h1>
  ${waiting(
    `Waiting for the Insight Brief.`,
    `Run <code>/analyse-account "${esc(company)}"</code> in Claude Code. It reads
     <code>output/${esc(slug)}/request.json</code> and writes <code>insight-brief.md</code> here.`
  )}
</section>`;
  }
  res.send(page({ title: `Insight Brief — ${company}`, body, refresh: briefMd == null }));
});

// ---------- 4. GET /review/<slug> — Asset Pack review ----------
app.get("/review/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  const dir = paths.output(slug);

  const emailMd = readFileSafe(path.join(dir, "email.md"));
  const review = readJsonSafe(path.join(dir, "review.json"));
  const hasSvg = existsSafe(path.join(dir, "account-image.svg"));
  const hasPng = existsSafe(path.join(dir, "account-image.png"));
  const imgSrc = hasSvg
    ? `/output/${encodeURIComponent(slug)}/account-image.svg`
    : hasPng
    ? `/output/${encodeURIComponent(slug)}/account-image.png`
    : null;

  // Need at least the email to do a meaningful review.
  if (emailMd == null) {
    const body = `${steps(slug, "review")}
<section>
  <h1>Review Asset Pack — ${esc(company)}</h1>
  ${waiting(
    `Waiting for the Asset Pack.`,
    `Run <code>/asset-account "${esc(company)}"</code> in Claude Code. It writes
     <code>email.md</code>, <code>account-image.svg</code> and <code>review.json</code> here.`
  )}
</section>`;
    return res.send(page({ title: `Review — ${company}`, body, refresh: true }));
  }

  // Review flags table.
  const flags = Array.isArray(review?.flags)
    ? review.flags
    : Array.isArray(review)
    ? review
    : [];
  let flagsTable;
  if (flags.length === 0) {
    flagsTable = review
      ? `<p class="ok-note">No flags raised by the tone &amp; claim-discipline review.</p>`
      : `<p class="hint muted">No <code>review.json</code> yet — tone review may still be running.</p>`;
  } else {
    flagsTable = `<table class="flags">
  <thead><tr><th>Rule</th><th>Severity</th><th>Message</th><th>Suggested fix</th></tr></thead>
  <tbody>
  ${flags
    .map((f) => {
      const sev = (f.severity || "").toLowerCase();
      const cls = sev === "error" ? "row-error" : sev === "warning" || sev === "warn" ? "row-warn" : "";
      return `<tr class="${cls}">
      <td>${esc(f.rule || f.issue || "")}</td>
      <td><span class="sev sev-${esc(sev)}">${esc(f.severity || "")}</span></td>
      <td>${esc(f.message || f.issue || "")}</td>
      <td>${esc(f.suggested_fix || f.suggestedFix || f.fix || "")}</td>
    </tr>`;
    })
    .join("")}
  </tbody>
</table>`;
  }

  const body = `${steps(slug, "review")}
<section>
  <h1>Review Asset Pack — ${esc(company)}</h1>
  <p class="lead">Resolve any flags, then approve. Approval writes
  <code>approved.json</code> — the hard gate <code>publish</code> requires (ADR-0006).</p>

  <div class="grid">
    <article class="card">
      <h2>Email</h2>
      <div class="prose email-preview">${marked.parse(emailMd)}</div>
    </article>
    <article class="card">
      <h2>Account image</h2>
      ${
        imgSrc
          ? `<img class="account-image" src="${esc(imgSrc)}" alt="Data-in-image asset for ${esc(company)}">`
          : `<p class="hint muted">No <code>account-image.svg</code> / <code>.png</code> yet.</p>`
      }
    </article>
  </div>

  <h2>Tone &amp; claim-discipline review</h2>
  ${flagsTable}

  <form method="post" action="/approve/${esc(slug)}" class="approve-form">
    <button type="submit" class="btn btn-primary">Approve &amp; prepare email</button>
  </form>
</section>`;
  res.send(page({ title: `Review — ${company}`, body }));
});

// ---------- 5. POST /approve/<slug> ----------
app.post("/approve/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  try {
    const dir = paths.output(slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "approved.json"),
      JSON.stringify({ approvedAt: new Date().toISOString() }, null, 2),
      "utf8"
    );
  } catch (err) {
    return res
      .status(500)
      .send(page({ title: "Error", body: `<p class="error">Could not write approval: ${esc(err.message)}</p>` }));
  }
  res.redirect(`/publish/${slug}`);
});

// ---------- 6. GET /publish/<slug> — HARD GATE ----------
app.get("/publish/:slug", (req, res) => {
  const slug = slugify(req.params.slug);
  const company = companyName(slug);
  const dir = paths.output(slug);
  const approved = existsSafe(path.join(dir, "approved.json"));

  if (!approved) {
    const body = `${steps(slug, "publish")}
<section>
  <h1>Publish — ${esc(company)}</h1>
  <div class="card gate-blocked">
    <h2>Not approved yet</h2>
    <p>Publishing is gated on approval (ADR-0006). Review the Asset Pack and approve it first.</p>
    <p class="actions"><a class="btn" href="/review/${esc(slug)}">&larr; Back to review</a></p>
  </div>
</section>`;
    return res.send(page({ title: `Publish (blocked) — ${company}`, body }));
  }

  const emailMd = readFileSafe(path.join(dir, "email.md"));
  const heading = firstHeading(emailMd);
  const subject = heading || `A quick read on ${company}`;

  // Account page link MUST carry these UTM params (the email traffic source).
  const accountUrl = new URL(`http://localhost:${PORT}/account/${encodeURIComponent(slug)}`);
  accountUrl.searchParams.set("utm_source", "email");
  accountUrl.searchParams.set("utm_medium", "nurture");
  accountUrl.searchParams.set("utm_campaign", `${slug}-acquisition`);
  accountUrl.searchParams.set("utm_content", "wi-score-link");
  const accountLink = accountUrl.toString();

  const bodyText = `Hi,

Sharing a short, account-specific read on ${company} — the AI work-impact picture and where it points.

Have a look here: ${accountLink}

Best`;

  const gmailUrl = new URL("https://mail.google.com/mail/");
  gmailUrl.searchParams.set("view", "cm");
  gmailUrl.searchParams.set("fs", "1");
  gmailUrl.searchParams.set("to", RECIPIENT);
  gmailUrl.searchParams.set("su", subject);
  gmailUrl.searchParams.set("body", bodyText);

  const mailto = `mailto:${encodeURIComponent(RECIPIENT)}?subject=${encodeURIComponent(
    subject
  )}&body=${encodeURIComponent(bodyText)}`;

  const hasEml = existsSafe(path.join(dir, "email.eml"));

  const body = `${steps(slug, "publish")}
<section>
  <h1>Publish — ${esc(company)}</h1>
  <div class="card notice">
    <strong>You press send.</strong> This engine prepares the email; a human transmits it (ADR-0002).
    Nothing is sent automatically.
  </div>

  <article class="card">
    <h2>Ready-to-send email</h2>
    <p class="kv"><span>To</span><code>${esc(RECIPIENT)}</code></p>
    <p class="kv"><span>Subject</span><code>${esc(subject)}</code></p>
    ${emailMd != null ? `<div class="prose email-preview">${marked.parse(emailMd)}</div>` : ""}
    <p class="kv"><span>Account link</span><code>${esc(accountLink)}</code></p>
  </article>

  <div class="actions send-actions">
    <a class="btn btn-primary" href="${esc(gmailUrl.toString())}" target="_blank" rel="noopener">Open in Gmail</a>
    <a class="btn" href="${esc(mailto)}">Open in mail client</a>
    ${
      hasEml
        ? `<a class="btn" href="/output/${encodeURIComponent(slug)}/email.eml" download>Download .eml</a>`
        : `<span class="hint muted">No <code>email.eml</code> on disk to download.</span>`
    }
  </div>
  <p class="hint">The account link carries the traffic-source UTM (<code>utm_content=wi-score-link</code>),
  which the "Let's talk" conversion inherits unchanged (CONTEXT.md).</p>
</section>`;
  res.send(page({ title: `Publish — ${company}`, body }));
});

// ---------- 7. GET /account/<slug> — Activation surface ----------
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

  // Record the arrival as a page_view Event.
  try {
    appendEvent({ type: "page_view", company: slug, utm, referrer });
  } catch {
    // never crash the page on an event-write failure
  }

  const visitId = crypto.randomUUID();

  // Hidden UTM inputs carry the SAME traffic source into the conversion.
  const hiddenUtm = Object.entries(utm)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("\n      ");

  const letsTalk = `
  <form method="post" action="/lets-talk/${esc(slug)}" class="lets-talk-form">
    ${hiddenUtm}
    <input type="hidden" name="visitId" value="${esc(visitId)}">
    <button type="submit" class="btn btn-primary btn-lg">Let's talk</button>
  </form>`;

  const customHtml = readFileSafe(path.join(dir, "account-page.html"));
  let body;
  if (customHtml != null) {
    // Serve the skill-authored page, but inject our tracked Let's-talk form so the
    // conversion is captured regardless of the page's own markup.
    body = `${customHtml}
  <section class="lets-talk-cta">
    <h2>Ready when you are.</h2>
    ${letsTalk}
  </section>`;
  } else {
    body = `
  <section class="hero account-hero">
    <h1>${esc(company)}</h1>
    <p class="lead">A short, account-specific read on where AI is reshaping the work — and the
    one question worth a conversation.</p>
    <p class="hint muted">(Fallback account page — <code>output/${esc(slug)}/account-page.html</code>
    not present yet.)</p>
    <div class="lets-talk-cta">
      <h2>Ready when you are.</h2>
      ${letsTalk}
    </div>
  </section>`;
  }
  // Account page renders standalone-ish but reuses the shell for styling.
  res.send(page({ title: `${company} — your account read`, body }));
});

// ---------- 8. POST /lets-talk/<slug> — Activation (conversion) ----------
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
<section class="hero thanks">
  <h1>Thank you.</h1>
  <p class="lead">We'll be in touch about ${esc(company)} shortly.</p>
  <p class="hint">This "Let's talk" click is the conversion — the highest-value engagement signal
  (Activation). It's now recorded.</p>
  <p class="actions"><a class="btn" href="/dashboard">See it on the dashboard &rarr;</a></p>
</section>`;
  res.send(page({ title: "Thank you — techwolf", body }));
});

// ---------- 9. GET /dashboard — learn/admin ----------
app.get("/dashboard", (req, res) => {
  let events = [];
  try {
    events = readEvents();
  } catch {
    events = [];
  }

  const total = events.reduce((sum, e) => sum + (Number(e.score) || 0), 0);
  const band = bandFor(total);

  // Attribution: traffic source (utm_content) of the latest lets_talk conversion.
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
      <td class="mono">${esc(time)}</td>
      <td><span class="evt evt-${esc(e.type)}">${esc(e.type)}</span></td>
      <td>${esc(e.company || "—")}</td>
      <td class="num">${esc(e.score ?? 0)}</td>
      <td>${esc(source)}</td>
    </tr>`;
    })
    .join("");

  const body = `
<section>
  <h1>Engagement dashboard</h1>
  <div class="cards-row">
    <div class="stat card">
      <div class="stat-num">${esc(total)}</div>
      <div class="stat-label">Total engagement score</div>
    </div>
    <div class="stat card">
      <div class="stat-num band-${esc(band.toLowerCase())}">${esc(band)}</div>
      <div class="stat-label">Band</div>
    </div>
    <div class="stat card wide">
      <div class="stat-num small">${attribution ? esc(attribution) : "—"}</div>
      <div class="stat-label">Attribution — winning traffic source${
        attribution ? "" : " (no conversion yet)"
      }</div>
    </div>
  </div>

  <h2>Events</h2>
  ${
    events.length === 0
      ? `<p class="hint muted">No events yet. Open an account page link to record a <code>page_view</code>.</p>`
      : `<table class="events">
    <thead><tr><th>Time</th><th>Type</th><th>Company</th><th>Score</th><th>Traffic source</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
  }
</section>`;
  res.send(page({ title: "Dashboard — techwolf", body, refresh: true }));
});

app.listen(PORT, () => {
  console.log(`techwolf interface on http://localhost:${PORT}`);
});
