import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { getSqlite, initializeDatabase } from "@/lib/db";
import {
  scanExtensionSource,
  type ExtensionSecurityScanReport,
  type ExtensionSecurityStatus,
} from "@/lib/extensions/security-scan";
import { logger } from "@/lib/utils/logger";
import {
  MANIFEST_FILE,
  parseExtensionManifest,
  resolveExtensionMcpServer,
  resolveInside,
  type ExtensionManifest,
} from "@/lib/extensions/manifest";
import { getAppVersion } from "@/lib/app-version";
import { checkVersionCompatibility, type CompatibilityResult } from "@/lib/extensions/version-compat";

const log = logger.child("extensions:installer");

export type ExternalInstallSource = "git" | "local";

type LegacyExtensionInstallRow = {
  extension_id: string;
  install_source: ExternalInstallSource;
  source_ref: string;
  install_ref: string | null;
  source_revision: string | null;
  root_dir: string;
  manifest_path: string;
  runtime_path: string | null;
  scan_status: ExtensionSecurityStatus | null;
  scan_summary: string | null;
  scan_findings: string | null;
  scanned_at: string | null;
  installed_at: string;
  updated_at: string;
};

type StoredExtensionInstallMetadata = {
  id: string;
  installSource: ExternalInstallSource;
  sourceRef: string;
  installRef: string | null;
  sourceRevision: string | null;
  rootDir: string;
  manifestPath: string;
  runtimePath: string | null;
  scanStatus: ExtensionSecurityStatus;
  scanSummary: string | null;
  scanFindings: ExtensionSecurityScanReport["findings"];
  scannedAt: string | null;
  installedAt: string;
  updatedAt: string;
};

export type ExternalExtensionInstall = {
  id: string;
  installSource: ExternalInstallSource;
  sourceRef: string;
  installRef: string | null;
  sourceRevision: string | null;
  rootDir: string;
  manifestPath: string;
  runtimePath: string | null;
  scanStatus: ExtensionSecurityStatus;
  scanSummary: string | null;
  scanFindings: ExtensionSecurityScanReport["findings"];
  scannedAt: string | null;
  installedAt: string;
  updatedAt: string;
};

export type InstallExternalExtensionInput = {
  source: string;
  ref?: string | null;
  /**
   * The `contentDigest` the operator saw in the inspect preview. When given, install refuses
   * if the source no longer matches it. Older callers that send none keep working.
   */
  expectedDigest?: string | null;
};

/** What `inspectExternalExtension` reports. It changes nothing. */
export type ExtensionInspection = {
  id: string;
  name: string;
  description: string;
  version: string | null;
  source: { kind: ExternalInstallSource; ref: string; revision: string | null; installRef: string | null };
  /** sha256 over every file's relative path and bytes, skipping the folders installs skip. */
  contentDigest: string;
  skills: { count: number; names: string[] };
  /** True when the extension has a runtime file. That code runs inside the app with the app's permissions. */
  runsCodeInApp: boolean;
  runtimeFile: string | null;
  mcpServers: Array<{
    name: string;
    transport: "stdio" | "http";
    command: string | null;
    args: string[];
    url: string | null;
    envKeys: string[];
  }>;
  scan: { status: ExtensionSecurityStatus; summary: string; findings: ExtensionSecurityScanReport["findings"] };
  compatibility: CompatibilityResult;
  conflict: null | "bundled-id" | { installedVersion: string | null };
  canInstall: boolean;
  blockers: string[];
};

const SKIP_DIR_NAMES = new Set([".git", "node_modules", ".next", "dist", "coverage"]);
const INSTALL_METADATA_FILE = "disp8ch.install.json";
const STAGING_DIR_NAME = ".tmp";
/** A staging or backup folder older than this is left over from an interrupted install. */
const STALE_STAGING_MS = 15 * 60 * 1000;
export const SOURCE_CHANGED_MESSAGE = "The extension source changed since you reviewed it. Check it again before installing.";

function bundledRoot(): string {
  return path.resolve("extensions");
}

