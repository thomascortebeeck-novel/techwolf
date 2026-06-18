# CLAUDE.md — techwolf (Account Insight Engine)

Project folder: **`techwolf/`**. Project memory for Claude Code. Read this first, every session.

## What we're building
A local, repeatable engine that turns TechWolf's intelligence data for one target account into a complete, on-brand marketing **asset pack**, to manufacture engaged accounts and feed sales. This is a marketing growth prototype for a Growth Marketeer case at TechWolf (Ghent enterprise AI; "the data layer for the AI era of work").

v1 is local, from scratch, no Google Cloud, no live API. Hero account = **Bank of America** (a TechWolf pipeline target, ICP-fit). Two sources: **Market Intelligence** is a **manual file** in `/data/` you paste in (`bank-of-america-market-intelligence.md`); **Work Intelligence** is **scraped at run time by `analyse-account`** from the company's public onboarding page into `bank-of-america-work-intelligence.md` (**empty at first**; static BoA URL in the demo). The acquisition is **dynamic**: the user types a company name. See `PRD.md` for scope and `INFO.md` for full context and decisions.

> **Architecture is decided.** `CONTEXT.md` (the canonical language) and `docs/adr/` (the binding decisions, 0001–0009) govern the build — read them with this file. Skills and code MUST conform to the ADRs; cite the governing ADR in each skill.

## The mission: combine the three layers
TechWolf's USP is three intelligence layers in one data layer. Every asset must tell the story across all three, framed around the **AI-transformation-readiness** use case:
1. **Market Intelligence** (from the Agent, internal tool over public vacancy data): where the market is going and how this company compares. The hook.
2. **Work Intelligence** (the public per-company Work Intelligence Index): what AI does to this company's work (automate / augment / boost). The proof and the landing page.
3. **Skills Intelligence** (customer-only, needs internal data): what the workforce actually has vs needs. This is invisible from public data, so it is the **reason to talk** — the call to action.

Sequence: market is moving → here's what AI does to your roles → but do you know what skills your people actually have? → let's talk.

## How assets must work
- Combine the three layers (market → AI-impact → skills gap).
- End on ONE clear next action that earns an engagement-score signal (book a call / talk-to-us / register for a webinar / download the gated report).
- Be specific and quantified; lead with evidence.

## Engagement score is the target (TechWolf's own model, in HubSpot)
We optimise for TechWolf's Engagement Scoring V2. High-value signals: the **"Let's talk" / "Talk to us" contact-form submission (120, the main CTA and biggest current signal)**, `/talk-to-us` page visit (25/page), webinar register+attend (30+30), content download (25), senior LinkedIn engagement. (There is no self-serve product demo; the 120 "demo request" is the contact form.) Signals are weighted by seniority (C-level x2, VP/director x1.5) and decay (~1/3 per month). Bands: Cold <50, Warm 50-100 (= "engaged account"), Strong >100. So: target senior personas, drive toward high-value actions, and keep cadence so warm accounts don't decay.

## Voice, tone, and design system
Every piece of content must use **both** brand sources together — voice for the words, the design system for the look:
- **Voice:** `/brand/voice.md` in full. Core rules: confident, evidence-led, plain, human-centric, quietly anti-hype. Quantify. Name the method (Stanford Human Agency Scale). Never fear-monger. To a prospect, never "you're lagging" — helpful curiosity, not a scorecard.
- **Design system:** `/brand/design-system/` (imported from Claude Design). Read `project/SKILL.md` then `project/readme.md`; link `project/styles.css` (it `@import`s every token + webfonts) and use the tokens in `project/tokens/` (colors, typography, spacing, effects) and the primitives/components in `project/components/` + `project/ui_kits/website/`. Brand in one breath: deep navy-black canvases, cool aurora gradients (teal→mint→periwinkle), crisp white General Sans display type, the signature teal-mint accent `#16D8B0`, the `TECHW●LF` wordmark, fully-rounded label+value pills.

**Both files are mandatory inputs when producing:** (a) the **website**, (b) **custom landing pages** for potential leads (account pages), and (c) **emails** to potential leads. Voice governs copy; the design system governs colour, type, spacing, components, and assets. Never ship visual content that uses one without the other.

