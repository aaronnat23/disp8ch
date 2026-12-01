import fs from "node:fs";
import path from "node:path";

/**
 * Content search for the `search_files` tool.
 *
 * The walk used to stop three directory levels below the search root, so from the repository root
 * `src/app/api/<name>/route.ts` and everything deeper was never read, and the tool reported "No
 * matches" for text that was in the tree. It now visits the whole tree and bounds the work instead
 * (files read, elapsed time, size of one file), and says so when a bound stopped it.
 *
 * Which entries may be read at all (memory files, secret storage, non-authoritative paths in
 * current-state mode) stays with the caller through `classifyEntry`; this module only walks.
 */

export const SEARCH_FILES_DEFAULT_LIMITS = {
  /** Files read before the walk stops and reports that it was truncated. */
  maxFilesRead: 20_000,
  /** Wall-clock budget for one search. */
  maxMillis: 4_000,
  /** A single file larger than this is skipped, not read. */
  maxFileBytes: 2 * 1024 * 1024,
};

export type SearchFilesLimits = typeof SEARCH_FILES_DEFAULT_LIMITS;

/** Longest line preview returned for a match. */
export const SEARCH_FILES_PREVIEW_CHARS = 300;

const SEARCHABLE_EXTENSION = /\.(ts|tsx|js|jsx|json|md|css|mjs|cjs|yaml|yml|txt|html|py)$/;

/** Directory names never entered, at any depth. */
const ALWAYS_EXCLUDED_DIRECTORIES = new Set(["node_modules", ".next", ".git", "data"]);

/**
 * Top-level folders of the workspace root that hold generated assets, logs, screenshots, fixtures
 * and historical documents. They are skipped only as direct children of the root being searched: a
 * source folder that happens to share a name deeper in the tree (`src/app/logs`) is still searched.
 */
const ROOT_LEVEL_EXCLUDED_DIRECTORIES = new Set([
  "docs", "dist", "build", "coverage", "logs", "public", "screenshots", "screenshot", "fixtures",
]);

export type SearchEntryDecision = "searchable" | "hidden" | "non_authoritative";

export interface SearchFilesWalkOptions {
  baseDir: string;
  pattern: string;
  maxResults: number;
  /** True when `baseDir` is the workspace root, which turns on the root-level exclusions. */
  searchingWorkspaceRoot: boolean;
  /** Decides, for one path, whether the walk may look at it (called for files and folders). */
  classifyEntry: (fullPath: string) => SearchEntryDecision;
  /** Formats a result path (workspace-root relative, so it can be passed straight to read_file). */
  formatPath: (fullPath: string) => string;
  limits?: Partial<SearchFilesLimits>;
  now?: () => number;
}

export interface SearchFilesWalkResult {
  results: string[];
  /** Entries hidden because they are non-authoritative in current-state mode. */
  skippedNonAuthoritative: number;
  /** Set when a budget stopped the walk before it finished. */
  truncatedBy: "files" | "time" | null;
  filesRead: number;
  skippedLargeFiles: number;
  /** The pattern was not a valid regular expression and was searched as literal text. */
  literalFallback: boolean;
}

export interface LineMatcher {
  literal: boolean;
  test(line: string): boolean;
}

/**
 * Case-insensitive, stateless line matcher. The expression is built without the global flag: a
 * global regex keeps `lastIndex` between `.test()` calls, so the line after a match could be
 * missed. An expression that does not compile (for example an unbalanced "(") is searched as plain
 * text instead of silently matching nothing.
 */
export function compileLineMatcher(pattern: string): LineMatcher {
  try {
    const expression = new RegExp(pattern, "i");
    return { literal: false, test: (line) => expression.test(line) };
  } catch {
    const needle = pattern.toLowerCase();
    return { literal: true, test: (line) => line.toLowerCase().includes(needle) };
  }
}

function looksBinary(content: string): boolean {
  return content.slice(0, 8192).includes("\0");
}