/** Where external extensions live. `DISP8CH_EXTERNAL_EXTENSIONS_DIR` overrides it, for tests. */
export function getExternalExtensionsRoot(): string {
  const override = String(process.env.DISP8CH_EXTERNAL_EXTENSIONS_DIR || "").trim();
  return path.resolve(override || path.join("data", "extensions-external"));
}

function ensureExternalRoot(): string {
  const root = getExternalExtensionsRoot();
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function stagingRoot(): string {
  return path.join(getExternalExtensionsRoot(), STAGING_DIR_NAME);
}

function sanitizeInstallDirName(extensionId: string): string {
  const base = extensionId
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 64);
  return base || `extension-${crypto.randomUUID().slice(0, 8)}`;
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function readManifest(rootDir: string): { manifest: ExtensionManifest; manifestPath: string; runtimePath: string | null } {
  const manifestPath = path.join(rootDir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${MANIFEST_FILE} in ${rootDir}`);
  }
  const parsed = parseExtensionManifest(readJsonFile<unknown>(manifestPath));
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  const manifest = parsed.manifest;
  for (const rel of manifest.skills) {
    const skillDir = resolveInside(rootDir, String(rel || ""), "Skill");
    if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
      throw new Error(`Skill path does not exist or is not a directory: ${rel}`);
    }
  }

  let runtimePath: string | null = null;
  if (manifest.runtime) {
    runtimePath = resolveInside(rootDir, manifest.runtime, "Runtime");
    if (!fs.existsSync(runtimePath) || !fs.statSync(runtimePath).isFile()) {
      throw new Error(`Runtime file does not exist: ${manifest.runtime}`);
    }
  } else {
    for (const candidate of ["runtime.mjs", "runtime.js", "runtime.cjs"]) {
      const filePath = path.join(rootDir, candidate);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        runtimePath = filePath;
        break;
      }
    }
  }

  return { manifest, manifestPath, runtimePath };
}

function removeTree(targetPath: string): void {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function copyTree(sourceDir: string, targetDir: string): void {
  const stat = fs.lstatSync(sourceDir);
  if (stat.isSymbolicLink()) {
    throw new Error(`Symlinks are not allowed in extension sources: ${sourceDir}`);
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(targetDir, { recursive: true });
    const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      const sourcePath = path.join(sourceDir, entry.name);
      const targetPath = path.join(targetDir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Symlinks are not allowed in extension sources: ${sourcePath}`);
      }
      if (entry.isDirectory()) {
        copyTree(sourcePath, targetPath);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.copyFileSync(sourcePath, targetPath);
      }
    }
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    fs.copyFileSync(sourceDir, targetDir);
  }
}

/**
 * The files an install would copy, as sorted relative paths with forward slashes, plus any
 * symlinks found (an install refuses those). Skips the same folders `copyTree` skips, and the
 * install metadata file at the top, which the installer writes itself.
 */
function walkSourceFiles(rootDir: string): { files: string[]; symlinks: string[] } {
  const files: string[] = [];
  const symlinks: string[] = [];
  const visit = (dir: string, prefix: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      if (!prefix && entry.name === INSTALL_METADATA_FILE) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        symlinks.push(relative);
      } else if (entry.isDirectory()) {
        visit(path.join(dir, entry.name), relative);
      } else if (entry.isFile()) {
        files.push(relative);
      }
    }
  };
  visit(rootDir, "");
  return { files, symlinks };
}

