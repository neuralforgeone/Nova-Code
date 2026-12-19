// Redaction for everything that leaves a session or a crash report: the provider's own
// secrets (as typed and in their base64 forms), anything shaped like a key or token, and
// for reports also home paths and project folder names. The Rust core keeps the same
// token rules (src-tauri/src/redact.rs); test-fixtures/redact.json holds the cases both must pass.

/** Token and key shapes, in the order they are applied. `$n` refers to a group. */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, "[redacted]"],
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, "[redacted]"],
  [/sk-[A-Za-z0-9_-]{16,}/g, "[redacted]"],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "[redacted]"],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, "[redacted]"],
  [/xox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/AKIA[0-9A-Z]{16}/g, "[redacted]"],
  // Credentials inside a URL: https://user:pass@host or https://token@host.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi, "$1[redacted]@"],
  [/x-access-token:[^@\s]+/gi, "x-access-token:[redacted]"],
  // Authorization headers, whatever the scheme.
  [/(authorization\s*[:=]\s*)(?:(?:basic|bearer|token)\s+)?[^\s,;]+/gi, "$1[redacted]"],
  [/\b(basic|bearer|token)\s+[A-Za-z0-9+/=._~-]{16,}/gi, "$1 [redacted]"],
  // Device and OAuth codes in API answers.
  [/("(?:access_token|refresh_token|device_code|client_secret)"\s*:\s*")[^"]*"/gi, '$1[redacted]"'],
  [/\b(access_token|refresh_token|device_code|client_secret)=[^&\s]+/gi, "$1=[redacted]"],
  // A keyword followed by a value of six or more characters.
  [/(bearer|token|authorization|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)["']?[^\s"',;]{6,}/gi, "$1$2[redacted]"],
];

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** The forms a secret takes on the wire, longest first: base64 of the `x-access-token:` pair git sends, base64, and as is. */
export function secretForms(secret: string): string[] {
  const s = secret.trim();
  if (s.length < 6) return [];
  return [b64(`x-access-token:${s}`), b64(s), s];
}

/** Replaces each secret, in every form, then anything shaped like a key or token. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let s = text;
  for (const secret of secrets) for (const f of secretForms(secret)) s = s.split(f).join("[redacted]");
  for (const [re, with_] of PATTERNS) s = s.replace(re, with_);
  return s;
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** One path segment: no separators, spaces, quotes, brackets or the ":" before a line number. */
const SEG = String.raw`[^\\/\s"'<>|:*?()\[\]]+`;
/** An absolute path (drive, ~, /…, file:///…) where a word may start. */
const ABS = new RegExp(String.raw`(?<=^|[\s"'(\[=@])(?:file:\/\/\/?)?(?:[A-Za-z]:|~)?((?:[\\/]+` + SEG + String.raw`)+)`, "g");

/** A crash report's text: home paths, project folder names, keys and tokens removed, and long quoted text too.
 * Paths under a project root become repo-relative ("src/app.ts"); every other absolute path keeps only its file name. */
export function redactReport(text: string, home: string[], roots: string[] = []): string {
  let s = text;
  // Project roots first, longest first (a worktree inside a project wins): repo-relative.
  for (const r of [...new Set(roots.filter((x) => x && x.length > 3))].sort((a, b) => b.length - a.length)) {
    const base = r.replace(/[\\/]+$/, "");
    const forms = new Set([base, base.replace(/\\/g, "/"), base.replace(/\//g, "\\"), encodeURI(base.replace(/\\/g, "/"))]);
    for (const v of forms) {
      const re = new RegExp(String.raw`(?:file:\/\/\/?)?` + esc(v) + String.raw`((?:[\\/]` + SEG + String.raw`)*)`, "gi");
      s = s.replace(re, (_m, rest: string) => (rest ? rest.replace(/^[\\/]/, "").replace(/\\/g, "/") : "."));
    }
  }
  for (const h of home.filter((x) => x && x.length > 3)) {
    const variants = [h, h.replace(/\\/g, "/"), h.replace(/\//g, "\\")];
    for (const v of variants) s = s.split(v).join("~");
    // file:/// URLs and lower-case drive letters.
    s = s.split(encodeURI(h.replace(/\\/g, "/"))).join("~");
  }
  // Any other user folder that slipped through (another account, a URL-encoded one).
  s = s.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+/gi, "~").replace(/\/(home|Users)\/[^/\s"']+/g, "~");
  // Every other absolute path keeps only its file name: folder names such as
  // "secret-project" never leave the computer.
  s = s.replace(ABS, (m, path: string) => {
    const parts = path.split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : m;
  });
  s = redactSecrets(s, []);
  // Long quoted strings may be file contents or prompts: drop them.
  s = s.replace(/(["'`])(?:(?!\1)[^\n]){120,}\1/g, "[text removed]");
  return s.slice(0, 8000);
}
