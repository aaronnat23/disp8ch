import { deleteSecret, resolveSecretValue, upsertSecret } from "@/lib/secrets/store";

/**
 * Credentials for the message channels connected from Settings > Channels.
 *
 * A credential entered in Settings is kept only in the encrypted secret store, and only after the
 * connection succeeded. It is never written into `process.env`, where every child process the app
 * starts (shell tools, CLI agents) would inherit it. A value set in `.env.local` still works as a
 * fallback; a saved value takes precedence over it.
 */
export const CHANNEL_CREDENTIAL_NAMES = {
  telegram: ["TELEGRAM_BOT_TOKEN"],
  discord: ["DISCORD_BOT_TOKEN"],
  slack: ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"],
  bluebubbles: ["BLUEBUBBLES_URL", "BLUEBUBBLES_PASSWORD"],
  teams: ["TEAMS_APP_ID", "TEAMS_APP_PASSWORD"],
} as const;

export type CredentialChannel = keyof typeof CHANNEL_CREDENTIAL_NAMES;

/** The saved credential, else the environment value, else "". */
export function resolveChannelCredential(name: string): string {
  let saved = "";
  try {
    saved = String(resolveSecretValue(name) ?? "").trim();
  } catch {
    saved = "";
  }
  if (saved && saved !== "undefined" && saved !== "null") return saved;
  const fromEnv = String(process.env[name] ?? "").trim();
  return fromEnv === "undefined" || fromEnv === "null" ? "" : fromEnv;
}

/**
 * Saves a channel's credentials to the encrypted store. Returns whether they were saved; a failure
 * (for example no usable encryption key) leaves the live connection running for this session only.
 */
export function saveChannelCredentials(
  channel: CredentialChannel,
  values: Record<string, string>,
): { saved: boolean; error?: string } {
  try {
    for (const name of CHANNEL_CREDENTIAL_NAMES[channel]) {
      const value = String(values[name] ?? "").trim();
      if (!value) throw new Error(`${name} is empty`);
      upsertSecret({ name, value, source: `settings:channels:${channel}` });
    }
    return { saved: true };
  } catch (error) {
    return { saved: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Removes a channel's saved credentials so a disconnected channel does not reconnect on restart. */
export function forgetChannelCredentials(channel: CredentialChannel): void {
  for (const name of CHANNEL_CREDENTIAL_NAMES[channel]) {
    try {
      deleteSecret(name);
    } catch {
      // Nothing saved, or the store is unavailable; the live connection is already stopped.
    }
  }
}
