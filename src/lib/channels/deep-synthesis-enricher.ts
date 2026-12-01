import type { ModelProvider } from "@/types/model";
import { callModel } from "@/lib/agents/multi-provider";
import { detectContextLeak } from "@/lib/channels/context-leak-guard";

export type DepthTier = "normal" | "thorough" | "exhaustive";

/**
 * What `safeAnswer` is.
 * - `answer`: a user-facing draft to expand. The model builds on it and keeps its structure.
 * - `evidence_context`: instructions, rules, or a catalogue. It is reference material for the
 *   model and must never be preserved, quoted, or shown; the model writes the answer from scratch.
 */
export type DraftRole = "answer" | "evidence_context";

export type DeepEnrichmentInput = {
  userMessage: string;
  safeAnswer: string;
  evidencePromptBlock: string;
  routeSource: string;
  depthTier: DepthTier;
  requiredSections: string[];
  provider: ModelProvider;
  modelId: string;
  apiKey: string;
  baseUrl?: string | null;
  draftRole?: DraftRole;
  /** Test seam. Defaults to the real provider call. */
  callModelImpl?: typeof callModel;
};

export type DeepEnrichmentResult = {
  answer: string;
  usedModel: boolean;
  diagnostics: {
    promptChars: number;
    answerChars: number;
    tokensUsed: number;
    rejectedReason?: string;
  };
};

// Explicit-depth answers can legitimately take minutes on real providers
// (thousands of output tokens). A short timeout makes the route burn the wait
// and then fall back to the shallow draft — worst of both. Tier-aware budgets:
const DEFAULT_DEEP_ENRICHMENT_TIMEOUT_MS = 60_000;
const DEPTH_TIER_TIMEOUT_MS: Record<string, number> = {
  thorough: 120_000,
  exhaustive: 180_000,
};

