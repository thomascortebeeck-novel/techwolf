---
name: asset-account
description: Generate the account Asset Pack (nurture email + data-in-image + personalised account page) from the Insight Brief, then run the tone-of-voice review hard gate. Use after analyse-account, when the operator triggers asset creation for a company.
---

# asset-account [company]

Turns the **Insight Brief** into the demo **Asset Pack** and runs the review gate. Governed by [ADR-0006](../../../docs/adr/0006-tone-review-hard-gate.md), [ADR-0007](../../../docs/adr/0007-higgsfield-image-prep-cached-composite.md), [ADR-0002](../../../docs/adr/0002-email-is-human-sent.md). Obey `brand/voice.md` and `CONTEXT.md`.

## Steps

1. **Load the brief.** Read `output/<slug>/insight-brief.json` (+ `.md`). If missing, stop and tell the operator to run `analyse-account` first.

2. **Write the email** → `output/<slug>/email.md`, using `templates/email.md` as the shape. The arc: MARKET hook (directional) → WORK AI-impact (the 2-source combo: link to the Work Intelligence score) → SKILLS gap → **Let's talk**. Put the front-matter `subject:` line. The primary link is `http://localhost:3000/account/<slug>?utm_source=email&utm_medium=nurture&utm_campaign=<slug>-acquisition&utm_content=wi-score-link`. Plain, quantified, curious — never "lagging".

3. **Write the account page** → `output/<slug>/account-page.html`, using `templates/account-page.html`. Three layers with real numbers. Do NOT add a "Let's talk" button — the interface adds it. WORK numbers cite the Index.

4. **Make the data-in-image** (ADR-0007). The lead stat is the augmentable share from Source 2 (default "36% of Bank of America's work is augmentable"). If a Higgsfield base exists at `output/<slug>/<slug>-account-image-base.png`, use it; otherwise the script draws a branded fallback. Run:
   ```
   node scripts/composite-image.mjs --company "<company>" --stat "<stat from Source 2>" --sub "Source: TechWolf Work Intelligence Index" --base output/<slug>/<slug>-account-image-base.png
   ```
   (To regenerate the Higgsfield base at prep time, use the operator's Higgsfield account per `templates/image-brief.md`. Never call it live on stage.)

5. **Run the review hard gate** (ADR-0006), in two parts:
   - **Deterministic linter** (local, no model call):
     ```
     node scripts/lint-asset.mjs output/<slug>/email.md --company "<company>"
     node scripts/lint-asset.mjs output/<slug>/account-page.html --company "<company>"
     ```
   - **Nuance reviewer**: dispatch a subagent (Agent tool, model `haiku`) — IN THIS SESSION, not a programmatic API (ADR-0005) — to judge tone (curiosity not scorecard), directional labelling, and overall voice against `brand/voice.md`. Ask it to return `{flags:[{rule,severity,message,fix}]}`.
   - **Merge** both into `output/<slug>/review.json`: `{ company, generatedAt, errorCount, warnCount, flags:[...] }`. Do NOT write `approved.json` — only the human approves, in the interface.

6. **Surface the flags** to the operator and tell them to review/approve at `/review/<slug>`. If there are error-severity flags, fix the copy and re-run the gate before handing off (the demo's "live catch").

## Guardrails
- Nothing ships until the human approves (`approved.json`) — `publish-account` hard-checks it.
- Any number in the image obeys the same claim discipline; the composited stat must trace to Source 2.
