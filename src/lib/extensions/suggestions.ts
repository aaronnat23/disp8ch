import { getAgentById, getDefaultAgent } from "@/lib/agents/registry";
import { listInstalledExtensions, type ExtensionCatalogEntry } from "@/lib/extensions/registry";
import { isExtensionGloballyEnabled } from "@/lib/extensions/state";

/**
 * When someone names a product whose extension is off for the agent, WebChat can offer it
 * once. This is a UI hint only: it runs after the turn, changes nothing, calls no model, and
 * never affects routing, prompts or the answer.
 *
 * Only explicit product names count. Extensions declare them as `keywords` in their manifest;
 * generic ids ("backup", "voice") deliberately have none, because they appear in ordinary
 * sentences.
 */

export type ExtensionSuggestion = {
  extensionId: string;
  name: string;
  keyword: string;
  agentId: string;
  agentName: string;
  globallyEnabled: boolean;
};

/** Longer messages are cut before matching; a product name is not hiding at character 4001. */
const MAX_MESSAGE_CHARS = 4000;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole words only, ignoring case: "slack" matches "Slack" but not "slacker". */
export function keywordMatches(message: string, keyword: string): boolean {
  const words = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (words.length === 0) return false;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.join("\\s+")}(?![\\p{L}\\p{N}])`, "iu");
  return pattern.test(message);
}

/** Pure: pick at most one extension to suggest. The longest matching keyword wins. */
export function pickExtensionSuggestion(
  message: string,
  catalog: Array<Pick<ExtensionCatalogEntry, "id" | "name" | "keywords" | "compatibility">>,
  enabledForAgent: ReadonlySet<string>,
): { extensionId: string; name: string; keyword: string } | null {
  const text = String(message || "").slice(0, MAX_MESSAGE_CHARS);
  if (!text.trim()) return null;
  let best: { extensionId: string; name: string; keyword: string } | null = null;
  for (const entry of catalog) {
    if (enabledForAgent.has(entry.id)) continue;
    if (entry.compatibility && !entry.compatibility.ok) continue;
    for (const keyword of entry.keywords ?? []) {
      if (!keywordMatches(text, keyword)) continue;
      if (!best || keyword.length > best.keyword.length) {
        best = { extensionId: entry.id, name: entry.name, keyword };
      }
    }
  }
  return best;
}

export function suggestExtensionForMessage(params: { message: string; agentId?: string | null }): ExtensionSuggestion | null {
  const agent = (params.agentId ? getAgentById(params.agentId) : null) ?? getDefaultAgent();
  const picked = pickExtensionSuggestion(params.message, listInstalledExtensions(), new Set(agent.enabledExtensions));
  if (!picked) return null;
  return {
    ...picked,
    agentId: agent.id,
    agentName: agent.name,
    globallyEnabled: isExtensionGloballyEnabled(picked.extensionId),
  };
}
