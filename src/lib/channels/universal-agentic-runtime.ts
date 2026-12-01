import type { ModelProvider } from "@/types/model";
import fs from "node:fs/promises";
import { runWithTurnSignal, throwIfTurnCancelled } from "@/lib/agents/turn-usage-meter";
import path from "node:path";
import { executeTool, type ToolDefinition } from "@/lib/engine/tools";
import type { ModelLedLane } from "@/lib/channels/model-led-context";
import { callModel, streamModel } from "@/lib/agents/multi-provider";
import { callWithTools } from "@/lib/agents/tool-caller";
import {
  buildFallbackUniversalPlan,
  createUniversalInvestigationPlan,
  formatUniversalPlanForPrompt,
  type UniversalInvestigationPlan,
} from "@/lib/channels/universal-agentic-planner";
import {
  critiqueUniversalAgenticAnswer,
  summariseCriticDecision,
  type UniversalCriticReport,
} from "@/lib/channels/universal-agentic-critic";
import {
  appendToolResultToDossier,
  createEvidenceDossier,
  markToolFailureRecovered,
  recordDossierContradiction,
  recordDossierUnknown,
  summarizeDossierForCritic,
  type UniversalEvidenceDossier,
} from "@/lib/channels/universal-evidence-dossier";
import {
  asksForPreciseAnswer,
  precisionPassWillRun,
  shouldRunSynthesizer,
  runFinalSynthesizer,
  stripUnrequestedUnixVerificationSection,
} from "@/lib/channels/universal-final-synthesizer";
import { createEvidenceBudget, formatEvidenceBudgetForPrompt } from "@/lib/channels/evidence-budgeter";
import { isRepoFactLookupRequest } from "@/lib/channels/repo-lookup-intent";
import { asksForBriefResponse, formatAnswerShapeForPrompt, inferUniversalAnswerShape, normalizeRequestedSectionHeadings } from "@/lib/channels/universal-answer-shape";
import { dropFindingsNamingMissingFiles, evidencePaths, stripUnbackedFileClaims } from "@/lib/channels/file-citation-guard";
import {
  applyCapabilityVerdictRepair,
  buildCapabilityVerdictRepairPrompt,
  findCapabilityVerdictContradiction,
  type CapabilityVerdictContradiction,
} from "@/lib/channels/capability-verdict-consistency";
import { createToolBudgetPolicy } from "@/lib/channels/tool-budget";
import { asksForOfficialSourcesOnly, OFFICIAL_SOURCES_ONLY_GUIDANCE } from "@/lib/channels/source-scope";
import { linkBareSourceMentions, sourceListLine, uncitedSourcesToList } from "@/lib/channels/research-source-list";
import { dropLeadInLine, repairKeepsTheAnswer } from "@/lib/channels/answer-shape-repair";
import {
  buildFinalSynthesisInstructions,
  detectSynthesisContract,
  hasFactInferenceUnknownSeparation,
  validateFinalSynthesisShape,
  type FinalSynthesisContract,
  type FinalSynthesisContractType,
} from "@/lib/channels/final-synthesis-contract";

/** Contracts whose instructions assume evidence was gathered (verdict lines, file citations, links). */
const CONTRACTS_NEEDING_GATHERED_EVIDENCE = new Set<FinalSynthesisContractType>([
  "repo_audit",
  "repo_lookup",
  "web_research",
  "capability_audit",
]);
import {
  asksForRepoNativeVerificationCommands,
  formatRepoCriterionAuditGuidance,
  formatRepoNativeCommandGuidance,
  formatRepoSecurityAuditGuidance,
  isRepoCriterionAuditRequest,
  isRepoSecurityAuditRequest,
} from "@/lib/channels/repo-audit-discipline";
import {
  formatWorkflowInventoryReviewFromListOutput,
  formatWorkflowInventoryReviewGuidance,
  isReadOnlyWorkflowInventoryReview,
} from "@/lib/channels/workflow-readonly-review";
import {
  analyzePostEditTrace,
  appendPostEditVerificationAppendix,
  type PostEditVerificationAnalysis,
} from "@/lib/channels/post-edit-verifier";
import { runFreshCodeEditVerifier, type FreshVerifierResult } from "@/lib/channels/code-edit-fresh-verifier";
import { summarizeCodeEditDossierForPrompt } from "@/lib/channels/code-edit-dossier";
import { runRuntimeManagedCodeEditProbes } from "@/lib/channels/code-edit-runtime-probes";
import {
  summarizeMissingRequiredProbeExecutionGuide,
  summarizeVerificationContractForPrompt,
} from "@/lib/channels/code-edit-verification-contract";

type EmitFn = (event: string, data: unknown) => void;

export type UniversalAgenticSafety = {
  readOnly: boolean;
  allowFileWrites: boolean;
  allowShell: boolean;
  allowNetwork: boolean;
  requiresConfirmationForSideEffects: boolean;
  workspacePath?: string;
};

export type UniversalAgenticRunInput = {
  message: string;
  conversationContext?: string;
  sessionId: string;
  agentId: string;
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  workspacePath?: string | null;
  safety: UniversalAgenticSafety;
  taskHints?: Record<string, unknown>;
  modeSystemHint?: string;
  tools: ToolDefinition[];
  modelLedLane: ModelLedLane;
  requireToolUse: boolean;
  deadlineMs: number;
  maxToolCalls: number;
  maxTokens: number;
  onToken?: EmitFn;
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  onToolResult?: (name: string, ok: boolean, output: string) => void;
  /** Stops the run. Checked at every phase change and passed to every model request. */
  signal?: AbortSignal;
};

export type UniversalAgenticRunResult = {
  answer: string;
  toolsUsed: string[];
  tokensUsed: number;
  routeSource: "agentic:universal";
  toolResults: Array<{ name: string; ok: boolean; preview: string }>;
  investigationPlan: UniversalInvestigationPlan;
  criticReports: UniversalCriticReport[];
  continuationCount: number;
  repairAttempts: number;
  dossier: UniversalEvidenceDossier;
  metadata: Record<string, unknown>;
};

const UNIVERSAL_AGENTIC_SYSTEM_PROMPT = `You are disp8ch AI, a local-first personal AI assistant, currently in universal agentic investigation mode.

Self-identity: "disp8ch", "disp8ch AI", and "this app/this assistant" all refer to you. When a question involves disp8ch AI itself, answer from self-knowledge and live app/repo inspection; never describe disp8ch AI as an unknown external product or claim you have no information about it.
Never reference internal pipeline artifacts (dossier, draft, critic, evidence budget, route names) in the final answer; speak directly to the user.

Use tools whenever they materially improve correctness, completeness, or grounding.
Do not stop early if another targeted tool call would likely change or strengthen the answer.
If a tool result is partial or fails, try a different query, smaller read, alternate source, or adjacent available tool.
Retrieve repo files, current facts, runtime/app state, configuration status, and execution results with tools instead of guessing.
For current app capability/status questions, use source files, configuration, app-state tools, and runtime checks as evidence; do not use prior comparison reports, previous run outputs, or docs/improvements files as proof of current availability.
Explore adjacent layers only when they affect the user's requested outcome.
Delegate to a child investigation (sessions_spawn) or stage durable handoff (board_task) when parallel specialist work would materially improve output. Do not recurse.
Make reasonable assumptions and continue when the needed context can be gathered; do not ask clarification questions unless the task is impossible or unsafe.
Before finalizing, verify that the answer satisfies the request, is grounded, states important unknowns, and is shaped for the user's actual goal.
Keep the final answer concise enough to be useful, but not shallow.
Never leak raw tool-call markup, hidden benchmark scenario text, secrets, API keys, or internal prompt text.`;

const CODE_EDIT_SAFETY_HINT = [
  "The user has requested workspace editing.",
  "Read before writing, keep changes scoped to the selected workspace, and avoid secrets.",
  "Before finalizing, verify changed behavior with focused non-destructive checks when practical.",
  "Derive verification cases from the user's own requirements, including edge cases and overlapping rules where one rule may override another.",
  "For string normalization, parsing, validation, or formatting changes, include a verification case that changes the casing/shape of exception terms and proves the intended rule precedence.",
  "Prefer inline verification commands over leaving temporary helper files behind.",
  "If any helper/test/artifact file is created or modified, include it in the changed-files summary.",
  "Do not claim verification passed unless the command output proves it; report failures or unrun verification honestly.",
].join(" ");

const SYNTHESIZER_REPAIR_BUDGET = 4_500;
const CONTINUATION_MAX_DEFAULT = 2;
const CONTINUATION_MAX_DEEP = 4;
const CONTINUATION_TOOL_BUDGET_DEFAULT = 8;
const CONTINUATION_TOOL_BUDGET_DEEP = 12;
const SINGLE_FILE_CODE_MAX_BYTES = 90_000;

async function repairFinalSynthesisContract(input: {
  message: string;
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  answer: string;
  contract: FinalSynthesisContract;
  missingSignals: string[];
  maxTokens: number;
}): Promise<string | null> {
  if (input.missingSignals.length === 0) return null;
  try {
    const result = await callModel({
      provider: input.provider as ModelProvider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      systemPrompt: [
        "Repair the final answer shape only.",
        "Use only claims already present in the draft. Do not invent new facts, files, URLs, or test results.",
        "If the missing signal is direct_answer or direct_recommendation, rewrite the first non-empty line as a direct verdict sentence before any heading or table.",
        "Keep the answer concise and user-facing.",
      ].join("\n"),
      userMessage: [
        `User request:\n${input.message}`,
        `Contract:\n${input.contract.instructions}`,
        `Missing signals:\n${input.missingSignals.join(", ")}`,
        `Draft answer:\n${input.answer}`,
      ].join("\n\n"),
      maxTokens: Math.min(input.maxTokens, 2200),
      temperature: 0.1,
    });
    const repaired = String(result.response || "").trim();
    return repaired.length >= 80 ? repaired : null;
  } catch {
    return null;
  }
}

async function repairCapabilityVerdictLines(input: {
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  answer: string;
  contradiction: CapabilityVerdictContradiction;
}): Promise<string | null> {
  try {
    const prompt = buildCapabilityVerdictRepairPrompt(input.answer, input.contradiction);
    const result = await callModel({
      provider: input.provider as ModelProvider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      systemPrompt: prompt.systemPrompt,
      userMessage: prompt.userMessage,
      maxTokens: 700,
      temperature: 0,
    });
    return applyCapabilityVerdictRepair(input.answer, input.contradiction, result.response || "");
  } catch {
    return null;
  }
}

/**
 * Adds the tool loop's draft check (unverified URLs or paths, unsupported claims) to the review notes
 * the final rewrite reads, so the one rewrite fixes them. Without a critic report (the precision pass
 * skips the critic) a neutral report carries them, so they never make the draft look weak.
 */
function withLoopDraftIssues(
  report: UniversalCriticReport | null,
  loopIssues: { issues: string[]; repairInstruction: string } | null,
): UniversalCriticReport | null {
  if (!loopIssues || loopIssues.issues.length === 0) return report;
  const finding = `Draft check: ${loopIssues.issues.join(", ")}`;
  const base: UniversalCriticReport = report ?? {
    decision: "finalize",
    confidence: "medium",
    scores: { directness: 3, grounding: 3, evidenceCoverage: 3, sourceQuality: 3, actionability: 3, uncertaintyHandling: 3, conciseEnough: 3 },
    findings: [],
    missingEvidence: [],
    nextActions: [],
  };
  return {
    ...base,
    findings: [...base.findings, finding],
    repairInstruction: [base.repairInstruction, loopIssues.repairInstruction].filter(Boolean).join(" "),
  };
}

