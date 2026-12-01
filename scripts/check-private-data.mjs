#!/usr/bin/env node
/**
 * Scans the repository for private data before it is shared.
 *
 *   node scripts/check-private-data.mjs --generic-only
 *       Checks tracked files for generic patterns only: email addresses outside reserved example
 *       domains, absolute home-directory paths, and common API key and private key formats.
 *       Needs no denylist. This is the mode CI runs.
 *
 *   node scripts/check-private-data.mjs --denylist /path/outside/the/repo/denylist.txt
 *   PRIVATE_DENYLIST=/path/denylist.txt node scripts/check-private-data.mjs
 *       Also checks every tracked file, text and binary, for each denylist entry, case-insensitively.
 *       A hit prints the file, the line and the denylist line number, never the matched text.
 *
 * Other options:
 *   --allowlist <file>  (or PRIVATE_ALLOWLIST) exact strings allowed in exact files, kept outside the
 *                    repository. One entry per line: "path<TAB>exact string", or "path<TAB>*" to
 *                    allow a whole file (for artwork). The allowed string is blanked out of that file's
 *                    lines before the checks run, so anything else on the line is still checked.
 *                    The summary counts allowed occurrences per file and names unused entries.
 *   --root <dir>     the directory to scan (default: the current directory)
 *   --history        also scan every commit message and every blob in the git history
 *   --quiet          print only the summary
 *
 * Denylist format: one entry per line, either "value" or "category<TAB>value". Lines starting
 * with "#" and blank lines are ignored. Keep the denylist outside the repository.
 *
 * A line that contains the marker "private-data-check: allow" is skipped by the generic patterns
 * (never by the denylist). Exits 1 when anything is found, 2 on a usage error.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ALLOW_MARKER = "private-data-check: " + "allow";

/** Email domains reserved for documentation (RFC 2606, RFC 6761) and placeholder addresses. */
export const RESERVED_EMAIL_DOMAIN =
  /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost|local)$|^(users\.noreply\.github\.com|anthropic\.com)$/i;

/** Generic patterns. Each is matched per line. `email` is filtered by RESERVED_EMAIL_DOMAIN. */
export const GENERIC_PATTERNS = [
  { name: "email address", re: /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g, email: true },
  { name: "home directory path", re: /(?:\/Users\/|\/home\/)(?!runner\/|<|\$|\{|user\/|you\/|me\/|name\/)[A-Za-z0-9._-]+\//g },
  { name: "Windows home path", re: /[A-Za-z]:\\Users\\(?!<)[A-Za-z0-9._-]+/g },
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |)PRIVATE KEY-----/g },
  { name: "Anthropic or OpenAI key", re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: "AWS access key id", re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: "GitHub token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  { name: "Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "Google OAuth client id", re: /\b\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com\b/g },
  { name: "JSON web token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: "Supabase key", re: /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{16,}/g },
  { name: "Supabase access token", re: /\bsbp_[A-Za-z0-9]{30,}/g },
  { name: "Resend API key", re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g },
  { name: "Stripe secret key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g },
  { name: "Vercel token", re: /\b(?:vck|vcp)_[A-Za-z0-9]{20,}/g },
  { name: "Supabase project host", re: /\b(?!your-project-ref\b|xxxxxxxx)[a-z0-9]{20}\.supabase\.(?:co|in)\b/g },
  {
    name: "database URL with a password",
    re: /\bpostgres(?:ql)?:\/\/[^:\s/@]+:(?!password@|PASSWORD@|\[|<|\$\{|postgres@)[^@\s]{6,}@/g,
  },
  { name: "Vercel project or team id", re: /\b(?:prj|team)_[A-Za-z0-9]{20,}\b/g },
];

const TEXT_EXT_SKIP = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".pdf", ".zip"]);

/** Parses a denylist file into [{ line, category, value, re }]. */
export function parseDenylist(text) {
  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const tab = raw.indexOf("\t");
    const category = tab > 0 ? raw.slice(0, tab).trim() : "entry";
    const value = (tab > 0 ? raw.slice(tab + 1) : raw).trim();
    if (value.length < 3) return;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    // Word boundaries where the entry starts or ends with a letter or digit, so "Acme" does not
    // match inside "Acmeville" but "@acme.com" still matches anywhere.
    const start = /^[A-Za-z0-9]/.test(value) ? "(?<![A-Za-z0-9])" : "";
    const end = /[A-Za-z0-9]$/.test(value) ? "(?![A-Za-z0-9])" : "";
    out.push({ line: i + 1, category, value, re: new RegExp(start + escaped + end, "i") });
  });
  return out;
}

