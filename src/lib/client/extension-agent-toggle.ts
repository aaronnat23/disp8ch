/**
 * Turn an extension on or off for one agent. Used by the Extensions page switch and by the
 * suggestion card in WebChat, so both behave the same.
 *
 * An extension has two gates on the server: it must be on globally, and on for the agent.
 * `/api/agents/skills` still refuses an extension that is off globally. Turning one on for
 * an agent therefore turns it on globally first when needed; if the agent step then fails,
 * the global state is put back, so a failure leaves nothing half done. Turning off only
 * changes the agent.
 */

export type ExtensionToggleResult = { ok: true; turnedOnGlobally: boolean } | { ok: false; error: string };

async function readJson(response: Response): Promise<{ success?: boolean; error?: unknown }> {
  try {
    return (await response.json()) as { success?: boolean; error?: unknown };
  } catch {
    return { success: false, error: `Request failed (${response.status})` };
  }
}

async function setGlobal(extensionId: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> {
  const response = await fetch("/api/extensions", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ extensionId, globallyEnabled: enabled }),
  });
  const json = await readJson(response);
  return json.success ? { ok: true } : { ok: false, error: String(json.error || "Could not change the extension") };
}

export async function setExtensionForAgent(params: {
  extensionId: string;
  agentId: string;
  enabled: boolean;
  /** Whether the extension is on globally right now. */
  globallyEnabled: boolean;
}): Promise<ExtensionToggleResult> {
  const { extensionId, agentId, enabled } = params;
  let turnedOnGlobally = false;
  try {
    if (enabled && !params.globallyEnabled) {
      const global = await setGlobal(extensionId, true);
      if (!global.ok) return { ok: false, error: global.error ?? "Could not turn the extension on" };
      turnedOnGlobally = true;
    }
    const response = await fetch("/api/agents/skills", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId, extensionUpdates: [{ id: extensionId, enabled }] }),
    });
    const json = await readJson(response);
    if (!json.success) {
      if (turnedOnGlobally) await setGlobal(extensionId, false).catch(() => undefined);
      return { ok: false, error: String(json.error || "Could not change the extension for this agent") };
    }
    return { ok: true, turnedOnGlobally };
  } catch (error) {
    if (turnedOnGlobally) await setGlobal(extensionId, false).catch(() => undefined);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