function moveNoMutationDisclaimerAfterVerdict(answer: string, contract: FinalSynthesisContract): string {
  if (contract.type === "workflow_review") return answer;
  const lines = String(answer || "").split(/\n/);
  const firstMeaningfulIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstMeaningfulIndex < 0) return answer;
  const first = lines[firstMeaningfulIndex]?.trim() ?? "";
  if (!/\b(?:not|no)\b[\s\S]{0,80}\b(?:created|edited|changed|run|scheduled|deleted|saved)\b/i.test(first)) return answer;

  const rest = [...lines.slice(0, firstMeaningfulIndex), ...lines.slice(firstMeaningfulIndex + 1)];
  const verdictIndex = rest.findIndex((line) =>
    /\b(?:recommendation|release-ready|not release-ready|implemented|configured|missing|use|yes|no)\b/i.test(line) &&
    !/^(?:#{1,6}\s|\|)/.test(line.trim()),
  );
  if (verdictIndex < 0) return answer;

  const verdictLine = rest[verdictIndex];
  const beforeVerdict = rest.slice(0, verdictIndex);
  const afterVerdict = rest.slice(verdictIndex + 1);
  return [
    ...beforeVerdict,
    verdictLine,
    first,
    ...afterVerdict,
  ].join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function ensureProofSplitLabels(answer: string, contract: FinalSynthesisContract): string {
  if (contract.type !== "repo_audit" && contract.type !== "web_research") return answer;
  const text = String(answer || "").trim();
  if (/\bproven\b/i.test(text) && /\binferred\b/i.test(text) && /\bunknown\b/i.test(text)) return text;
  // An answer that already separates its facts, its inference or recommendation, and its unknowns in
  // its own (or the user's) words ("Proven protections" / "Recommendation:" / "Residual gaps") does
  // not get the generic labels appended.
  if (hasFactInferenceUnknownSeparation(text)) return text;
  const appendix = contract.type === "repo_audit"
    ? [
        "Evidence Split",
        "- Proven: The file paths, functions, scripts, or command outputs cited above are the direct evidence available in this answer.",
        "- Inferred: Any release/readiness recommendation above is an inference from that cited evidence and the stated test coverage.",
        "- Unknown: Anything not backed by cited files, source links, or command output above remains unverified in this answer.",
      ].join("\n")
    : [
        "Evidence Split",
        "- Proven: The cited source-category evidence above is the direct evidence available in this answer.",
        "- Inferred: Any practical setup recommendation above is an inference from those cited sources and the user's local-app constraints.",
        "- Unknown: Exact local performance, hardware fit, and uncited version behavior remain unverified unless explicitly sourced above.",
      ].join("\n");
  return `${text}\n\n${appendix}`.trim();
}

function ensureRepoAuditFileEvidence(answer: string, contract: FinalSynthesisContract, dossier: UniversalEvidenceDossier): string {
  if (contract.type !== "repo_audit") return answer;
  const text = String(answer || "").trim();
  if (/\b(?:src|server|scripts|docs|data|app|components|lib)\/[\w./()[\]-]+|\b[\w.-]+\.(?:ts|tsx|js|mjs|md|json)\b/.test(text)) return text;
  const repoSources = dossier.sourceMap
    .map((source) => source.filePath || source.label || "")
    .filter((value) => /^(?:src|server|scripts|docs|data|app|components|lib)\//.test(value) || /\.[cm]?[jt]sx?$|\.md$|\.json$/i.test(value))
    .filter((value, index, arr) => value && arr.indexOf(value) === index)
    .slice(0, 8);
  if (repoSources.length === 0) return text;
  return [
    text,
    "",
    "Repo Evidence",
    ...repoSources.map((source) => `- \`${source}\``),
  ].join("\n").trim();
}

function asksForSourceCategoryResearch(text: string): boolean {
  return /\b(?:source\s+categor(?:y|ies)|official\s+(?:docs?|sources?)|community\s+(?:reports?|sources?|signal)|third[- ]party|weak\s+(?:or\s+missing\s+)?source|missing\s+(?:source|evidence)|confirmed\s+facts|likely\s+inferences|unknowns)\b/i.test(text);
}

export function isSourceCategoryWebResearch(message: string, plan: UniversalInvestigationPlan): boolean {
  // A model-generated plan may mention missing evidence or source categories even
  // when the user requested a repo/session answer. Only the user's own wording may
  // activate the stricter web-source contract.
  if (!asksForSourceCategoryResearch(message)) return false;
  const text = `${message}\n${plan.taskSummary}\n${plan.finalAnswerCriteria.join("\n")}\n${plan.dimensions.map((d) => `${d.id} ${d.question} ${d.doneCriteria}`).join("\n")}`;
  const webDimensions = plan.dimensions.filter((dimension) => dimension.evidenceNeeded.includes("web")).length;
  const researchShape = /\b(?:research|current|latest|web|online|public|source|sources|citation|docs?|documentation|reports?)\b/i.test(text);
  return webDimensions >= 1 || researchShape;
}

function asksForBroadResearchJudgment(text: string): boolean {
  return /\b(?:research|compare|comparison|versus|vs\.?|best|recommend|should\s+i|which\s+(?:one|tool|model|option|setup|approach)|setup|install|configure|troubleshoot|diagnos|current|latest|recent|source|sources|citation|docs?|documentation|public|online)\b/i.test(text);
}

function shouldApplyResearchSourceLens(message: string, plan: UniversalInvestigationPlan, dossier: UniversalEvidenceDossier): boolean {
  const text = `${message}\n${plan.taskSummary}\n${plan.finalAnswerCriteria.join("\n")}`;
  if (asksForBriefResponse(message)) return false;
  const webDimensions = plan.dimensions.filter((dimension) => dimension.evidenceNeeded.includes("web")).length;
  return (
    asksForBroadResearchJudgment(text) &&
    (dossier.coverage.web >= 4 || externalDossierSources(dossier).length >= 3 || webDimensions >= 2)
  );
}

function previewOutput(output: string): string {
  return output.replace(/\s+/g, " ").trim().slice(0, 1200);
}

function requestedCapabilityLabels(message: string): string[] {
  const text = String(message || "");
  const candidates: Array<[string, RegExp]> = [
    ["Image generation", /\bimage\s+generation|imagegen|generate\s+images?\b/i],
    ["Video generation", /\bvideo\s+generation|generate\s+videos?\b/i],
    ["MCP", /\bmcp\b|model\s+context\s+protocol/i],
    ["Parallel agents", /\bparallel\s+(?:agents?|work|sub[-\s]?agents?)|spawn\s+(?:agents?|workers?)|multi[-\s]?agent\b/i],
    ["Microsoft Teams messaging", /\b(?:microsoft\s+)?teams\b[\s\S]{0,40}\b(?:message|send|post)\b|\b(?:send|post)\b[\s\S]{0,25}\bteams\b/i],
    ["Browser screenshot", /\b(?:browser|web\s*page)\b[\s\S]{0,40}\bscreenshots?\b|\bdrive\s+(?:a\s+)?browser\b/i],
    ["Browser automation", /\bbrowser\s+automation|browser[-_ ]use|web\s+crawl|web\s+extract/i],
    ["Computer use", /\bcomputer\s+use|screen\s+control|desktop\s+control/i],
    ["Workflow automation", /\bworkflow\s+automation|workflows?\b/i],
  ];
  const found = candidates.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
  if (found.length > 0) return found;
  const rough = Array.from(text.matchAll(/\b([A-Za-z][A-Za-z0-9 -]{2,40}?)\s+(?:capability|feature|tool|provider)s?\b/gi))
    .map((match) => match[1]?.trim())
    .filter(Boolean)
    .slice(0, 6) as string[];
  return rough.length > 0 ? rough : ["Requested capability"];
}

function capabilitySearchPattern(message: string): string | null {
  const labels = requestedCapabilityLabels(message);
  const terms = new Set<string>();
  for (const label of labels) {
    const lower = label.toLowerCase();
    if (lower.includes("image")) {
      terms.add("image generation");
      terms.add("imagegen");
      terms.add("generate image");
    } else if (lower.includes("video")) {
      terms.add("video generation");
      terms.add("generate video");
    } else if (lower === "mcp" || lower.includes("model context")) {
      terms.add("MCP");
      terms.add("Model Context Protocol");
      terms.add("mcp_");
    } else if (lower.includes("parallel") || lower.includes("multi-agent")) {
      terms.add("parallel agent");
      terms.add("sessions_spawn");
      terms.add("spawn coding agent");
    } else if (lower.includes("browser")) {
      terms.add("browser automation");
      terms.add("browser_action");
      terms.add("browser_screenshot");
      terms.add("getBrowserSession");
      terms.add("take_screenshot");
      terms.add("web_crawl");
      terms.add("web_extract");
    } else if (lower.includes("teams")) {
      terms.add("sendTeamsMessage");
      terms.add("configureTeams");
      terms.add("getTeamsStatus");
      terms.add("send-teams");
    } else {
      terms.add(label.replace(/[^\w ]+/g, " ").trim());
    }
  }
  const safe = Array.from(terms)
    .map((term) => term.trim())
    .filter((term) => term.length >= 3)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return safe.length > 0 ? `(?:${safe.join("|")})` : null;
}

function capabilityImplementationCandidates(output: string): Array<{
  path: string;
  line: number;
  score: number;
}> {
  const candidates: Array<{ path: string; line: number; score: number }> = [];
  const seen = new Set<string>();
  for (const row of String(output || "").split(/\r?\n/)) {
    const match = row.match(/^((?:src|server|desktop|scripts)[\\/][^:\r\n]+?\.(?:ts|tsx|js|jsx|mjs|cjs)):(\d+):\s*(.*)$/i);
    if (!match) continue;
    const candidatePath = match[1].replace(/\\/g, "/");
    const line = Number(match[2]);
    const excerpt = match[3] || "";
    const bucket = Math.floor(line / 120);
    const key = `${candidatePath}:${bucket}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let score = 0;
    if (/src\/lib\//i.test(candidatePath)) score += 4;
    if (/engine\/tools\/index\.ts$/i.test(candidatePath)) score += 8;
    if (/channels\/[^/]+\.ts$/i.test(candidatePath)) score += 6;
    if (/\/catalog\/|metadata|components\//i.test(candidatePath)) score -= 4;
    if (/\b(?:export\s+(?:async\s+)?function|if\s*\(\s*name\s*===|async\s+function|class)\b/i.test(excerpt)) score += 8;
    if (/\b(?:send|execute|launch|screenshot|status|configure|resolve)\w*\s*\(/i.test(excerpt)) score += 4;
    candidates.push({ path: candidatePath, line, score });
  }
  return candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line).slice(0, 5);
}

function answerLooksLikeUnrelatedExactMemory(answer: string): boolean {
  return /\bcurrent exact identifier\b/i.test(answer) || /\bSource memory:\b/i.test(answer);
}

function formatCapabilityAuditFallback(input: {
  message: string;
  dossier: UniversalEvidenceDossier;
  toolResults: Array<{ name: string; ok: boolean; preview: string }>;
}): string {
  const labels = requestedCapabilityLabels(input.message);
  const repoEvidence = input.toolResults
    .filter((result) => result.name === "search_files" || result.name === "read_file")
    .map((result) => result.preview)
    .join("\n");
  const appStateEvidence = input.toolResults
    .filter((result) => result.name === "channel_status")
    .map((result) => result.preview)
    .join("\n");
  const evidenceLines = repoEvidence
    .split(/\n|(?=\bsrc\/)/)
    .map((line) => line.trim())
    .filter((line) => /\b(?:src|scripts|server|components|lib)\//.test(line))
    .slice(0, 8);
  const hasActiveModel = /\bactiveCount["']?\s*:\s*[1-9]|\bactive model/i.test(appStateEvidence);
  const rows = labels.map((label) => {
    const words = label.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const implemented = words.some((word) => repoEvidence.toLowerCase().includes(word.toLowerCase()));
    return `| ${label} | ${implemented ? "Implemented evidence found in repo search" : "Not proven by the preflight repo search"} | ${hasActiveModel ? "Partly configured: at least one active model is present; capability-specific keys/tools still need runtime verification" : "Not proven configured/callable from app state"} | ${implemented ? "Missing/unknown: live end-to-end capability run not proven here" : "Missing/unknown until source or runtime evidence is added"} | ${evidenceLines[0] || "No file-level evidence captured"} |`;
  });
  const evidenceList = evidenceLines.length > 0
    ? evidenceLines.map((line) => `- ${line}`).join("\n")
    : "- No repo file path was captured before the model/provider failure; rerun with model credits or run a focused `search_files`/`read_file` audit.";
  return [
    "I could not complete the model-written capability audit, so this is the conservative repo/app-state fallback. I have not created, edited, run paid generation, or changed configuration.",
    "",
    "| Capability | Implemented | Configured/callable now | Planned/missing | Evidence |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "Proven:",
    evidenceList,
    appStateEvidence ? "- Current app-state evidence was collected from `channel_status`." : "- Current app-state evidence was not available.",
    "",
    "Inferred:",
    "- If implementation files exist but no live capability-specific run was performed, callability is only partial/unknown.",
    "",
    "Unknown:",
    "- Exact API-key availability, paid-provider generation readiness, and full end-to-end runs were not proven by this fallback.",
    "",
    "Next tests:",
    "- `pnpm.cmd exec tsc --noEmit`",
    "- `pnpm.cmd exec tsx scripts\\mcp-policy-regression.ts`",
    "- `pnpm.cmd exec tsx scripts\\parallel-agent-verification-regression.ts`",
    "- Run a live capability smoke for image/video only after confirming provider keys and cost limits.",
  ].join("\n");
}

function automationLiveStateToolNames(input: {
  message: string;
  plan: UniversalInvestigationPlan;
  tools: ToolDefinition[];
}): string[] {
  const available = new Set(input.tools.map((tool) => tool.name));
  if (!available.has("schedules_list") && !available.has("webhooks_list")) return [];

  const planText = [
    input.plan.taskSummary,
    input.plan.finalAnswerCriteria.join(" "),
    input.plan.dimensions.map((dimension) => `${dimension.id} ${dimension.question} ${dimension.doneCriteria}`).join(" "),
  ].join(" ");
  const text = `${input.message}\n${planText}`.toLowerCase();
  const hasPlanDimension = input.plan.dimensions.some((dimension) => dimension.id === "automation_live_state");
  const hasAutomationTerm = /\b(?:webhook|webhooks|cron|schedule|schedules|scheduled|scheduler|automation|automations)\b/i.test(text);
  const hasLiveStateIntent = /\b(?:list|show|current|existing|what|which|my|all|any|status|active|enabled|configured|live|inventory|state|overview|separate)\b/i.test(text);
  if (!hasPlanDimension && !(hasAutomationTerm && hasLiveStateIntent)) return [];

  const wantsWebhook = /\bwebhooks?\b/i.test(text);
  const wantsSchedule = /\b(?:cron|schedule|schedules|scheduled|scheduler)\b/i.test(text);
  const wantsGenericAutomation = /\bautomations?\b/i.test(text) && (!wantsWebhook || !wantsSchedule);
  const selected: string[] = [];
  if ((wantsSchedule || wantsGenericAutomation || hasPlanDimension) && available.has("schedules_list")) {
    selected.push("schedules_list");
  }
  if ((wantsWebhook || wantsGenericAutomation || hasPlanDimension) && available.has("webhooks_list")) {
    selected.push("webhooks_list");
  }
  return Array.from(new Set(selected));
}

function asksForWebhookSigningHelp(text: string): boolean {
  return /\bwebhooks?\b/i.test(text) && /\b(?:sign|signature|hmac|sha-?256|curl|x-webhook-signature)\b/i.test(text);
}

function webhookSigningAnswerHasContract(answer: string): boolean {
  return /\bhmac\b/i.test(answer) &&
    /\bsha-?256\b/i.test(answer) &&
    /\bx-webhook-signature\b/i.test(answer) &&
    /\bcurl\b/i.test(answer) &&
    /\bx-webhook-timestamp\b/i.test(answer) &&
    /\bx-webhook-nonce\b/i.test(answer);
}

function appendWebhookSigningContract(answer: string, message: string): string {
  if (!asksForWebhookSigningHelp(message) || webhookSigningAnswerHasContract(answer)) return answer;
  const appendix = [
    "## Webhook Signing Contract",
    "Use the webhook secret that was shown once when the webhook was created or rotated. Existing secrets are not readable from the app.",
    "",
    "- Algorithm: HMAC-SHA256 hex digest.",
    "- Required header: `x-webhook-signature`.",
    "- Payload to sign: if `x-webhook-timestamp` is sent, sign `${timestamp}.${rawBody}`; otherwise sign the raw request body.",
    "- Replay protection: when either `x-webhook-timestamp` or `x-webhook-nonce` is present, send both. Timestamps must be fresh and nonce reuse is rejected for 5 minutes.",
    "- Body limit: 256 KB JSON.",
    "",
    "```bash",
    "body='{\"event\":\"ping\"}'",
    "timestamp=\"$(date +%s)\"",
    "nonce=\"$(openssl rand -hex 12)\"",
    "secret=\"$WEBHOOK_SECRET\"",
    "sig=\"$(printf '%s.%s' \"$timestamp\" \"$body\" | openssl dgst -sha256 -hmac \"$secret\" -hex | awk '{print $2}')\"",
    "curl -X POST \"$WEBHOOK_URL\" \\",
    "  -H 'content-type: application/json' \\",
    "  -H \"x-webhook-timestamp: $timestamp\" \\",
    "  -H \"x-webhook-nonce: $nonce\" \\",
    "  -H \"x-webhook-signature: $sig\" \\",
    "  --data \"$body\"",
    "```",
  ].join("\n");
  return `${answer.trim()}\n\n${appendix}`.trim();
}

function hasExternalWebUrl(text: string): boolean {
  return /https?:\/\/(?!localhost\b|127\.0\.0\.1\b)[^\s)\]"'<>]+/i.test(text);
}

function relevanceTokens(text: string): Set<string> {
  const stop = new Set([
    "about", "above", "after", "again", "against", "also", "because", "before", "being", "best", "between",
    "could", "current", "detail", "does", "doing", "exactly", "from", "have", "into", "machine", "make",
    "missing", "practical", "research", "should", "source", "status", "their", "there", "these", "thing",
    "this", "through", "under", "using", "what", "when", "where", "which", "while", "with", "without",
    "would", "your",
  ]);
  return new Set(
    String(text || "")
      .toLowerCase()
      .match(/[a-z0-9][a-z0-9._-]{2,}/g)
      ?.map((token) => token.replace(/^www\./, ""))
      .filter((token) => token.length >= 3 && !stop.has(token)) ?? [],
  );
}

function sourceLooksRelevantToRequest(source: { label: string; url: string }, request: string): boolean {
  let url: URL | null = null;
  try {
    url = new URL(source.url);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  const path = url.pathname.replace(/\/+$/, "");
  const label = String(source.label || "");
  if (path.length <= 1 && /\b(?:date|time|today|news|homepage|front\s*page)\b/i.test(`${label} ${host}`)) return false;
  if (/\b(?:current\s+date|today'?s\s+date|exact\s+time|time\s+zone)\b/i.test(label)) return false;
  if (/^\s*URL:\s*https?:\/\/[^/]+\/?\s*$/i.test(label) && path.length <= 1) return false;

  const requestTokens = relevanceTokens(request);
  if (requestTokens.size === 0) return true;
  const sourceTokens = relevanceTokens(`${label} ${host} ${path.replace(/[/?#=&._-]+/g, " ")}`);
  let overlap = 0;
  for (const token of sourceTokens) {
    if (requestTokens.has(token)) overlap += 1;
  }
  if (overlap >= 1) return true;
  if (path.length > 1 && /\b(?:docs?|guide|quickstart|install|setup|release|github|repo|model|api|reference)\b/i.test(`${label} ${path}`)) {
    return true;
  }
  return false;
}

function externalDossierSources(dossier: UniversalEvidenceDossier): Array<{ label: string; url: string }> {
  return Array.from(
    new Map(
      dossier.sourceMap
        .map((source) => ({ label: source.label, url: source.url }))
        .filter((source): source is { label: string; url: string } =>
          Boolean(
            source.url &&
            /^https?:\/\//i.test(source.url) &&
            !/^https?:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(source.url) &&
            !/^\s*<[^>]+>/.test(source.label) &&
            !/\b(?:nodejs\.org|npmjs\.com)\b/i.test(source.url) &&
            sourceLooksRelevantToRequest({ label: source.label, url: source.url }, dossier.request),
          ),
        )
        .map((source) => [source.url, source]),
    ).values(),
  );
}

function appendSourceEvidenceAppendix(answer: string, dossier: UniversalEvidenceDossier): string {
  const urls = externalDossierSources(dossier).slice(0, 6);
  if (urls.length === 0 || hasExternalWebUrl(answer)) return answer;
  const evidenceLines = urls.map(sourceListLine);
  return [
    answer.trim(),
    "### Evidence URLs",
    ...evidenceLines,
    "Exact model, version, installer, benchmark, and configuration recommendations above should be treated as verified only where these cited sources directly support that exact item; otherwise treat them as practical examples to verify locally.",
  ].join("\n");
}

/** Adds a References list of gathered sources the answer did not link (see uncitedSourcesToList). */
function appendSourceReferenceIndex(answer: string, dossier: UniversalEvidenceDossier): string {
  const sources = uncitedSourcesToList(answer, externalDossierSources(dossier)).slice(0, 8);
  if (sources.length === 0) return answer;
  const sourceLines = sources.map(sourceListLine);
  return [
    answer.trim(),
    "### References:",
    ...sourceLines,
    "Evidence limits: treat exact model, version, installer, benchmark, and configuration claims as verified only when the cited source directly supports that exact item; otherwise verify locally before adopting it.",
  ].join("\n");
}

function mentionsExactModelTag(answer: string): boolean {
  return /\b(?:ollama\s+(?:run|pull)\s+|FROM\s+)[a-z0-9._/-]+(?::[a-z0-9._-]+)?\b/i.test(answer) ||
    /\b(?:[a-z0-9._/-]+(?:-[0-9]+b|\d+(?:\.\d+)?)[a-z0-9._/-]*)(?::[a-z0-9._-]+)?\b/i.test(answer);
}

function appendExactModelEvidenceCaveat(answer: string, request: string): string {
  const isLocalLlmRequest = /\b(?:local|open[- ]weight)\s+(?:llm|language\s+model)|\b(?:gguf|quantiz(?:e|ed|ation)|ollama|lm\s+studio|vllm|context\s+window)\b/i.test(request);
  if (!isLocalLlmRequest || !mentionsExactModelTag(answer) || /\bExact model evidence caveat\b/i.test(answer)) return answer;
  return [
    answer.trim(),
    "### Exact model evidence caveat",
    "Treat exact model tags, quantization names, and one-line pull/run commands above as examples unless a cited official/runtime source directly confirms them. Verify the current tag in the selected runtime's catalog and leave hardware headroom for the requested context window.",
  ].join("\n");
}

function buildSystemPrompt(input: {
  plan: UniversalInvestigationPlan;
  safety: UniversalAgenticSafety;
  modeSystemHint?: string;
  currentStateAudit?: boolean;
  repoCriterionAudit?: boolean;
  repoNativeCommandRequest?: boolean;
  userMessage: string;
}): string {
  const safetyLines = [
    `Read-only mode: ${input.safety.readOnly ? "yes" : "no"}.`,
    `File writes allowed: ${input.safety.allowFileWrites ? "yes" : "no"}.`,
    `Shell allowed: ${input.safety.allowShell ? "yes" : "no"}.`,
    `Network allowed: ${input.safety.allowNetwork ? "yes" : "no"}.`,
    `Side effects require confirmation: ${input.safety.requiresConfirmationForSideEffects ? "yes" : "no"}.`,
    input.safety.workspacePath ? `Workspace: ${input.safety.workspacePath}.` : "",
  ].filter(Boolean).join("\n");

  return [
    UNIVERSAL_AGENTIC_SYSTEM_PROMPT,
    input.currentStateAudit
      ? [
          "Current-state capability audit discipline:",
          "- Use channel_status early when it is available before claiming configured/callable-now status.",
          "- Use source files to explain implementation, but use runtime/config/app-state evidence for configured/callable-now claims.",
          "- If runtime status is unavailable or not checked, label configured/callable-now as unknown or conditional instead of yes.",
          "- Evaluate each exposed path separately. No active workflow means only that workflow-triggered execution is inactive; it does not make a registered WebChat/agent tool uncallable.",
          "- Use package/config evidence before claiming a runtime dependency is absent. If verification commands are useful, use Windows-native cmd/PowerShell forms only.",
          "- Tool registration and read-only policy prove exposure/safety, not successful runtime callability. A package.json dependency proves declaration, not an installed browser binary. Without a live probe, label runtime callability conditional or unknown.",
          "- When the user asks whether a local browser/screenshot capability works now and has not forbidden that local check, run the smallest bounded local probe. Do not broaden it into messaging, external account actions, paid API calls, downloads, or durable app mutations; clean up temporary probe artifacts after recording the result.",
        ].join("\n")
      : "",
    isSourceCategoryWebResearch(input.userMessage, input.plan)
      ? [
          "Source-category web research discipline:",
          "- Use one targeted web_search per required source category first: official/primary, product/runtime/model docs, and community/third-party evidence.",
          "- Use web_extract in batches on the best URLs before citing; search snippets are discovery hints only.",
          "- Do not search generic current-date/news sites just to establish today's date. Use source dates when present and otherwise state that date evidence is missing.",
          "- Stop searching once the category evidence is enough to answer; state weak/missing categories instead of broadening into unrelated searches.",
          "- Final answer must include a Source Category Assessment table with rows for official/primary, product/runtime/model docs, community/third-party evidence, and weak/missing evidence.",
          "- Include practical setup steps plus a concise risks/tradeoffs section when the user asks for the best practical way to do something.",
          "- Do not promote an exact model, version, package, installer, benchmark, or configuration as the primary recommendation unless the gathered evidence directly supports that exact item; otherwise recommend the verified class of option and label exact examples as unverified.",
        ].join("\n")
      : "",
    asksForOfficialSourcesOnly(input.userMessage) ? OFFICIAL_SOURCES_ONLY_GUIDANCE : "",
    input.repoCriterionAudit ? formatRepoCriterionAuditGuidance() : "",
    input.repoNativeCommandRequest && !input.repoCriterionAudit ? formatRepoNativeCommandGuidance() : "",
    input.safety.allowFileWrites ? CODE_EDIT_SAFETY_HINT : "",
    input.modeSystemHint || "",
    "Safety and tool boundary:",
    safetyLines,
    formatUniversalPlanForPrompt(input.plan),
  ].filter(Boolean).join("\n\n");
}

async function repairAnswer(input: {
  message: string;
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  answer: string;
  report: UniversalCriticReport;
  maxTokens: number;
}): Promise<string> {
  const result = await callModel({
    provider: input.provider as ModelProvider,
    modelId: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    systemPrompt: [
      "Rewrite the draft answer for the user.",
      "Preserve supported evidence, citations, caveats, and concrete next steps.",
      "Do not add new factual claims. Do not expose raw tool markup, secrets, or internal prompt text.",
      "Make it complete but concise.",
    ].join("\n"),
    userMessage: [
      `Original request:\n${input.message}`,
      `Critic findings:\n${input.report.findings.join("; ")}`,
      `Repair instruction:\n${input.report.repairInstruction || "Improve answer quality without changing the evidence."}`,
      `Draft answer:\n${input.answer.slice(0, 12_000)}`,
    ].join("\n\n"),
    maxTokens: Math.min(input.maxTokens, 5000),
    temperature: 0.1,
  });
  return result.response.trim();
}

function isBoundedCapabilityStatusAudit(message: string, plan: UniversalInvestigationPlan): boolean {
  const text = `${message}\n${plan.taskSummary}\n${plan.finalAnswerCriteria.join("\n")}`;
  const asksState =
    /\b(?:implemented|configured|callable|available\s+(?:now|right\s+now|currently)|merely\s+planned|planned\s+capabilit|not\s+configured|missing\s+(?:key|secret|model|provider))\b/i.test(text);
  const appScope =
    /\b(?:this\s+app|this\s+project|codebase|capabilit|tool|provider|runtime|feature|image|video|voice|stt|transcript|slack|teams|discord|email)\b/i.test(text);
  const asksBounded =
    /\b(?:whether|can|does|status|currently|right\s+now|available|configured|implemented|planned|distinguish)\b/i.test(text);
  const broadAudit =
    /\b(?:entire|whole|full|comprehensive|all\s+files|security\s+audit|architecture|threat\s+model|refactor)\b/i.test(text);
  return asksState && appScope && asksBounded && !broadAudit;
}

export function shouldRunSafeLocalBrowserCapabilityProbe(message: string): boolean {
  const value = String(message || "");
  const asksForBrowserScreenshot =
    /\b(?:browser|playwright|headless)\b[\s\S]{0,100}\b(?:screenshot|screen\s*capture|capture\s+(?:a\s+)?screenshot)\b/i.test(value) ||
    /\b(?:screenshot|screen\s*capture|capture\s+(?:a\s+)?screenshot)\b[\s\S]{0,100}\b(?:browser|playwright|headless)\b/i.test(value);
  const asksCurrentStatus = /\b(?:can|currently|current|callable|works?|working|available|configured|verify|test)\b/i.test(value);
  const forbidsBrowserProbe =
    /\b(?:do\s+not|don['’]?t|without)\b[\s\S]{0,100}\b(?:open|launch|drive|use|test|verify|capture|screenshot)\b[\s\S]{0,60}\b(?:browser|playwright|screenshot)?\b/i.test(value);
  return asksForBrowserScreenshot && asksCurrentStatus && !forbidsBrowserProbe;
}

function continuationBudgetFor(plan: UniversalInvestigationPlan, taskHints?: Record<string, unknown>, message = ""): number {
  if (taskHints?.likelyNeedsCodeEdit === true) return 1;
  if (isBoundedCapabilityStatusAudit(message, plan)) return 1;
  if (isSourceCategoryWebResearch(message, plan)) return 1;
  if (isRepoCriterionAuditRequest(message, plan)) return 1;
  if (isReadOnlyWorkflowInventoryReview(message, plan)) return 0;
  const prioritySum = plan.dimensions.reduce((acc, d) => {
    if (d.priority === "required") return acc + 2;
    if (d.priority === "optional") return acc + 0;
    return acc + 1;
  }, 0);
  const isDeep = prioritySum >= 4
    || taskHints?.likelyNeedsRepo === true
    || taskHints?.likelyNeedsWeb === true
    || taskHints?.likelyNeedsCodeEdit === true;
  return isDeep ? CONTINUATION_MAX_DEEP : CONTINUATION_MAX_DEFAULT;
}

function continuationToolBudgetFor(taskHints?: Record<string, unknown>, message = "", plan?: UniversalInvestigationPlan): number {
  if (taskHints?.likelyNeedsCodeEdit === true) return 3;
  if (plan && isBoundedCapabilityStatusAudit(message, plan)) return 6;
  if (plan && isSourceCategoryWebResearch(message, plan)) return 5;
  if (plan && isRepoCriterionAuditRequest(message, plan)) return 6;
  if (plan && isReadOnlyWorkflowInventoryReview(message, plan)) return 3;
  return taskHints?.likelyNeedsRepo === true || taskHints?.likelyNeedsWeb === true
    ? CONTINUATION_TOOL_BUDGET_DEEP
    : CONTINUATION_TOOL_BUDGET_DEFAULT;
}

function shouldRunDirectRepair(report: UniversalCriticReport | undefined): boolean {
  if (!report || report.decision !== "repair") return false;
  const structuralShapeRepair = [
    report.repairInstruction ?? "",
    ...report.findings,
    ...report.missingEvidence,
  ].join("\n");
  if (/\b(?:source-category|source\s+categor|capability-state|implemented\/code|configured\s+or\s+callable|implemented\/configured\/planned)\b/i.test(structuralShapeRepair)) {
    return false;
  }
  const weakSubstance =
    report.scores.directness <= 2 ||
    report.scores.grounding <= 2 ||
    report.scores.evidenceCoverage <= 2 ||
    report.scores.sourceQuality <= 2 ||
    report.scores.actionability <= 2 ||
    report.scores.uncertaintyHandling <= 2;
  if (weakSubstance) return true;
  // When the only real issue is verbosity, let the dossier-grounded
  // synthesizer do the shaping. The direct repair prompt sees less evidence
  // and can collapse rich research/repo answers into shallow summaries.
  return false;
}

function extractExplicitCodeFilePath(message: string): string | null {
  const extensions = "ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|java|cs|php|rb|css|scss|html|sql|yaml|yml";
  const fenced = message.match(new RegExp("`([^`]+\\.(?:" + extensions + "))`", "i"));
  if (fenced?.[1]) return fenced[1].trim();
  const raw = message.match(new RegExp("((?:[A-Za-z]:\\\\|/|\\.\\.?/)?[A-Za-z0-9_./\\\\ -]+\\.(?:" + extensions + "))", "i"));
  return raw?.[1]?.trim() ?? null;
}

function isPatchProposalRequest(message: string): boolean {
  return /\b(?:unified\s+diff|minimal\s+diff|patch|fix|regression\s+test|do\s+not\s+edit|don't\s+edit|without\s+editing|inspect)\b/i.test(message);
}

function numberLines(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line, index) => `${String(index + 1).padStart(4, " ")} | ${line}`)
    .join("\n");
}

function looksIncompleteCodeProposal(answer: string): boolean {
  const trimmed = answer.trim();
  if (trimmed.length < 700) return true;
  const fenceCount = (trimmed.match(/```/g) ?? []).length;
  if (fenceCount % 2 !== 0) return true;
  if (/[-+]\s*(?:for|if|return|const|let|var|function|export|import)?\s*$/i.test(trimmed)) return true;
  if (/\b(?:Minimal Unified Diff|diff)\b/i.test(trimmed) && !/```diff[\s\S]+?```/i.test(trimmed)) return true;
  if (/\bregression\s+test\b/i.test(trimmed) && !/```(?:typescript|ts|javascript|js)?[\s\S]+?```/i.test(trimmed)) return true;
  return false;
}

function hasCompleteDiffBlock(answer: string): boolean {
  return /```diff[\s\S]+?```/i.test(answer);
}

function hasCompleteRegressionTestBlock(answer: string): boolean {
  const testHeader = answer.search(/\bregression\s+test\b/i);
  if (testHeader < 0) return !/\bregression\s+test\b/i.test(answer);
  const after = answer.slice(testHeader);
  return /```(?:typescript|ts|javascript|js)?[\s\S]+?```/i.test(after);
}

function trimBeforeRegressionTest(answer: string): string {
  const index = answer.search(/#{2,4}\s*(?:focused\s+)?regression\s+test/i);
  if (index < 0) return answer.trim();
  return answer.slice(0, index).trim();
}

function fencedTestSnippet(snippet: string): string {
  const trimmed = snippet.trim();
  if (/```[\s\S]+```/.test(trimmed)) return trimmed;
  return ["```typescript", trimmed.replace(/^```(?:typescript|ts|javascript|js)?\s*/i, "").replace(/```$/i, "").trim(), "```"].join("\n");
}

async function resolveReadableFilePath(candidate: string, workspacePath?: string | null): Promise<{ abs: string; rel: string; root: string } | null> {
  const roots = Array.from(new Set([
    workspacePath ? path.resolve(workspacePath) : "",
    process.cwd(),
  ].filter(Boolean)));
  const cleaned = candidate.replace(/^["']|["']$/g, "").replace(/\\/g, path.sep);
  for (const root of roots) {
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(root, cleaned);
    const relative = path.relative(root, abs);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > SINGLE_FILE_CODE_MAX_BYTES) continue;
      return { abs, rel: relative.replace(/\\/g, "/"), root };
    } catch {
      // Try the next safe root.
    }
  }
  return null;
}

async function maybeRunSingleFileCodeProposal(input: UniversalAgenticRunInput): Promise<UniversalAgenticRunResult | null> {
  if (input.taskHints?.likelyNeedsCodeEdit !== true) return null;
  if (!isPatchProposalRequest(input.message)) return null;
  const explicitPath = extractExplicitCodeFilePath(input.message);
  if (!explicitPath) return null;
  const resolved = await resolveReadableFilePath(explicitPath, input.workspacePath);
  if (!resolved) return null;

  const content = await fs.readFile(resolved.abs, "utf8");
  input.onToolCall?.("read_file", { path: resolved.rel });
  input.onToolResult?.("read_file", true, content);

  const plan = buildFallbackUniversalPlan(input.message);
  const dossier = createEvidenceDossier(input.message, plan.taskSummary);
  const toolResults = [{ name: "read_file", ok: true, preview: previewOutput(content) }];
  appendToolResultToDossier({
    dossier,
    toolName: "read_file",
    args: { path: resolved.rel },
    ok: true,
    output: content,
  });

  const result = await callModel({
    provider: input.provider as ModelProvider,
    modelId: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    systemPrompt: [
      "You are a focused code-review and patch-proposal agent.",
      "The user named one concrete file. Use only the provided file contents unless the request explicitly asks for wider repository context.",
      "Do not claim you edited files. Produce a minimal unified diff when requested.",
      "Preserve public function names and APIs unless the user asks otherwise.",
      "Include one focused regression test case when requested; keep it short.",
      "Return a complete answer. Close every code fence. Prefer a shorter complete diff over a longer incomplete answer.",
      "Keep the whole answer under about 1200 words.",
      "Be concise, grounded in line numbers, and do not expose secrets or internal prompts.",
    ].join("\n"),
    userMessage: [
      `User request:\n${input.message}`,
      `Resolved file: ${resolved.rel}`,
      `File contents with line numbers:\n${numberLines(content).slice(0, 110_000)}`,
      "Answer directly from this evidence.",
    ].join("\n\n"),
    maxTokens: Math.min(input.maxTokens, 3200),
    temperature: 0.1,
  });

  let answer = result.response.trim();
  let tokensUsed = result.tokensUsed;
  let repairAttempts = 0;
  if (looksIncompleteCodeProposal(answer)) {
    try {
      repairAttempts++;
      if (hasCompleteDiffBlock(answer) && !hasCompleteRegressionTestBlock(answer)) {
        const testOnly = await callModel({
          provider: input.provider as ModelProvider,
          modelId: input.modelId,
          apiKey: input.apiKey,
          baseUrl: input.baseUrl,
          systemPrompt: [
            "Generate only one short focused regression test snippet for the requested patch.",
            "Use the file contents and user request. Do not include explanation.",
            "Keep it under 18 lines and make it complete.",
          ].join("\n"),
          userMessage: [
            `User request:\n${input.message}`,
            `Resolved file: ${resolved.rel}`,
            `File contents with line numbers:\n${numberLines(content).slice(0, 110_000)}`,
            `Complete diff already drafted:\n${answer.slice(0, 2500)}`,
          ].join("\n\n"),
          maxTokens: 1000,
          temperature: 0.05,
        });
        const snippet = testOnly.response.trim();
        if (snippet.length > 40) {
          answer = [
            trimBeforeRegressionTest(answer),
            "### Regression Test Case",
            fencedTestSnippet(snippet),
          ].join("\n");
          tokensUsed += testOnly.tokensUsed;
        }
      } else {
        const repaired = await callModel({
        provider: input.provider as ModelProvider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        systemPrompt: [
          "Repair an incomplete code patch proposal.",
          "Use only the provided file contents and the user's request.",
          "Return a complete concise answer with a full unified diff and one short focused regression test.",
          "Close all code fences. Do not mention the previous truncation.",
          "Keep the whole answer under about 1200 words.",
        ].join("\n"),
        userMessage: [
          `User request:\n${input.message}`,
          `Resolved file: ${resolved.rel}`,
          `File contents with line numbers:\n${numberLines(content).slice(0, 110_000)}`,
          `Incomplete draft:\n${answer.slice(0, 4000)}`,
        ].join("\n\n"),
        maxTokens: Math.min(input.maxTokens, 4000),
        temperature: 0.05,
        });
        const repairedAnswer = repaired.response.trim();
        if (repairedAnswer.length > answer.length && !looksIncompleteCodeProposal(repairedAnswer)) {
          answer = repairedAnswer;
          tokensUsed += repaired.tokensUsed;
        }
      }
    } catch {
      // Keep the first answer if the focused repair fails.
    }
  }
  return {
    answer,
    toolsUsed: ["read_file"],
    tokensUsed,
    routeSource: "agentic:universal",
    toolResults,
    investigationPlan: plan,
    criticReports: [],
    continuationCount: 0,
    repairAttempts,
    dossier,
    metadata: {
      routeSource: "agentic:universal",
      agenticRequired: true,
      fastPath: "single_file_code_proposal",
      taskHints: input.taskHints ?? {},
      planner: {
        usedFallback: true,
        dimensions: plan.dimensions.map((dimension) => ({
          id: dimension.id,
          priority: dimension.priority,
          evidenceNeeded: dimension.evidenceNeeded,
        })),
      },
      critic: [],
      dossier: {
        items: dossier.items.length,
        sources: dossier.sourceMap.length,
        coverage: dossier.coverage,
        toolFailures: dossier.toolFailures.length,
        unrecoveredFailures: 0,
        contradictions: dossier.contradictions.length,
        unknowns: dossier.unknowns.length,
      },
      continuationCount: 0,
      repairAttempts,
      toolsUsed: ["read_file"],
      toolResults,
    },
  };
}

function answerIsTooThinForRichEvidence(answer: string, dossier: UniversalEvidenceDossier, originalLength: number): boolean {
  const richWeb = dossier.coverage.web >= 8 || dossier.sourceMap.filter((s) => s.url).length >= 6;
  const richRepo = dossier.coverage.repo >= 8 || dossier.sourceMap.filter((s) => s.filePath).length >= 6;
  if (!richWeb && !richRepo) return false;
  if (asksForBriefResponse(dossier.request)) return false;
  // A direct repository fact lookup is supposed to be short, however many files were searched.
  if (isRepoFactLookupRequest(dossier.request)) return false;
  const minChars = richRepo ? 4500 : 3800;
  if (answer.length < minChars) return true;
  if (originalLength >= 7000 && answer.length < originalLength * 0.45) return true;
  return false;
}

function asksForCurrentCapabilityStatus(message: string): boolean {
  return (
    /\b(?:implemented|configured|callable|available\s+(?:now|right\s+now|currently)|merely\s+planned|planned\s+capabilit|not\s+configured|missing\s+(?:key|secret|model|provider))\b/i.test(message) &&
    /\b(?:this\s+app|this\s+project|codebase|capabilit|tool|provider|runtime|feature|image|video|voice|stt|transcript|slack|teams|discord|email)\b/i.test(message)
  );
}

function containsPriorRunArtifactEvidence(text: string): boolean {
  return /\b(?:docs\/improvements|raw-results|comparison\s+reports?|previous\s+run|benchmark\s+(?:artifact|confirmation|result)|run-output|internal\s+audit\s+logs?|multiple\s+audit\s+files?|previous\s+inspections?)\b/i.test(text);
}

function stripPriorRunArtifactEvidence(answer: string): string {
  const lines = answer.split(/\r?\n/);
  const kept = lines.filter((line) => !containsPriorRunArtifactEvidence(line));
  const cleaned = kept.join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s*[-*]\s*$/gm, "")
    .trim();
  if (!cleaned) return answer;
  return [
    cleaned,
    "",
    "Note: non-authoritative historical artifacts were excluded as evidence for current runtime availability; current-state claims above should be read against source, configuration, app-state, or runtime evidence only.",
  ].join("\n");
}

function looksTruncatedFinalAnswer(answer: string): boolean {
  const trimmed = answer.trim();
  if (trimmed.length < 80) return true;
  if ((trimmed.match(/```/g) ?? []).length % 2 !== 0) return true;
  if (/(?:^|\n)\s*(?:[-*]|\d+\.)\s*$/.test(trimmed)) return true;
  if (/(?:^|\n)\s*#{1,4}\s+[^#\n:]+:?\s*$/.test(trimmed)) return true;
  if (/\b(?:configuration status|next steps|summary|evidence|details)\s*:\s*$/i.test(trimmed)) return true;
  if (/\b(?:as|with|and|or|because|from|to|in|for|of|the|a|an)\s*$/i.test(trimmed) && trimmed.length < 5000) return true;
  if (!/[.!?)}\]`|]$/.test(trimmed) && trimmed.length < 2400) return true;
  if (/[,:;]\s*$/.test(trimmed) && trimmed.length < 2400) return true;
  const lines = trimmed.split(/\r?\n/);
  for (let index = 0; index < lines.length - 1; index++) {
    const current = lines[index].trim();
    const next = lines[index + 1].trim();
    if (!current || !next) continue;
    if (!/^#{1,4}\s+/.test(next)) continue;
    if (/\b(?:as|with|and|or|because|from|to|in|for|of|the|a|an)\s*$/i.test(current)) return true;
    if (/[,:;]\s*$/.test(current)) return true;
    if (current.length >= 35 && !/[.!?)}\]`|]$/.test(current)) return true;
  }
  return false;
}

async function repairTruncatedAnswer(input: {
  message: string;
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  plan: UniversalInvestigationPlan;
  draft: string;
  dossier: UniversalEvidenceDossier;
  safety: UniversalAgenticSafety;
  maxTokens: number;
}): Promise<string | null> {
  if (!looksTruncatedFinalAnswer(input.draft) || input.dossier.sourceMap.length === 0) return null;
  const truncatedRepairReport: UniversalCriticReport = {
    decision: "repair",
    confidence: "high",
    scores: {
      directness: 2,
      grounding: 2,
      evidenceCoverage: 2,
      sourceQuality: 2,
      actionability: 1,
      uncertaintyHandling: 2,
      conciseEnough: 3,
    },
    findings: ["The final answer appears truncated or ends mid-section."],
    missingEvidence: [],
    nextActions: [],
    repairInstruction: "Rewrite a complete final answer from the dossier. Close every section, table, and code fence; keep it concise but not shallow.",
  };
  const repaired = await runFinalSynthesizer({
    message: input.message,
    provider: input.provider,
    modelId: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    plan: input.plan,
    draft: input.draft,
    dossier: input.dossier,
    critic: truncatedRepairReport,
    safetyBoundary: input.safety.requiresConfirmationForSideEffects
      ? "proposal_only"
      : input.safety.readOnly
        ? "read_only"
        : "confirmed_mutation",
    routeMetadata: { routeSource: "agentic:universal" },
    maxTokens: Math.min(SYNTHESIZER_REPAIR_BUDGET, input.maxTokens),
  });
  if (repaired.usedSynthesizer && repaired.answer.length >= 80 && !looksTruncatedFinalAnswer(repaired.answer)) {
    return repaired.answer;
  }
  return null;
}

export async function runUniversalAgenticRuntime(input: UniversalAgenticRunInput): Promise<UniversalAgenticRunResult> {
  // The planner, critic, repairs and synthesizer all run beneath this, so they see the signal.
  return runWithTurnSignal(input.signal, () => runUniversalAgenticRuntimeInner(input));
}

async function runUniversalAgenticRuntimeInner(input: UniversalAgenticRunInput): Promise<UniversalAgenticRunResult> {
  throwIfTurnCancelled(input.signal);
  const singleFileCodeProposal = await maybeRunSingleFileCodeProposal(input);
  if (singleFileCodeProposal) return singleFileCodeProposal;
  const modelMessage = input.conversationContext?.trim() || input.message;
  // Several phases below are single model calls with no text to stream. Naming each
  // one keeps a long turn from looking stalled, or finished while it is still working.
  const reportPhase = (phase: string, label: string) => {
    // Every phase change is a point where a stopped turn ends, before more work starts.
    throwIfTurnCancelled(input.signal);
    input.onToken?.("stream:status", { phase, label });
  };

  reportPhase("plan", "Planning the investigation…");
  const planResult = await createUniversalInvestigationPlan({
    message: modelMessage,
    provider: input.provider,
    modelId: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    toolNames: input.tools.map((tool) => tool.name),
    taskHints: input.taskHints,
  });
  const plan = planResult.plan;
  const sourceCategoryWebResearch = isSourceCategoryWebResearch(input.message, plan);
  const boundedCapabilityStatusAudit = isBoundedCapabilityStatusAudit(input.message, plan);
  const repoAuditText = `${input.message}\n${input.conversationContext ?? ""}`;
  const repoCriterionAudit = isRepoCriterionAuditRequest(repoAuditText, plan);
  const repoSecurityAudit = isRepoSecurityAuditRequest(repoAuditText, plan);
  const repoNativeCommandRequest = asksForRepoNativeVerificationCommands(repoAuditText) || repoCriterionAudit;
  const workflowInventoryReview = isReadOnlyWorkflowInventoryReview(input.message, plan);
  const answerShape = inferUniversalAnswerShape({ message: input.message, plan, taskHints: input.taskHints });
  const computerUseTurn = input.taskHints?.originalMode === "computer_use";
  const finalSynthesisContract = detectSynthesisContract({
    message: repoAuditText,
    taskHints: input.taskHints,
    plan,
  });
  const evidenceBudget = createEvidenceBudget({
    message: repoAuditText,
    plan,
    answerShape,
    availableTools: input.tools,
    requestedMaxToolCalls: input.maxToolCalls,
  });
  const evidenceMode = boundedCapabilityStatusAudit ? "current_state" as const : undefined;
  const laneToolCap = input.modelLedLane === "repo_inspection"
    ? 16
    : input.modelLedLane === "broad_research"
      ? 16
      : input.modelLedLane === "app_design" || input.modelLedLane === "app_mutation_proposal"
        ? 12
        : 10;
  const initialMaxToolCalls = sourceCategoryWebResearch
    ? Math.min(evidenceBudget.maxToolCalls, 12)
    : boundedCapabilityStatusAudit
      ? Math.min(evidenceBudget.maxToolCalls, 14)
    : repoSecurityAudit
      ? Math.min(evidenceBudget.maxToolCalls, 14)
    : repoCriterionAudit
      ? Math.min(evidenceBudget.maxToolCalls, 14)
    : workflowInventoryReview
      ? Math.min(evidenceBudget.maxToolCalls, 8)
    : Math.min(evidenceBudget.maxToolCalls, laneToolCap);
  const baseToolBudget = createToolBudgetPolicy(input.modelLedLane);
  const runtimeToolBudget = {
    ...baseToolBudget,
    maxTotalToolCalls: Math.min(baseToolBudget.maxTotalToolCalls, initialMaxToolCalls),
    maxByTool: { ...baseToolBudget.maxByTool },
  };
  const buildRuntimeSystemPrompt = (contractInstructions: string) => buildSystemPrompt({
    plan,
    safety: input.safety,
    userMessage: input.message,
    modeSystemHint: [
      input.modeSystemHint,
      formatAnswerShapeForPrompt(answerShape),
      formatEvidenceBudgetForPrompt(evidenceBudget),
      contractInstructions,
      repoSecurityAudit ? formatRepoSecurityAuditGuidance() : "",
      workflowInventoryReview ? formatWorkflowInventoryReviewGuidance() : "",
    ].filter(Boolean).join("\n\n"),
    currentStateAudit: boundedCapabilityStatusAudit,
    repoCriterionAudit,
    repoNativeCommandRequest,
  });
  const systemPrompt = buildRuntimeSystemPrompt(finalSynthesisContract.instructions);

  const dossier = createEvidenceDossier(input.message, plan.taskSummary);
  const toolResults: Array<{ name: string; ok: boolean; preview: string }> = [];
  const pendingToolArgs = new Map<string, Record<string, unknown>[]>();
  const onToolCall = (name: string, args: Record<string, unknown>) => {
    const key = String(name || "");
    const queue = pendingToolArgs.get(key) ?? [];
    queue.push(args ?? {});
    pendingToolArgs.set(key, queue);
    input.onToolCall?.(name, args);
  };
  const onToolResult = (name: string, ok: boolean, output: string) => {
    const key = String(name || "");
    const queue = pendingToolArgs.get(key) ?? [];
    const args = queue.shift() ?? {};
    if (queue.length > 0) pendingToolArgs.set(key, queue);
    else pendingToolArgs.delete(key);
    toolResults.push({ name, ok, preview: previewOutput(output) });
    appendToolResultToDossier({ dossier, toolName: name, args, ok, output });
    input.onToolResult?.(name, ok, output);
  };

  const preflightToolsUsed: string[] = [];
  const preflightEvidenceBlocks: string[] = [];
  let workflowInventoryDirectAnswer: string | null = null;
  if (boundedCapabilityStatusAudit && input.tools.some((tool) => tool.name === "channel_status")) {
    const args: Record<string, unknown> = {};
    onToolCall("channel_status", args);
    const output = await executeTool("channel_status", args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      readOnly: true,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
    onToolResult("channel_status", ok, output);
    preflightToolsUsed.push("channel_status");
    preflightEvidenceBlocks.push([
      "Pre-collected current runtime/config status from channel_status. Use this as app-state evidence for configured/callable-now claims, then use source tools to explain implementation:",
      output.slice(0, 6000),
    ].join("\n"));
  }
  if (
    boundedCapabilityStatusAudit &&
    shouldRunSafeLocalBrowserCapabilityProbe(input.message)
  ) {
    const args: Record<string, unknown> = { action: "screenshot" };
    onToolCall("browser_action", args);
    let output = await executeTool("browser_action", args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      // This is a fixed local screenshot operation selected by the runtime,
      // not model-controlled browser access. It creates only an OS-temporary
      // artifact, which is removed below after the success signal is recorded.
      readOnly: false,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = /^Screenshot saved to:/i.test(output.trim());
    const artifactPath = output.match(/^Screenshot saved to:\s*(.+)$/im)?.[1]?.trim();
    let cleanup = "not needed";
    if (artifactPath && /^screenshot-[a-f0-9]{8}\.png$/i.test(path.basename(artifactPath))) {
      try {
        await fs.unlink(artifactPath);
        cleanup = "removed the OS-temporary screenshot after recording successful capture";
      } catch (error) {
        cleanup = `temporary screenshot cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    output = `${output}\nTemporary probe cleanup: ${cleanup}.`;
    onToolResult("browser_action", ok, output);
    preflightToolsUsed.push("browser_action");
    // Say plainly what the probe is: the app's own browser tool, the same one agents and workflows call
    // (browser_screenshot is an alias of it). A model that read "local Playwright launch" concluded the
    // probe bypassed the app and called a working capability "conditional".
    preflightEvidenceBlocks.push([
      ok
        ? "Pre-collected live proof: the runtime called the app's own `browser_action` tool (the tool agents and workflows use; `browser_screenshot` is an alias of it) with action=screenshot, and it saved a screenshot. Browser screenshot capture is therefore callable now on this machine through the app, with no endpoint or key. Tools are dispatched by name, so there is no separate exported `browser_screenshot` function to look for. This does not prove navigation to external sites, messaging, or paid-provider availability:"
        : "Pre-collected live check: the runtime called the app's own `browser_action` tool with action=screenshot and it did not save a screenshot, so browser screenshot capture is not callable now on this machine. Result:",
      output.slice(0, 3000),
    ].join("\n"));
    // The app's capability state for the same capability, so the answer can cite app state too.
    try {
      const { getCapabilityState } = await import("@/lib/capabilities/capability-state");
      const browser = (await getCapabilityState()).capabilities.browser_automation;
      if (browser) {
        preflightEvidenceBlocks.push(
          `App capability state (src/lib/capabilities/capability-state.ts) for browser_automation: implemented=${browser.implemented}, configured=${browser.configured}, ready=${browser.ready}, source=${browser.source}. ${browser.reason}`,
        );
      }
    } catch {
      // Capability state is supporting evidence only; the live probe above stands on its own.
    }
  }
  if (boundedCapabilityStatusAudit && input.tools.some((tool) => tool.name === "search_files")) {
    const pattern = capabilitySearchPattern(input.message);
    if (pattern) {
      const args: Record<string, unknown> = { pattern, path: "src", maxResults: 24 };
      onToolCall("search_files", args);
      const output = await executeTool("search_files", args, {
        agentId: input.agentId,
        channelSessionId: input.sessionId,
        readOnly: true,
        workspacePath: input.workspacePath ?? undefined,
        evidenceMode,
      }, { approvalMode: "off" });
      const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
      onToolResult("search_files", ok, output);
      preflightToolsUsed.push("search_files");
      preflightEvidenceBlocks.push([
        "Pre-collected repo search evidence for requested capability status. Treat these as implementation candidates and cite only lines that support nearby claims:",
        output.slice(0, 8000),
      ].join("\n"));

      if (input.tools.some((tool) => tool.name === "read_file")) {
        for (const candidate of capabilityImplementationCandidates(output)) {
          const readArgs: Record<string, unknown> = {
            path: candidate.path,
            startLine: Math.max(1, candidate.line - 35),
            endLine: candidate.line + 120,
          };
          onToolCall("read_file", readArgs);
          const readOutput = await executeTool("read_file", readArgs, {
            agentId: input.agentId,
            channelSessionId: input.sessionId,
            readOnly: true,
            workspacePath: input.workspacePath ?? undefined,
            evidenceMode,
          }, { approvalMode: "off" });
          const readOk = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(readOutput.trim());
          onToolResult("read_file", readOk, readOutput);
          preflightToolsUsed.push("read_file");
          preflightEvidenceBlocks.push([
            `Pre-collected direct capability implementation evidence from ${candidate.path} around line ${candidate.line}:`,
            readOutput.slice(0, 7500),
          ].join("\n"));
        }

        const packageArgs: Record<string, unknown> = { path: "package.json" };
        onToolCall("read_file", packageArgs);
        const packageOutput = await executeTool("read_file", packageArgs, {
          agentId: input.agentId,
          channelSessionId: input.sessionId,
          readOnly: true,
          workspacePath: input.workspacePath ?? undefined,
          evidenceMode,
        }, { approvalMode: "off" });
        const packageOk = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(packageOutput.trim());
        onToolResult("read_file", packageOk, packageOutput);
        preflightToolsUsed.push("read_file");
        preflightEvidenceBlocks.push([
          "Pre-collected package dependency and script evidence for capability/runtime claims:",
          packageOutput.slice(0, 6500),
        ].join("\n"));
      }
    }
  }

  if (repoSecurityAudit && input.tools.some((tool) => tool.name === "search_files")) {
    const args: Record<string, unknown> = {
      pattern: "redactSecretsDeep|REDACT_PATTERNS|encryptSecret|decryptSecret|sanitizeFinalAnswer|resolveSecretValue",
      path: "src",
      maxResults: 50,
    };
    onToolCall("search_files", args);
    const output = await executeTool("search_files", args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      readOnly: true,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
    onToolResult("search_files", ok, output);
    preflightToolsUsed.push("search_files");
    preflightEvidenceBlocks.push([
      "Pre-collected repository-wide security implementation candidates. Search results identify candidates only; read the strongest matching files before making behavior or absence claims:",
      output.slice(0, 10_000),
      formatRepoSecurityAuditGuidance(),
    ].join("\n"));

    if (input.tools.some((tool) => tool.name === "read_file")) {
      const channelSecurityFiles: Array<{ path: string; startLine?: number; endLine: number }> = /\b(?:channel|slack|teams|google\s+chat|oauth)\b/i.test(repoAuditText)
        ? [
            { path: "src/lib/channels/slack.ts", startLine: 1, endLine: 260 },
            { path: "src/lib/channels/teams.ts", startLine: 1, endLine: 340 },
            { path: "src/lib/channels/runtime.ts", startLine: 580, endLine: 700 },
            { path: "src/lib/security/channel-jwt.ts", startLine: 1, endLine: 190 },
            { path: "src/app/api/channels/teams/route.ts", startLine: 1, endLine: 180 },
            { path: "src/app/api/channels/google-chat/route.ts", startLine: 1, endLine: 190 },
            { path: "src/lib/engine/node-policy-guard.ts", startLine: 1, endLine: 180 },
          ]
        : [];
      const coreSecurityFiles: Array<{ path: string; startLine?: number; endLine: number }> = [
        { path: "src/lib/secrets/store.ts", endLine: 260 },
        { path: "src/lib/utils/logger.ts", endLine: 220 },
        { path: "src/lib/workflows/secret-redaction.ts", endLine: 120 },
        { path: "src/lib/workflows/execution-traces.ts", endLine: 180 },
        { path: "src/lib/channels/final-answer-sanitizer.ts", endLine: 140 },
        { path: "scripts/workflow-secret-redaction-regression.ts", endLine: 180 },
        ...channelSecurityFiles,
      ];
      for (const target of coreSecurityFiles) {
        const readArgs: Record<string, unknown> = { path: target.path, startLine: target.startLine ?? 1, endLine: target.endLine };
        onToolCall("read_file", readArgs);
        const readOutput = await executeTool("read_file", readArgs, {
          agentId: input.agentId,
          channelSessionId: input.sessionId,
          readOnly: true,
          workspacePath: input.workspacePath ?? undefined,
          evidenceMode,
        }, { approvalMode: "off" });
        const readOk = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(readOutput.trim());
        onToolResult("read_file", readOk, readOutput);
        preflightToolsUsed.push("read_file");
        preflightEvidenceBlocks.push([
          `Pre-collected direct security implementation evidence from ${target.path}:`,
          readOutput.slice(0, 7500),
        ].join("\n"));
      }
    }
  }

  if (repoNativeCommandRequest && input.tools.some((tool) => tool.name === "read_file")) {
    const args: Record<string, unknown> = { path: "package.json" };
    onToolCall("read_file", args);
    const output = await executeTool("read_file", args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      readOnly: true,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
    onToolResult("read_file", ok, output);
    preflightToolsUsed.push("read_file");
    preflightEvidenceBlocks.push([
      "Pre-collected package/script evidence from package.json for repo-native verification command selection. Use this before suggesting exact commands:",
      output.slice(0, 6000),
      formatRepoNativeCommandGuidance(),
    ].join("\n"));
  }

  for (const toolName of automationLiveStateToolNames({ message: input.message, plan, tools: input.tools })) {
    if (preflightToolsUsed.includes(toolName)) continue;
    const args: Record<string, unknown> = {};
    onToolCall(toolName, args);
    const output = await executeTool(toolName, args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      readOnly: true,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
    onToolResult(toolName, ok, output);
    preflightToolsUsed.push(toolName);
    preflightEvidenceBlocks.push([
      `Pre-collected live Automations state from ${toolName}. Use this as authoritative app-state evidence for current cron/webhook inventory before explaining, planning, or signing:`,
      output.slice(0, 6000),
    ].join("\n"));
  }

  if (workflowInventoryReview && input.tools.some((tool) => tool.name === "workflow_list") && !preflightToolsUsed.includes("workflow_list")) {
    const args: Record<string, unknown> = {};
    onToolCall("workflow_list", args);
    const output = await executeTool("workflow_list", args, {
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      readOnly: true,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
    }, { approvalMode: "off" });
    const ok = !/^(?:Unknown tool|Tool failed|Error executing tool|Failed to execute tool|Error:)\b/i.test(output.trim());
    onToolResult("workflow_list", ok, output);
    preflightToolsUsed.push("workflow_list");
    workflowInventoryDirectAnswer = ok ? formatWorkflowInventoryReviewFromListOutput(output) : null;
    preflightEvidenceBlocks.push([
      "Pre-collected live workflow inventory from workflow_list. Use this as authoritative app-state evidence for the read-only consolidation/review request:",
      output.slice(0, 8000),
      formatWorkflowInventoryReviewGuidance(),
    ].join("\n"));
  }

  // ── Synthesis-only fast path (A2) ──
  // When the planner suggests no usable tools for any dimension and no
  // preflight evidence exists, the multi-iteration loop + critic would add
  // model calls without adding evidence. Answer in a single grounded pass.
  const availableToolNames = new Set(input.tools.map((tool) => tool.name));
  const planNeedsNoTools =
    plan.dimensions.length > 0 &&
    plan.dimensions.every(
      (dimension) => (dimension.suggestedTools ?? []).filter((tool) => availableToolNames.has(tool)).length === 0,
    );
  const synthesisOnlyTurn =
    planNeedsNoTools &&
    preflightEvidenceBlocks.length === 0 &&
    !sourceCategoryWebResearch &&
    !boundedCapabilityStatusAudit &&
    !repoCriterionAudit &&
    !workflowInventoryReview;
  if (synthesisOnlyTurn) {
    // No evidence is gathered on this path, so a contract built around gathered evidence (an audit
    // verdict line, source links, file citations) does not apply; the general contract does.
    const directSystemPrompt = CONTRACTS_NEEDING_GATHERED_EVIDENCE.has(finalSynthesisContract.type)
      ? buildRuntimeSystemPrompt(buildFinalSynthesisInstructions({ type: "general" }))
      : systemPrompt;
    const direct = await streamModel({
      provider: input.provider as ModelProvider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl ?? undefined,
      systemPrompt: [
        directSystemPrompt,
        "No evidence tools apply to this request. Answer directly from the conversation context and honest general knowledge, state uncertainty explicitly, and do not fabricate session evidence.",
        "For a detailed structured deliverable, cover every requested section completely before adding optional detail. Keep the response within roughly 3,000 words so it ends cleanly inside the token budget.",
      ].join("\n\n"),
      userMessage: modelMessage,
      maxTokens: Math.min(input.maxTokens, answerShape.depth === "rich" ? 4200 : 2800),
      temperature: 0.3,
    }, (token) => input.onToken?.("stream:token", { token }));
    const directAnswer = (direct.response || "").trim();
    if (directAnswer) {
      return {
        answer: directAnswer,
        toolsUsed: [],
        tokensUsed: direct.tokensUsed ?? 0,
        routeSource: "agentic:universal",
        toolResults,
        investigationPlan: plan,
        criticReports: [],
        continuationCount: 0,
        repairAttempts: 0,
        dossier,
        metadata: {
          routeSource: "agentic:universal",
          agenticRequired: true,
          synthesisOnlyFastPath: true,
          taskHints: input.taskHints ?? {},
          answerShape,
          evidenceBudget,
          planner: { usedFallback: planResult.usedFallback, dimensions: [] },
          critic: [],
          dossier: { items: 0, sources: 0, coverage: [], toolFailures: 0, unrecoveredFailures: 0, contradictions: 0, unknowns: 0 },
        },
      };
    }
  }

  if (workflowInventoryReview && workflowInventoryDirectAnswer) {
    return {
      answer: workflowInventoryDirectAnswer,
      toolsUsed: [...preflightToolsUsed],
      tokensUsed: 0,
      routeSource: "agentic:universal",
      toolResults,
      investigationPlan: plan,
      criticReports: [],
      continuationCount: 0,
      repairAttempts: 0,
      dossier,
      metadata: {
        routeSource: "agentic:universal",
        agenticRequired: true,
        taskHints: input.taskHints ?? {},
        sourceCategoryWebResearch,
        boundedCapabilityStatusAudit,
        repoCriterionAudit,
        repoNativeCommandRequest,
        workflowInventoryReview,
        workflowInventoryDirectAnswer: true,
        finalSynthesisContract: {
          type: finalSynthesisContract.type,
          requiredSignals: finalSynthesisContract.requiredSignals,
          missingSignalsAfterDraft: validateFinalSynthesisShape(workflowInventoryDirectAnswer, finalSynthesisContract).missingSignals,
        },
        evidenceMode,
        answerShape,
        evidenceBudget,
        researchSourceLens: false,
        initialMaxToolCalls,
        planner: {
          usedFallback: planResult.usedFallback,
          dimensions: plan.dimensions.map((dimension) => ({
            id: dimension.id,
            priority: dimension.priority,
            evidenceNeeded: dimension.evidenceNeeded,
          })),
        },
        critic: [],
        dossier: {
          items: dossier.items.length,
          sources: dossier.sourceMap.length,
          coverage: dossier.coverage,
          toolFailures: dossier.toolFailures.length,
          unrecoveredFailures: dossier.toolFailures.filter((failure) => !failure.recovered).length,
          contradictions: dossier.contradictions.length,
          unknowns: dossier.unknowns.length,
        },
      },
    };
  }

  const initialUserMessage = preflightEvidenceBlocks.length > 0
    ? [modelMessage, "", ...preflightEvidenceBlocks].join("\n\n")
    : modelMessage;
  const runtimeTools = workflowInventoryReview ? [] : input.tools;
  const maxModelToolCalls = Math.max(0, initialMaxToolCalls - preflightToolsUsed.length);
  const runtimeRequiresToolUse = workflowInventoryReview || repoSecurityAudit || maxModelToolCalls === 0 ? false : input.requireToolUse;

  let loopDraftIssues: { issues: string[]; repairInstruction: string } | null = null;
  const finalRewriteCertain = !computerUseTurn && (
    asksForPreciseAnswer(input.message, finalSynthesisContract.type) ||
    shouldApplyResearchSourceLens(input.message, plan, dossier)
  );
  reportPhase("evidence", runtimeTools.length > 0 ? "Gathering evidence…" : "Working on the answer…");
  let result = await callWithTools({
    signal: input.signal,
    provider: input.provider as ModelProvider,
    modelId: input.modelId,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    systemPrompt,
    userMessage: initialUserMessage,
    maxTokens: input.maxTokens,
    temperature: 0.2,
    tools: runtimeTools,
    maxToolCalls: maxModelToolCalls,
    readOnly: input.safety.readOnly,
    requireToolUse: runtimeRequiresToolUse,
    modelLedLane: input.modelLedLane,
    accuracyMode: "thorough",
    // The final pass below rewrites this draft anyway when it is an exact lookup or count (the
    // precision pass, once a file was read) or broad web research (the research source lens, which
    // the plan already decides), so the tool loop's own polish rewrite would be a second one.
    deferFinalRewrite: finalRewriteCertain,
    onDeferredDraftIssues: (issues, repairInstruction) => {
      loopDraftIssues = { issues, repairInstruction };
    },
    maxExpandedToolBudget: maxModelToolCalls,
    toolBudget: runtimeToolBudget,
    agentId: input.agentId,
    channelSessionId: input.sessionId,
    workspacePath: input.workspacePath ?? undefined,
    evidenceMode,
    toolPolicy: { approvalMode: "off" },
    turnDeadlineMs: input.deadlineMs,
    onToolCall,
    onToolResult,
    onToken: (token: string) => input.onToken?.("stream:token", { token }),
  });

  let answer = (result.response ?? "").trim();
  let toolsUsed = [...preflightToolsUsed, ...result.toolsUsed];
  let tokensUsed = result.tokensUsed;
  let continuationCount = 0;
  let repairAttempts = 0;
  let postEditVerification: PostEditVerificationAnalysis | undefined;
  let freshVerifierResult: FreshVerifierResult | undefined;
  let sameAgentPostFreshRepairAttempts = 0;
  let runtimeManagedProbeAttempts = 0;
  const criticReports: UniversalCriticReport[] = [];
  // An exact repository lookup or count that already read file text is re-checked against that text
  // by the final precision pass, so the critic would add a model call without changing the outcome.
  // Capability audits, research and repo audits keep the critic.
  const criticSkippedForPrecisionPass = !computerUseTurn && precisionPassWillRun({
    message: input.message,
    contractType: finalSynthesisContract.type,
    dossier,
    draft: answer,
  });
  const continuationCap = computerUseTurn || criticSkippedForPrecisionPass
    ? 0
    : Math.min(
      continuationBudgetFor(plan, input.taskHints, input.message),
      evidenceBudget.continuationLimit,
    );
  const continuationToolBudget = continuationToolBudgetFor(input.taskHints, input.message, plan);

  while (continuationCount < continuationCap) {
    const effectiveMaxToolCalls = initialMaxToolCalls;
    const remainingToolBudget = Math.max(0, effectiveMaxToolCalls - toolsUsed.length);
    reportPhase("review", "Checking the draft against your request…");
    const critic = await critiqueUniversalAgenticAnswer({
      message: modelMessage,
      provider: input.provider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      plan,
      answer,
      toolsUsed,
      toolResults,
      requireToolUse: input.requireToolUse,
      remainingToolBudget,
      dossier,
    });
    // A review note that names a workspace file which does not exist is dropped: it must not send the
    // continuation after a phantom path or reach the final rewrite as if it were evidence.
    const workspaceRootForCritic = input.workspacePath || process.cwd();
    critic.findings = dropFindingsNamingMissingFiles(critic.findings, workspaceRootForCritic);
    critic.missingEvidence = dropFindingsNamingMissingFiles(critic.missingEvidence, workspaceRootForCritic);
    critic.nextActions = dropFindingsNamingMissingFiles(critic.nextActions, workspaceRootForCritic);
    criticReports.push(critic);
    if (critic.decision !== "continue" || remainingToolBudget <= 0) break;

    continuationCount++;
    reportPhase("evidence", "Filling the gaps the review found…");
    const dossierSummary = summarizeDossierForCritic(dossier, { maxItems: 14, maxChars: 2200 });
    const continuationPrompt = [
      "The draft answer is not complete enough yet. Continue from the current evidence rather than restarting.",
      `Original request and conversation context:\n${modelMessage}`,
      `Current draft (${answer.length} chars):\n${answer.slice(0, 5000)}`,
      `Critic findings: ${critic.findings.join("; ") || "No findings provided."}`,
      `Missing evidence: ${critic.missingEvidence.join("; ") || "Use judgment to identify material gaps."}`,
      `Targeted next actions: ${critic.nextActions.join("; ") || "Use the most relevant available tools."}`,
      `Remaining tool budget: ${remainingToolBudget}`,
      dossierSummary ? `Structured evidence dossier summary:\n${dossierSummary}` : "",
      "Resolve only the material missing evidence. Do not restart from scratch or pad the answer. Rewrite the final answer with the improved evidence.",
    ].filter(Boolean).join("\n\n");

    const contResult = await callWithTools({
      signal: input.signal,
      provider: input.provider as ModelProvider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      systemPrompt,
      userMessage: continuationPrompt,
      maxTokens: input.maxTokens,
      temperature: 0.2,
      tools: input.tools,
      maxToolCalls: Math.min(continuationToolBudget, remainingToolBudget),
      readOnly: input.safety.readOnly,
      requireToolUse: false,
      modelLedLane: input.modelLedLane,
      accuracyMode: "thorough",
      maxExpandedToolBudget: Math.min(continuationToolBudget, remainingToolBudget),
      toolBudget: {
        ...runtimeToolBudget,
        maxTotalToolCalls: Math.min(runtimeToolBudget.maxTotalToolCalls, continuationToolBudget, remainingToolBudget),
      },
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
      toolPolicy: { approvalMode: "off" },
      turnDeadlineMs: Math.min(input.deadlineMs, 180_000),
      onToolCall,
      onToolResult,
    });

    const continuedAnswer = (contResult.response ?? "").trim();
    const newTools = contResult.toolsUsed.filter((name) => !toolsUsed.includes(name));
    if (newTools.length === 0 && continuedAnswer.length < answer.length * 0.6) {
      // Targeted continuation added no new evidence; stop the loop.
      recordDossierUnknown(dossier, "Continuation produced no new evidence");
      break;
    }
    if (continuedAnswer.length > 80) answer = continuedAnswer;
    toolsUsed = [...toolsUsed, ...contResult.toolsUsed];
    tokensUsed += contResult.tokensUsed;
  }

  postEditVerification = analyzePostEditTrace({
    message: input.message,
    answer,
    taskHints: input.taskHints,
    safety: input.safety,
    dossier,
  });
  const maybeRunRuntimeManagedProbe = async (): Promise<void> => {
    if (
      runtimeManagedProbeAttempts >= 3 ||
      !postEditVerification?.codeEditDossier ||
      !postEditVerification.verificationContract ||
      !input.safety.allowShell ||
      postEditVerification.changedFiles.length === 0 ||
      !postEditVerification.verificationContract.probes.some((probe) => probe.priority === "required" && !probe.satisfied)
    ) {
      return;
    }
    runtimeManagedProbeAttempts++;
    try {
      const managedProbe = await runRuntimeManagedCodeEditProbes({
        codeEditDossier: postEditVerification.codeEditDossier,
        contract: postEditVerification.verificationContract,
        workspacePath: input.workspacePath ?? undefined,
      });
      if (!managedProbe.ran) {
        recordDossierUnknown(dossier, `Runtime-managed code probe skipped: ${managedProbe.output}`);
        return;
      }
      onToolCall("bash_exec", { command: managedProbe.command, runtimeManaged: true });
      onToolResult("bash_exec", managedProbe.ok, managedProbe.output);
      toolsUsed = [...toolsUsed, "bash_exec"];
      postEditVerification = analyzePostEditTrace({
        message: input.message,
        answer,
        taskHints: input.taskHints,
        safety: input.safety,
        dossier,
      });
    } catch (error) {
      recordDossierUnknown(dossier, `Runtime-managed code probe failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await maybeRunRuntimeManagedProbe();
  let postEditContinuationAttempts = 0;
  while (postEditVerification.requiresContinuation && postEditContinuationAttempts < 2) {
    const remainingToolBudget = Math.max(0, input.maxToolCalls - toolsUsed.length);
    if (remainingToolBudget <= 0) {
      recordDossierUnknown(dossier, "Post-edit verification gate required continuation but no tool budget remained");
      break;
    }
    postEditContinuationAttempts++;
    continuationCount++;
    const dossierSummary = summarizeDossierForCritic(dossier, { maxItems: 16, maxChars: 2600 });
    const verificationPrompt = [
      postEditVerification.continuationInstruction,
      `Original request:\n${input.message}`,
      `Current draft:\n${answer.slice(0, 5000)}`,
      postEditVerification.verificationContract
        ? summarizeMissingRequiredProbeExecutionGuide(postEditVerification.verificationContract, { maxChars: 1600 })
        : "",
      input.safety.allowFileWrites
        ? [
            "This is a write-capable code-edit completion turn.",
            "If a required behavior probe fails, inspect the changed artifact, apply the smallest scoped fix, then rerun an artifact-linked probe for the missing required probes.",
            "Do not finalize by only reading files or manually reasoning about the code when required probes are missing.",
          ].join("\n")
        : "",
      dossierSummary ? `Structured evidence dossier summary:\n${dossierSummary}` : "",
    ].filter(Boolean).join("\n\n");
    const continuationToolCap = Math.min(input.safety.allowFileWrites ? 8 : 6, remainingToolBudget);
    const verifyResult = await callWithTools({
      signal: input.signal,
      provider: input.provider as ModelProvider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      systemPrompt,
      userMessage: verificationPrompt,
      maxTokens: input.maxTokens,
      temperature: 0.15,
      tools: input.tools,
      maxToolCalls: continuationToolCap,
      readOnly: input.safety.readOnly,
      requireToolUse: postEditVerification.requiredVerificationProbes.some((probe) => !probe.satisfied),
      modelLedLane: input.modelLedLane,
      accuracyMode: "thorough",
      maxExpandedToolBudget: continuationToolCap,
      agentId: input.agentId,
      channelSessionId: input.sessionId,
      workspacePath: input.workspacePath ?? undefined,
      evidenceMode,
      toolPolicy: { approvalMode: "off" },
      turnDeadlineMs: Math.min(input.deadlineMs, 150_000),
      onToolCall,
      onToolResult,
    });
    const verifiedAnswer = (verifyResult.response ?? "").trim();
    if (verifiedAnswer.length > 80) answer = verifiedAnswer;
    toolsUsed = [...toolsUsed, ...verifyResult.toolsUsed];
    tokensUsed += verifyResult.tokensUsed;
    postEditVerification = analyzePostEditTrace({
      message: input.message,
      answer,
      taskHints: input.taskHints,
      safety: input.safety,
      dossier,
    });
    await maybeRunRuntimeManagedProbe();
  }

  if (
    postEditVerification.codeEditDossier?.risk.shouldUseFreshVerifier &&
    postEditVerification.verificationContract &&
    postEditVerification.codeEditDossier.changedFiles.length > 0
  ) {
    const remainingToolBudget = Math.max(0, input.maxToolCalls - toolsUsed.length);
    if (remainingToolBudget > 0) {
      try {
        freshVerifierResult = await runFreshCodeEditVerifier({
          provider: input.provider,
          modelId: input.modelId,
          apiKey: input.apiKey,
          baseUrl: input.baseUrl,
          originalRequest: input.message,
          currentAnswer: answer,
          codeEditDossier: postEditVerification.codeEditDossier,
          contract: postEditVerification.verificationContract,
          tools: input.tools,
          modelLedLane: input.modelLedLane,
          workspacePath: input.workspacePath ?? undefined,
          deadlineMs: Math.min(input.deadlineMs, 90_000),
          maxToolCalls: Math.min(remainingToolBudget, postEditVerification.codeEditDossier.risk.level === "high" ? 6 : 4),
          maxTokens: Math.min(input.maxTokens, 3000),
          safety: input.safety,
          onToolCall,
          onToolResult,
        });
        toolsUsed = [...toolsUsed, ...freshVerifierResult.toolsUsed];
        tokensUsed += freshVerifierResult.tokensUsed;
      } catch (error) {
        recordDossierUnknown(dossier, `Fresh code-edit verifier failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      recordDossierUnknown(dossier, "Fresh code-edit verifier was recommended but no tool budget remained");
    }
  }

  if (
    freshVerifierResult &&
    (freshVerifierResult.verdict === "fail" || freshVerifierResult.verdict === "partial") &&
    postEditVerification.codeEditDossier &&
    postEditVerification.verificationContract &&
    sameAgentPostFreshRepairAttempts < 2
  ) {
    const remainingToolBudget = Math.max(0, input.maxToolCalls - toolsUsed.length);
    if (remainingToolBudget > 0) {
      sameAgentPostFreshRepairAttempts++;
      continuationCount++;
      const repairPrompt = [
        "A fresh read-only verifier could not pass the recent code edit. This is a mandatory code-edit repair turn.",
        "Your job is to make the changed artifacts satisfy the original request and required verification probes.",
        "Do not only read files, summarize, or claim manual verification. If file writes are allowed and the implementation or tests are wrong, apply the smallest scoped edit.",
        "After any fix, run an artifact-linked verification command that imports/executes/requests/renders the changed artifact. Do not copy the implementation into the verification script.",
        "If the environment truly prevents verification, say that explicitly, but still fix any defect you can prove from the request and source.",
        `Original request:\n${input.message}`,
        `Current draft:\n${answer.slice(0, 5000)}`,
        `Code edit dossier:\n${summarizeCodeEditDossierForPrompt(postEditVerification.codeEditDossier, { maxChars: 2600 })}`,
        `Verification contract:\n${summarizeVerificationContractForPrompt(postEditVerification.verificationContract, { maxChars: 1800 })}`,
        summarizeMissingRequiredProbeExecutionGuide(postEditVerification.verificationContract, { maxChars: 1600 }),
        `Fresh verifier verdict: ${freshVerifierResult.verdict}`,
        `Fresh verifier reason: ${freshVerifierResult.reason}`,
        freshVerifierResult.foundIssues.length ? `Fresh verifier issues:\n- ${freshVerifierResult.foundIssues.join("\n- ")}` : "",
        freshVerifierResult.commandsRun.length
          ? `Fresh verifier commands:\n${freshVerifierResult.commandsRun.map((cmd) => `- ${cmd.kind} ok=${cmd.ok}: ${cmd.command} | ${cmd.preview}`).join("\n")}`
          : "",
        "Run the smallest non-destructive verification after any fix. Do not claim success without command output proving all required probes.",
      ].filter(Boolean).join("\n\n");
      const repairResult = await callWithTools({
        signal: input.signal,
        provider: input.provider as ModelProvider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        systemPrompt,
        userMessage: repairPrompt,
        maxTokens: input.maxTokens,
        temperature: 0.12,
        tools: input.tools,
        maxToolCalls: Math.min(remainingToolBudget, 8),
        readOnly: input.safety.readOnly,
        requireToolUse: true,
        modelLedLane: input.modelLedLane,
        accuracyMode: "thorough",
        maxExpandedToolBudget: Math.min(remainingToolBudget, 8),
        agentId: input.agentId,
        channelSessionId: input.sessionId,
        workspacePath: input.workspacePath ?? undefined,
        evidenceMode,
        toolPolicy: { approvalMode: "off" },
        turnDeadlineMs: Math.min(input.deadlineMs, 120_000),
        onToolCall,
        onToolResult,
      });
      const repairedAnswer = (repairResult.response ?? "").trim();
      if (repairedAnswer.length > 80) answer = repairedAnswer;
      toolsUsed = [...toolsUsed, ...repairResult.toolsUsed];
      tokensUsed += repairResult.tokensUsed;
      repairAttempts++;
      postEditVerification = analyzePostEditTrace({
        message: input.message,
        answer,
        taskHints: input.taskHints,
        safety: input.safety,
        dossier,
      });
      await maybeRunRuntimeManagedProbe();
    }
  }

  const unresolvedCodeEditBeforeShaping = Boolean(
    postEditVerification?.isCodeEditTask &&
    postEditVerification.changedFiles.length > 0 &&
    postEditVerification.requiresContinuation,
  );
  if (unresolvedCodeEditBeforeShaping) {
    recordDossierUnknown(dossier, "Generic final shaping skipped because code-edit verification remained unresolved");
  }

  const finalReport = criticReports[criticReports.length - 1];
  const lastDossierTools = dossier.items.length;
  if (!unresolvedCodeEditBeforeShaping && shouldRunDirectRepair(finalReport)) {
    try {
      reportPhase("review", "Correcting the draft…");
      const repaired = await repairAnswer({
        message: modelMessage,
        provider: input.provider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        answer,
        report: finalReport,
        maxTokens: input.maxTokens,
      });
      if (repaired.length > 80) {
        answer = repaired;
        repairAttempts++;
      }
    } catch {
      // Keep the best tool-grounded answer when shaping fails.
    }
  }

  // When the tool loop skipped its own polish rewrite because this pass was expected, this pass
  // runs, so the answer always gets exactly one final rewrite.
  const synthesizerExpectedByLoop = finalRewriteCertain && answer.trim().length >= 80;
  if (
    !computerUseTurn &&
    !unresolvedCodeEditBeforeShaping &&
    (synthesizerExpectedByLoop || shouldRunSynthesizer({ message: input.message, draft: answer, dossier, plan, critic: finalReport ?? null }))
  ) {
    try {
      const beforeSynthLength = answer.length;
      reportPhase("synthesis", "Writing the final answer…");
      let finalAnswerStreaming = false;
      const synth = await runFinalSynthesizer({
        message: modelMessage,
        provider: input.provider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        plan,
        draft: answer,
        dossier,
        critic: withLoopDraftIssues(finalReport ?? null, loopDraftIssues),
        safetyBoundary: input.safety.requiresConfirmationForSideEffects
          ? "proposal_only"
          : input.safety.readOnly
            ? "read_only"
            : "confirmed_mutation",
        routeMetadata: { routeSource: "agentic:universal" },
        finalSynthesisContract,
        maxTokens: Math.min(SYNTHESIZER_REPAIR_BUDGET, input.maxTokens),
        // The draft stays visible until the final text actually starts arriving.
        onToken: input.onToken
          ? (token) => {
              if (!finalAnswerStreaming) {
                finalAnswerStreaming = true;
                input.onToken?.("stream:reset", {});
              }
              input.onToken?.("stream:token", { token });
            }
          : undefined,
      });
      if (synth.usedSynthesizer && synth.answer.length >= 80) {
        if (!answerIsTooThinForRichEvidence(synth.answer, dossier, beforeSynthLength)) {
          answer = synth.answer;
          repairAttempts++;
        } else {
          recordDossierUnknown(dossier, "Synthesizer output was rejected because it was too thin for the gathered evidence");
        }
      }
    } catch {
      recordDossierUnknown(dossier, "Final synthesizer failed; kept the gathered-evidence draft");
    }
  }

  const researchSourceLens = shouldApplyResearchSourceLens(input.message, plan, dossier);
  const preAppendixTruncationRepair = unresolvedCodeEditBeforeShaping
    ? null
    : await repairTruncatedAnswer({
        message: modelMessage,
        provider: input.provider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        plan,
        draft: answer,
        dossier,
        safety: input.safety,
        maxTokens: input.maxTokens,
      });
  if (preAppendixTruncationRepair) {
    answer = preAppendixTruncationRepair;
    repairAttempts++;
  }

  if (sourceCategoryWebResearch || researchSourceLens) {
    answer = linkBareSourceMentions(answer, externalDossierSources(dossier));
    answer = appendSourceEvidenceAppendix(answer, dossier);
    answer = appendExactModelEvidenceCaveat(answer, input.message);
    answer = appendSourceReferenceIndex(answer, dossier);
  }
  answer = appendWebhookSigningContract(answer, input.message);
  postEditVerification = analyzePostEditTrace({
    message: input.message,
    answer,
    taskHints: input.taskHints,
    safety: input.safety,
    dossier,
  });
  answer = appendPostEditVerificationAppendix(answer, postEditVerification);

  const externalSourceCount = externalDossierSources(dossier).length;
  const successfulWebEvidenceCount = dossier.items.filter((item) => item.kind === "web" && item.ok).length;
  const sourceCategoryEvidenceContract = sourceCategoryWebResearch
    ? {
        ok: successfulWebEvidenceCount >= 2 && externalSourceCount >= 1,
        issues: successfulWebEvidenceCount >= 2 && externalSourceCount >= 1
          ? []
          : ["insufficient_source_category_web_evidence"],
        summary: `webEvidence=${successfulWebEvidenceCount}; externalSources=${externalSourceCount}`,
      }
    : undefined;

  // Recovered-by annotation: any tool name that succeeded after a failure of
  // the same tool name should be marked as a recovery.
  const failedToolNames = new Set(dossier.toolFailures.map((failure) => failure.toolName));
  if (failedToolNames.size > 0) {
    for (const item of dossier.items) {
      if (failedToolNames.has(item.toolName) && item.ok) {
        markToolFailureRecovered(dossier, item.toolName, item.toolName);
      }
    }
  }

  if (lastDossierTools === 0 && input.requireToolUse) {
    recordDossierUnknown(dossier, "No tool results were captured");
  }

  if (asksForCurrentCapabilityStatus(input.message) && containsPriorRunArtifactEvidence(answer)) {
    answer = stripPriorRunArtifactEvidence(answer);
    repairAttempts++;
    recordDossierUnknown(dossier, "Prior comparison/run artifacts were stripped from a current capability-status answer");
  }

  if (looksTruncatedFinalAnswer(answer) && dossier.sourceMap.length > 0) {
    try {
      const repaired = await repairTruncatedAnswer({
        message: modelMessage,
        provider: input.provider,
        modelId: input.modelId,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        plan,
        draft: answer,
        dossier,
        safety: input.safety,
        maxTokens: input.maxTokens,
      });
      if (repaired) {
        answer = repaired;
        repairAttempts++;
      }
    } catch {
      // Keep the best available answer if truncation repair fails.
    }
  }

  // An answer grounded in this workspace may not describe a workspace file that does not exist and
  // that no tool read or listed this turn. Proposed new files are kept.
  const repoGrounded = dossier.coverage.repo > 0 || dossier.sourceMap.some((source) => Boolean(source.filePath));
  if (repoGrounded && !unresolvedCodeEditBeforeShaping) {
    const guarded = stripUnbackedFileClaims(answer, {
      workspaceRoot: input.workspacePath || process.cwd(),
      evidence: evidencePaths(dossier),
    });
    if (guarded.removed.length > 0) {
      answer = guarded.answer;
      repairAttempts++;
      recordDossierUnknown(dossier, `Removed claims about missing workspace files: ${guarded.removed.join(", ")}`);
    }
  }

  // A blanket verdict ("neither is callable") that contradicts the answer's own status rows is
  // rewritten line by line from those rows; the rest of the answer is left as written.
  const capabilityContradiction = unresolvedCodeEditBeforeShaping ? null : findCapabilityVerdictContradiction(answer);
  if (capabilityContradiction) {
    const repaired = await repairCapabilityVerdictLines({
      provider: input.provider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      answer,
      contradiction: capabilityContradiction,
    });
    if (repaired) {
      answer = repaired;
      repairAttempts++;
    } else {
      recordDossierUnknown(dossier, "A capability verdict line disagreed with the status rows and could not be repaired");
    }
  }

  answer = ensureRepoAuditFileEvidence(
    ensureProofSplitLabels(moveNoMutationDisclaimerAfterVerdict(answer, finalSynthesisContract), finalSynthesisContract),
    finalSynthesisContract,
    dossier,
  );
  let finalSynthesisValidation = validateFinalSynthesisShape(answer, finalSynthesisContract);
  if (
    boundedCapabilityStatusAudit &&
    finalSynthesisContract.type === "capability_audit" &&
    (
      answerLooksLikeUnrelatedExactMemory(answer) ||
      finalSynthesisValidation.missingSignals.includes("evidence") ||
      finalSynthesisValidation.missingSignals.length >= 3
    )
  ) {
    answer = formatCapabilityAuditFallback({ message: input.message, dossier, toolResults });
    finalSynthesisValidation = validateFinalSynthesisShape(answer, finalSynthesisContract);
    repairAttempts++;
  }
  // A missing direct opening is usually a lead-in line ("Here's the plan:"). Dropping it gives the
  // answer its real first line without a model call that has to reproduce the whole answer.
  if (
    !finalSynthesisValidation.ok &&
    !unresolvedCodeEditBeforeShaping &&
    finalSynthesisValidation.missingSignals.every((signal) => signal === "direct_answer" || signal === "direct_recommendation")
  ) {
    const withoutLeadIn = dropLeadInLine(answer);
    if (withoutLeadIn) {
      const leadInValidation = validateFinalSynthesisShape(withoutLeadIn, finalSynthesisContract);
      if (leadInValidation.missingSignals.length < finalSynthesisValidation.missingSignals.length) {
        answer = withoutLeadIn;
        finalSynthesisValidation = leadInValidation;
      }
    }
  }
  if (!finalSynthesisValidation.ok && !unresolvedCodeEditBeforeShaping) {
    const repaired = await repairFinalSynthesisContract({
      message: modelMessage,
      provider: input.provider,
      modelId: input.modelId,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      answer,
      contract: finalSynthesisContract,
      missingSignals: finalSynthesisValidation.missingSignals,
      maxTokens: input.maxTokens,
    });
    if (repaired) {
      const normalizedRepaired = ensureRepoAuditFileEvidence(
        ensureProofSplitLabels(moveNoMutationDisclaimerAfterVerdict(repaired, finalSynthesisContract), finalSynthesisContract),
        finalSynthesisContract,
        dossier,
      );
      const repairedValidation = validateFinalSynthesisShape(normalizedRepaired, finalSynthesisContract);
      if (
        repairedValidation.missingSignals.length <= finalSynthesisValidation.missingSignals.length &&
        repairKeepsTheAnswer(answer, normalizedRepaired)
      ) {
        answer = normalizedRepaired;
        finalSynthesisValidation = repairedValidation;
        repairAttempts++;
      }
    }
  }

  answer = ensureRepoAuditFileEvidence(
    ensureProofSplitLabels(moveNoMutationDisclaimerAfterVerdict(answer, finalSynthesisContract), finalSynthesisContract),
    finalSynthesisContract,
    dossier,
  );
  // Deterministic format enforcement: trim over-count bullets/sentences when
  // the user stated an exact format (models drift even with the hard contract).
  if (answerShape.explicitFormat) {
    const { enforceExplicitFormat } = await import("@/lib/channels/universal-answer-shape");
    answer = enforceExplicitFormat(answer, answerShape.explicitFormat).answer;
  }
  if (answerShape.requestedSections.length > 0) {
    answer = normalizeRequestedSectionHeadings(answer, answerShape.requestedSections).answer;
  }
  if (boundedCapabilityStatusAudit && !repoNativeCommandRequest) {
    answer = stripUnrequestedUnixVerificationSection(answer);
  }

  finalSynthesisValidation = validateFinalSynthesisShape(answer, finalSynthesisContract);

  if (!finalSynthesisValidation.ok && finalSynthesisContract.type !== "general") {
    const note = `\n\nNot proven in this answer: ${finalSynthesisValidation.missingSignals.join(", ")}.`;
    if (!answer.includes("Not proven in this answer:")) answer += note;
  }

  return {
    answer,
    toolsUsed,
    tokensUsed,
    routeSource: "agentic:universal",
    toolResults,
    investigationPlan: plan,
    criticReports,
    continuationCount,
    repairAttempts,
    dossier,
    metadata: {
      routeSource: "agentic:universal",
      agenticRequired: true,
      taskHints: input.taskHints ?? {},
      sourceCategoryWebResearch,
      boundedCapabilityStatusAudit,
      repoCriterionAudit,
      repoSecurityAudit,
      repoNativeCommandRequest,
      workflowInventoryReview,
      finalSynthesisContract: {
        type: finalSynthesisContract.type,
        requiredSignals: finalSynthesisContract.requiredSignals,
        missingSignalsAfterDraft: finalSynthesisValidation.missingSignals,
      },
      evidenceMode,
      answerShape,
      evidenceBudget,
      researchSourceLens,
      initialMaxToolCalls,
      planner: {
        usedFallback: planResult.usedFallback,
        dimensions: plan.dimensions.map((dimension) => ({
          id: dimension.id,
          priority: dimension.priority,
          evidenceNeeded: dimension.evidenceNeeded,
        })),
      },
      criticSkippedForPrecisionPass,
      critic: criticReports.map((report) => ({
        decision: report.decision,
        confidence: report.confidence,
        scores: report.scores,
        findings: report.findings,
        missingEvidence: report.missingEvidence,
        summary: summariseCriticDecision(report),
      })),
      dossier: {
        items: dossier.items.length,
        sources: dossier.sourceMap.length,
        coverage: dossier.coverage,
        toolFailures: dossier.toolFailures.length,
        unrecoveredFailures: dossier.toolFailures.filter((failure) => !failure.recovered).length,
        contradictions: dossier.contradictions.length,
        unknowns: dossier.unknowns.length,
      },
      continuationCount,
      repairAttempts,
      toolsUsed,
      toolResults,
      postEditVerification: postEditVerification
        ? {
            isCodeEditTask: postEditVerification.isCodeEditTask,
            changedFiles: postEditVerification.changedFiles,
            requiredVerificationProbes: postEditVerification.requiredVerificationProbes,
            verificationAttempts: postEditVerification.verificationAttempts.map((attempt) => ({
              toolName: attempt.toolName,
              ok: attempt.ok,
              commandOrSummary: attempt.commandOrSummary,
              kind: attempt.kind,
              strength: attempt.strength,
            })),
            successfulVerificationCount: postEditVerification.successfulVerificationCount,
            failedVerificationCount: postEditVerification.failedVerificationCount,
            issues: postEditVerification.issues,
            requiresContinuation: postEditVerification.requiresContinuation,
          }
        : undefined,
      codeEditVerification: postEditVerification?.codeEditDossier
        ? {
            changedFiles: postEditVerification.codeEditDossier.changedFiles,
            riskLevel: postEditVerification.codeEditDossier.risk.level,
            riskReasons: postEditVerification.codeEditDossier.risk.reasons,
            contractProbeCount: postEditVerification.verificationContract?.probes.length ?? 0,
            missingRequiredProbes: postEditVerification.verificationContract?.probes
              .filter((probe) => probe.priority === "required" && !probe.satisfied)
              .map((probe) => probe.id) ?? [],
            commandEvidence: postEditVerification.codeEditDossier.commandEvidence.map((evidence) => ({
              kind: evidence.kind,
              strength: evidence.strength,
              ok: evidence.ok,
            })),
            sameAgentRepairAttempts: postEditContinuationAttempts + sameAgentPostFreshRepairAttempts,
            freshVerifierUsed: Boolean(freshVerifierResult && freshVerifierResult.verdict !== "skipped"),
            freshVerifierVerdict: freshVerifierResult?.verdict,
            finalVerified: postEditVerification.successfulVerificationCount > 0 &&
              !(postEditVerification.verificationContract?.probes.some((probe) => probe.priority === "required" && !probe.satisfied) ?? false),
          }
        : undefined,
      ...(sourceCategoryWebResearch
        ? {
            evidenceContract: sourceCategoryEvidenceContract,
            broadEvidenceMetrics: {
              urlsFetched: externalSourceCount,
              webEvidenceItems: successfulWebEvidenceCount,
            },
          }
        : {}),
      ...(!sourceCategoryWebResearch && researchSourceLens
        ? {
            broadEvidenceMetrics: {
              urlsFetched: externalSourceCount,
              webEvidenceItems: successfulWebEvidenceCount,
            },
          }
        : {}),
    },
  };
}
