#!/usr/bin/env node
// Daily learn job (deterministic — no model call, safe to run on a cron). Per ADR-0009.
// Reads captured Events, computes the activation signal + attribution per account,
// and writes output/<slug>/learn-summary.md. The AI `learn-account` skill is the richer
// on-demand version; this is the reliable scheduled job.
//
// Usage: node scripts/learn.mjs            (all accounts with events)
//        node scripts/learn.mjs "Bank of America"
import fs from "node:fs";
import path from "node:path";
import { paths, slugify, ensureDir } from "../lib/paths.mjs";
import { readEvents, bandFor } from "../lib/store.mjs";

const only = process.argv[2] ? slugify(process.argv[2]) : null;

const all = readEvents();
const bySlug = new Map();
for (const e of all) {
  const s = e.company || "unknown";
  if (only && s !== only) continue;
  if (!bySlug.has(s)) bySlug.set(s, []);
  bySlug.get(s).push(e);
}

const summaries = [];
for (const [slug, events] of bySlug) {
  const pageViews = events.filter((e) => e.type === "page_view").length;
  const conversions = events.filter((e) => e.type === "lets_talk").length;
  const total = events.reduce((s, e) => s + (Number(e.score) || 0), 0);
  const band = bandFor(total);

  // Attribution: traffic source of the latest conversion.
  let attribution = null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "lets_talk") { attribution = events[i].utm?.utm_content || "(none)"; break; }
  }
  // Which traffic sources drove page views (what's working).
  const sources = {};
  for (const e of events) {
    const c = e.utm?.utm_content;
    if (c) sources[c] = (sources[c] || 0) + 1;
  }
  const topSources = Object.entries(sources).sort((a, b) => b[1] - a[1]);

  const md = [
    `# Learn summary — ${slug}`,
    "",
    `> Generated ${new Date().toISOString()} by the daily learn job (deterministic).`,
    "",
    `- Page views: **${pageViews}**`,
    `- "Let's talk" conversions: **${conversions}**`,
    `- Total engagement score: **${total}** (band: **${band}**)`,
    `- Converting traffic source (attribution): **${attribution || "no conversion yet"}**`,
    "",
    `## What's drawing clicks`,
    topSources.length
      ? topSources.map(([c, n]) => `- \`${c}\`: ${n} click(s)`).join("\n")
      : "- No tracked clicks yet.",
    "",
    `## What to do next (directional)`,
    conversions > 0
      ? `- The "${attribution}" link converted — lead with that angle; keep cadence so the account doesn't decay.`
      : pageViews > 0
      ? `- Visits but no conversion — strengthen the "Let's talk" CTA and the skills-gap hook.`
      : `- No engagement yet — the email may be unsent or unopened.`,
    band === "Strong" ? `- **Strong (>100): hand to sales.**` : `- Keep nurturing toward Warm/Strong.`,
    "",
  ].join("\n");

  ensureDir(paths.output(slug));
  fs.writeFileSync(path.join(paths.output(slug), "learn-summary.md"), md, "utf8");
  summaries.push({ slug, pageViews, conversions, total, band, attribution });
}

console.log(JSON.stringify({ ok: true, ranAt: new Date().toISOString(), accounts: summaries }, null, 2));
