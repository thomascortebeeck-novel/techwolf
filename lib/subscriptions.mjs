// Webinar subscriptions + per-account pipeline status. Per ADR-0009.
// Subscriptions registry: data/subscriptions.json (array, rewritable).
// Pipeline status per account: output/<slug>/status.json (the job lifecycle, ADR-0008).
import fs from "node:fs";
import path from "node:path";
import { paths, slugify, ensureDir } from "./paths.mjs";
import { removeEventsForCompany } from "./store.mjs";

const SUB_PATH = path.join(paths.data, "subscriptions.json");

// Pipeline states (ADR-0008/0009).
export const STATUS = {
  SUBSCRIBED: "subscribed",
  QUEUED: "queued", // market: discovered, not yet analysed
  ANALYSING: "analysing",
  ANALYSED: "analysed",
  ASSETS_BUILDING: "assets_building",
  ASSETS_READY: "assets_ready",
  APPROVED: "approved",
  PUBLISHED: "published",
  ERROR: "error",
};

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

export function readSubscriptions() {
  const arr = readJson(SUB_PATH, []);
  return Array.isArray(arr) ? arr : [];
}

/** Create or update a subscription. Returns the record (with slug). */
export function addSubscription({ company, email, webinar }) {
  ensureDir(paths.data);
  const slug = slugify(company);
  const arr = readSubscriptions();
  const now = new Date().toISOString();
  const existing = arr.find((s) => s.slug === slug);
  let record;
  if (existing) {
    existing.email = email || existing.email;
    existing.webinar = webinar || existing.webinar;
    existing.updatedAt = now;
    record = existing;
  } else {
    record = { slug, company, email, webinar, subscribedAt: now, updatedAt: now };
    arr.push(record);
  }
  fs.writeFileSync(SUB_PATH, JSON.stringify(arr, null, 2), "utf8");
  // Only initialise status on first subscribe; don't clobber an in-flight pipeline.
  if (!existing) setStatus(slug, STATUS.SUBSCRIBED);
  return record;
}

export function getSubscription(slug) {
  return readSubscriptions().find((s) => s.slug === slug) || null;
}

function statusPath(slug) {
  return path.join(paths.output(slug), "status.json");
}

export function getStatus(slug) {
  return readJson(statusPath(slug), { status: STATUS.SUBSCRIBED, updatedAt: null });
}

/** Write the pipeline status for an account. `extra` can carry {error, job}. */
export function setStatus(slug, status, extra = {}) {
  ensureDir(paths.output(slug));
  const payload = { status, updatedAt: new Date().toISOString(), ...extra };
  fs.writeFileSync(statusPath(slug), JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

/** Subscriptions enriched with their live pipeline status — what the admin list shows. */
export function listWithStatus() {
  return readSubscriptions()
    .map((s) => ({ ...s, ...getStatus(s.slug) }))
    .sort((a, b) => (b.subscribedAt || "").localeCompare(a.subscribedAt || ""));
}

// Files in output/<slug> kept across a reset (expensive / not generated per-run).
function keptOnReset(f) {
  return f === ".gitkeep" || f.endsWith("-account-image-base.png");
}

/** Remove one account: its subscription, generated artifacts, and events.
 *  Keeps the cached Higgsfield base so re-tests don't burn credits. For the admin reset. */
export function removeSubscription(slug) {
  const arr = readSubscriptions().filter((s) => s.slug !== slug);
  fs.writeFileSync(SUB_PATH, JSON.stringify(arr, null, 2), "utf8");
  const dir = paths.output(slug);
  try {
    for (const f of fs.readdirSync(dir)) {
      if (keptOnReset(f)) continue;
      try { fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch {}
    }
  } catch {
    // dir may not exist — fine
  }
  removeEventsForCompany(slug);
}

/** Clean the slate: remove every subscription + its artifacts + all events. */
export function clearAllSubscriptions() {
  for (const s of readSubscriptions()) removeSubscription(s.slug);
  try { fs.writeFileSync(SUB_PATH, "[]", "utf8"); } catch {}
}