/** sha256 over each file's relative path, size and bytes, in a fixed order. */
export function computeExtensionContentDigest(rootDir: string): string {
  const hash = crypto.createHash("sha256");
  for (const relative of walkSourceFiles(rootDir).files) {
    const bytes = fs.readFileSync(path.join(rootDir, ...relative.split("/")));
    hash.update(`${relative}\0${bytes.length}\0`);
    hash.update(bytes);
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

function isLikelyGitSource(source: string): boolean {
  const trimmed = source.trim();
  return /^https?:\/\//i.test(trimmed) || /^git@/i.test(trimmed) || trimmed.endsWith(".git");
}

function isGitHubShorthand(source: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#.+)?$/.test(source.trim());
}

function normalizeGitSource(source: string): { url: string; ref: string | null } {
  const trimmed = source.trim();
  if (isLikelyGitSource(trimmed)) {
    const hashIndex = trimmed.lastIndexOf("#");
    if (hashIndex > trimmed.indexOf("://")) {
      return {
        url: trimmed.slice(0, hashIndex),
        ref: trimmed.slice(hashIndex + 1).trim() || null,
      };
    }
    return { url: trimmed, ref: null };
  }
  const match = trimmed.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:#(.+))?$/);
  if (!match) {
    throw new Error(`Unsupported git source: ${source}`);
  }
  return {
    url: `https://github.com/${match[1]}.git`,
    ref: match[2] ? match[2].trim() : null,
  };
}

type StagedSource = {
  rootDir: string;
  cleanup?: () => void;
  installSource: ExternalInstallSource;
  sourceRef: string;
  installRef: string | null;
  sourceRevision: string | null;
};

function stageFromLocal(source: string): StagedSource {
  const sourcePath = path.resolve(source.trim());
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
    throw new Error(`Local extension source not found: ${sourcePath}`);
  }
  const stat = fs.statSync(sourcePath);
  return {
    rootDir: sourcePath,
    installSource: "local",
    sourceRef: sourcePath,
    installRef: null,
    sourceRevision: stat.mtimeMs ? String(Math.round(stat.mtimeMs)) : null,
  };
}

/**
 * A ref or URL that starts with "-" could be read by git as an option. `isLikelyGitSource`
 * accepts any string ending in ".git", so the protocols git may use are limited too (see gitEnv).
 */
export function assertSafeGitInput(url: string, ref: string | null): void {
  if (ref && ref.startsWith("-")) {
    throw new Error(`Refusing git ref that starts with "-": ${ref}`);
  }
  if (ref && /[\s\0]/.test(ref)) {
    throw new Error("Refusing git ref that contains whitespace or control characters");
  }
  if (url.startsWith("-")) {
    throw new Error(`Refusing git source that starts with "-": ${url}`);
  }
}

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_ALLOW_PROTOCOL: "https:ssh:git", GIT_TERMINAL_PROMPT: "0" };
}

function stageFromGit(source: string, explicitRef?: string | null): StagedSource {
  const normalized = normalizeGitSource(source);
  const installRef = String(explicitRef || normalized.ref || "").trim() || null;
  assertSafeGitInput(normalized.url, installRef);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "disp8ch-extension-"));
  try {
    const args = ["clone", "--depth", "1"];
    if (installRef) args.push("--branch", installRef);
    args.push("--", normalized.url, tempRoot);
    execFileSync("git", args, { stdio: "ignore", env: gitEnv() });
    const revision = execFileSync("git", ["-C", tempRoot, "rev-parse", "HEAD"], { encoding: "utf8", env: gitEnv() }).trim();
    return {
      rootDir: tempRoot,
      cleanup: () => removeTree(tempRoot),
      installSource: "git",
      sourceRef: normalized.url,
      installRef,
      sourceRevision: revision || null,
    };
  } catch (error) {
    removeTree(tempRoot);
    throw error;
  }
}

function stageInstallSource(input: InstallExternalExtensionInput): StagedSource {
  const source = String(input.source || "").trim();
  if (!source) {
    throw new Error("Extension source is required");
  }
  if (fs.existsSync(path.resolve(source))) {
    return stageFromLocal(source);
  }
  if (isLikelyGitSource(source) || isGitHubShorthand(source)) {
    return stageFromGit(source, input.ref);
  }
  throw new Error(`Unsupported extension source: ${source}`);
}

