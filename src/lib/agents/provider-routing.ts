import { AsyncLocalStorage } from "node:async_hooks";
import { normalizeProviderId } from "@/lib/agents/provider-normalization";

export type ProviderApiMode =
  | "anthropic"
  | "google"
  | "openai-chat"
  | "openai-responses";

/**
 * Provider-specific additions to an OpenAI-format chat request.
 *
 * DeepSeek enables thinking by default on every current model, and a request
 * that carries `tools` must then replay `reasoning_content` from earlier turns or
 * the API answers 400. These loops do not replay it, so thinking stays off for
 * all DeepSeek models rather than only the ones known when this was written.
 * `deepseek-reasoner` is the one legacy id that has no such switch.
 *
 * The same DeepSeek models reached through OpenRouter (`deepseek/<id>`) reason by
 * default on most upstream hosts. Reasoning tokens count against `max_tokens`, so a
 * compact answer budget can be spent on reasoning and return empty content. The same
 * policy applies there through OpenRouter's unified `reasoning` switch. Reasoning-only
 * ids (`deepseek-reasoner`, `deepseek-r1*`) keep their default.
 */
export function getOpenAIChatExtraParams(provider: string, modelId: string): Record<string, unknown> {
  const normalizedProvider = normalizeProviderId(provider) ?? provider.trim().toLowerCase();
  const precision = precisionReasoningStorage.getStore() === true;
  if (normalizedProvider === "deepseek" && !/reasoner/i.test(modelId)) {
    return precision ? { thinking: { type: "enabled" } } : { thinking: { type: "disabled" } };
  }
  if (
    normalizedProvider === "openrouter" &&
    /^~?deepseek\//i.test(modelId.trim()) &&
    !/reasoner|(?:^|[\/-])r1(?:$|[-:])/i.test(modelId)
  ) {
    return precision ? { reasoning: { enabled: true, effort: "low" } } : { reasoning: { enabled: false } };
  }
  return {};
}

const precisionReasoningStorage = new AsyncLocalStorage<boolean>();

/**
 * Runs one model call with light reasoning allowed on DeepSeek models, which otherwise keep it off.
 * Only for single no-tool calls where exactness matters more than a few seconds, such as the final
 * answer to an exact repository lookup or count: the reasoning_content replay problem above only
 * applies to tool loops. Callers must leave room in max_tokens, because reasoning counts against it.
 */
export function withPrecisionReasoning<T>(fn: () => Promise<T>): Promise<T> {
  return precisionReasoningStorage.run(true, fn);
}

/** Extra output budget a precision call should add for reasoning tokens. */
export const PRECISION_REASONING_TOKEN_ALLOWANCE = 4000;

function positiveNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Read how many input tokens a provider served from its prompt cache. Each
 * provider reports this under its own field; the shapes are mutually exclusive.
 */
export function readCachedInputTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as Record<string, unknown>;
  const promptDetails = u.prompt_tokens_details as Record<string, unknown> | null | undefined;
  const inputDetails = u.input_tokens_details as Record<string, unknown> | null | undefined;
  return (
    positiveNumber(u.prompt_cache_hit_tokens) || // DeepSeek
    positiveNumber(promptDetails?.cached_tokens) || // OpenAI chat completions
    positiveNumber(inputDetails?.cached_tokens) || // OpenAI responses
    positiveNumber(u.cache_read_input_tokens) || // Anthropic
    positiveNumber(u.cachedContentTokenCount) // Gemini
  );
}

export function normalizeProviderScopedModelId(provider: string, modelId: string): string {
  const normalizedProvider = normalizeProviderId(provider) ?? provider.trim().toLowerCase();
  const trimmed = modelId.trim();
  if (!trimmed) return trimmed;

  const prefixes = [normalizedProvider];
  if (normalizedProvider === "opencode") {
    prefixes.push("opencode-zen");
  }

  for (const prefix of prefixes) {
    const marker = `${prefix}/`;
    if (trimmed.toLowerCase().startsWith(marker)) {
      return trimmed.slice(marker.length);
    }
  }

  return trimmed;
}

export function resolveProviderApiMode(provider: string, modelId: string): ProviderApiMode | null {
  const normalizedProvider = normalizeProviderId(provider) ?? provider.trim().toLowerCase();
  const scopedModelId = normalizeProviderScopedModelId(normalizedProvider, modelId).toLowerCase();

  if (normalizedProvider === "google" || normalizedProvider === "google-gemini-cli") {
    return "google";
  }

  if (normalizedProvider === "opencode-go") {
    if (scopedModelId.startsWith("minimax-")) return "anthropic";
    return "openai-chat";
  }

  if (normalizedProvider === "openai") {
    if (
      scopedModelId.startsWith("gpt-5") ||
      scopedModelId.startsWith("o1") ||
      scopedModelId.startsWith("o3") ||
      scopedModelId.startsWith("codex")
    ) {
      return "openai-responses";
    }
    return "openai-chat";
  }

  if (normalizedProvider === "opencode") {
    if (scopedModelId.startsWith("claude-") || scopedModelId.startsWith("minimax-")) {
      return "anthropic";
    }
    if (scopedModelId.startsWith("gemini-")) return "google";
    if (
      scopedModelId.startsWith("gpt-") ||
      scopedModelId.startsWith("o1") ||
      scopedModelId.startsWith("o3") ||
      scopedModelId.startsWith("codex")
    ) {
      return "openai-responses";
    }
    return "openai-chat";
  }

  return null;
}
