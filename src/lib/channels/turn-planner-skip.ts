import { isBoardTaskMutationRequest, isCrossSurfaceAppMutationRequest } from "@/lib/channels/cross-tab-intent";
import { shouldUseWebChatAppActionLane } from "@/lib/channels/app-action-lane";

/**
 * Why the LLM turn planner is not worth its 2-4 seconds for a turn.
 *
 * The planner's output is read by the app-action lane (through the routing decision) and by the
 * older lanes that only run after an empty answer. A turn that is answered by the fast composition
 * path, or by the agentic runtime, never reads it, so the call is pure latency there.
 *
 * - fast_composition: decided by the broad task classification alone.
 * - agentic_runtime: the agentic routing policy takes the turn and the app-action lane does not.
 *
 * A turn that may create, link, schedule or edit app objects always keeps the planner, because the
 * app-action lane is exactly the consumer that reads it. When the planner is skipped the contract
 * based plan is used, which is what every later lane already receives whenever the planner is off.
 */
export type TurnPlannerSkipReason = "fast_composition" | "agentic_runtime";

export function decideTurnPlannerSkip(input: {
  rawMessage: string;
  /** The broad task classification calls this a fast composition task. */
  fastComposition: boolean;
  /** `decideAgenticRouting(...).agenticRequired` for this message. */
  agenticRequired: boolean;
}): TurnPlannerSkipReason | null {
  const message = input.rawMessage;
  if (
    isCrossSurfaceAppMutationRequest(message) ||
    isBoardTaskMutationRequest(message) ||
    shouldUseWebChatAppActionLane(message)
  ) {
    return null;
  }
  if (input.fastComposition) return "fast_composition";
  if (input.agenticRequired) return "agentic_runtime";
  return null;
}