function rowToInstall(row: LegacyExtensionInstallRow): ExternalExtensionInstall {
  let parsedFindings: ExtensionSecurityScanReport["findings"] = [];
  if (row.scan_findings) {
    try {
      parsedFindings = JSON.parse(row.scan_findings) as ExtensionSecurityScanReport["findings"];
    } catch {
      parsedFindings = [];
    }
  }
  return {
    id: row.extension_id,
    installSource: row.install_source,
    sourceRef: row.source_ref,
    installRef: row.install_ref,
    sourceRevision: row.source_revision,
    rootDir: row.root_dir,
    manifestPath: row.manifest_path,
    runtimePath: row.runtime_path,
    scanStatus: row.scan_status === "blocked" || row.scan_status === "warn" ? row.scan_status : "pass",
    scanSummary: row.scan_summary,
    scanFindings: parsedFindings,
    scannedAt: row.scanned_at,
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

function bundledExtensionIdExists(extensionId: string): boolean {
  const root = bundledRoot();
  if (!fs.existsSync(root)) return false;
  for (const entry of fs.readdirSync(root)) {
    const manifestPath = path.join(root, entry, MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = readJsonFile<Partial<ExtensionManifest>>(manifestPath);
      if (String(manifest.id || "").trim() === extensionId) {
        return true;
      }
    } catch {
      // Ignore malformed bundled manifests.
    }
  }
  return false;
}

function getMetadataPath(rootDir: string): string {
  return path.join(rootDir, INSTALL_METADATA_FILE);
}

function writeInstallMetadataAt(dir: string, install: ExternalExtensionInstall): void {
  const metadata: StoredExtensionInstallMetadata = { ...install };
  const next = `${JSON.stringify(metadata, null, 2)}\n`;
  const metadataPath = getMetadataPath(dir);
  try {
    // Listing used to rewrite this file every time. Write only when it changes.
    if (fs.existsSync(metadataPath) && fs.readFileSync(metadataPath, "utf8") === next) return;
  } catch {
    // Fall through and write it.
  }
  fs.writeFileSync(metadataPath, next, "utf8");
}

function writeInstallMetadata(install: ExternalExtensionInstall): void {
  writeInstallMetadataAt(install.rootDir, install);
}

function readInstallMetadata(rootDir: string): StoredExtensionInstallMetadata | null {
  const metadataPath = getMetadataPath(rootDir);
  if (!fs.existsSync(metadataPath)) return null;
  try {
    return readJsonFile<StoredExtensionInstallMetadata>(metadataPath);
  } catch {
    return null;
  }
}

function readLegacyDbInstall(extensionId: string): ExternalExtensionInstall | null {
  try {
    initializeDatabase();
    const db = getSqlite();
    const row = db
      .prepare(`
        SELECT extension_id, install_source, source_ref, install_ref, source_revision,
               root_dir, manifest_path, runtime_path, scan_status, scan_summary, scan_findings, scanned_at, installed_at, updated_at
        FROM extension_installs
        WHERE extension_id = ?
        LIMIT 1
      `)
      .get(extensionId) as LegacyExtensionInstallRow | undefined;
    return row ? rowToInstall(row) : null;
  } catch {
    return null;
  }
}

function normalizeInstall(rootDir: string, metadata: Partial<StoredExtensionInstallMetadata>): ExternalExtensionInstall | null {
  try {
    const { manifest, manifestPath, runtimePath } = readManifest(rootDir);
    const now = new Date().toISOString();
    return {
      id: manifest.id,
      installSource: metadata.installSource === "git" ? "git" : "local",
      sourceRef: String(metadata.sourceRef || rootDir),
      installRef: metadata.installRef ? String(metadata.installRef) : null,
      sourceRevision: metadata.sourceRevision ? String(metadata.sourceRevision) : null,
      rootDir,
      manifestPath,
      runtimePath,
      scanStatus:
        metadata.scanStatus === "warn" || metadata.scanStatus === "blocked" || metadata.scanStatus === "pass"
          ? metadata.scanStatus
          : "pass",
      scanSummary: metadata.scanSummary ? String(metadata.scanSummary) : null,
      scanFindings: Array.isArray(metadata.scanFindings) ? metadata.scanFindings : [],
      scannedAt: metadata.scannedAt ? String(metadata.scannedAt) : null,
      installedAt: metadata.installedAt ? String(metadata.installedAt) : now,
      updatedAt: metadata.updatedAt ? String(metadata.updatedAt) : now,
    };
  } catch {
    return null;
  }
}

function inferInstallFromRoot(rootDir: string): ExternalExtensionInstall | null {
  let normalized = normalizeInstall(rootDir, readInstallMetadata(rootDir) ?? {});
  if (normalized) {
    writeInstallMetadata(normalized);
    return normalized;
  }

  try {
    const { manifest } = readManifest(rootDir);
    const legacy = readLegacyDbInstall(manifest.id);
    if (legacy) {
      normalized = normalizeInstall(rootDir, legacy);
      if (normalized) {
        writeInstallMetadata(normalized);
        return normalized;
      }
    }
    const stat = fs.statSync(rootDir);
    normalized = normalizeInstall(rootDir, {
      installSource: "local",
      sourceRef: rootDir,
      installRef: null,
      sourceRevision: stat.mtimeMs ? String(Math.round(stat.mtimeMs)) : null,
      scanStatus: "pass",
      scanSummary: "Imported from filesystem install.",
      scanFindings: [],
      scannedAt: null,
      installedAt: new Date(stat.birthtimeMs || stat.mtimeMs || Date.now()).toISOString(),
      updatedAt: new Date(stat.mtimeMs || Date.now()).toISOString(),
    });
    if (normalized) {
      writeInstallMetadata(normalized);
    }
    return normalized;
  } catch {
    return null;
  }
}

/** `<install folder>-backup-<token>`, as `installExternalExtensionWith` names the copy it moves aside. */
const BACKUP_NAME = /^(.+)-backup-[0-9a-f]{8}-[0-9a-f]{3}(-\d+)?$/;

/**
 * Tidy folders left by an interrupted install. Recent ones are left alone, because another
 * process may be installing. A backup is the previous version: it is deleted only when that
 * extension is installed again, and moved back into place when its folder is missing (a swap
 * that failed and could not restore). It is never deleted while it may be the only copy.
 */
function removeStaleStaging(now = Date.now()): void {
  const dir = stagingRoot();
  if (!fs.existsSync(dir)) return;
  const root = getExternalExtensionsRoot();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    try {
      if (now - fs.statSync(target).mtimeMs < STALE_STAGING_MS) continue;
      const backup = BACKUP_NAME.exec(entry.name);
      if (backup) {
        const installDir = path.join(root, backup[1]);
        if (!fs.existsSync(installDir)) {
          if (!backup[2]) {
            fs.renameSync(target, installDir);
            log.warn("Restored an extension from a backup left by a failed update", { installDir });
          } else {
            log.warn("Kept a backup of an older extension folder; its extension is not installed", { target });
          }
          continue;
        }
      }
      removeTree(target);
    } catch (error) {
      log.warn("Could not tidy a leftover extension staging folder", { target, error: String(error) });
    }
  }
}

export function getExternalExtensionInstall(extensionId: string): ExternalExtensionInstall | null {
  return listExternalExtensionInstalls().find((install) => install.id === extensionId) ?? null;
}

export function listExternalExtensionInstalls(): ExternalExtensionInstall[] {
  const root = getExternalExtensionsRoot();
  if (!fs.existsSync(root)) return [];
  removeStaleStaging();
  const installs: ExternalExtensionInstall[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // Dot-folders are the installer's own (staging, backups), never extensions.
    if (entry.name.startsWith(".")) continue;
    const rootDir = path.join(root, entry.name);
    const install = inferInstallFromRoot(rootDir);
    if (install) installs.push(install);
  }
  return installs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The version an installed extension declares, read without writing anything. */
function readInstalledVersion(extensionId: string): { installed: boolean; version: string | null } {
  const root = getExternalExtensionsRoot();
  if (!fs.existsSync(root)) return { installed: false, version: null };
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const manifestPath = path.join(root, entry.name, MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = parseExtensionManifest(readJsonFile<unknown>(manifestPath));
      if (parsed.ok && parsed.manifest.id === extensionId) {
        return { installed: true, version: parsed.manifest.version ?? null };
      }
    } catch {
      // Ignore unreadable installs.
    }
  }
  return { installed: false, version: null };
}

type PreparedSource = {
  manifest: ExtensionManifest;
  runtimePath: string | null;
  scan: ExtensionSecurityScanReport;
  contentDigest: string;
  compatibility: CompatibilityResult;
  bundledConflict: boolean;
  symlinks: string[];
  mcpErrors: string[];
  skillNames: string[];
};

/** Everything inspect reports and install checks, read from a staged source without writing. */
function prepareStagedSource(staged: StagedSource): PreparedSource {
  const { manifest, runtimePath } = readManifest(staged.rootDir);
  const { symlinks } = walkSourceFiles(staged.rootDir);
  const skillNames: string[] = [];
  for (const rel of manifest.skills) {
    const skillDir = resolveInside(staged.rootDir, rel, "Skill");
    for (const entry of fs.readdirSync(skillDir, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(skillDir, entry.name, "SKILL.md"))) skillNames.push(entry.name);
    }
  }
  const mcpErrors: string[] = [];
  for (const server of manifest.mcpServers ?? []) {
    const resolved = resolveExtensionMcpServer(staged.rootDir, server);
    if (!resolved.ok) mcpErrors.push(resolved.error);
  }
  return {
    manifest,
    runtimePath,
    scan: scanExtensionSource(staged.rootDir),
    contentDigest: computeExtensionContentDigest(staged.rootDir),
    compatibility: checkVersionCompatibility(manifest.engines?.disp8ch, getAppVersion()),
    bundledConflict: bundledExtensionIdExists(manifest.id),
    symlinks,
    mcpErrors,
    skillNames: skillNames.sort(),
  };
}

