import { isChannelSetupRequest } from "@/lib/channels/router";
import { isBoardTaskMutationRequest, isCrossSurfaceAppMutationRequest } from "@/lib/channels/cross-tab-intent";
import {
  isWorkflowActivationMutationIntent,
  isWorkflowChannelWriteIntent,
  isWorkflowCreateMutationIntent,
  isWorkflowNodeEditMutationIntent,
  isWorkflowScheduleMutationIntent,
} from "@/lib/channels/app-action-eligibility";
import { parseExplicitWorkflowRunRequest } from "@/lib/channels/workflow-run-intent";

export function isExplicitWorkflowRunRequest(raw: string): boolean {
  return parseExplicitWorkflowRunRequest(raw) !== null;
}

/**
 * True when WebChat should hand the turn to the confirmation-gated app-action lane (typed plans for
 * creating, linking, scheduling or editing app objects) before any read-only answer lane.
 */
export function shouldUseWebChatAppActionLane(raw: string): boolean {
  const value = String(raw || "").trim();
  if (!value) return false;
  if (isExplicitWorkflowRunRequest(value)) return true;
  if (isChannelSetupRequest(value)) return true;
  if (isBoardTaskMutationRequest(value)) return true;
  if (isCrossSurfaceAppMutationRequest(value)) return true;
  // Workflow node-config edits ("change a node's prompt/url/model in workflow X") are
  // confirmation-gated structured mutations — route them through the app-action lane.
  if (isWorkflowCreateMutationIntent(value)) return true;
  if (isWorkflowActivationMutationIntent(value)) return true;
  if (isWorkflowChannelWriteIntent(value)) return true;
  if (isWorkflowNodeEditMutationIntent(value)) return true;
  if (isWorkflowScheduleMutationIntent(value)) return true;
  const appSurface =
    /\b(?:org(?:anization)?s?|hierarchy|teams?|crews?|agents?|boards?|tasks?|workflows?|flows?|automations?|channels?|schedules?|cron|goals?|objectives?|milestones?|templates?)\b/i.test(value);
  const writeOrSetup =
    /\b(?:create|generate|make|build|add|connect|schedule|set\s*up|setup|assemble|prepare|configure|improve|fix|optimi[sz]e|put|assign|link|attach|apply|switch|change|update|rename|run|execute|have)\b/i.test(value);
  const peopleDirectedHandoff =
    /\b(?:have|ask|get|run|let)\s+(?:the\s+)?(?:team|council|org(?:anization)?|crew|agents?|analysts?|researchers?)\s+(?:to\s+)?(?:debate|discuss|deliberate|coordinate|route|assign)\b/i.test(value) &&
    /\b(?:record|track|put|create|make|add|save)\b/i.test(value) &&
    /\b(?:decision|verdict|result|output|task|board|handoff)\b/i.test(value);
  const optimizeAppOps =
    /\boptimi[sz]e\b/i.test(value) &&
    /\b(?:workflows?|agents?|boards?|tasks?|org(?:anization)?s?)\b/i.test(value);
  return appSurface && writeOrSetup && (peopleDirectedHandoff || optimizeAppOps || /\b(?:org(?:anization)?|hierarchy|goals?|teams?|crews?)\b/i.test(value));
}
