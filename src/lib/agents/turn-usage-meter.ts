import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-turn accounting and cancellation, carried through every await of a WebChat turn.
 *
 * An agentic turn makes model calls from many places: the planner, the tool loop, the critic,
 * repairs and the final synthesizer. Only the tool loop reported its tokens, so turns
 * under-reported, and nobody knew how many requests a turn made. Every request now records
 * itself here. A request made outside a meter records nothing.
 *
 * The same scope carries the turn's abort signal, so Stop reaches every model request and
 * every tool start in the turn, including call sites that do not pass a signal themselves.
 */

export type ModelCallRecord = {
  label: string;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  durationMs: number;
  ok: boolean;
};

export type TurnUsage = {
  modelCalls: number;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
  /** Requests per label, for example `callModel`, `streamModel`, `tools:openai`. */
  byLabel: Record<string, number>;
};

type TurnScope = {
  calls: ModelCallRecord[];
  signal?: AbortSignal;
};

const storage = new AsyncLocalStorage<TurnScope>();

function summarize(calls: ModelCallRecord[]): TurnUsage {
  const usage: TurnUsage = { modelCalls: 0, tokensIn: 0, tokensOut: 0, cachedTokens: 0, byLabel: {} };
  for (const call of calls) {
    usage.modelCalls += 1;
    usage.tokensIn += call.tokensIn;
    usage.tokensOut += call.tokensOut;
    usage.cachedTokens += call.cachedTokens;
    usage.byLabel[call.label] = (usage.byLabel[call.label] ?? 0) + 1;
  }
  return usage;
}

/** Run `fn` as one turn: its model requests are counted, and `signal` (if any) can stop it. */
export async function runWithTurnUsageMeter<T>(
  fn: () => Promise<T>,
  options?: { signal?: AbortSignal },
): Promise<{ result: T; usage: TurnUsage }> {
  const scope: TurnScope = { calls: [], signal: options?.signal };
  const result = await storage.run(scope, fn);
  return { result, usage: summarize(scope.calls) };
}

/**
 * Run `fn` with this abort signal in force, keeping the current meter if there is one.
 * Used by code that is handed a signal explicitly (`runAgenticTurn`, the agentic runtime),
 * so every model request and tool start beneath it sees the signal.
 */
export function runWithTurnSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  if (!signal) return fn();
  const current = storage.getStore();
  return storage.run({ calls: current?.calls ?? [], signal }, fn);
}

/**
 * Put `signal` in force for the rest of the current request, without wrapping it in a
 * callback. The WebChat route calls this once it knows the turn, so every model request in
 * the turn sees Stop, whichever path answers it. Async context is per request, so this does
 * not reach other requests.
 */
export function enterTurnSignal(signal: AbortSignal | undefined): void {
  if (!signal) return;
  const current = storage.getStore();
  storage.enterWith({ calls: current?.calls ?? [], signal });
}

/** Record one model request. Outside a turn this does nothing. */
export function recordModelCall(call: {
  label?: string;
  tokensIn?: number;
  tokensOut?: number;
  cachedTokens?: number;
  durationMs?: number;
  ok?: boolean;
}): void {
  const scope = storage.getStore();
  if (!scope) return;
  scope.calls.push({
    label: call.label || "model",
    tokensIn: Math.max(0, Number(call.tokensIn) || 0),
    tokensOut: Math.max(0, Number(call.tokensOut) || 0),
    cachedTokens: Math.max(0, Number(call.cachedTokens) || 0),
    durationMs: Math.max(0, Number(call.durationMs) || 0),
    ok: call.ok !== false,
  });
}

/** Usage so far in the current turn, or null outside one. */
export function getTurnUsage(): TurnUsage | null {
  const scope = storage.getStore();
  return scope ? summarize(scope.calls) : null;
}

/** The current turn's abort signal, if it has one. */
export function getTurnAbortSignal(): AbortSignal | undefined {
  return storage.getStore()?.signal;
}

/** Thrown when a turn was stopped; callers end the turn as cancelled. */
export class TurnCancelledError extends Error {
  constructor(message = "The turn was stopped.") {
    super(message);
    this.name = "TurnCancelledError";
  }
}

/** Stop here if the turn (or the given signal) has been aborted. */
export function throwIfTurnCancelled(signal?: AbortSignal): void {
  const effective = signal ?? getTurnAbortSignal();
  if (effective?.aborted) throw new TurnCancelledError();
}

export function isTurnCancelledError(error: unknown): boolean {
  if (error instanceof TurnCancelledError) return true;
  const name = (error as { name?: unknown } | null)?.name;
  // SDKs report a fired AbortSignal under several names.
  return name === "AbortError" || name === "APIUserAbortError" || (error instanceof Error && /aborted|cancelled by the user/i.test(error.message) && Boolean(getTurnAbortSignal()?.aborted));
}