function blockersFor(prepared: PreparedSource): string[] {
  const blockers: string[] = [];
  if (prepared.scan.status === "blocked") blockers.push(`Extension security scan blocked install: ${prepared.scan.summary}`);
  if (prepared.bundledConflict) blockers.push(`Extension id conflicts with a bundled extension: ${prepared.manifest.id}`);
  if (!prepared.compatibility.ok) blockers.push(prepared.compatibility.reason ?? "This app version cannot run it.");
  if (prepared.symlinks.length > 0) {
    blockers.push(`Symlinks are not allowed in extension sources: ${prepared.symlinks.slice(0, 5).join(", ")}`);
  }
  blockers.push(...prepared.mcpErrors);
  return blockers;
}

/**
 * Stage a source, read and check it, and report what installing it would do. Writes nothing
 * to the install folder and changes no state; a git clone goes to a temp folder that is
 * always removed.
 */
export function inspectExternalExtension(input: InstallExternalExtensionInput): ExtensionInspection {
  const staged = stageInstallSource(input);
  try {
    const prepared = prepareStagedSource(staged);
    const { manifest } = prepared;
    const installed = prepared.bundledConflict ? null : readInstalledVersion(manifest.id);
    const blockers = blockersFor(prepared);
    return {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      version: manifest.version ?? null,
      source: {
        kind: staged.installSource,
        ref: staged.sourceRef,
        revision: staged.sourceRevision,
        installRef: staged.installRef,
      },
      contentDigest: prepared.contentDigest,
      skills: { count: prepared.skillNames.length, names: prepared.skillNames },
      runsCodeInApp: Boolean(prepared.runtimePath),
      runtimeFile: prepared.runtimePath ? path.relative(staged.rootDir, prepared.runtimePath).split(path.sep).join("/") : null,
      mcpServers: (manifest.mcpServers ?? []).map((server) => ({
        name: server.name,
        transport: server.transport,
        command: server.command ?? null,
        args: server.args ?? [],
        url: server.url ?? null,
        envKeys: server.envKeys ?? [],
      })),
      scan: { status: prepared.scan.status, summary: prepared.scan.summary, findings: prepared.scan.findings },
      compatibility: prepared.compatibility,
      conflict: prepared.bundledConflict ? "bundled-id" : installed?.installed ? { installedVersion: installed.version } : null,
      canInstall: blockers.length === 0,
      blockers,
    };
  } finally {
    staged.cleanup?.();
  }
}

