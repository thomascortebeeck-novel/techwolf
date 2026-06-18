// Orchestrates the AI skills by spawning the LOCAL `claude` CLI headlessly. Per ADR-0008.
// The web app calls runAnalyse()/runAssets(); each spawns `claude -p` as a detached
// background job in the project root, tracks lifecycle in output/<slug>/status.json,
// and logs CLI output to output/<slug>/<kind>.log. Non-blocking: returns immediately.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, paths, ensureDir } from "./paths.mjs";
import { setStatus, STATUS } from "./subscriptions.mjs";

const MODEL = process.env.CLAUDE_MODEL || "sonnet";
const TIMEOUT_MS = Number(process.env.CLAUDE_JOB_TIMEOUT_MS || 720000); // 12 min (asset runs can take ~5min on sonnet)
const IS_WIN = process.platform === "win32";

function prompt(kind, company) {
  if (kind === "analyse") {
    return [
      `You are running headlessly to execute a project skill. Do not ask questions; complete autonomously, then stop. Work FAST: single pass, do not explore the codebase, read only what the skill names.`,
      `Use the analyse-account skill at .claude/skills/analyse-account/SKILL.md to analyse the company "${company}".`,
      `Follow it exactly: run scripts/fetch-work-intelligence.mjs to fetch Work Intelligence (Source 2), read the Market Intelligence file (Source 1), then write output/<slug>/insight-brief.md and insight-brief.json.`,
      `Obey brand/voice.md and the claim discipline (directional labels on Source-1 gaps; Work numbers are Index output).`,
    ].join(" ");
  }
  return [
    `You are running headlessly to execute a project skill. Do not ask questions; complete autonomously, then stop.`,
    `Use the asset-account skill at .claude/skills/asset-account/SKILL.md for "${company}".`,
    `Write output/<slug>/email.md (the nurture email, with UTM-tagged links) and output/<slug>/account-page.html (a TechWolf-branded landing page carrying the analysis, in brand voice).`,
    `Composite the data-in-image with: node scripts/composite-image.mjs --company "${company}" --stat "<lead augmentable stat from Source 2>" (writes output/<slug>/account-image.png).`,
    `Then run the review gate (scripts/lint-asset.mjs on both, plus a brief nuance check) into output/<slug>/review.json.`,
    `Do NOT write approved.json.`,
  ].join(" ");
}

function spawnClaude(slug, kind, company) {
  ensureDir(paths.output(slug));
  const logPath = path.join(paths.output(slug), `${kind}.log`);
  const log = fs.openSync(logPath, "a");
  const argv = ["-p", "--permission-mode", "bypassPermissions", "--model", MODEL, "--add-dir", JSON.stringify(ROOT)];

  // On Windows, pass a single command string with shell:true (resolves claude.cmd and
  // avoids the args+shell deprecation, DEP0190). Elsewhere, spawn directly.
  const child = IS_WIN
    ? spawn(`claude ${argv.join(" ")}`, { cwd: ROOT, shell: true, stdio: ["pipe", log, log], windowsHide: true })
    : spawn("claude", argv, { cwd: ROOT, stdio: ["pipe", log, log] });

  // Feed the instruction on stdin (avoids cross-platform arg-quoting issues).
  child.stdin.write(prompt(kind, company));
  child.stdin.end();

  const timer = setTimeout(() => {
    try { child.kill(); } catch {}
    setStatus(slug, STATUS.ERROR, { error: `${kind} timed out after ${TIMEOUT_MS}ms`, job: kind });
  }, TIMEOUT_MS);

  child.on("error", (err) => {
    clearTimeout(timer);
    setStatus(slug, STATUS.ERROR, { error: `failed to spawn claude: ${err.message}`, job: kind });
  });

  child.on("exit", (code) => {
    clearTimeout(timer);
    try { fs.closeSync(log); } catch {}
    if (code === 0) {
      setStatus(slug, kind === "analyse" ? STATUS.ANALYSED : STATUS.ASSETS_READY, { job: kind });
    } else {
      setStatus(slug, STATUS.ERROR, { error: `${kind} exited with code ${code} (see ${kind}.log)`, job: kind });
    }
  });

  child.unref();
  return child.pid;
}

// Remove downstream assets so a fresh analysis starts clean (no stale email/page/
// review/image shadowing the new run). Keeps the Higgsfield base (expensive to regen).
function clearDownstream(slug) {
  const dir = paths.output(slug);
  for (const f of ["email.md", "account-page.html", "account-image.png", "review.json", "approved.json", "email.eml", "learn-summary.md"]) {
    try { fs.rmSync(path.join(dir, f)); } catch {}
  }
}

export function runAnalyse(slug, company) {
  clearDownstream(slug);
  setStatus(slug, STATUS.ANALYSING, { job: "analyse", startedAt: new Date().toISOString() });
  const pid = spawnClaude(slug, "analyse", company);
  return { ok: true, pid, status: STATUS.ANALYSING };
}

export function runAssets(slug, company) {
  setStatus(slug, STATUS.ASSETS_BUILDING, { job: "assets", startedAt: new Date().toISOString() });
  const pid = spawnClaude(slug, "assets", company);
  return { ok: true, pid, status: STATUS.ASSETS_BUILDING };
}
