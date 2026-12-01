import type { UniversalInvestigationPlan } from "@/lib/channels/universal-agentic-planner";

/**
 * A plan that gathers no evidence: every dimension needs only the user's own context and suggests no
 * tool. Its wording is boundary text ("do not claim repository or external evidence"), so it must
 * not be read as the user asking for a repository audit or web research.
 */
export function isResponseOnlyPlan(plan?: UniversalInvestigationPlan | null): boolean {
  return Boolean(
    plan &&
    plan.dimensions.length > 0 &&
    plan.dimensions.every((dimension) =>
      dimension.evidenceNeeded.every((kind) => kind === "user_context") &&
      (dimension.suggestedTools ?? []).length === 0,
    ),
  );
}