// ── Swapping a new version into place ─────────────────────────────────────

export type InstallFileOps = {
  rename: (from: string, to: string) => void;
  remove: (target: string) => void;
  exists: (target: string) => boolean;
  /** Pause between retries. Blocking, because the installer is synchronous. */
  sleep: (ms: number) => void;
};

const defaultFileOps: InstallFileOps = {
  rename: (from, to) => fs.renameSync(from, to),
  remove: (target) => removeTree(target),
  exists: (target) => fs.existsSync(target),
  sleep: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
};

function isRetryableFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES" || code === "ENOTEMPTY";
}

function renameWithRetry(ops: InstallFileOps, from: string, to: string, attempts: number, delayMs: number): void {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      ops.rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      // Windows refuses a rename while a process holds a file in the folder open. Wait briefly.
      if (attempt === attempts || !isRetryableFsError(error)) break;
      ops.sleep(delayMs);
    }
  }
  throw lastError;
}

/**
 * Put a staged folder in place of the current install, keeping the old one until the new one
 * is in place.
 *
 * 1. Move the current install (and any older folder for the same extension) aside.
 * 2. Rename the staged folder into place.
 * 3. On failure, move the old folders back. On success, delete them.
 *
 * File operations are injectable so failures can be tested.
 */
export function swapInstallDirectory(params: {
  stagedDir: string;
  installDir: string;
  backupDir: string;
  /** Other folders of the same extension (from an older naming scheme) to retire. */
  retiredDirs?: string[];
  ops?: Partial<InstallFileOps>;
  attempts?: number;
  retryDelayMs?: number;
}): void {
  const ops: InstallFileOps = { ...defaultFileOps, ...(params.ops ?? {}) };
  const attempts = Math.max(1, params.attempts ?? 5);
  const delayMs = Math.max(0, params.retryDelayMs ?? 150);
  const moved: Array<{ from: string; to: string }> = [];

  const restore = (): string[] => {
    const problems: string[] = [];
    for (const { from, to } of [...moved].reverse()) {
      try {
        renameWithRetry(ops, to, from, attempts, delayMs);
      } catch (error) {
        problems.push(`${from}: ${String(error)}`);
      }
    }
    return problems;
  };

  try {
    const toRetire = [params.installDir, ...(params.retiredDirs ?? [])].filter(
      (dir, index, list) => ops.exists(dir) && list.findIndex((other) => path.resolve(other) === path.resolve(dir)) === index,
    );
    toRetire.forEach((dir, index) => {
      const backup = index === 0 ? params.backupDir : `${params.backupDir}-${index}`;
      renameWithRetry(ops, dir, backup, attempts, delayMs);
      moved.push({ from: dir, to: backup });
    });
    renameWithRetry(ops, params.stagedDir, params.installDir, attempts, delayMs);
  } catch (error) {
    const problems = restore();
    try {
      ops.remove(params.stagedDir);
    } catch {
      // The leftover is removed the next time installs are listed.
    }
    const detail = error instanceof Error ? error.message : String(error);
    if (problems.length > 0) {
      throw new Error(`Could not put the new version in place (${detail}), and restoring the previous version failed: ${problems.join("; ")}`);
    }
    throw new Error(`Could not put the new version in place (${detail}). The previous version was kept.`);
  }

  for (const { to } of moved) {
    try {
      ops.remove(to);
    } catch (error) {
      log.warn("Could not remove the previous extension version; it will be removed later", { target: to, error: String(error) });
    }
  }
}

