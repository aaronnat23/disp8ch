import type { UniversalInvestigationPlan } from "@/lib/channels/universal-agentic-planner";
import { isResponseOnlyPlan } from "@/lib/channels/response-only-plan";
import { isRepoFactLookupRequest } from "@/lib/channels/repo-lookup-intent";

export type FinalSynthesisContractType =
  | "repo_audit"
  | "repo_lookup"
  | "web_research"
  | "capability_audit"
  | "workflow_review"
  | "computer_observation"
  | "general";

export type FinalSynthesisContract = {
  type: FinalSynthesisContractType;
  requiredSignals: string[];
  instructions: string;
};

export type FinalSynthesisValidation = {
  ok: boolean;
  missingSignals: string[];
};

/** Internal markers a planner or route may attach. Only these tokens are read from task hints. */
const EXPLICIT_CONTRACT_MARKERS = [
  "capability_state_matrix",
  "repo_direct_evidence",
  "criterion_evidence_matrix",
  "workflow_inventory_review",
  "current_source_evidence",
  "source_category_coverage",
] as const;

/**
 * The markers present in the task hints, as plain tokens. Hint field names and values such as
 * `selectedToolMode` or `mutation_allowed` are internal vocabulary and must never be matched as
 * if the user had written them.
 */
function explicitMarkersFromHints(taskHints?: Record<string, unknown>): string {
  let serialized = "";
  try {
    serialized = JSON.stringify(taskHints ?? {}).toLowerCase();
  } catch {
    serialized = "";
  }
  return EXPLICIT_CONTRACT_MARKERS.filter((marker) => serialized.includes(marker)).join(" ");
}

function textFrom(input: {
  message: string;
  taskHints?: Record<string, unknown>;
  plan?: UniversalInvestigationPlan | null;
}): string {
  // A response-only plan carries boundary wording ("do not claim repository evidence"), not the
  // user's subject, so only the user's request decides the contract then.
  if (isResponseOnlyPlan(input.plan)) {
    return [input.message, explicitMarkersFromHints(input.taskHints)].join("\n");
  }
  return [
    input.message,
    input.plan?.taskSummary ?? "",
    input.plan?.finalAnswerCriteria.join(" ") ?? "",
    input.plan?.dimensions.map((dimension) => `${dimension.id} ${dimension.doneCriteria}`).join(" ") ?? "",
    explicitMarkersFromHints(input.taskHints),
  ].join("\n");
}

const CAPABILITY_STATE_WORDS = /\b(?:implemented|configured|callable|available\s+(?:now|currently)|planned|missing)\b/i;
const CAPABILITY_NOUNS = /\b(?:capabilit|feature|tool|provider|runtime|image|video|mcp|parallel|voice|workflow)\b/i;

// The subject of a capability question must be this app (or the person's own setup), otherwise it is
// research about something else and belongs to the web-research contract.
const SELF_SUBJECT =
  /\b(?:this\s+(?:app|application|system|assistant|workspace|setup|instance|install(?:ation)?)|disp8ch|my\s+(?:setup|app|instance|install(?:ation)?|environment)|can\s+(?:you|it)\b|are\s+you\s+(?:able|capable)|do\s+you\s+(?:support|have)|you\s+(?:currently\s+)?(?:support|have)\b|(?:configured|callable|available|enabled)\s+(?:here|now|right\s+now)|callable\s+now)/i;

// Wording of a request to research or compare things outside this app.
const EXTERNAL_RESEARCH_CUE =
  /\b(?:compare|comparison|versus|vs|alternatives?|official\s+(?:docs?|documentation|sources?)|recommend\s+one|which\s+(?:one\s+)?is\s+(?:better|best)|pros\s+and\s+cons|(?:link|cite)\s+(?:the\s+|your\s+)?(?:sources?|docs?)|release\s+notes|changelog)\b/i;

const REPO_OR_SELF_SCOPE =
  /\b(?:repo|repository|codebase|workspace|src\/|scripts\/|server\/|this\s+(?:app|project|code|system)|disp8ch|my\s+(?:setup|app|files?))\b/i;

