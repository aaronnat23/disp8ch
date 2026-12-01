import * as fs from "node:fs";
import * as path from "node:path";
import crypto from "node:crypto";
import { logger, redactLogText } from "@/lib/utils/logger";

/**
 * Recovery storage for oversized tool output. When a result is too large to show
 * the model inline, the complete text is stored so a truncated view never means
 * lost evidence: the model is told the path and can read any part of it.
 *
 * A stored file belongs to the agent whose tool call produced it. Each agent has
 * its own folder, and only that agent's read_file may open a file outside its
 * workspace. Tools that return private memory never store anything, because a
 * stored copy would outlive the memory scope it was read under (workflow-private
 * versus agent-wide) and any file tool could read it back from another scope.
 */

const MAX_SPILL_FILES_PER_OWNER = 500;
const MAX_SPILL_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;
const SPILL_FILE_NAME = /^[a-z0-9_-]{1,64}-[a-f0-9]{16}\.txt$/;

/**
 * read_file bounds its own output by whole lines and says where to continue, and
 * the file it read is already the complete copy, so it is never stored again.
 */
const SELF_BOUNDED_TOOLS = new Set(["read_file"]);

/**
 * Tools that return private memory or one agent's messages. Their output is still
 * bounded, but never written to disk. Documents, notebooks and Data Sources are
 * app-wide in this codebase (their lookups take no agent or workflow filter), so
 * those tools are allowed to store, in the caller's own folder.
 */
const NON_SPILLABLE_TOOLS = new Set([
  "memory_get",
  "memory_search",
  "memory_gpt",
  "memory_rollups",
  "memory_store",
  "memory_delete",
  "session_recall",
  "agent_inbox",
]);

let lastPruneAt = 0;

function resultsDir(): string {
  return process.env.DISP8CH_TOOL_RESULTS_DIR || path.join(process.cwd(), "data", "tool-results");
}

export function isSelfBoundedTool(toolName: string): boolean {
  return SELF_BOUNDED_TOOLS.has(toolName);
}

/** True when a result from this tool may be written to the caller's spill folder. */
export function isSpillableTool(toolName: string | undefined | null): boolean {
  return Boolean(toolName) && !SELF_BOUNDED_TOOLS.has(String(toolName)) && !NON_SPILLABLE_TOOLS.has(String(toolName));
}

/**
 * Folder name for one agent. The readable part is only for people browsing the
 * folder; the hash keeps two different ids from ever sharing a folder.
 */
export function spillOwnerFolder(agentId: string): string {
  const id = String(agentId || "default");
  const readable = id.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 40) || "agent";
  const digest = crypto.createHash("sha256").update(id).digest("hex").slice(0, 8);
  return `${readable}-${digest}`;
}

function ownerDirectory(agentId: string): string {
  return path.resolve(resultsDir(), spillOwnerFolder(agentId));
}

function sameFsPath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * True only for a regular file this module wrote into this agent's own folder.
 * `..` segments, another agent's folder, a name this module would not generate,
 * and a symlink or junction that leads somewhere else all return false, so the
 * read_file exception stays exactly as narrow as the files it exists for.
 */
export function isSpilledToolResultPath(candidate: string, agentId: string): boolean {
  if (!candidate || !agentId) return false;
  const resolved = path.resolve(candidate);
  const ownerDir = ownerDirectory(agentId);
  if (!sameFsPath(path.dirname(resolved), ownerDir)) return false;
  if (!SPILL_FILE_NAME.test(path.basename(resolved))) return false;
  try {
    const realFile = fs.realpathSync.native(resolved);
    const realOwner = fs.realpathSync.native(ownerDir);
    return sameFsPath(path.dirname(realFile), realOwner) && fs.statSync(realFile).isFile();
  } catch {
    return false;
  }
}

/**
 * Remove stored output that is past its age or beyond the per-agent count.
 * Only files in per-agent folders that match this module's naming are touched.
 * Returns how many files were removed. Throttled unless `force` is set.
 */