export function installExternalExtension(input: InstallExternalExtensionInput): ExternalExtensionInstall {
  return installExternalExtensionWith(input);
}

/** `installExternalExtension` with injectable file operations, for tests. */
export function installExternalExtensionWith(
  input: InstallExternalExtensionInput,
  ops?: Partial<InstallFileOps>,
): ExternalExtensionInstall {
  const root = ensureExternalRoot();
  const staged = stageInstallSource(input);
  try {
    // Every check happens before anything in the install folder changes.
    const prepared = prepareStagedSource(staged);
    const extensionId = prepared.manifest.id;
    const expected = String(input.expectedDigest || "").trim();
    if (expected && expected !== prepared.contentDigest) {
      throw new Error(SOURCE_CHANGED_MESSAGE);
    }
    if (prepared.scan.status === "blocked") {
      throw new Error(`Extension security scan blocked install: ${prepared.scan.summary}`);
    }
    const blockers = blockersFor(prepared);
    if (blockers.length > 0) {
      throw new Error(`Extension ${extensionId} cannot be installed: ${blockers.join(" ")}`);
    }

    const existing = getExternalExtensionInstall(extensionId);
    const dirName = sanitizeInstallDirName(extensionId);
    const installDir = path.join(root, dirName);
    const token = crypto.randomUUID().slice(0, 12);
    fs.mkdirSync(stagingRoot(), { recursive: true });
    const stagingDir = path.join(stagingRoot(), `${dirName}-${token}`);
    const backupDir = path.join(stagingRoot(), `${dirName}-backup-${token}`);

    let installed: ExternalExtensionInstall;
    try {
      copyTree(staged.rootDir, stagingDir);
      const finalManifest = readManifest(stagingDir);
      if (finalManifest.manifest.id !== extensionId) {
        throw new Error(`Installed extension id changed unexpectedly: ${finalManifest.manifest.id}`);
      }
      const now = new Date().toISOString();
      installed = {
        id: extensionId,
        installSource: staged.installSource,
        sourceRef: staged.sourceRef,
        installRef: staged.installRef,
        sourceRevision: staged.sourceRevision,
        rootDir: installDir,
        manifestPath: path.join(installDir, MANIFEST_FILE),
        runtimePath: finalManifest.runtimePath ? path.join(installDir, path.relative(stagingDir, finalManifest.runtimePath)) : null,
        scanStatus: prepared.scan.status,
        scanSummary: prepared.scan.summary,
        scanFindings: prepared.scan.findings,
        scannedAt: prepared.scan.scannedAt,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
      };
      writeInstallMetadataAt(stagingDir, installed);
    } catch (error) {
      removeTree(stagingDir);
      throw error;
    }

    const retiredDirs = existing?.rootDir && path.resolve(existing.rootDir) !== path.resolve(installDir) ? [existing.rootDir] : [];
    swapInstallDirectory({ stagedDir: stagingDir, installDir, backupDir, retiredDirs, ops });

    log.info("Installed external extension", {
      extensionId,
      installSource: staged.installSource,
      sourceRef: staged.sourceRef,
      runtimePath: installed.runtimePath,
      sourceRevision: staged.sourceRevision,
      contentDigest: prepared.contentDigest,
      scanStatus: prepared.scan.status,
      scanWarnings: prepared.scan.warnings,
      scanErrors: prepared.scan.errors,
    });

    return installed;
  } finally {
    staged.cleanup?.();
  }
}

