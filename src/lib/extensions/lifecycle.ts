import path from "node:path";
import { pruneExtensionReferences } from "@/lib/agents/registry";
import {
  getExternalExtensionInstall,
  installExternalExtension,
  listExternalExtensionInstalls,
  uninstallExternalExtension,
  updateExternalExtension,
  type ExternalExtensionInstall,
  type InstallExternalExtensionInput,
} from "@/lib/extensions/installer";
import {
  reconcileExtensionMcpServers,
  resumeExtensionMcpServers,
  suspendExtensionMcpServers,
} from "@/lib/extensions/mcp-bridge";
import { reloadExtensionRuntimeRegistry } from "@/lib/extensions/runtime";
import { buildGlobalExtensionEntries, clearGlobalExtensionState, setGlobalExtensionEnabled } from "@/lib/extensions/state";
import { syncMCPServers } from "@/lib/mcp/registry";

/**
 * Install, update and uninstall in the order that keeps a working version and stops an
 * extension's MCP servers before its folder changes. The extensions API, WebChat and the
 * CLI all go through here.
 */

export type LifecycleOptions = {
  /**
   * Connect and disconnect MCP servers in this process. The server does; the CLI is a
   * separate short-lived process, so it only updates the stored records, which the server
   * applies at its next MCP sync.
   */
  connectServers?: boolean;
};

async function applyServers(options?: LifecycleOptions): Promise<void> {
  if (options?.connectServers === false) {
    reconcileExtensionMcpServers();
    return;
  }
  await syncMCPServers();
}

/** Install a new extension or a new version. A newly installed extension starts off. */
export async function installExtension(
  input: InstallExternalExtensionInput,
  options?: LifecycleOptions,
): Promise<ExternalExtensionInstall> {
  const previousIds = new Set(buildGlobalExtensionEntries().map((entry) => entry.id));
  // The id is only known once the source is read. A reinstall from the same source is the
  // case where servers may be running, so stop the copy installed from that source first.
  const sameSource = findInstallBySource(input.source);
  const installed = await withServersStopped(sameSource?.id ?? null, () => installExternalExtension(input), options);
  if (!previousIds.has(installed.id)) {
    setGlobalExtensionEnabled(installed.id, false);
  }
  await reloadExtensionRuntimeRegistry("reload", installed.id);
  await applyServers(options);
  return installed;
}

function findInstallBySource(source: string): ExternalExtensionInstall | null {
  const wanted = String(source || "").trim();
  if (!wanted) return null;
  const localPath = path.resolve(wanted);
  return (
    listExternalExtensionInstalls().find(
      (install) => install.sourceRef === wanted || (install.installSource === "local" && path.resolve(install.sourceRef) === localPath),
    ) ?? null
  );
}

async function withServersStopped<T>(
  extensionId: string | null,
  operation: () => T,
  options?: LifecycleOptions,
): Promise<T> {
  if (!extensionId) return operation();
  suspendExtensionMcpServers(extensionId);
  try {
    await applyServers(options);
    return operation();
  } finally {
    resumeExtensionMcpServers(extensionId);
  }
}

/** Update from the recorded source. Its MCP servers stop while the folder is replaced. */
export async function updateExtension(
  extensionId: string,
  updateOptions?: { expectedDigest?: string | null },
  options?: LifecycleOptions,
): Promise<ExternalExtensionInstall> {
  const updated = await withServersStopped(
    extensionId,
    () => updateExternalExtension(extensionId, { expectedDigest: updateOptions?.expectedDigest ?? null }),
    options,
  );
  await reloadExtensionRuntimeRegistry("reload", updated.id);
  await applyServers(options);
  return updated;
}

/**
 * Uninstall: take it out of the desired state, sync so its servers stop, delete the folder,
 * then forget its settings and remove it from agents. If the folder cannot be removed, the
 * extension stays installed, turned off.
 */
export async function uninstallExtension(extensionId: string, options?: LifecycleOptions): Promise<boolean> {
  if (!getExternalExtensionInstall(extensionId)) return false;
  setGlobalExtensionEnabled(extensionId, false);
  await reloadExtensionRuntimeRegistry("disable", extensionId);
  const removed = await withServersStopped(extensionId, () => uninstallExternalExtension(extensionId), options);
  if (!removed) {
    await applyServers(options);
    return false;
  }
  clearGlobalExtensionState(extensionId);
  pruneExtensionReferences(extensionId);
  await reloadExtensionRuntimeRegistry("uninstall", extensionId);
  await applyServers(options);
  return true;
}

/** After an agent's extensions, an extension's global switch, or the agent list changes. */
export async function applyExtensionServerChanges(options?: LifecycleOptions): Promise<void> {
  await applyServers(options);
}
