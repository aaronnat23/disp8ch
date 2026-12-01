"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { setExtensionForAgent } from "@/lib/client/extension-agent-toggle";

/**
 * A one-time offer, under the latest answer, to turn on an extension the user's message named
 * by product (for example Slack) when it is off for the agent. A UI hint only: it is fetched
 * after the turn ends, changes nothing until clicked, and never sends a chat message or starts
 * a model turn.
 */

type Suggestion = {
  extensionId: string;
  name: string;
  keyword: string;
  agentId: string;
  agentName: string;
  globallyEnabled: boolean;
};

type StoredState = {
  /** Extensions the user said "Not now" to. */
  dismissed: Record<string, true>;
  /** Per chat session: which message each extension's card was shown for. */
  shown: Record<string, Record<string, string>>;
};

const STORAGE_KEY = "disp8ch:extension-suggestions";

/**
 * Cards that were turned on, by session and message. Turning an extension on changes the
 * agent, and the chat page may re-render the message list in response, which remounts this
 * card. Without this it would ask again, get nothing to suggest, and drop its confirmation.
 */
const turnedOn = new Map<string, Suggestion>();
const MAX_SESSIONS_REMEMBERED = 50;

function readState(): StoredState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { dismissed: {}, shown: {} };
    const parsed = JSON.parse(raw) as Partial<StoredState>;
    return {
      dismissed: parsed.dismissed && typeof parsed.dismissed === "object" ? parsed.dismissed : {},
      shown: parsed.shown && typeof parsed.shown === "object" ? parsed.shown : {},
    };
  } catch {
    return { dismissed: {}, shown: {} };
  }
}

function writeState(state: StoredState): void {
  try {
    const sessions = Object.keys(state.shown);
    if (sessions.length > MAX_SESSIONS_REMEMBERED) {
      for (const key of sessions.slice(0, sessions.length - MAX_SESSIONS_REMEMBERED)) delete state.shown[key];
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable; the card then simply shows again later.
  }
}

/**
 * Show at most one card per chat session for each extension: the first message that named it.
 * The same card reappears after a reload, unless it was dismissed.
 */
function claimCard(sessionKey: string, extensionId: string, messageKey: string): boolean {
  const state = readState();
  if (state.dismissed[extensionId]) return false;
  const sessionShown = state.shown[sessionKey] ?? {};
  const owner = sessionShown[extensionId];
  if (owner && owner !== messageKey) return false;
  if (!owner) {
    state.shown[sessionKey] = { ...sessionShown, [extensionId]: messageKey };
    writeState(state);
  }
  return true;
}

function dismiss(extensionId: string): void {
  const state = readState();
  state.dismissed[extensionId] = true;
  writeState(state);
}

export function ExtensionSuggestionCard(props: {
  sessionId: string | null;
  /** The user message that started the finished turn. */
  message: string;
  messageKey: string;
  agentId: string | null;
}) {
  const { sessionId, message, messageKey, agentId } = props;
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  const outcomeKey = `${sessionId ?? "no-session"}:${messageKey}`;

  useEffect(() => {
    setError(null);
    const done = turnedOn.get(outcomeKey);
    if (done) {
      setSuggestion(done);
      setState("done");
      return;
    }
    setSuggestion(null);
    setState("idle");
    if (!message.trim()) return;
    const controller = new AbortController();
    void fetch("/api/extensions/suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, ...(agentId ? { agentId } : {}) }),
      signal: controller.signal,
    })
      .then((response) => response.json())
      .then((json: { success?: boolean; data?: { suggestion?: Suggestion | null } }) => {
        const next = json.success ? json.data?.suggestion ?? null : null;
        if (!next) return;
        if (!claimCard(sessionId ?? "no-session", next.extensionId, messageKey)) return;
        setSuggestion(next);
      })
      .catch(() => {
        // A hint that cannot load simply does not show.
      });
    return () => controller.abort();
  }, [message, messageKey, sessionId, agentId, outcomeKey]);

  if (!suggestion) return null;

  const turnOn = async () => {
    setState("busy");
    setError(null);
    const result = await setExtensionForAgent({
      extensionId: suggestion.extensionId,
      agentId: suggestion.agentId,
      enabled: true,
      globallyEnabled: suggestion.globallyEnabled,
    });
    if (result.ok) {
      turnedOn.set(outcomeKey, suggestion);
      setState("done");
    } else {
      setState("idle");
      setError(result.error);
    }
  };

  return (
    <div className="flex justify-start" data-testid="extension-suggestion">
      <div className="w-full max-w-[86%] space-y-2 border border-border bg-muted/30 px-4 py-3 text-sm">
        {state === "done" ? (
          <p>
            {suggestion.name} is on for {suggestion.agentName}.{" "}
            <span className="text-muted-foreground">Connecting an account is separate.</span>
          </p>
        ) : (
          <>
            <p>
              {suggestion.name} is off for {suggestion.agentName}. Turn it on to give this agent {suggestion.name} guidance and
              status. Connecting an account is separate.
            </p>
            {error ? (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={() => void turnOn()} disabled={state === "busy"}>
                {state === "busy" ? "Turning on..." : "Turn on"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  dismiss(suggestion.extensionId);
                  setSuggestion(null);
                }}
              >
                Not now
              </Button>
              <Link href="/extensions" className="text-xs underline">
                Details
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