function readPositiveEnv(name: string): number | null {
  const raw = process.env[name];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const ENRICHMENT_SYSTEM_PROMPT = [
  "You are disp8ch AI's depth enricher. Your task is to expand a safe grounded draft answer into a more thorough, detailed response.",
  "",
  "RULES:",
  "1. BUILD UPON the safe draft. Keep all verified facts, citations, and evidence from the draft.",
  "2. ADD detail, structure, and explanation where the draft is thin. Include concrete findings, call chains, and data flow descriptions.",
  "3. Use ONLY verified evidence for file/source behavior claims. Never invent unsupported facts.",
  "4. Search/list/candidate evidence can only be labeled as candidate — never as verified behavior.",
  "5. Preserve all safety and read-only boundaries. Do not propose mutations or edits for read-only prompts.",
  "6. Prefer exact file:line references when the draft includes them. Add more specific line refs when available.",
  "7. Include unknowns and limitations explicitly instead of guessing.",
  "8. Do not output raw tool syntax, XML, DSML, or internal evidence IDs.",
  "9. Keep the user's requested shape and exact counts where applicable — do not change numbered deliverables.",
  "10. Maintain the draft's structural organization but add subsections and detail within each section.",
  "11. The final answer must stand alone as a decision-ready, complete artifact.",
  "12. Do not pad or add filler. Every expansion should add concrete value from the evidence.",
   ].join("\n");

function buildDepthInstructions(tier: DepthTier, requiredSections: string[]): string {
  const sectionsText = requiredSections.length > 0
    ? `Required output sections: ${requiredSections.join(", ")}. Ensure each section is substantial with concrete content.`
    : "";

  switch (tier) {
    case "exhaustive":
      return [
        "DEPTH TIER: EXHAUSTIVE",
        "This prompt warrants maximum depth. Expand the draft significantly:",
        "- Add detailed call chain / data flow tracing with specific file:line references",
        "- Include a comprehensive evidence table mapping claims to files",
        "- Add concrete risks, failure modes, and mitigation strategies",
        "- Include a detailed implementation plan with files to touch and rationale",
        "- Add concrete regression test cases",
        "- Include remaining unknowns and confidence levels",
        "- Add executive summary and conclusion sections if not present",
        sectionsText,
        "Target: the answer should be detailed enough for a senior engineer to make implementation decisions without further questions.",
      ].filter(Boolean).join("\n");
    case "thorough":
      return [
        "DEPTH TIER: THOROUGH",
        "Expand the draft with additional detail where it adds value:",
        "- Flesh out call chains and data flows",
        "- Add concrete examples and file references where the draft is abstract",
        "- Include risks and limitations where relevant",
        "- Expand thin sections with evidence-backed detail",
        sectionsText,
        "Target: a thorough answer that covers the main investigation paths and practical considerations.",
      ].join("\n");
    default:
      return [
        "DEPTH TIER: NORMAL",
        "Keep the draft at its current level of detail. Only fill in missing required sections or fix inconsistencies.",
        "Do not significantly expand the answer length.",
        sectionsText,
      ].filter(Boolean).join("\n");
  }
}

export function shouldEnrich(depthTier: DepthTier): boolean {
  return depthTier === "thorough" || depthTier === "exhaustive";
}

export function classifyDepthTier(message: string, profileKind: string | null): DepthTier {
  const lowered = message.toLowerCase();

  const exhaustiveSignals = [
    /\b(?:deep|exhaustive|comprehensive|full)\s+(?:audit|inspection|analysis|review|investigation)\b/i,
    /\b(?:root\s+cause|call\s+chain|data\s+flow|architecture\s+trace)\b.*\b(?:complete|detailed|thorough|exhaustive)\b/i,
    /\b(?:compare|versus|vs\.?|benchmark|parity)\b.*\b(?:reference\s+(?:app|agent)|both\s+(?:apps?|agents?|systems?))\b.*\b(?:detailed|full|complete|exhaustive)\b/i,
    /\b(?:files?\s+to\s+touch|risks?|tests?|acceptance\s+criteria)\b.*\b(?:implementation\s+plan|fix\s+plan|upgrade\s+plan)\b/i,
    /\b(?:exhaustive|comprehensive)\s+(?:list|table|breakdown|summary)\b/i,
    /\b(?:reveal|expose|uncover)\s+(?:every|all)\s+(?:detail|call|path|file|function|component)\b/i,
  ];

  if (exhaustiveSignals.some((p) => p.test(message))) {
    return "exhaustive";
  }

  const thoroughSignals = [
    /\b(?:audit|inspect|review|analy[sz]e|examine|investigate)\b[\s\S]{0,120}\b(?:codebase|repo|workspace|code|files?|implementation)\b/i,
    /\b(?:implementation\s+plan|fix\s+plan|upgrade\s+plan|improvement\s+plan)\b/i,
    /\b(?:architecture|pipeline|call\s+chain|data\s+flow|trace)\b/i,
    /\b(?:design|propose|suggest)\b.*\b(?:workflow|node|trigger|automation)\b/i,
    /\b(?:compare|versus|vs\.?)\b.*\b(?:reference\s+(?:app|agent)|difference|gap)\b/i,
    /\b(?:quality\s+gap|remaining\s+gap|shallow|regression)\b/i,
    /\b(?:research|synthesi[sz]e)\b.*\b(?:public\s+discussion|community|latest|current)\b/i,
    /\b(?:many\s+tool|tool[\s-]heavy|cross[\s-]source)\b/i,
    /\b(?:capability|runtime)\s+(?:audit|assessment|review)\b/i,
  ];

  if (thoroughSignals.some((p) => p.test(message))) {
    return "thorough";
  }

  if (profileKind && profileKind !== "regression_design") {
    return "thorough";
  }

  return "normal";
}

// Whole-entry limits. `answer` mode keeps the historical limits; reference context may be larger
// (rules plus a full catalogue) and is trimmed on entry boundaries rather than mid-entry.
const ANSWER_DRAFT_MAX_CHARS = 24_000;
const ANSWER_EVIDENCE_MAX_CHARS = 20_000;
const EVIDENCE_CONTEXT_DEFAULT_MAX_CHARS = 48_000;
const EVIDENCE_CONTEXT_MIN_OUTPUT_TOKENS = 6_000;
const EVIDENCE_CONTEXT_DEFAULT_TIMEOUT_MS = 120_000;

/** Trim `text` to at most `maxChars` on a line boundary and say how much was left out. */
export function clipToWholeEntries(text: string, maxChars: number): { text: string; omittedLines: number } {
  const value = String(text || "");
  if (value.length <= maxChars) return { text: value, omittedLines: 0 };
  const cut = value.lastIndexOf("\n", maxChars);
  const kept = cut > 0 ? value.slice(0, cut) : value.slice(0, maxChars);
  const omittedLines = Math.max(1, value.slice(kept.length).split("\n").filter((line) => line.trim()).length);
  return {
    text: `${kept}\n[... ${omittedLines} more line${omittedLines === 1 ? "" : "s"} omitted to fit the context limit]`,
    omittedLines,
  };
}

function evidenceContextMaxChars(): number {
  return readPositiveEnv("DEEP_ENRICHMENT_CONTEXT_MAX_CHARS") ?? EVIDENCE_CONTEXT_DEFAULT_MAX_CHARS;
}

const EVIDENCE_CONTEXT_SYSTEM_PROMPT = [
  "You are disp8ch AI's answer writer. You receive a user request plus REFERENCE MATERIAL: rules, constraints and a catalogue that exist only to make your answer correct.",
  "",
  "RULES:",
  "1. Write the user-facing answer from scratch. The reference material is not a draft and is not part of the answer.",
  "2. NEVER repeat, quote, or reproduce the reference material, its headings, or its rule text. Do not open the answer with the reference heading or with a restatement of its rules.",
  "3. Use only the exact names, fields, and enum values the reference provides. Never invent them.",
  "4. Preserve all safety and read-only boundaries. Do not claim anything was created, saved, scheduled, sent, or executed.",
  "5. Keep the user's requested shape and exact counts where applicable.",
  "6. State unknowns and limitations plainly instead of guessing.",
  "7. Do not output raw tool syntax, XML, DSML, or internal evidence IDs.",
  "8. The final answer must stand alone as a decision-ready, complete artifact. No filler.",
].join("\n");

function buildEvidenceContextDepthInstructions(tier: DepthTier, requiredSections: string[]): string {
  const sectionsText = requiredSections.length > 0
    ? `Required output sections, in this order: ${requiredSections.join(", ")}. Every section must carry concrete content for this request.`
    : "";
  const depth = tier === "exhaustive"
    ? "DEPTH TIER: EXHAUSTIVE. Be complete and specific; cover failure modes, edge cases, and verification in each section."
    : tier === "thorough"
      ? "DEPTH TIER: THOROUGH. Be specific and complete; include concrete examples where they help."
      : "DEPTH TIER: NORMAL. Be complete and specific without padding.";
  return [depth, sectionsText].filter(Boolean).join("\n");
}

export function buildDeepEnrichmentPrompt(params: Pick<
  DeepEnrichmentInput,
  "userMessage" | "safeAnswer" | "evidencePromptBlock" | "depthTier" | "requiredSections" | "draftRole"
>): { systemPrompt: string; userMessage: string } {
  if (params.draftRole === "evidence_context") {
    const clipped = clipToWholeEntries(params.safeAnswer, evidenceContextMaxChars());
    return {
      systemPrompt: [
        EVIDENCE_CONTEXT_SYSTEM_PROMPT,
        "",
        buildEvidenceContextDepthInstructions(params.depthTier, params.requiredSections),
      ].join("\n"),
      userMessage: [
        `Original user request:\n${params.userMessage.slice(0, 4000)}`,
        "",
        "Reference material (for you only; never copy, quote, or restate it in the answer):",
        "<reference>",
        clipped.text,
        "</reference>",
        "",
        params.evidencePromptBlock ? params.evidencePromptBlock.slice(0, ANSWER_EVIDENCE_MAX_CHARS) : "",
        "",
        "Write the answer to the user's request now, from scratch, using the required sections. Output only the answer. Do not repeat or quote the reference material.",
      ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n"),
    };
  }

  return {
    systemPrompt: [ENRICHMENT_SYSTEM_PROMPT, "", buildDepthInstructions(params.depthTier, params.requiredSections)].join("\n"),
    userMessage: [
      `Original user request: ${params.userMessage.slice(0, 500)}`,
      "",
      "Safe grounded draft answer to enrich:",
      "```",
      params.safeAnswer.slice(0, ANSWER_DRAFT_MAX_CHARS),
      "```",
      "",
      params.evidencePromptBlock ? `Evidence available for reference:\n${params.evidencePromptBlock.slice(0, ANSWER_EVIDENCE_MAX_CHARS)}` : "",
      "",
      "Produce the enriched answer. Preserve all citations, facts, and structure from the draft. Add depth within each section.",
      "Do not remove or contradict any verified claims. Label new unsupported claims as candidate/uncertain.",
    ].filter(Boolean).join("\n"),
  };
}

export async function enrichDeepSynthesisAnswer(params: DeepEnrichmentInput): Promise<DeepEnrichmentResult> {
  const { systemPrompt, userMessage } = buildDeepEnrichmentPrompt(params);
  const promptChars = systemPrompt.length + userMessage.length;
  const contextMode = params.draftRole === "evidence_context";
  const call = params.callModelImpl ?? callModel;

  try {
    const tierTokens = params.depthTier === "exhaustive" ? 8000 : params.depthTier === "thorough" ? 6000 : 4000;
    const maxTokens = contextMode ? Math.max(tierTokens, EVIDENCE_CONTEXT_MIN_OUTPUT_TOKENS) : tierTokens;
    const timeoutMs =
      readPositiveEnv("DEEP_AUDIT_ENRICHMENT_TIMEOUT_MS") ??
      (contextMode
        ? Math.max(DEPTH_TIER_TIMEOUT_MS[params.depthTier] ?? 0, EVIDENCE_CONTEXT_DEFAULT_TIMEOUT_MS)
        : DEPTH_TIER_TIMEOUT_MS[params.depthTier] ?? DEFAULT_DEEP_ENRICHMENT_TIMEOUT_MS);
    const result = await withTimeout(
      call({
        provider: params.provider,
        modelId: params.modelId,
        apiKey: params.apiKey,
        baseUrl: params.baseUrl ?? undefined,
        systemPrompt,
        userMessage,
        maxTokens,
        temperature: 0.2,
      }),
      timeoutMs,
      "Deep audit enrichment",
    );

    return {
      answer: result.response || "",
      usedModel: true,
      diagnostics: {
        promptChars,
        answerChars: (result.response || "").length,
        tokensUsed: result.tokensUsed,
      },
    };
  } catch (err) {
    return {
      answer: "",
      usedModel: false,
      diagnostics: {
        promptChars,
        answerChars: 0,
        tokensUsed: 0,
        rejectedReason: String(err),
      },
    };
  }
}

export type AnswerAcceptance = { ok: boolean; issues: string[] };

export type EvidenceContextSynthesisParams = {
  userMessage: string;
  /** Instructions plus reference data, sent to the model as reference material. */
  context: string;
  /** The part of `context` that must never be echoed back. Defaults to all of `context`. */
  leakContext?: string;
  requiredSections: string[];
  depthTier: DepthTier;
  provider: ModelProvider;
  modelId: string;
  apiKey: string;
  baseUrl?: string | null;
  /** Clean up a raw model answer. Return null to reject it outright (for example a markup leak). */
  finalize?: (raw: string) => string | null;
  /** Shape acceptance for the user-facing answer (required sections, no invented names, ...). */
  checkShape?: (answer: string) => AnswerAcceptance;
  callModelImpl?: typeof callModel;
};

export type EvidenceContextSynthesisResult = {
  /** The accepted answer, or "" when none was accepted. Never the context and never a leaked answer. */
  answer: string;
  applied: boolean;
  diagnostics: Record<string, unknown>;
};

const LEAK_REPAIR_SYSTEM_PROMPT = [
  "You repair an answer that wrongly copied internal reference rules into the user-facing text.",
  "Remove the reference rules and any copied context. Output only the answer to the user's request, written in your own words, with the required sections.",
  "Keep every concrete, correct detail the answer already has. Do not add the reference rules back. Do not mention that you removed anything.",
  "Do not output raw tool syntax, XML, DSML, or internal evidence IDs.",
].join("\n");

/**
 * Ask for the answer once, check it for context leakage and shape, and make at most one repair
 * call. A leaked answer is never returned: when the repair still fails the caller gets
 * `applied: false` and an empty answer so it can show its own fallback text.
 */
export async function synthesizeAnswerFromEvidenceContext(
  params: EvidenceContextSynthesisParams,
): Promise<EvidenceContextSynthesisResult> {
  const leakContext = params.leakContext ?? params.context;
  const first = await enrichDeepSynthesisAnswer({
    userMessage: params.userMessage,
    safeAnswer: params.context,
    evidencePromptBlock: "",
    routeSource: "evidence-context-synthesis",
    depthTier: params.depthTier,
    requiredSections: params.requiredSections,
    provider: params.provider,
    modelId: params.modelId,
    apiKey: params.apiKey,
    baseUrl: params.baseUrl,
    draftRole: "evidence_context",
    callModelImpl: params.callModelImpl,
  });
  const diagnostics: Record<string, unknown> = {
    attempted: true,
    usedModel: first.usedModel,
    depthTier: params.depthTier,
    draftRole: "evidence_context",
    ...first.diagnostics,
  };
  if (!first.usedModel || !first.answer.trim()) {
    return { answer: "", applied: false, diagnostics: { ...diagnostics, applied: false, reason: "model unavailable or empty" } };
  }

  const evaluate = (raw: string) => {
    const finalized = params.finalize ? params.finalize(raw) : raw.trim();
    if (finalized === null || !finalized.trim()) {
      return { answer: "", ok: false, leak: null, shape: null, issues: ["rejected_by_finalizer"] as string[] };
    }
    const leak = detectContextLeak({ answer: finalized, context: leakContext });
    const shape = params.checkShape ? params.checkShape(finalized) : { ok: true, issues: [] };
    const issues = [...(leak.leaked ? [`context_leak:${leak.reasons.join("+")}`] : []), ...(shape.ok ? [] : shape.issues)];
    return { answer: finalized, ok: !leak.leaked && shape.ok, leak, shape, issues };
  };

  const firstCheck = evaluate(first.answer);
  if (firstCheck.ok) {
    return { answer: firstCheck.answer, applied: true, diagnostics: { ...diagnostics, applied: true, answerChars: firstCheck.answer.length, repaired: false } };
  }
  if (firstCheck.issues.includes("rejected_by_finalizer")) {
    return { answer: "", applied: false, diagnostics: { ...diagnostics, applied: false, reason: "answer rejected by sanitizer", issues: firstCheck.issues } };
  }

  // One repair call. The reference context is only re-sent when the problem is more than a leak, so
  // a pure leak repair cannot invite the model to copy the rules again.
  const shapeOnlyIssues = firstCheck.shape && !firstCheck.shape.ok ? firstCheck.shape.issues : [];
  const call = params.callModelImpl ?? callModel;
  const repairUser = [
    `Original user request:\n${params.userMessage.slice(0, 4000)}`,
    "",
    `Problems found: ${firstCheck.issues.join(", ")}.`,
    firstCheck.leak?.leaked
      ? "Remove the reference rules; output only the answer. Nothing from the internal rules, headings, or catalogue may be copied."
      : "",
    shapeOnlyIssues.length > 0 && params.requiredSections.length > 0
      ? `Make sure these sections are present, in order: ${params.requiredSections.join(", ")}.`
      : "",
    shapeOnlyIssues.length > 0
      ? `Reference material (for you only; never copy it):\n<reference>\n${clipToWholeEntries(params.context, evidenceContextMaxChars()).text}\n</reference>`
      : "",
    "",
    "Answer to repair:",
    "```",
    (firstCheck.answer || first.answer).slice(0, 24_000),
    "```",
    "",
    "Output only the repaired answer.",
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");

  let repairedRaw = "";
  let repairError: string | undefined;
  try {
    const timeoutMs =
      readPositiveEnv("DEEP_AUDIT_ENRICHMENT_TIMEOUT_MS") ??
      Math.max(DEPTH_TIER_TIMEOUT_MS[params.depthTier] ?? 0, EVIDENCE_CONTEXT_DEFAULT_TIMEOUT_MS);
    const repaired = await withTimeout(
      call({
        provider: params.provider,
        modelId: params.modelId,
        apiKey: params.apiKey,
        baseUrl: params.baseUrl ?? undefined,
        systemPrompt: LEAK_REPAIR_SYSTEM_PROMPT,
        userMessage: repairUser,
        maxTokens: Math.max(params.depthTier === "exhaustive" ? 8000 : 6000, EVIDENCE_CONTEXT_MIN_OUTPUT_TOKENS),
        temperature: 0.1,
      }),
      timeoutMs,
      "Context leak repair",
    );
    repairedRaw = repaired.response || "";
  } catch (err) {
    repairError = String(err);
  }

  const repairCheck = repairedRaw.trim() ? evaluate(repairedRaw) : null;
  if (repairCheck?.ok) {
    return {
      answer: repairCheck.answer,
      applied: true,
      diagnostics: { ...diagnostics, applied: true, answerChars: repairCheck.answer.length, repaired: true, firstIssues: firstCheck.issues },
    };
  }
  // A leak is a hard failure. A leak-free answer that only misses part of the section shape is
  // still a real model-written answer; show the best leak-free candidate (repair first) and record
  // the shape issues instead of replacing it with a "did not complete" fallback.
  // "Substantive" means it covers at least half of the required section headings, so a thin stub is
  // still rejected.
  const coversMostSections = (answer: string): boolean => {
    if (params.requiredSections.length === 0) return answer.trim().length > 0;
    const lower = answer.toLowerCase();
    const present = params.requiredSections.filter((section) => lower.includes(section.toLowerCase())).length;
    return present >= Math.ceil(params.requiredSections.length / 2);
  };
  const leakFree = [repairCheck, firstCheck].find((check) =>
    check && check.answer.trim() && check.leak && !check.leak.leaked && coversMostSections(check.answer),
  );
  if (leakFree) {
    return {
      answer: leakFree.answer,
      applied: true,
      diagnostics: {
        ...diagnostics,
        applied: true,
        answerChars: leakFree.answer.length,
        repaired: true,
        acceptedWithShapeIssues: leakFree.issues,
        firstIssues: firstCheck.issues,
        repairIssues: repairCheck?.issues,
        repairError,
      },
    };
  }
  return {
    answer: "",
    applied: false,
    diagnostics: {
      ...diagnostics,
      applied: false,
      repaired: true,
      reason: repairError ? "repair call failed" : "answer still failed acceptance after one repair",
      firstIssues: firstCheck.issues,
      repairIssues: repairCheck?.issues,
      repairError,
    },
  };
}
