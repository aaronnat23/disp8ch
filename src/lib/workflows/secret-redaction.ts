/**
 * Secret redaction for workflow trace previews, exports, and final answers.
 *
 * Workflow JSON should only ever store credential *references* (e.g.
 * `secret:my-token`), never raw secrets. As defence in depth, this utility
 * scrubs secret-like values from any object before it is shown to a user,
 * exported, or echoed back into a chat response — even if a raw secret slipped
 * into node config or trace output.
 */

const REDACTED = "[redacted]";
const DEPTH_LIMIT_MARKER = "[redacted: depth limit]";
const MAX_REDACTION_DEPTH = 12;

/**
 * Split a key into lowercase `_`-separated words so camelCase, PascalCase, kebab-case, dotted and
 * snake_case spellings of the same name compare equal: `botToken`, `bot-token` and `BOT_TOKEN`
 * all become `bot_token`.
 */
export function normalizeSecretKey(key: string): string {
  return String(key || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/[\s.\-]+/g, "_")
    .toLowerCase()
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

/**
 * Words that make a key secret. They are matched as whole `_`-separated words of the normalised
 * key, so `tokens` (a count) never matches `token` and `secretary` never matches `secret`.
 */
const SECRET_KEY_WORDS =
  /(?:^|_)(?:api_?key|apikey|secret|secret_?value|password|passwd|pwd|token|bearer|authorization|private_?key|credential_?value)(?:$|_)/;

/** Keys that are safe references or labels even though they contain "secret"/"token". */
const ALLOWED_REFERENCE_KEY =
  /(?:secretref|credentialref|credentialid|tokenname|secretname|maskedsecretref|tokenref|tokenid|secretid|passwordref|apikeyref|apikeyname|apikeyid)$/;

/** A trailing word like these means the key describes a number about a secret, not the secret. */
const METRIC_SUFFIX = /_(?:count|counts|total|totals|limit|limits|budget|usage|used|remaining|estimate|ratio|ttl|length|size)$/;

/** Value shapes that look like raw secrets regardless of their key. */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/, // OpenAI-style keys
  /\bAIza[A-Za-z0-9_-]{35,}\b/, // Google API keys
  /\bxox[baprse]-[A-Za-z0-9-]{10,}\b/, // Slack bot/user/refresh tokens
  /\bxapp-[A-Za-z0-9-]{10,}\b/, // Slack app-level tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, // GitHub fine-grained tokens
  /\bglpat-[A-Za-z0-9_-]{20,}\b/, // GitLab tokens
  /\bnpm_[A-Za-z0-9]{20,}\b/, // npm tokens
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i, // bearer headers
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, // JWTs
];

function isSecretReference(value: string): boolean {
  return /^secret:/i.test(value) || /^inline:masked$/i.test(value) || /^\{\{.*\}\}$/.test(value.trim());
}

function redactStringValue(value: string): string {
  if (isSecretReference(value)) return value;
  let next = value;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    next = next.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"), REDACTED);
  }
  return next;
}

/** Scrub secret-shaped values out of free text (sk- keys, Slack and GitHub tokens, bearer headers, JWTs). */
export function redactSecretString(value: string): string {
  return redactStringValue(String(value ?? ""));
}

/**
 * Returns true when `key` denotes a secret field whose value must be removed. One classifier for
 * every scrubber: camelCase, PascalCase, kebab, dotted and snake_case spellings all agree, and
 * count-style keys (`tokenCount`, `maxTokens`, `tokensUsed`, `cachedTokens`) are not secrets.
 */
export function isSecretKey(key: string): boolean {
  const normalized = normalizeSecretKey(key);
  if (!normalized) return false;
  if (ALLOWED_REFERENCE_KEY.test(normalized.replace(/_/g, ""))) return false;
  if (!SECRET_KEY_WORDS.test(normalized)) return false;
  return !METRIC_SUFFIX.test(normalized);
}

/**
 * Redact the strings held under a secret key. Strings (other than credential references) are
 * replaced; objects and arrays keep their shape with every string inside replaced; numbers,
 * booleans and null are never touched, so a count that happens to sit under such a key survives.
 */
export function redactSecretKeyedValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return isSecretReference(value) ? value : REDACTED;
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_REDACTION_DEPTH) return DEPTH_LIMIT_MARKER;
  if (Array.isArray(value)) return value.map((item) => redactSecretKeyedValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    out[key] = redactSecretKeyedValue(raw, depth + 1);
  }
  return out;
}

/**
 * Recursively redact secret-like values from any JSON-serialisable value.
 * - String values under secret-like keys are replaced with `[redacted]`; numbers and booleans are kept.
 * - String values that match known secret shapes are scrubbed in place.
 * - Credential references (`secret:...`, `inline:masked`, `{{...}}`) are kept.
 * - Past the depth limit, strings are still scrubbed, but objects and arrays become
 *   `[redacted: depth limit]` rather than being returned untouched.
 */
export function redactSecretsDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") {
    return redactStringValue(value) as unknown as T;
  }
  if (depth > MAX_REDACTION_DEPTH) {
    return (value !== null && typeof value === "object" ? DEPTH_LIMIT_MARKER : value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsDeep(item, depth + 1)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSecretKey(key)
        ? redactSecretKeyedValue(raw)
        : redactSecretsDeep(raw, depth + 1);
    }
    return out as unknown as T;
  }
  return value;
}

/** Convenience: redact a workflow export object (nodes/edges/config). */
export function redactWorkflowExport<T>(exportData: T): T {
  return redactSecretsDeep(exportData);
}
