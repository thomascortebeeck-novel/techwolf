// Shared learn logic (deterministic — no model call). Per ADR-0009.
// Reads captured Events, computes the activation signal + attribution per account,
// and writes output/<slug>/learn-summary.md. Used by scripts/learn.mjs (cron/CLI)
// and the admin "Run learn" button.
import fs from "node:fs";
import path from "node:path";
import { paths, ensureDir } from "./paths.mjs";
import { readEvents, bandFor } from "./store.mjs";

/** Run learn for one slug (or all in scope if slug is falsy). scope = "account" | "market". */
export function runLearn(slug = null, scope = "account") {
  const all = readEvents();
  const bySlug = new Map();
  for (const e of all) {
    if ((e.scope || "account") !== scope) continue;
    const s = e.company || "unknown";
    if (slug && s !== slug) continue;
    if (!bySlug.has(s)) bySlug.set(s, []);
    bySlug.get(s).push(e);
  }

  const summaries = [];
  for (const [s, events] of bySlug) {
    const pageViews = events.filter((e) => e.type === "page_view").length;
    const conversions = events.filter((e) => e.type === "lets_talk").length;
    const total = events.reduce((sum, e) => sum + (Number(e.score) || 0), 0);
    const band = bandFor(total);

    let attribution = null;
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type === "lets_talk") { attribution = events[i].utm?.utm_content || "(none)"; break; }
    }
    const sources = {};
    for (const e of events) {
      const c = e.utm?.utm_content;
      if (c) sources[c] = (sources[c] || 0) + 1;
    }
    const topSources = Object.entries(sources).sort((a, b) => b[1] - a[1]);

    const md = [
      `# Learn summary — ${s}`,
      "",
      `> Generated ${new Date().toISOString()} (deterministic learn job).`,
      "",
      `- Page views: **${pageViews}**`,
      `- "Let's talk" conversions: **${conversions}**`,
      `- Total engagement score: **${total}** (band: **${band}**)`,
      `- Converting traffic source (attribution): **${attribution || "no conversion yet"}**`,
      "",
      `## What's drawing clicks`,
      topSources.length ? topSources.map(([c, n]) => `- \`${c}\`: ${n} click(s)`).join("\n") : "- No tracked clicks yet.",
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

    const outDir = scope === "market" ? paths.marketOutput(s) : paths.output(s);
    ensureDir(outDir);
    fs.writeFileSync(path.join(outDir, "learn-summary.md"), md, "utf8");
    summaries.push({ slug: s, pageViews, conversions, total, band, attribution });
  }
  return summaries;
}
