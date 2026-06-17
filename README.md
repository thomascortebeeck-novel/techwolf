# techwolf — Account Insight Engine (local demo)

A local Claude Code prototype that turns TechWolf's intelligence on one account into an on-brand
marketing asset pack, end to end: **acquisition → analysis → assets → review/approve → publish → click → dashboard**.
Hero account: **Bank of America**. See `PRD.md` for scope, `CONTEXT.md` for language, `docs/adr/` for the binding decisions.

## How it's wired (the short version)
- **You drive the skills in Claude Code; the web app is a view over shared files** (ADR-0004). The browser never invokes a skill — it renders the files the skills write and provides the form, the approve button, the account page, and the dashboard.
- **The app and its scripts make no AI/Anthropic API calls** (ADR-0005). All AI reasoning happens in your interactive Claude Code session.
- **The engine prepares the email; a human presses send** (ADR-0002).

## One-time setup
```
npm install
```

## Start the interface
```
npm start            # serves http://localhost:3000
```

## The demo flow (acquisition → activation)
1. **Acquisition.** Open `http://localhost:3000/`, type **Bank of America**, submit. (Writes `output/bank-of-america/request.json`.)
2. **Analyse.** In Claude Code run `analyse-account "Bank of America"`. It fetches Work Intelligence (Source 2), reads Market Intelligence (Source 1), and writes the **Insight Brief**. Review it at `/analysis/bank-of-america`.
3. **Assets.** Run `asset-account "Bank of America"`. It writes the **email**, the **account page**, and the **data-in-image**, then runs the review gate (deterministic linter + in-session nuance reviewer) into `review.json`. Review at `/review/bank-of-america`.
4. **Approve.** Resolve any flags (the live catch), then click **Approve** in the interface. (Writes `approved.json` — the hard gate.)
5. **Publish.** Run `publish-account "Bank of America"`. It assembles `email.eml` + a Gmail/mailto compose link to `thomas.cortebeeck93@gmail.com`. **You press send.** See `/publish/bank-of-america`.
6. **Click.** Open the email, click the link → the **account page** (`/account/bank-of-america?...utm_content=wi-score-link`). Click **Let's talk**. The click is captured with its traffic source.
7. **Dashboard.** Open `/dashboard` → the **`lets_talk` conversion** appears with its attribution (which email link drove it), the engagement score, and the band. Run `learn-account "Bank of America"` for the written summary.

## Prep (before a live demo)
- Generate the Higgsfield base image once with your account → `output/bank-of-america/bank-of-america-account-image-base.png` (see `templates/image-brief.md`). The composite step overlays the exact stat. Without a base, a branded gradient fallback is used.
- Run `analyse-account` once online so the Work Intelligence cache exists (the live run then can't fail — ADR-0003).

## Layout
```
lib/            paths + event store (shared by app and scripts)
scripts/        fetch-work-intelligence, lint-asset, composite-image, build-email
interface/      the local Node/Express app (form, views, account page, dashboard)
.claude/skills/ analyse / asset / publish / learn-account
templates/      email, account-page, image-brief
data/           Source 1 (manual), Source 2 (generated), cache/, events.jsonl
output/<slug>/  request, insight-brief, email, account-image, review, approved, email.eml
```
