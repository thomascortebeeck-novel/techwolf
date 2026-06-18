---
name: asset-market
description: Generate the market Asset Pack (TechWolf-branded sector landing page + LinkedIn post + a data-in-image) from the market Insight Brief, with a UTM-tagged link for click attribution, then run the tone-of-voice review hard gate. Use after analyse-market, when the admin triggers asset creation for a sector (often invoked headlessly via the local claude CLI, ADR-0008/0010).
---

# asset-market [market]

Turns the market **Insight Brief** into the market **Asset Pack** and runs the review gate. Governed by [ADR-0010](../../../docs/adr/0010-market-scope-flow-and-two-tab-admin.md) (market flow), [ADR-0006](../../../docs/adr/0006-tone-review-hard-gate.md) (the gate), [ADR-0007](../../../docs/adr/0007-higgsfield-image-prep-cached-composite.md) (the image). Obey `CONTEXT.md`.

## Brand inputs (BOTH mandatory — voice for the words, design system for the look)
The landing page and the LinkedIn post are public, sector-facing artifacts, so per CLAUDE.md they must use **both** brand sources together:
- **Voice — `brand/voice.md`:** confident, evidence-led, plain, human-centric, quietly anti-hype. Quantify. Name the method (Stanford Human Agency Scale) where relevant. Never "lagging" — helpful curiosity, never a scorecard.
- **Design system — `brand/design-system/`:** the interface stylesheet (`interface/public/style.css`) mirrors the tokens — **mint accent `#16D8B0`, ink navy `#0A0E17`, General Sans display type, periwinkle eyebrows, aurora gradients, the `TECHW●LF` wordmark, rounded pills**. The landing-page body uses the template's branded classes (`.account-hero`, `.eyebrow`, `.layer-cards`, `.layer-card`, `.stat-row`/`.stat-num`/`.stat-label`, `.source`) which the stylesheet styles from those tokens — do not invent ad-hoc colours or inline styles.

> **Work fast, single pass.** Do not explore the codebase. Read only `market-brief.json` (+ `.md`). Apply the voice rules and the design-system classes directly; write each file once. The image is composited by a script (no live Higgsfield call).

## Steps

1. **Load the brief.** Read `output/market/<slug>/market-brief.json` (+ `.md`). If missing, stop and say to run `analyse-market` first.

2. **Write the sector landing page** → `output/market/<slug>/landing-page.html`, using `templates/sector-landing-page.html`. A TechWolf-branded body: an eyebrow (e.g. "BANKING SKILLS RADAR"), a headline, one-line subcopy, a row of stat cards (the standout movers), and 2–3 insight sections carrying real numbers. Do NOT add a CTA button or the hero image — **the interface injects both**. Use the template's classes.

3. **Write the LinkedIn post** → `output/market/<slug>/linkedin-post.md`, using `templates/linkedin-post.md`. Shape: a strong **hook line**; **2–3 punchy data bullets** (the standout stats); an **on-brand takeaway**; a **CTA**; and a **LINK** to the page:
   `http://localhost:3000/market/<slug>?utm_source=linkedin&utm_medium=social&utm_campaign=<slug>-radar&utm_content=linkedin-post`
   plus **3–5 hashtags**. Voice: confident, evidence-led, never hype, never "lagging".

4. **Composite the data-in-image** (ADR-0007) → `output/market/<slug>/market-image.png`. Run:
   ```
   node scripts/composite-image.mjs --scope market --company "<market name>" --stat "<lead market stat, e.g. RAG mentions grew 449% in US banking hiring>" --eyebrow "MARKET INTELLIGENCE"
   ```
   It uses a cached Higgsfield base if present, else a branded fallback. The exact stat must trace to `market-brief.json`. The interface shows this PNG on the landing page and the post embeds it.

5. **Run the review hard gate** (ADR-0006). Deterministic linter (local) on both text assets — **no `--company`** (there is no Work Intelligence to trace to in market scope):
   ```
   node scripts/lint-asset.mjs output/market/<slug>/landing-page.html
   node scripts/lint-asset.mjs output/market/<slug>/linkedin-post.md
   ```
   Add a brief nuance self-check (tone = curiosity not scorecard; directional/emerging-signal labels where thin; no "2026" printed; the image stat traces to the brief). Merge into `output/market/<slug>/review.json`: `{ market, generatedAt, errorCount, warnCount, flags:[{rule,severity,message,fix}] }`. If any error-severity flag, **fix and re-run until `errorCount = 0`**. Do NOT write `approved.json`.

6. **Done.** The admin reviews/approves in `/admin/market/<slug>`.

## Guardrails
- Nothing ships until the admin approves (`approved.json`) — `publish-market` hard-checks it.
- **Do not print "2026"** in any asset (page, post, image) — honours claim discipline (exclude partial 2026) and avoids the linter's 2026 rule.
- Any number in the image obeys claim discipline; the composited stat must trace to `market-brief.json`.
- Market figures are directional, from vacancy data — never present as scored Index output. Never frame a named company as "lagging".