## Guardrails (hard rules)
- **Human-in-the-loop gate:** nothing is final or published until a human approves what the brand-QA subagent surfaces.
- **Directional discipline:** label thin-sample and single-digit gaps as directional; exclude partial 2026 data; never present inferred AI-impact as a scored Index output (link to the Index instead).
- **Don't mass-scrape the Work Intelligence Index** (deliberately scrape-resistant). For per-account personalisation, `analyse-account` runs a scrape agent on **one company's own public onboarding page**, dynamic by company (static BoA URL in the demo), and writes it into the empty work file. **Cache the result** for a reliable live run. Keep proprietary internals off limits; frame it as "reads the public Work Intelligence page".
- **Confidentiality:** the Market Intelligence Agent and its raw outputs are internal; never expose them in a public artifact without confirmation.
- **No automated LinkedIn DMs:** the engine drafts, a human sends.

## ICP (who this is for)
Organisations with 30k+ employees, already a customer of SAP SuccessFactors or Workday, "data savvy." ~700 named accounts (US + EMEA). Buying group: CHRO and -1/-2, CLO, people-analytics leaders, Chief AI/Transformation Officers.

## Brand facts (stay accurate)
Skill Engine™ (registered trademark). Stanford Human Agency Scale (automatable / augmentable / human). ISO 42001 certified. Lives inside Workday, SAP SuccessFactors, Visier (ServiceNow joining). Customers: HSBC, Ericsson, Workday, Atlas Copco, GSK, Booking.com, KLM, T-Mobile, Manulife, IQVIA, KBC, Telenet, Synopsys, Genesys, Takeaway, PayPal.

## Working method
- Explore -> propose -> get approval -> generate -> review. Don't jump to code.
- Capabilities live as skills in `.claude/skills/`, four jobs x two scopes: `analyse-account` (1:1 insight, triggered on acquisition; **company is a dynamic parameter**: reads Source 1 Market Intelligence (manual file) and **scrapes Source 2 Work Intelligence** from the per-company onboarding page into the empty work file, static BoA URL in the demo / dynamic later) / `analyse-market` (1:many trends, daily cron); `asset-account` (1:1: email + Higgsfield image, account page, ads, outreach, sales deck, AE kit) / `asset-market` (1:few: sector page, report, programmatic SEO/GEO); `publish-account` / `publish-market` (to HubSpot + channels); `learn-account` / `learn-market` (the self-learning loop: tunes skills, content plan, paid budget). **Tone-of-voice review is built into the `asset-*` skills** (no separate brand-qa). Each is a documented, reusable playbook.
- **Acquisition (a lead captured via a form) triggers the `account` 1:1 skills**; activation (Strong > 100) triggers the sales assets. Assets ship as a behaviour-triggered sequence (form email -> the 2-source combo: Work Intelligence score + personalised Market insight -> later dynamic pages).
- Human-in-the-loop now; we automate more over the 90-day arc, but the gate on public/high-stakes outputs stays.

## File map (decided; see `docs/adr/`)
```
/CLAUDE.md            this file — project memory
/CONTEXT.md           glossary — the canonical language (read with this file)
/docs/adr/            architecture decisions that BIND the build (0001–0009)
/PRD.md               product spec
/brand/voice.md       TechWolf voice spec
/brand/design-system/ TechWolf visual design system (Claude Design handoff): tokens, components, ui_kits, guidelines — pair with voice.md for all content
/data/                source 1 (manual market file) + source 2 (work file, filled by analyse-account) + cache/ + events.jsonl
/.claude/skills/      v1 builds ACCOUNT-scope only: analyse/asset/publish/learn-account (market-scope deferred)
/interface/           local Node app: acquisition form, analysis/review/publish views, account page, dashboard
/templates/           asset templates (email, account page, image brief)
/output/<account>/    generated pack: request.json, insight-brief.{md,json}, email.md, account-image.png, account-page.html, review.json, approved.json
```

## v1 constraints
Local only. No GCP. No live API (mock with the Bank of America + peer data files in `/data/`). Build from scratch. Keep it minimal and demo-able in a 75-minute session, and able to run for a second account by swapping only the data file.