export function pruneToolResultSpills(options: { force?: boolean; now?: number } = {}): number {
  const now = options.now ?? Date.now();
  if (!options.force && now - lastPruneAt < PRUNE_INTERVAL_MS) return 0;
  lastPruneAt = now;
  let removed = 0;
  try {
    const root = resultsDir();
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const ownerDir = path.join(root, entry.name);
      const files = fs.readdirSync(ownerDir)
        .filter((name) => SPILL_FILE_NAME.test(name))
        .map((name) => {
          const filePath = path.join(ownerDir, name);
          return { filePath, mtimeMs: fs.statSync(filePath).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      files.forEach((file, index) => {
        if (index >= MAX_SPILL_FILES_PER_OWNER || now - file.mtimeMs > MAX_SPILL_AGE_MS) {
          try {
            fs.unlinkSync(file.filePath);
            removed += 1;
          } catch {
            /* best effort */
          }
        }
      });
    }
  } catch (error) {
    logger.warn("[tool-result-storage] Could not prune old tool output", { error: String(error) });
  }
  return removed;
}

/**
 * Store the complete output in the agent's folder and return its path, or null
 * when it cannot be written. Identical output reuses one file, so bounding a
 * result more than once does not multiply copies. Credentials are redacted
 * because this is durable state.
 */
export function spillToolOutput(toolName: string, output: string, agentId: string): string | null {
  try {
    const ownerDir = ownerDirectory(agentId);
    fs.mkdirSync(ownerDir, { recursive: true });
    const redacted = redactLogText(output);
    const safeName = toolName.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 64) || "tool";
    const digest = crypto.createHash("sha256").update(redacted).digest("hex").slice(0, 16);
    const filePath = path.join(ownerDir, `${safeName}-${digest}.txt`);
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, redacted, "utf-8");
    pruneToolResultSpills();
    return filePath;
  } catch (error) {
    logger.error("[tool-result-storage] Failed to store tool output", { error: String(error) });
    return null;
  }
}

// ── The notice inside a bounded result ───────────────────────────────────────

export type TruncationNoticeReason =
  /** The complete output was stored and the notice names the file. */
  | "stored"
  /** The tool returns private memory, so nothing was stored. */
  | "private"
  /** The tool bounds its own reads, so the model should read a smaller range. */
  | "narrow-read"
  /** There was no tool or agent to store under, so nothing was stored. */
  | "unstored"
  /** Storing was attempted and failed. */
  | "failed";

const NOTICE_OPEN = "\n\n[Output truncated: showing the start and end of ";
const NOTICE_CLOSE = "]\n\n";

/**
 * The notice that replaces the middle of a bounded result. The size is always the
 * original one, so the model is never told less was hidden than really was.
 */
export function buildTruncationNotice(input: {
  totalChars: number;
  reason: TruncationNoticeReason;
  storedPath?: string | null;
}): string {
  const size = input.totalChars.toLocaleString("en-US");
  let recovery: string;
  switch (input.reason) {
    case "stored":
      recovery = `Full output stored at: "${input.storedPath ?? ""}". Use read_file with startLine and endLine to inspect the rest.`;
      break;
    case "private":
      recovery = "This tool returns private memory, so the rest was not stored. Narrow the request (a more specific query or a smaller range) to see more.";
      break;
    case "narrow-read":
      recovery = "Read a smaller range with startLine and endLine to see the rest.";
      break;
    case "failed":
      recovery = "The rest could not be stored.";
      break;
    default:
      recovery = "The rest was not stored.";
  }
  return `${NOTICE_OPEN}${size} chars. ${recovery}${NOTICE_CLOSE}`;
}

/**
 * Locate a notice this module built, so bounding an already-bounded result keeps
 * its original size and recovery path. The notice never contains a newline and
 * ends at the first closing marker, so a path that contains `]` is handled. A
 * result whose own text imitates a notice could be misread; the outcome is only
 * a differently placed cut, never unbounded output.
 */
export function findTruncationNotice(text: string): { start: number; end: number } | null {
  const start = text.indexOf(NOTICE_OPEN);
  if (start < 0) return null;
  const close = text.indexOf(NOTICE_CLOSE, start + NOTICE_OPEN.length);
  if (close < 0) return null;
  return { start, end: close + NOTICE_CLOSE.length };
}