/** Parses an allowlist file into Map<path, { whole: boolean, strings: string[] }>. */
export function parseAllowlist(text) {
  const map = new Map();
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const tab = raw.indexOf("\t");
    if (tab <= 0) throw new Error("Allowlist lines are path<TAB>string.");
    const path = raw.slice(0, tab).trim();
    const value = raw.slice(tab + 1);
    const entry = map.get(path) ?? { whole: false, strings: [] };
    if (value === "*") entry.whole = true;
    else entry.strings.push(value);
    map.set(path, entry);
  }
  return map;
}

/** Blanks each allowed string out of a line; returns the line and the number of occurrences blanked. */
export function applyAllow(line, strings) {
  let count = 0;
  for (const s of strings) {
    if (!s) continue;
    let i = line.indexOf(s);
    while (i !== -1) {
      line = line.slice(0, i) + " ".repeat(s.length) + line.slice(i + s.length);
      count++;
      i = line.indexOf(s, i + s.length);
    }
  }
  return { line, count };
}

/** Generic-pattern findings for one line of text: [{ name, column, preview }]. */
export function genericFindings(line) {
  if (line.includes(ALLOW_MARKER)) return [];
  const found = [];
  for (const p of GENERIC_PATTERNS) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(line))) {
      if (p.email && RESERVED_EMAIL_DOMAIN.test(m[1])) continue;
      if (p.email && /^(?:[\w.-]+)@\d+\.\d+/.test(m[0])) continue; // package@1.2.3 versions
      found.push({ name: p.name, column: m.index + 1, preview: mask(m[0]) });
    }
  }
  return found;
}

function mask(s) {
  if (s.length <= 6) return "***";
  return s.slice(0, 3) + "***" + s.slice(-2);
}

function trackedFiles(root) {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  return out.toString("utf8").split("\0").filter(Boolean);
}

function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Scans one named text or binary buffer; pushes findings into `out`.
 * @param {string} name
 * @param {Buffer} buf
 * @param {{ denylist: any[], generic: boolean, allow?: Map<string, { whole: boolean, strings: string[] }> | null, allowed?: Map<string, number> | null, allowPath?: string }} opts
 * @param {any[]} out
 */
