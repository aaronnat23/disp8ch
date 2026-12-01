import fs from "node:fs";
import path from "node:path";

export type SensitivePathMatch = {
  path: string;
  reason: string;
};

const SENSITIVE_PATH_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "/etc system config", pattern: /(^|\/)etc(\/|$)/i },
  { label: "/boot system files", pattern: /(^|\/)boot(\/|$)/i },
  { label: "SSH credentials", pattern: /(^|\/)\.ssh(\/|$)/i },
  { label: "Docker socket", pattern: /docker\.sock$/i },
  { label: "environment file", pattern: /(^|\/)\.env(\.[a-z0-9._-]+)?$/i },
  { label: "app database", pattern: /(^|\/)data\/disp8ch\.db(?:-wal|-shm|-journal)?$/i },
  { label: "local secrets master key", pattern: /(^|\/)\.disp8ch-secrets-key$/i },
  { label: "security audit log", pattern: /(^|\/)data\/tool-audit\.jsonl$/i },
  { label: "operator secret store", pattern: /(^|\/)data\/app_secrets(\/|$)/i },
];

function normalizeForMatch(targetPath: string): string {
  return path.resolve(String(targetPath || "")).replace(/\\/g, "/").toLowerCase();
}

const DB_SIDECAR_SUFFIXES = ["", "-wal", "-shm", "-journal"];
const MASTER_KEY_FILE = ".disp8ch-secrets-key";

type ConfiguredSensitiveFile = { normalized: string; label: string };

/**
 * Files that exist only because of this install's configuration: the configured database and its
 * SQLite sidecars, the memory vector database and its sidecars, and the master key stored next to
 * the database. Read from the environment each time it is called (tests and deployments move these
 * paths), so a walk should call it once and reuse the result.
 */
function configuredSensitiveFiles(): ConfiguredSensitiveFile[] {
  const files: ConfiguredSensitiveFile[] = [];
  const dbPath = path.resolve(process.env.DATABASE_PATH || "./data/disp8ch.db");
  const vectorPath = path.resolve(process.env.MEMORY_VECTOR_DB_PATH || "./data/memory-vectors.db");
  for (const suffix of DB_SIDECAR_SUFFIXES) {
    files.push({ normalized: normalizeForMatch(`${dbPath}${suffix}`), label: "app database" });
    files.push({ normalized: normalizeForMatch(`${vectorPath}${suffix}`), label: "memory vector database" });
  }
  files.push({ normalized: normalizeForMatch(path.join(path.dirname(dbPath), MASTER_KEY_FILE)), label: "local secrets master key" });
  if (process.env.TOOL_AUDIT_PATH) {
    files.push({ normalized: normalizeForMatch(path.resolve(process.env.TOOL_AUDIT_PATH)), label: "security audit log" });
  }
  return files;
}

function matchStaticRules(normalized: string, targetPath: string): SensitivePathMatch | null {
  for (const rule of SENSITIVE_PATH_RULES) {
    if (rule.pattern.test(normalized)) {
      return { path: path.resolve(targetPath), reason: rule.label };
    }
  }
  return null;
}

/**
 * Builds a per-entry check for directory walks. The configured paths are resolved once, so checking
 * thousands of entries stays a string comparison against a handful of precomputed values. A
 * workspace's own unrelated `.db` file is not matched.
 */
export function createSensitiveEntryGuard(): (entryPath: string) => boolean {
  const configured = new Set(configuredSensitiveFiles().map((file) => file.normalized));
  return (entryPath: string): boolean => {
    const normalized = normalizeForMatch(entryPath);
    return configured.has(normalized) || matchStaticRules(normalized, entryPath) !== null;
  };
}

function findNearestExistingAncestor(candidatePath: string): string | null {
  let current = path.resolve(candidatePath);
  while (true) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function getSensitivePathMatch(targetPath: string): SensitivePathMatch | null {
  const normalized = normalizeForMatch(targetPath);
  if (!normalized) return null;
  const staticMatch = matchStaticRules(normalized, targetPath);
  if (staticMatch) return staticMatch;
  const configured = configuredSensitiveFiles().find((file) => file.normalized === normalized);
  return configured ? { path: path.resolve(targetPath), reason: configured.label } : null;
}

export function extractSensitivePathMatchesFromCommand(command: string): SensitivePathMatch[] {
  const value = String(command || "");
  const candidates = new Set<string>();
  const regex = /(?:"([^"]+)"|'([^']+)'|(^|[\s=;])((?:~|\/|\.\.?\/)[^\s"'`;|&]+|\.env(?:\.[a-z0-9._-]+)?))/gi;
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(value)) !== null) {
    const raw = match[1] || match[2] || match[4] || "";
    const trimmed = String(raw).trim();
    if (!trimmed) continue;
    if (
      trimmed.startsWith("/") ||
      trimmed.startsWith("~/") ||
      trimmed.startsWith("./") ||
      trimmed.startsWith("../") ||
      /^\.env(?:\.[a-z0-9._-]+)?$/i.test(trimmed)
    ) {
      const expanded = trimmed.startsWith("~/")
        ? path.join(process.env.HOME || process.env.USERPROFILE || "~", trimmed.slice(2))
        : trimmed;
      candidates.add(expanded);
    }
  }
  const matches: SensitivePathMatch[] = [];
  for (const candidate of candidates) {
    const sensitive = getSensitivePathMatch(candidate);
    if (sensitive) matches.push(sensitive);
  }
  return matches;
}

export function assertCanonicalPathInsideRoot(candidatePath: string, rootPath: string): string {
  const resolvedRoot = fs.existsSync(rootPath)
    ? fs.realpathSync.native(rootPath)
    : path.resolve(rootPath);
  const absoluteCandidate = path.resolve(candidatePath);
  const ancestor = findNearestExistingAncestor(absoluteCandidate);
  const resolvedAncestor = ancestor
    ? fs.realpathSync.native(ancestor)
    : path.dirname(absoluteCandidate);
  const relativeSuffix = ancestor ? path.relative(ancestor, absoluteCandidate) : path.basename(absoluteCandidate);
  const canonicalCandidate = path.resolve(resolvedAncestor, relativeSuffix);
  const relativeToRoot = path.relative(resolvedRoot, canonicalCandidate);
  if (
    relativeToRoot === ".." ||
    relativeToRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToRoot)
  ) {
    throw new Error(`Path escapes its allowed root after canonical resolution: ${candidatePath}`);
  }
  return canonicalCandidate;
}

export function assertNoSymlinkedSensitiveTarget(targetPath: string): void {
  if (!fs.existsSync(targetPath)) return;
  const stat = fs.lstatSync(targetPath);
  if (!stat.isSymbolicLink()) return;
  const sensitive = getSensitivePathMatch(targetPath);
  if (sensitive) {
    throw new Error(`Sensitive target cannot be a symlink: ${sensitive.path} (${sensitive.reason})`);
  }
}
