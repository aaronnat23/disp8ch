import path from "node:path";
import { getSqlite } from "@/lib/db";
import { listAgentsFresh } from "@/lib/agents/registry";
import { listInstalledExtensions, type ExtensionCatalogEntry } from "@/lib/extensions/registry";
import { isExtensionGloballyEnabled } from "@/lib/extensions/state";
import { resolveExtensionMcpServer, type ExtensionMcpServerDeclaration } from "@/lib/extensions/manifest";
import { logger } from "@/lib/utils/logger";

/**
 * Turns the MCP servers that installed extensions declare into ordinary records in
 * `app_config.mcp_servers`, so extension tools run through the same scope, approval, trust
 * and audit path as every other MCP server. There is no second way to run a tool.
 *
 * This module is the only writer of managed records (those with `source.type ===
 * "extension"`). `reconcileExtensionMcpServers()` runs at the start of every MCP sync, is
 * idempotent, and writes only when something changed.
 *
 * Rules that keep a server from running without the operator choosing it:
 * - A server is enabled only when the extension is on globally AND at least one agent has
 *   it on. An empty `allowedAgents` means "every agent" to the MCP gate, so a server with no
 *   agents must be disabled, never enabled with an empty list.
 * - A manifest cannot set the trust tier, approval mode, tool policies or env values. New
 *   records start at trust "low" and approval "human"; the operator's later edits to those
 *   fields are kept.
 * - A server record the operator created under the same name wins; the managed one is skipped.
 */

const log = logger.child("extensions:mcp-bridge");

export const MANAGED_SERVER_PREFIX = "ext-";

const SUSPENDED_SYMBOL = Symbol.for("disp8ch.extensionMcpSuspended");

function suspendedExtensions(): Set<string> {
  const store = globalThis as typeof globalThis & { [SUSPENDED_SYMBOL]?: Set<string> };
  if (!(store[SUSPENDED_SYMBOL] instanceof Set)) store[SUSPENDED_SYMBOL] = new Set<string>();
  return store[SUSPENDED_SYMBOL]!;
}

/** Treat an extension's servers as off until `resumeExtensionMcpServers`, e.g. during an update. */
export function suspendExtensionMcpServers(extensionId: string): void {
  suspendedExtensions().add(extensionId);
}

export function resumeExtensionMcpServers(extensionId: string): void {
  suspendedExtensions().delete(extensionId);
}

