#!/usr/bin/env node
// Data-in-image compositor. Per ADR-0007 (B2 hybrid): a Higgsfield-generated
// BASE visual + the exact stat composited locally so the number is guaranteed
// accurate (generative models mangle text). Output is an SVG (no native image
// deps; exact text; renders crisply in the browser and opens standalone).
//
// Usage:
//   node scripts/composite-image.mjs --company "Bank of America" \
//        --stat "36% of Bank of America's work is augmentable" \
//        [--sub "Source: TechWolf Work Intelligence Index"] \
//        [--base output/<slug>/account-image-base.png]
//
// If --base is omitted/missing, a branded gradient background is drawn instead,
// so the demo always has an image.
import fs from "node:fs";
import path from "node:path";
import { paths, slugify, ensureDir } from "../lib/paths.mjs";

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
}

const company = arg("company", "Bank of America");
const stat = arg("stat", "36% of Bank of America's work is augmentable");
const sub = arg("sub", "Source: TechWolf Work Intelligence Index");
const slug = slugify(company);
const basePath = arg("base", path.join(paths.output(slug), `${slug}-account-image-base.png`));

const W = 1200;
const H = 675;
const TEAL = "#63FFD9"; // TechWolf accent (from the WI Index palette)

function esc(s) {
  return String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
}

// Word-wrap the stat across lines for the big headline.
function wrap(text, max) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > max) {
      if (cur) lines.push(cur.trim());
      cur = w;
    } else {
      cur = (cur + " " + w).trim();
    }
  }
  if (cur) lines.push(cur.trim());
  return lines;
}

let baseLayer = "";
if (basePath && fs.existsSync(basePath)) {
  const b64 = fs.readFileSync(basePath).toString("base64");
  const ext = path.extname(basePath).slice(1).toLowerCase() || "png";
  const mime = ext === "jpg" ? "jpeg" : ext;
  baseLayer = `<image href="data:image/${mime};base64,${b64}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`;
} else {
  baseLayer = `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#bg)"/>`;
}

const headLines = wrap(stat, 26);
const headStartY = H - 230 + (3 - Math.min(headLines.length, 3)) * 30;
const headTspans = headLines
  .map((ln, i) => `<tspan x="70" dy="${i === 0 ? 0 : 64}">${esc(ln)}</tspan>`)
  .join("");

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0B1320"/>
      <stop offset="1" stop-color="#13233A"/>
    </linearGradient>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000000" stop-opacity="0"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.72"/>
    </linearGradient>
  </defs>
  ${baseLayer}
  <rect x="0" y="${H - 330}" width="${W}" height="330" fill="url(#scrim)"/>
  <rect x="70" y="48" width="14" height="40" fill="${TEAL}"/>
  <text x="98" y="78" fill="#FFFFFF" font-size="26" font-weight="700" letter-spacing="0.5">${esc(company)}</text>
  <text x="98" y="104" fill="${TEAL}" font-size="15" font-weight="600" letter-spacing="2">WORK INTELLIGENCE INDEX</text>
  <text y="${headStartY}" fill="#FFFFFF" font-size="52" font-weight="800">${headTspans}</text>
  <text x="70" y="${H - 48}" fill="#C7D2E0" font-size="18">${esc(sub)}</text>
</svg>
`;

ensureDir(paths.output(slug));
const out = path.join(paths.output(slug), "account-image.svg");
fs.writeFileSync(out, svg, "utf8");

console.log(
  JSON.stringify({
    ok: true,
    company,
    base: basePath && fs.existsSync(basePath) ? "higgsfield" : "fallback-gradient",
    stat,
    wrote: `output/${slug}/account-image.svg`,
  })
);