export function updateExternalExtension(
  extensionId: string,
  options?: { expectedDigest?: string | null; ops?: Partial<InstallFileOps> },
): ExternalExtensionInstall {
  const existing = getExternalExtensionInstall(extensionId);
  if (!existing) {
    throw new Error(`External extension not found: ${extensionId}`);
  }
  return installExternalExtensionWith(
    {
      source: existing.sourceRef,
      ref: existing.installRef,
      expectedDigest: options?.expectedDigest ?? null,
    },
    options?.ops,
  );
}

export function uninstallExternalExtension(extensionId: string, ops?: Partial<InstallFileOps>): boolean {
  const existing = getExternalExtensionInstall(extensionId);
  if (!existing) return false;
  const fileOps: InstallFileOps = { ...defaultFileOps, ...(ops ?? {}) };
  // Move it aside first, so a folder that cannot be fully deleted is no longer loaded as an
  // extension. If even the move fails, the extension stays installed and the error says so.
  fs.mkdirSync(stagingRoot(), { recursive: true });
  const removedDir = path.join(stagingRoot(), `${sanitizeInstallDirName(extensionId)}-removed-${crypto.randomUUID().slice(0, 12)}`);
  try {
    renameWithRetry(fileOps, existing.rootDir, removedDir, 5, 150);
  } catch (error) {
    throw new Error(`Could not uninstall ${extensionId}: ${error instanceof Error ? error.message : String(error)}. It is still installed.`);
  }
  try {
    fileOps.remove(removedDir);
  } catch (error) {
    log.warn("Could not delete an uninstalled extension's files; they will be removed later", { removedDir, error: String(error) });
  }
  log.info("Uninstalled external extension", { extensionId });
  return true;
}