export function searchFileContents(options: SearchFilesWalkOptions): SearchFilesWalkResult {
  const limits = { ...SEARCH_FILES_DEFAULT_LIMITS, ...(options.limits ?? {}) };
  const now = options.now ?? Date.now;
  const startedAt = now();
  const matcher = compileLineMatcher(options.pattern);
  const outcome: SearchFilesWalkResult = {
    results: [],
    skippedNonAuthoritative: 0,
    truncatedBy: null,
    filesRead: 0,
    skippedLargeFiles: 0,
    literalFallback: matcher.literal,
  };

  const done = () => outcome.results.length >= options.maxResults || outcome.truncatedBy !== null;

  function budgetExceeded(): boolean {
    if (outcome.filesRead >= limits.maxFilesRead) {
      outcome.truncatedBy = "files";
      return true;
    }
    if (now() - startedAt > limits.maxMillis) {
      outcome.truncatedBy = "time";
      return true;
    }
    return false;
  }

  function searchFile(fullPath: string, explicit: boolean): void {
    try {
      const size = fs.statSync(fullPath).size;
      if (size > limits.maxFileBytes) {
        outcome.skippedLargeFiles += 1;
        return;
      }
      outcome.filesRead += 1;
      const content = fs.readFileSync(fullPath, "utf-8");
      if (explicit && looksBinary(content)) return;
      const lines = content.split("\n");
      for (let index = 0; index < lines.length; index += 1) {
        if (outcome.results.length >= options.maxResults) return;
        if (!matcher.test(lines[index])) continue;
        outcome.results.push(
          `${options.formatPath(fullPath)}:${index + 1}: ${lines[index].trim().slice(0, SEARCH_FILES_PREVIEW_CHARS)}`,
        );
      }
    } catch {
      // Unreadable file: skip it.
    }
  }

  function walk(dir: string, depth: number): void {
    if (done()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // Inaccessible directory.
    }
    for (const entry of entries) {
      if (done()) return;
      const name = entry.name;
      if (name.startsWith(".") || ALWAYS_EXCLUDED_DIRECTORIES.has(name)) continue;
      if (options.searchingWorkspaceRoot && depth === 0 && ROOT_LEVEL_EXCLUDED_DIRECTORIES.has(name)) continue;
      const fullPath = path.join(dir, name);
      const decision = options.classifyEntry(fullPath);
      if (decision === "hidden") continue;
      if (decision === "non_authoritative") {
        outcome.skippedNonAuthoritative += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (budgetExceeded()) return;
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && SEARCHABLE_EXTENSION.test(name)) {
        if (budgetExceeded()) return;
        searchFile(fullPath, false);
      }
    }
  }

  let baseIsFile = false;
  try {
    baseIsFile = fs.statSync(options.baseDir).isFile();
  } catch {
    // A missing path simply has nothing to search.
  }
  if (baseIsFile) {
    // The tool accepts "a directory or file": search exactly that file, still through the same guard.
    const decision = options.classifyEntry(options.baseDir);
    if (decision === "non_authoritative") outcome.skippedNonAuthoritative += 1;
    else if (decision === "searchable") searchFile(options.baseDir, true);
  } else {
    walk(options.baseDir, 0);
  }
  return outcome;
}

/** Notes appended to a search result so the model knows what the result does and does not cover. */
export function describeSearchCoverage(outcome: SearchFilesWalkResult, pattern: string, limits: SearchFilesLimits = SEARCH_FILES_DEFAULT_LIMITS): string {
  const notes: string[] = [];
  if (outcome.literalFallback) {
    notes.push(`[the pattern "${pattern.slice(0, 80)}" is not a valid regular expression, so it was searched as literal text]`);
  }
  if (outcome.truncatedBy) {
    const why = outcome.truncatedBy === "files"
      ? `${limits.maxFilesRead} files were read`
      : `${Math.round(limits.maxMillis / 1000)} seconds elapsed`;
    notes.push(`[search truncated: ${why} before the whole tree was covered, so matches may be missing; pass a narrower \`path\` (for example a subfolder) to search the rest]`);
  }
  if (outcome.skippedLargeFiles > 0) {
    notes.push(`[skipped ${outcome.skippedLargeFiles} file(s) larger than ${Math.round(limits.maxFileBytes / (1024 * 1024))} MB]`);
  }
  return notes.length > 0 ? `\n${notes.join("\n")}` : "";
}
