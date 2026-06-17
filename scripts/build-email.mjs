#!/usr/bin/env node
// Email assembler for publish-account. Per ADR-0002 this PREPARES a ready-to-send
// email; it NEVER sends. It reads output/<slug>/email.md and writes
// output/<slug>/email.eml (openable in any mail client), and prints a Gmail
// compose link + a mailto: link. A human presses send.
//
// Usage: node scripts/build-email.mjs --company "Bank of America" [--to addr] [--port 3000]
import fs from "node:fs";
import path from "node:path";
import { paths, slugify } from "../lib/paths.mjs";

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
}

const company = arg("company", "Bank of America");
const to = arg("to", "thomas.cortebeeck93@gmail.com");
const port = arg("port", process.env.PORT || "3000");
const slug = slugify(company);
const outDir = paths.output(slug);
const mdPath = path.join(outDir, "email.md");

if (!fs.existsSync(mdPath)) {
  console.error(JSON.stringify({ ok: false, error: `missing ${mdPath}; run asset-account first` }));
  process.exit(1);
}

let raw = fs.readFileSync(mdPath, "utf8");

// Optional front-matter: --- subject: ... ---
let subject = `A quick read on ${company}`;
const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/);
if (fm) {
  const s = fm[1].match(/subject:\s*(.+)/i);
  if (s) subject = s[1].trim();
  raw = raw.slice(fm[0].length);
}
// Fallback subject = first heading.
const h1 = raw.match(/^#\s+(.+)$/m);
if (!fm && h1) subject = h1[1].trim();

const accountLink =
  `http://localhost:${port}/account/${slug}` +
  `?utm_source=email&utm_medium=nurture&utm_campaign=${slug}-acquisition&utm_content=wi-score-link`;

// --- tiny markdown -> html ---------------------------------------------------
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function inline(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}
function mdToHtml(md) {
  const out = [];
  let inList = false;
  for (const line of md.split("\n")) {
    const t = line.trim();
    if (!t) {
      if (inList) { out.push("</ul>"); inList = false; }
      continue;
    }
    const h = t.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      if (inList) { out.push("</ul>"); inList = false; }
      const lvl = h[1].length + 1;
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      continue;
    }
    if (/^[-*]\s+/.test(t)) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inline(t.replace(/^[-*]\s+/, ""))}</li>`);
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    out.push(`<p>${inline(t)}</p>`);
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}

const bodyHtml = mdToHtml(raw);

// Inline image: prefer the Higgsfield base PNG (robust in mail clients via cid);
// otherwise reference the localhost-served SVG (works in the same-machine demo).
const basePng = path.join(outDir, `${slug}-account-image-base.png`);
let imgHtml = "";
let relatedImage = null;
if (fs.existsSync(basePng)) {
  relatedImage = { cid: "accountimage", data: fs.readFileSync(basePng), mime: "image/png" };
  imgHtml = `<p><img src="cid:accountimage" alt="${esc(company)} — Work Intelligence" style="max-width:100%;border-radius:8px"/></p>`;
} else if (fs.existsSync(path.join(outDir, "account-image.svg"))) {
  imgHtml = `<p><img src="http://localhost:${port}/output/${slug}/account-image.svg" alt="${esc(company)} — Work Intelligence" style="max-width:100%;border-radius:8px"/></p>`;
}

const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#16202B;line-height:1.5;max-width:640px">
${imgHtml}
${bodyHtml}
<hr style="border:none;border-top:1px solid #E2E8F0;margin:24px 0"/>
<p><a href="${accountLink}" style="background:#0B1320;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">See Bank of America's Work Intelligence score</a></p>
</body></html>`;

// --- assemble RFC822 .eml ----------------------------------------------------
const boundary = "techwolf-boundary-0001";
function b64(buf) {
  return buf.toString("base64").replace(/(.{76})/g, "$1\r\n");
}
let eml = "";
eml += `From: TechWolf <no-reply@techwolf.local>\r\n`;
eml += `To: ${to}\r\n`;
eml += `Subject: ${subject}\r\n`;
eml += `MIME-Version: 1.0\r\n`;
if (relatedImage) {
  eml += `Content-Type: multipart/related; boundary="${boundary}"\r\n\r\n`;
  eml += `--${boundary}\r\n`;
  eml += `Content-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n\r\n`;
  eml += `--${boundary}\r\n`;
  eml += `Content-Type: ${relatedImage.mime}\r\n`;
  eml += `Content-Transfer-Encoding: base64\r\n`;
  eml += `Content-ID: <${relatedImage.cid}>\r\n`;
  eml += `Content-Disposition: inline\r\n\r\n${b64(relatedImage.data)}\r\n\r\n`;
  eml += `--${boundary}--\r\n`;
} else {
  eml += `Content-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n`;
}

fs.writeFileSync(path.join(outDir, "email.eml"), eml, "utf8");

const gmail =
  "https://mail.google.com/mail/?view=cm&fs=1" +
  `&to=${encodeURIComponent(to)}` +
  `&su=${encodeURIComponent(subject)}` +
  `&body=${encodeURIComponent(`See Bank of America's Work Intelligence score:\n${accountLink}\n\n(Full email with image is in output/${slug}/email.eml)`)}`;
const mailto = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(accountLink)}`;

console.log(
  JSON.stringify({
    ok: true,
    company,
    to,
    subject,
    wrote: `output/${slug}/email.eml`,
    accountLink,
    gmailComposeLink: gmail,
    mailto,
    note: "Prepared only. A human presses send (ADR-0002).",
  }, null, 2)
);
