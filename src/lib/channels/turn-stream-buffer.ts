import { getSqlite } from "@/lib/db";

/**
 * Persists the text a turn has streamed so far, so a page reload in the middle of
 * a turn can show it again. Tokens are batched: a write happens when enough text
 * has gathered or after a short delay, whichever comes first.
 *
 * Persistence is best effort. The final turn response is always authoritative.
 */

const STREAM_FLUSH_INTERVAL_MS = 350;
const STREAM_FLUSH_CHARS = 1600;

const turnStreamBuffers = new Map<string, { content: string; timer: ReturnType<typeof setTimeout> | null }>();

/** Write any batched text for the turn and stop its timer. */
export function flushTurnStream(clientTurnId: string): void {
  const entry = turnStreamBuffers.get(clientTurnId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  turnStreamBuffers.delete(clientTurnId);
  if (!entry.content) return;
  try {
    getSqlite()
      .prepare(
        `UPDATE channel_session_turns
         SET stream_content = COALESCE(stream_content, '') || ?, updated_at = ?
         WHERE client_turn_id = ?`,
      )
      .run(entry.content, new Date().toISOString(), clientTurnId);
  } catch {
    // Streaming persistence is best effort; the final turn response is still authoritative.
  }
}

/**
 * Add text to the turn's stream. Batched text is written once it is large enough
 * or after a short delay.
 */
export function appendTurnStream(clientTurnId: string, token: string): void {
  if (!token) return;
  const entry = turnStreamBuffers.get(clientTurnId) ?? { content: "", timer: null };
  entry.content += token;
  turnStreamBuffers.set(clientTurnId, entry);
  if (entry.content.length >= STREAM_FLUSH_CHARS) {
    flushTurnStream(clientTurnId);
    return;
  }
  if (!entry.timer) {
    entry.timer = setTimeout(() => flushTurnStream(clientTurnId), STREAM_FLUSH_INTERVAL_MS);
  }
}

/**
 * Discard everything the turn has streamed, both the batched text and the text
 * already written, for when a better answer is about to replace it. Without
 * clearing what was written, a reload mid-turn would show the old text followed
 * by the new.
 */
export function resetTurnStream(clientTurnId: string): void {
  const entry = turnStreamBuffers.get(clientTurnId);
  if (entry?.timer) clearTimeout(entry.timer);
  turnStreamBuffers.delete(clientTurnId);
  try {
    getSqlite()
      .prepare(
        `UPDATE channel_session_turns
         SET stream_content = '', updated_at = ?
         WHERE client_turn_id = ?`,
      )
      .run(new Date().toISOString(), clientTurnId);
  } catch {
    // Best effort, like every other write here.
  }
}