export function scanBuffer(name, buf, { denylist, generic, allow, allowed, allowPath }, out) {
  const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
  const rule = allow?.get(allowPath ?? name);
  const note = (n) => {
    if (allowed && n) allowed.set(allowPath ?? name, (allowed.get(allowPath ?? name) ?? 0) + n);
  };
  if (rule?.whole) {
    note(1);
    return;
  }
  const binary = TEXT_EXT_SKIP.has(ext) || isBinary(buf);
  // Binary files: denylist entries are searched in the raw bytes (image metadata can hold text).
  const text = binary ? buf.toString("latin1") : buf.toString("utf8");
  if (binary) {
    for (const d of denylist) {
      if (d.re.test(text)) out.push({ file: name, line: 0, kind: "denylist", detail: `denylist line ${d.line} (${d.category}), binary file` });
    }
    return;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((original, i) => {
    const { line, count } = rule ? applyAllow(original, rule.strings) : { line: original, count: 0 };
    note(count);
    for (const d of denylist) {
      if (d.re.test(line)) out.push({ file: name, line: i + 1, kind: "denylist", detail: `denylist line ${d.line} (${d.category})` });
    }
    if (generic) {
      for (const g of genericFindings(line)) {
        out.push({ file: name, line: i + 1, kind: "generic", detail: `${g.name} at column ${g.column} (${g.preview})` });
      }
    }
  });
}

function scanHistory(root, opts, out) {
  const revs = execFileSync("git", ["rev-list", "--all"], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
    .toString()
    .split("\n")
    .filter(Boolean);
  for (const rev of revs) {
    const meta = execFileSync("git", ["show", "-s", "--format=%an <%ae>%n%cn <%ce>%n%B", rev], { cwd: root }).toString();
    scanBuffer(`commit ${rev.slice(0, 10)} message`, Buffer.from(meta), opts, out);
  }
  const objects = execFileSync("git", ["rev-list", "--all", "--objects"], { cwd: root, maxBuffer: 256 * 1024 * 1024 })
    .toString()
    .split("\n")
    .filter(Boolean);
  const seen = new Set();
  for (const row of objects) {
    const [sha, ...pathParts] = row.split(" ");
    const path = pathParts.join(" ");
    if (!path || seen.has(sha)) continue;
    const type = execFileSync("git", ["cat-file", "-t", sha], { cwd: root }).toString().trim();
    if (type !== "blob") continue;
    seen.add(sha);
    const buf = execFileSync("git", ["cat-file", "blob", sha], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    scanBuffer(`history:${path}@${sha.slice(0, 8)}`, buf, { ...opts, allowPath: path, allowed: null }, out);
  }
}

function usage(message) {
  console.error(message);
  console.error("Usage: node scripts/check-private-data.mjs (--generic-only | --denylist <file>) [--root <dir>] [--history] [--quiet]");
  process.exit(2);
}

export function main(argv) {
  let denylistPath = process.env.PRIVATE_DENYLIST || null;
  let genericOnly = false;
  let root = process.cwd();
  let history = false;
  let quiet = false;
  let allowlistPath = process.env.PRIVATE_ALLOWLIST || null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--denylist") denylistPath = argv[++i];
    else if (a === "--generic-only") genericOnly = true;
    else if (a === "--root") root = resolve(argv[++i]);
    else if (a === "--history") history = true;
    else if (a === "--quiet") quiet = true;
    else if (a === "--allowlist") allowlistPath = argv[++i];
    else usage(`Unknown argument: ${a}`);
  }
  if (genericOnly) denylistPath = null;
  else if (!denylistPath) usage("Pass --denylist <file>, set PRIVATE_DENYLIST, or pass --generic-only.");

  let denylist = [];
  if (denylistPath) {
    const abs = resolve(denylistPath);
    if (!existsSync(abs)) usage(`Denylist not found: ${denylistPath}`);
    if (abs.startsWith(resolve(root) + "/")) usage("The denylist must be kept outside the repository.");
    denylist = parseDenylist(readFileSync(abs, "utf8"));
  }

  let allow = null;
  if (allowlistPath) {
    const abs = resolve(allowlistPath);
    if (!existsSync(abs)) usage(`Allowlist not found: ${allowlistPath}`);
    if (abs.startsWith(resolve(root) + "/")) usage("The allowlist must be kept outside the repository.");
    allow = parseAllowlist(readFileSync(abs, "utf8"));
  }
  const allowed = new Map();
  const opts = { denylist, generic: true, allow, allowed };
  const findings = [];
  const files = trackedFiles(root);
  for (const f of files) {
    const abs = join(root, f);
    if (!existsSync(abs) || !statSync(abs).isFile()) continue;
    scanBuffer(f, readFileSync(abs), opts, findings);
  }
  if (history) scanHistory(root, opts, findings);

  if (!quiet) for (const x of findings) console.log(`${x.file}:${x.line}: ${x.kind}: ${x.detail}`);
  const byKind = findings.reduce((acc, x) => ((acc[x.kind] = (acc[x.kind] ?? 0) + 1), acc), {});
  console.log(
    `Scanned ${files.length} tracked files${history ? " and the git history" : ""}` +
      `${denylist.length ? ` against ${denylist.length} denylist entries` : " (generic patterns only)"}: ` +
      (findings.length ? `${findings.length} finding(s) ${JSON.stringify(byKind)}.` : "no findings."),
  );
  if (allow) {
    const total = [...allowed.values()].reduce((a, b) => a + b, 0);
    console.log(`Allowed by the allowlist: ${total} occurrence(s) in files ${JSON.stringify(Object.fromEntries(allowed))}.`);
    const unused = [...allow.keys()].filter((p) => !allowed.has(p));
    if (unused.length) console.log(`Allowlist entries for files with no allowed occurrence: ${unused.join(", ")}.`);
  }
  return findings.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main(process.argv.slice(2)));
}