/** True when the user's own words ask about this app's capability state. User message only. */
function asksAboutOwnCapabilityState(message: string): boolean {
  if (!CAPABILITY_STATE_WORDS.test(message) || !CAPABILITY_NOUNS.test(message)) return false;
  if (SELF_SUBJECT.test(message)) return true;
  // "is X configured and callable?" is about local setup unless it is clearly a comparison of others.
  return /\b(?:configured|callable)\b/i.test(message) && !EXTERNAL_RESEARCH_CUE.test(message);
}

export function detectSynthesisContract(input: {
  message: string;
  taskHints?: Record<string, unknown>;
  plan?: UniversalInvestigationPlan | null;
}): FinalSynthesisContract {
  const text = textFrom(input);
  const lower = text.toLowerCase();
  const hasWorkflowReview =
    /\bworkflow_inventory_review\b/.test(lower) ||
    (/\b(?:review|audit|inspect|consolidat|cleanup|clean\s+up)\b/i.test(text) &&
      /\bworkflows?\b/i.test(text) &&
      /\b(?:do\s+not|without|don't|dont|read[-\s]?only|no\s+changes?)\b/i.test(text));
  // Capability audit comes from the user's own request about this app, or an explicit plan marker.
  // Plan wording and hint values ("missing", "available", "selectedToolMode") never decide it.
  const hasCapabilityAudit =
    /\bcapability_state_matrix\b/.test(lower) ||
    asksAboutOwnCapabilityState(input.message);
  const planNeedsRepo = Boolean(input.plan?.dimensions.some((dimension) =>
    dimension.evidenceNeeded.includes("repo") || dimension.evidenceNeeded.includes("files"),
  ));
  const hintedRepo = input.taskHints?.likelyNeedsRepo === true;
  const hasRepoAudit =
    planNeedsRepo ||
    hintedRepo ||
    /\b(?:repo_direct_evidence|criterion_evidence_matrix|repository|codebase|workspace|src\/|scripts\/|file-level|release-ready|readiness)\b/i.test(text) ||
    /\b(?:inspect|audit|verify|review)\b[\s\S]{0,120}\b(?:current|existing|this|that)?\s*(?:implementation|tests?)\b/i.test(text) ||
    /\b(?:inspect|audit|verify|review)\b[\s\S]{0,120}\b(?:repo|repository|codebase|implementation|tests?)\b/i.test(text);
  // "Third-party" alone is often part of the subject ("third-party requests began returning 429");
  // only third-party sources, reports or reviews ask for research.
  const hasWebResearch =
    /\b(?:current_source_evidence|source_category_coverage|official\s+(?:docs?|documentation|sources?)|community|third[- ]party\s+(?:sources?|reports?|reviews?|benchmarks?|articles?|comparisons?|evidence|docs?)|latest|current|web|online|source\s+links?|citations?)\b/i.test(text);
  const explicitlyRequestsCapabilityState = asksAboutOwnCapabilityState(input.message);
  // Comparing or researching things outside this app is web research, whatever the plan says.
  const isExternalResearch =
    EXTERNAL_RESEARCH_CUE.test(input.message) &&
    !REPO_OR_SELF_SCOPE.test(input.message) &&
    !SELF_SUBJECT.test(input.message) &&
    !hintedRepo &&
    !planNeedsRepo;
  const isComputerObservation =
    input.taskHints?.originalMode === "computer_use" ||
    (Array.isArray(input.taskHints?.requestedSurfaces) && input.taskHints.requestedSurfaces.includes("computer_use"));

  if (isComputerObservation) {
    return {
      type: "computer_observation",
      requiredSignals: ["direct_answer", "tool_evidence", "verification_state"],
      instructions: buildFinalSynthesisInstructions({ type: "computer_observation" }),
    };
  }

  if (isExternalResearch && !/\bcapability_state_matrix\b/.test(lower)) {
    return {
      type: "web_research",
      requiredSignals: ["direct_answer", "source_categories", "links_or_missing_sources", "unknowns"],
      instructions: buildFinalSynthesisInstructions({ type: "web_research" }),
    };
  }

  if (explicitlyRequestsCapabilityState) {
    return {
      type: "capability_audit",
      requiredSignals: ["implemented", "configured_or_callable", "planned_or_missing", "evidence"],
      instructions: buildFinalSynthesisInstructions({ type: "capability_audit" }),
    };
  }
  if (hasCapabilityAudit) {
    return {
      type: "capability_audit",
      requiredSignals: ["implemented", "configured_or_callable", "planned_or_missing", "evidence"],
      instructions: buildFinalSynthesisInstructions({ type: "capability_audit" }),
    };
  }
  // A direct factual question about the repo gets a lookup answer, not the audit template. It must
  // not need the public web or a code edit, and it must not ask for analysis, planning or comparison.
  if (
    hasRepoAudit &&
    input.taskHints?.likelyNeedsCodeEdit !== true &&
    input.taskHints?.likelyNeedsWeb !== true &&
    isRepoFactLookupRequest(input.message)
  ) {
    return {
      type: "repo_lookup",
      requiredSignals: ["direct_answer", "file_or_no_file_evidence"],
      instructions: buildFinalSynthesisInstructions({ type: "repo_lookup" }),
    };
  }
  if (hasRepoAudit) {
    return {
      type: "repo_audit",
      requiredSignals: ["direct_recommendation", "file_or_no_file_evidence", "proven_inferred_unknown", "next_tests"],
      instructions: buildFinalSynthesisInstructions({ type: "repo_audit" }),
    };
  }
  if (hasWorkflowReview) {
    return {
      type: "workflow_review",
      requiredSignals: ["no_mutation_boundary", "inventory_evidence", "recommendations"],
      instructions: buildFinalSynthesisInstructions({ type: "workflow_review" }),
    };
  }
  if (hasWebResearch && !explicitlyRequestsCapabilityState) {
    return {
      type: "web_research",
      requiredSignals: ["direct_answer", "source_categories", "links_or_missing_sources", "unknowns"],
      instructions: buildFinalSynthesisInstructions({ type: "web_research" }),
    };
  }
  if (hasWebResearch) {
    return {
      type: "web_research",
      requiredSignals: ["direct_answer", "source_categories", "links_or_missing_sources", "unknowns"],
      instructions: buildFinalSynthesisInstructions({ type: "web_research" }),
    };
  }
  return {
    type: "general",
    requiredSignals: ["direct_answer"],
    instructions: buildFinalSynthesisInstructions({ type: "general" }),
  };
}

export function buildFinalSynthesisInstructions(input: { type: FinalSynthesisContractType }): string {
  switch (input.type) {
    case "repo_audit":
      return [
        "Final synthesis contract: repo audit.",
        "The first non-empty line must be a verdict sentence, not a title or table. Start with 'Recommendation:', 'Yes:', 'No:', 'Release-ready:', or 'Not release-ready:'.",
        "Include concrete file paths, function/script names, or say explicitly that file-level evidence was unavailable.",
        "Separate evidence under explicit labels: Proven, Inferred, and Unknown.",
        "List the top residual risks and exact repo-native verification commands/tests.",
        "Prefer a compact evidence table over long prose.",
      ].join("\n");
    case "repo_lookup":
      return [
        "Final synthesis contract: repo lookup.",
        "This is a direct factual question about the repository, not an audit.",
        "The first non-empty line must be the direct answer itself, with the file path and line number(s) that prove it (for example `path/to/file.ts:12-80`). Do not open with a title, a table, or a verdict prefix such as 'Recommendation:'.",
        "Then give a short supporting evidence list: a few bullets of file:line and what each line shows.",
        "Take counts, names, and values exactly from the numbered lines in the read evidence. Count entries from those lines; do not estimate, and do not call a read truncated unless the evidence says lines were not shown.",
        "Write 'Unknown:' only for something the evidence does not contain, and name what is missing.",
        "Do not add risk sections, residual risks, verification commands, or Proven/Inferred headings unless the user asked for them.",
      ].join("\n");
    case "web_research":
      return [
        "Final synthesis contract: web research.",
        "The first non-empty line must be the direct practical answer or recommendation, not a title or table. Start with 'Use:', 'Recommendation:', 'Yes:', or 'No:'.",
        "Label the kind of each source you cite (official/source-of-truth, product/runtime docs, community/third-party) and say where evidence is weak or missing. Do not add a source kind the user excluded, such as third-party posts when they asked for official documentation.",
        "Include visible source URLs when web evidence exists; if an expected source category is missing, say so.",
        "Keep documented facts, your inference or recommendation, and unknowns visibly separate. Use the user's own labels when they name them (for example 'documented facts' and 'recommendation'); otherwise use Proven, Inferred, and Unknown.",
      ].join("\n");
    case "capability_audit":
      return [
        "Final synthesis contract: capability audit.",
        "The first non-empty line must directly answer whether the requested capabilities are usable now. Start with 'Implemented:', 'Configured:', 'Missing:', or 'Recommendation:'.",
        "Use a compact status matrix.",
        "Separate implemented/code exists, configured/callable now, active fallback, and planned/missing.",
        "Cite source/config/app-state evidence. Do not use prior comparison artifacts as runtime proof.",
      ].join("\n");
    case "workflow_review":
      return [
        "Final synthesis contract: read-only workflow review.",
        "Start by saying no workflows were created, edited, run, scheduled, or deleted.",
        "Use live workflow inventory as the evidence basis.",
        "Separate inventory facts from consolidation/cleanup recommendations.",
        "Give concise next actions and tests without applying changes.",
      ].join("\n");
    case "computer_observation":
      return [
        "Final synthesis contract: computer observation.",
        "Answer in at most six short lines unless the user requests detail.",
        "State the observed result first, then the direct UI evidence and any important unknown.",
        "Do not add repository paths, verification commands, recommendations, or generic risk sections.",
        "Treat executed_unverified as dispatched, not completed. Treat an approval boundary as pending, not executed.",
      ].join("\n");
    default:
      return [
        "Final synthesis contract: general.",
        "Answer directly first, cite concrete evidence when available, and state important unknowns plainly.",
        "Keep the final answer concise enough to act on.",
      ].join("\n");
  }
}

/**
 * Whether an answer (research or repository audit) keeps documented facts, its own inference or
 * recommendation, and the unknowns visibly apart, in any wording: "Proven / Inferred / Unknown", "Documented facts /
 * Recommendation / Risks and unknowns", "Confirmed / Likely / Open questions". Each part must be a
 * heading or a labelled line, not a passing word.
 */
export function hasFactInferenceUnknownSeparation(text: string): boolean {
  // A heading, a bold label, or a short "Label:" at the start of a line.
  const label = (words: string) =>
    new RegExp(
      `^\\s*(?:#{1,6}\\s+[^\\n]{0,60}\\b(?:${words})\\b[^\\n]{0,60}$|(?:[-*]\\s+)?\\*\\*[^*\\n]{0,40}\\b(?:${words})\\b[^*\\n]{0,40}\\*\\*|(?:[-*]\\s+)?(?:\\*\\*)?(?:[A-Za-z][A-Za-z /&-]{0,40}\\s)?(?:${words})\\b[A-Za-z /&-]{0,20}:)`,
      "im",
    );
  const facts = label("proven|documented(?:\\s+facts)?|confirmed(?:\\s+facts)?|verified|facts|findings|official\\s+documentation");
  const inference = label("inferred|inference|recommendation|recommended|assessment|verdict|likely");
  const unknowns = label("unknowns?|open\\s+questions|gaps|not\\s+covered|unverified|not\\s+proven|missing\\s+evidence|risks\\s+and\\s+unknowns");
  return facts.test(text) && inference.test(text) && unknowns.test(text);
}

export function validateFinalSynthesisShape(answer: string, contract: FinalSynthesisContract): FinalSynthesisValidation {
  const missingSignals: string[] = [];
  const text = answer || "";
  const lower = text.toLowerCase();
  const hasPath = /\b(?:src|server|scripts|docs|data|app|components|lib)\/[\w./()[\]-]+|\b[\w.-]+\.(?:ts|tsx|js|mjs|md|json)\b/.test(text);
  const saysNoFileEvidence = /\b(?:no|not enough|missing|unavailable|could not)\b[\s\S]{0,80}\b(?:file|repo|source|evidence)\b/i.test(text);
  const hasUrl = /https?:\/\/[^\s)]+/i.test(text);
  const firstLine = text.split(/\n+/).find((line) => line.trim().length > 0)?.trim() ?? "";
  const hasActionDirectOpening = firstLine.length > 0 &&
    !/^(?:sure|here(?:'s| is)|i can|#{1,6}\s|\|)/i.test(firstLine) &&
    /\b(?:yes|no|recommend|recommendation|release-ready|not release-ready|implemented|missing|configured|callable|use|do not use|good enough|not enough|best|current|practical)\b/i.test(firstLine);
  const hasWorkflowNoMutationOpening = firstLine.length > 0 &&
    !/^(?:sure|here(?:'s| is)|i can|#{1,6}\s|\|)/i.test(firstLine) &&
    /\b(?:not\s+(?:created|edited|changed|run|scheduled|deleted|saved)|no\s+workflows?)\b/i.test(firstLine);
  const hasDirectOpening = contract.type === "computer_observation" || contract.type === "repo_lookup"
    ? firstLine.length > 0 && !/^(?:sure|here(?:'s| is)|i can|#{1,6}\s|\|)/i.test(firstLine)
    : contract.type === "general"
    // A general answer has no verdict vocabulary to look for: a plan, summary or brief may open with
    // its title or heading. Only a pleasantry or a bare table row is not an opening.
    ? firstLine.length > 0 && !/^(?:sure|here(?:'s| is)|i can|\|)/i.test(firstLine)
    : contract.type === "workflow_review"
    ? hasActionDirectOpening || hasWorkflowNoMutationOpening
    : hasActionDirectOpening;

  if (!hasDirectOpening) missingSignals.push("direct_answer");

  if (contract.type === "repo_audit") {
    if (!hasDirectOpening) missingSignals.push("direct_recommendation");
    if (!hasPath && !saysNoFileEvidence) missingSignals.push("file_or_no_file_evidence");
    const hasAuditProofLabels = /\bproven\b/i.test(text) && /\binferred\b/i.test(text) && /\bunknown\b/i.test(text);
    if (!hasAuditProofLabels && !hasFactInferenceUnknownSeparation(text)) missingSignals.push("proven_inferred_unknown");
    if (!/\b(?:pnpm\.cmd|npm|tsx|tsc|playwright|test|verify|verification|command)\b/i.test(text)) missingSignals.push("next_tests");
  }

  if (contract.type === "repo_lookup") {
    if (!hasPath && !saysNoFileEvidence) missingSignals.push("file_or_no_file_evidence");
  }

  if (contract.type === "web_research") {
    if (!/\b(?:official|primary|source[- ]of[- ]truth|runtime|documentation|community|third[- ]party|missing|weak)\b/i.test(text)) {
      missingSignals.push("source_categories");
    }
    if (!hasUrl && !/\b(?:source|url|link).{0,60}(?:missing|unavailable|not found|weak)\b/i.test(text)) {
      missingSignals.push("links_or_missing_sources");
    }
    const hasProofLabels = /\bproven\b/i.test(text) && /\binferred\b/i.test(text) && /\bunknown\b/i.test(text);
    if (!hasProofLabels && !hasFactInferenceUnknownSeparation(text)) missingSignals.push("unknowns");
  }

  if (contract.type === "capability_audit") {
    if (!/\bimplemented\b/i.test(text)) missingSignals.push("implemented");
    if (!/\b(?:configured|callable|available now|active|api key|secret|runtime)\b/i.test(text)) missingSignals.push("configured_or_callable");
    if (!/\b(?:planned|missing|not implemented|not configured|not callable|needs?\s+(?:credentials?|configuration)|requires?\s+(?:credentials?|configuration)|fallback|partial|roadmap)\b/i.test(text)) missingSignals.push("planned_or_missing");
    if (!hasPath && !/\bevidence\b/i.test(text)) missingSignals.push("evidence");
  }

  if (contract.type === "workflow_review") {
    if (!/\b(?:not|no)\b[\s\S]{0,80}\b(?:created|edited|changed|run|scheduled|deleted|saved)\b/i.test(text)) {
      missingSignals.push("no_mutation_boundary");
    }
    if (!/\b(?:workflow inventory|workflows?\s+\(|active workflows?|workflow list|live app state)\b/i.test(text)) {
      missingSignals.push("inventory_evidence");
    }
    if (!/\b(?:recommend\w*|consolidat\w*|cleanup|clean up|next action\w*|candidate\w*)\b/i.test(text)) {
      missingSignals.push("recommendations");
    }
  }

  if (contract.type === "computer_observation") {
    if (!/\b(?:observed|window|screen|desktop|browser|approval|blocked|dispatched|verified|status|heading|field|button|app)\b/i.test(text)) {
      missingSignals.push("tool_evidence");
    }
    if (!/\b(?:verified|unverified|unknown|approval|blocked|read-only|read only|observed|not found|could not)\b/i.test(text)) {
      missingSignals.push("verification_state");
    }
  }

  return { ok: missingSignals.length === 0, missingSignals };
}
