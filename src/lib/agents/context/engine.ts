import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { getModelContextWindow } from "@/lib/agents/context-windows";
import { compactAnthropicMessages, compactOpenAIMessages, estimateContextTokens } from "./compaction";
import { loadContextPolicy } from "./policy";
import { pruneAnthropicMessages, pruneOpenAIMessages } from "./pruning";
import type { CompactOpts, ContextEngine, ContextPreparationResult, PruningPolicy } from "./types";

const LARGE_CONTEXT_WINDOW = 150_000;
const PRUNE_PRESSURE_RATIO = 0.6;

/**
 * Pruning rewrites earlier messages, which drops evidence the model may still
 * need and invalidates the provider's prompt cache from that point on. On a model
 * with a large window that cost buys nothing until the window is actually filling.
 * Models with a small or unknown window keep pruning eagerly, as they need the room.
 */
function pruningPolicyForPressure(messages: unknown[], policy: PruningPolicy, modelId: string): PruningPolicy {
  const contextWindow = getModelContextWindow(modelId) ?? 0;
  if (contextWindow < LARGE_CONTEXT_WINDOW) return policy;
  if (estimateContextTokens(messages) >= contextWindow * PRUNE_PRESSURE_RATIO) return policy;
  return { ...policy, mode: "off" };
}

class DefaultContextEngine implements ContextEngine {
  async prepareAnthropic(
    messages: Anthropic.MessageParam[],
    opts: CompactOpts,
  ): Promise<ContextPreparationResult<Anthropic.MessageParam>> {
    const policy = await loadContextPolicy(opts.modelId);
    const pruned = pruneAnthropicMessages(messages, pruningPolicyForPressure(messages, policy.pruning, opts.modelId));
    const compacted = await compactAnthropicMessages(pruned.messages, policy.compaction, opts);
    return {
      messages: compacted.messages,
      pruned: pruned.pruned,
      compacted: compacted.compacted,
      compactionFeedback: compacted.compactionFeedback ?? null,
    };
  }

  async prepareOpenAI(
    messages: OpenAI.ChatCompletionMessageParam[],
    opts: CompactOpts,
  ): Promise<ContextPreparationResult<OpenAI.ChatCompletionMessageParam>> {
    const policy = await loadContextPolicy(opts.modelId);
    const pruned = pruneOpenAIMessages(messages, pruningPolicyForPressure(messages, policy.pruning, opts.modelId));
    const compacted = await compactOpenAIMessages(pruned.messages, policy.compaction, opts);
    return {
      messages: compacted.messages,
      pruned: pruned.pruned,
      compacted: compacted.compacted,
      compactionFeedback: compacted.compactionFeedback ?? null,
    };
  }
}

const ENGINE = new DefaultContextEngine();

export function getContextEngine(): ContextEngine {
  return ENGINE;
}
