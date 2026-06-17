---
name: asset-account
description: Generate the account Asset Pack (nurture email + TechWolf-branded landing page) from the Insight Brief, with UTM-tagged links for click attribution, then run the tone-of-voice review hard gate. Use after analyse-account, when the admin triggers asset creation for a company (often invoked headlessly via the local claude CLI, ADR-0008).
---

# asset-account [company]

Turns the **Insight Brief** into the **Asset Pack** and runs the review gate. Governed by [ADR-0006](../../../docs/adr/0006-tone-review-hard-gate.md) (the gate), [ADR-0009](../../../docs/adr/0009-webinar-acquisition-and-admin-console.md) (assets = email + landing page; image/LinkedIn deferred), [ADR-0002](../../../docs/adr/0002-email-is-human-sent.md) (publish prepares, human sends). Obey `brand/voice.md` and `CONTEXT.md`.

> Higgsfield image and LinkedIn post are **deferred** — do NOT generate an image.

## Steps

1. **Load the brief.** Read `output/<slug>/insight-brief.json` (+ `.md`). If missing, stop and say to run `analyse-account` first.

2. **Write the email** → `output/<slug>/email.md`, using `templates/email.md` as the shape. The arc: MARKET hook (directional) → WORK AI-impact (the 2-source combo) → SKILLS gap → **Let's talk**. Front-matter `subject:`. Plain, quantified, curious — never "lagging".
   **UTM-tagged links (for attribution).** Every link points to the landing page with UTM params; give each link a distinct `utm_content` so the dashboard can tell which one was clicked. Base: `http://localhost:3000/account/<slug>?utm_source=email&utm_medium=nurture&utm_campaign=<slug>-acquisition&utm_content=<link-name>`. Use at least:
   - the Work Intelligence score link → `utm_content=wi-score-link`
   - the main "Let's talk" / read-the-analysis link → `utm_content=insight-link`

3. **Write the landing page** → `output/<slug>/account-page.html`, using `templates/account-page.html`. This is a **TechWolf-branded** page body carrying the analysis: the three layers (Market → AI-impact → Skills gap) with real numbers; Work numbers cite the Index. Use the brand voice. Do NOT add a "Let's talk" button — the interface injects the tracked CTA. Match the brand (navy `#090d1f`, teal `#62ffd8`, purple eyebrow `#90a0e0`, Work Sans headings); the interface stylesheet styles it, so use semantic sections/classes from the template.

4. **Run the review hard gate** (ADR-0006):
   - **Deterministic linter** (local, no model call):
     ```
     node scripts/lint-asset.mjs output/<slug>/email.md --company "<company>"
     node scripts/lint-asset.mjs output/<slug>/account-page.html --company "<company>"
     ```
   - **Nuance review**: judge tone (curiosity not scorecard), directional labelling, on-brand voice against `brand/voice.md`.
   - **Merge** into `output/<slug>/review.json`: `{ company, generatedAt, errorCount, warnCount, flags:[{rule,severity,message,fix}] }`. If error-severity flags exist, fix the copy and re-run until `errorCount = 0`. Do NOT write `approved.json` — the admin approves in the panel.

5. **Done.** The admin reviews/approves the Asset Pack in the admin console (`/admin/<slug>`).

## Guardrails
- Nothing ships until the admin approves (`approved.json`) — `publish-account` hard-checks it.
- No image generation (deferred). Every claim traces to its source; Work numbers cite the Index.