export function managedServerName(extensionId: string, serverName: string): string {
  const id = extensionId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${MANAGED_SERVER_PREFIX}${id || "extension"}-${serverName}`;
}

type RawServer = Record<string, unknown>;

export function isManagedRecord(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const source = (raw as RawServer).source;
  return Boolean(source && typeof source === "object" && (source as RawServer).type === "extension");
}

/** What the bridge needs to know about one installed extension. */
export type BridgeExtensionInput = {
  id: string;
  rootDir: string;
  mcpServers: ExtensionMcpServerDeclaration[];
  globallyEnabled: boolean;
  /** False when this app version cannot run it, or its scan is blocked. Its servers are removed. */
  usable: boolean;
  /** Agents whose enabled extensions include this one. */
  agents: string[];
};

export type ReconcileReport = {
  changed: boolean;
  managed: Array<{ name: string; extensionId: string; enabled: boolean; allowedAgents: string[] }>;
  conflicts: Array<{ name: string; extensionId: string }>;
  skipped: Array<{ extensionId: string; server: string; reason: string }>;
};

/**
 * Pure: given the stored server list and the installed extensions, return the list that
 * should be stored. Records the bridge does not own are returned untouched, in place.
 */
export function planManagedServers(
  current: unknown[],
  extensions: BridgeExtensionInput[],
): { next: unknown[]; report: ReconcileReport } {
  const report: ReconcileReport = { changed: false, managed: [], conflicts: [], skipped: [] };
  const operatorNames = new Set(
    current
      .filter((entry) => !isManagedRecord(entry))
      .map((entry) => String((entry as RawServer | null)?.name ?? "").trim())
      .filter(Boolean),
  );
  const existingManaged = new Map<string, RawServer>();
  for (const entry of current) {
    if (isManagedRecord(entry)) existingManaged.set(String((entry as RawServer).name ?? ""), entry as RawServer);
  }

  const desired = new Map<string, RawServer>();
  for (const extension of extensions) {
    if (!extension.usable) continue;
    for (const server of extension.mcpServers) {
      const name = managedServerName(extension.id, server.name);
      if (operatorNames.has(name)) {
        report.conflicts.push({ name, extensionId: extension.id });
        continue;
      }
      const resolved = resolveExtensionMcpServer(extension.rootDir, server);
      if (!resolved.ok) {
        report.skipped.push({ extensionId: extension.id, server: server.name, reason: resolved.error });
        continue;
      }
      const agents = [...new Set(extension.agents)].sort();
      const enabled = extension.globallyEnabled && agents.length > 0;
      const existing = existingManaged.get(name);
      const record: RawServer = {
        name,
        transport: resolved.server.transport,
        ...(resolved.server.transport === "stdio"
          ? { command: resolved.server.command, args: resolved.server.args ?? [] }
          : { url: resolved.server.url }),
        enabled,
        autoConnect: enabled,
        allowedAgents: agents,
        source: {
          type: "extension",
          extensionId: extension.id,
          server: server.name,
          ...(resolved.server.envKeys.length > 0 ? { envKeys: resolved.server.envKeys } : {}),
        },
        // The operator's choices survive; a manifest never supplies these.
        trustTier: existing?.trustTier ?? "low",
        defaultApprovalMode: existing?.defaultApprovalMode ?? "human",
        ...(existing?.tools !== undefined ? { tools: existing.tools } : {}),
        ...(resolved.server.transport === "stdio" && existing?.env !== undefined ? { env: existing.env } : {}),
      };
      desired.set(name, record);
      report.managed.push({ name, extensionId: extension.id, enabled, allowedAgents: agents });
    }
  }

  const next: unknown[] = [];
  const placed = new Set<string>();
  for (const entry of current) {
    if (!isManagedRecord(entry)) {
      next.push(entry);
      continue;
    }
    const name = String((entry as RawServer).name ?? "");
    const replacement = desired.get(name);
    if (replacement && !placed.has(name)) {
      next.push(replacement);
      placed.add(name);
    }
  }
  for (const [name, record] of desired) {
    if (!placed.has(name)) next.push(record);
  }
  report.changed = JSON.stringify(next) !== JSON.stringify(current);
  return { next, report };
}

function collectInputs(catalog: ExtensionCatalogEntry[]): BridgeExtensionInput[] {
  const agents = listAgentsFresh();
  const suspended = suspendedExtensions();
  return catalog
    .filter((entry) => (entry.mcpServers?.length ?? 0) > 0)
    .map((entry) => ({
      id: entry.id,
      rootDir: path.dirname(entry.manifestPath),
      mcpServers: entry.mcpServers ?? [],
      globallyEnabled: isExtensionGloballyEnabled(entry.id) && !suspended.has(entry.id),
      usable: entry.compatibility?.ok !== false && entry.scanStatus !== "blocked",
      agents: agents.filter((agent) => agent.enabledExtensions.includes(entry.id)).map((agent) => agent.id),
    }));
}

/**
 * Bring the managed records in `app_config.mcp_servers` in line with what is installed and
 * enabled. Never throws; a stored list that cannot be read is left exactly as it is.
 */
export function reconcileExtensionMcpServers(): ReconcileReport | null {
  try {
    const db = getSqlite();
    const row = db.prepare("SELECT mcp_servers FROM app_config WHERE id = 'default'").get() as
      | { mcp_servers?: string | null }
      | undefined;
    if (!row) return null;
    let current: unknown[] = [];
    const raw = row.mcp_servers;
    if (raw && raw.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        log.warn("Stored MCP servers are not valid JSON; extension servers were not reconciled");
        return null;
      }
      if (!Array.isArray(parsed)) {
        log.warn("Stored MCP servers are not a list; extension servers were not reconciled");
        return null;
      }
      current = parsed;
    }
    const { next, report } = planManagedServers(current, collectInputs(listInstalledExtensions()));
    if (report.changed) {
      db.prepare("UPDATE app_config SET mcp_servers = ?, updated_at = ? WHERE id = 'default'").run(
        JSON.stringify(next),
        new Date().toISOString(),
      );
    }
    for (const conflict of report.conflicts) {
      log.warn("An MCP server you created already uses an extension server's name; the extension's server was skipped", conflict);
    }
    for (const skipped of report.skipped) {
      log.warn("Extension MCP server skipped", skipped);
    }
    return report;
  } catch (error) {
    log.warn("Extension MCP reconcile failed", { error: String(error) });
    return null;
  }
}
