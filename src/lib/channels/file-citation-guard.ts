import fs from "node:fs";
import path from "node:path";

/**
 * Guard against answers that describe workspace files which do not exist.
 *
 * In a repository audit the review step once named a route file that is not in the repository
 * ("…/slack/route.ts was not inspected"), and the final rewrite turned that note into "Inspected
 * …/slack/route.ts: it does not verify signatures". No tool had read the path. The rule here is
 * structural, not about any file: a workspace-relative path that does not exist on disk, and that no
 * tool read or listed this turn, cannot carry an observed claim. A sentence that proposes a new file
 * ("add a new `scripts/x.ts`") is a plan, not a claim, and is kept.
 */

/** Workspace-relative file paths: a top-level folder or bare root file, ending in a source/doc extension. */
const WORKSPACE_FILE_PATH =
  /(?<![\w./\\-])((?:src|scripts|server|desktop|agents|skills|optional-skills|extensions|docs|public|packages|app|lib|components)\/[\w./()[\]@-]+?\.(?:tsx?|jsx?|mjs|cjs|json|md|ya?ml|css|py|sh|ps1|cmd))(?::\d+(?:[-–]\d+)?)?(?![\w/-])/g;

/** Wording that makes a path a proposal or an example rather than something observed. */
const PROPOSAL_CONTEXT =
  /\b(?:new|create[sd]?|creating|add(?:s|ed|ing)?|propos(?:e|ed|al)|suggest(?:ed)?|would|could|should|will|e\.g\.|for example|such as|planned|future|hypothetical|placeholder|rename[sd]? to|move[sd]? to|write\s+(?:it|this|them|a|an|the)?\s*(?:\w+\s+){0,3}(?:as|to|in|into)|deliver(?:s|ables?)?|introduce[sd]?|draft|stub|scaffold|template|todo)\b/i;

export type UnbackedFileClaim = {
  /** The workspace-relative path as written, without a line suffix. */
  filePath: string;
  /** Line index in the answer. */
  line: number;
};

function normalizeRelative(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

/** Paths that tools read, listed or searched this turn, in normalized workspace-relative form. */
export function evidencePaths(dossier: {
  items?: Array<{ filePath?: string; args?: Record<string, unknown> }>;
  sourceMap?: Array<{ filePath?: string }>;
}): Set<string> {
  const seen = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim()) seen.add(normalizeRelative(value.trim()));
  };
  for (const item of dossier.items ?? []) {
    add(item.filePath);
    add(item.args?.path);
    add(item.args?.file);
  }
  for (const source of dossier.sourceMap ?? []) add(source.filePath);
  return seen;
}

function existsInWorkspace(workspaceRoot: string, filePath: string): boolean {
  try {
    // "app/api/x/route.ts" is a common shorthand for "src/app/api/x/route.ts".
    return fs.existsSync(path.resolve(workspaceRoot, filePath)) || fs.existsSync(path.resolve(workspaceRoot, "src", filePath));
  } catch {
    return false;
  }
}

/** True when a tool saw this path, written in full or as a shorter suffix of the path it saw. */
function seenInEvidence(evidence: Set<string>, normalized: string): boolean {
  if (evidence.has(normalized)) return true;
  for (const seen of evidence) {
    if (seen.endsWith(`/${normalized}`)) return true;
  }
  return false;
}

/**
 * Sentences of one line. A sentence ends at ".", "!" or "?" followed by whitespace, so the dot inside a
 * file name ("route.ts") never splits it. Joining the parts reproduces the line exactly.
 */
function splitSentences(line: string): string[] {
  return line.split(/(?<=[.!?])(?=\s)/);
}

export function findUnbackedFileClaims(
  answer: string,
  options: { workspaceRoot: string; evidence: Set<string> },
): UnbackedFileClaim[] {
  const claims: UnbackedFileClaim[] = [];
  let inFence = false;
  String(answer || "").split("\n").forEach((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    for (const sentence of splitSentences(line)) {
      for (const match of sentence.matchAll(WORKSPACE_FILE_PATH)) {
        const filePath = match[1];
        const normalized = normalizeRelative(filePath);
        if (seenInEvidence(options.evidence, normalized)) continue;
        if (existsInWorkspace(options.workspaceRoot, filePath)) continue;
        if (PROPOSAL_CONTEXT.test(sentence)) continue;
        if (!claims.some((claim) => claim.line === index && claim.filePath === filePath)) {
          claims.push({ filePath, line: index });
        }
      }
    }
  });
  return claims;
}

/**
 * Remove each line (list item, table row or paragraph line) that makes an observed claim about a
 * missing file. The whole line goes, not just the sentence naming the path: the sentences after it
 * ("The route does not verify…") carry the same unbacked finding. One note at the end says what was
 * removed, so the reader knows the answer was corrected rather than silently shortened.
 */
export function stripUnbackedFileClaims(
  answer: string,
  options: { workspaceRoot: string; evidence: Set<string> },
): { answer: string; removed: string[] } {
  const claims = findUnbackedFileClaims(answer, options);
  if (claims.length === 0) return { answer, removed: [] };
  const claimLines = new Set(claims.map((claim) => claim.line));
  const removed = [...new Set(claims.map((claim) => claim.filePath))];
  const cleaned = String(answer || "")
    .split("\n")
    .filter((_line, index) => !claimLines.has(index))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const names = removed.map((filePath) => `\`${filePath}\``).join(", ");
  const one = removed.length === 1;
  return {
    answer: `${cleaned}\n\nRemoved ${one ? "a statement" : "statements"} about ${names}, which ${one ? "does" : "do"} not exist in this workspace and ${one ? "was" : "were"} not read this turn.`,
    removed,
  };
}

/** Drop review notes that name a workspace file which does not exist, so no one chases or repeats it. */
export function dropFindingsNamingMissingFiles(findings: string[], workspaceRoot: string): string[] {
  return findings.filter((finding) => {
    for (const match of String(finding || "").matchAll(WORKSPACE_FILE_PATH)) {
      if (!existsInWorkspace(workspaceRoot, match[1])) return false;
    }
    return true;
  });
}
