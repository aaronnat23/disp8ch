import type { UniversalInvestigationPlan } from "@/lib/channels/universal-agentic-planner";
import { isResponseOnlyPlan } from "@/lib/channels/response-only-plan";
import type { UniversalEvidenceDossier } from "@/lib/channels/universal-evidence-dossier";
import { stripProhibitedEditPhrases } from "@/lib/channels/edit-prohibition";
import { isRepoFactLookupRequest } from "@/lib/channels/repo-lookup-intent";

export type UniversalAnswerShape = {
  intent:
    | "direct_answer"
    | "research_synthesis"
    | "repo_audit"
    | "capability_status"
    | "workflow_design"
    | "code_change"
    | "goal_update";
  depth: "brief" | "standard" | "rich";
  preferredSections: string[];
  maxTargetChars: number;
  mustPreserve: string[];
  avoid: string[];
  /** Hard user-stated format constraint (e.g. "exactly 2 sentences", "3 bullets"). */
  explicitFormat: string | null;
  /** User-stated semantic section order from a `Return:` / `Respond with:` clause. */
  requestedSections: string[];
};

/** Detect a response-length instruction, not an adjective inside an artifact spec. */
export function asksForBriefResponse(text: string): boolean {
  const value = String(text || "").trim();
  return (
    /\b(?:tl;?dr|in\s+brief|one[-\s]liner|one\s+paragraph|quick\s+answer|just\s+the\s+answer)\b/i.test(value) ||
    /\b(?:answer|reply|respond|explain|response)\s+(?:to\s+me\s+)?(?:briefly|concisely|shortly)\b/i.test(value) ||
    /\b(?:be|stay)\s+(?:brief|concise)\b/i.test(value) ||
    /\bkeep\s+(?:(?:the|your|this)\s+)?(?:answer|response|reply|explanation|it)\s+(?:short|brief|concise|simple)\b/i.test(value) ||
    /\b(?:give|provide|return)\s+(?:me\s+)?(?:a\s+)?(?:short|brief|concise)\s+(?:answer|response|reply|explanation|summary)\b/i.test(value) ||
    /\bjust\s+(?:a\s+)?(?:short|brief|concise)\s+(?:answer|response|reply|summary|sketch)\b/i.test(value)
  );
}

function asksForRich(text: string): boolean {
  return /\b(?:detailed|thorough|deep|rich|complete|comprehensive|full|compare|audit|implementation plan|step by step|release recommendation|release readiness|criteria|criterion|evidence table|residual risks?)\b/i.test(text);
}

// "two-sentence note", "exactly 3 bullets", "5 lines", "under 50 words" —
// when the user states a count/format, it is a hard contract for the final answer.
const WORD_NUMBERS = "one|two|three|four|five|six|seven|eight|nine|ten";
export function extractExplicitFormatConstraint(message: string): string | null {
  const text = String(message || "");
  const strong = text.match(
    new RegExp(
      String.raw`\b(?:exactly|keep(?:\s+it)?(?:\s+to)?|use|include|give|return|provide|write|make)\s+(?:exactly\s+)?(\d{1,2}|${WORD_NUMBERS})[-\s]+(?:short\s+|brief\s+|concise\s+|technical\s+|simple\s+|key\s+|main\s+)?(sentences?|bullets?|bullet\s+points?|lines?|paragraphs?|items?)\b`,
      "i",
    ),
  );
  const general = text.match(
    new RegExp(
      String.raw`\b(?:exactly\s+)?(\d{1,2}|${WORD_NUMBERS})[-\s]+(?:short\s+|brief\s+|concise\s+|technical\s+|simple\s+|key\s+|main\s+)?(sentences?|bullets?|bullet\s+points?|lines?|paragraphs?|items?)\b`,
      "i",
    ),
  );
  const limit = text.match(/\b(?:under|at\s+most|no\s+more\s+than|max(?:imum)?\s+of?)\s+(\d{1,3})\s+(words?|sentences?|bullets?|lines?|characters?)\b/i);
  const match = strong || general || limit;
  if (!match) return null;
  const base = `${match[1]} ${match[2]}`.toLowerCase();
  const eachBulletWords = text.match(/\beach\s+bullet[\s\S]{0,30}?\b(under|at\s+most|no\s+more\s+than)\s+(\d{1,3})\s+words?\b/i);
  return eachBulletWords && /bullet|item/.test(base)
    ? `${base}, each ${eachBulletWords[1].toLowerCase()} ${eachBulletWords[2]} words`
    : base;
}

// Colon-introduced section lists: "Return: a, b, and c", "Include: ...", "Give: ...", "Cover: ...".
// The colon is mandatory so ordinary prose such as "include the file path" never parses as a list.
// The original response verbs are tried first so a later "include:" never shadows an earlier "Return:".
const REQUESTED_SECTION_LISTS: RegExp[] = [
  /\b(?:return|respond\s+with|structure\s+(?:the\s+)?answer\s+as)\s*:\s*([^\n.!?]{12,360})(?:[.!?](?:\s|$)|$)/i,
  /\b(?:reply\s+with|include|give|cover|provide)(?:\s+(?:these|the\s+following)(?:\s+sections?)?)?\s*:\s*([^\n.!?]{12,360})(?:[.!?](?:\s|$)|$)/i,
  // "an operator brief with exactly four sections: Summary, Customer Impact, Actions, and Unknowns"
  /\b(?:sections?|headings?)\s*:\s*([^\n.!?]{12,360})(?:[.!?](?:\s|$)|$)/i,
];

function parseRequestedSectionList(raw: string): string[] {
  const sections = raw
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)
    .map((part) => part.trim().replace(/^(?:then|finally)\s+/i, ""))
    .filter((part) => part.length >= 2 && part.length <= 70);

  if (sections.length < 2 || sections.length > 8) return [];
  if (sections.some((section) => /[{}[\]<>`]|https?:\/\//i.test(section))) return [];
  return sections;
}

export function extractRequestedAnswerSections(message: string): string[] {
  const text = String(message || "");
  for (const pattern of REQUESTED_SECTION_LISTS) {
    const match = text.match(pattern);
    if (!match?.[1]) continue;
    const sections = parseRequestedSectionList(match[1]);
    if (sections.length > 0) return sections;
  }
  return [];
}

/**
 * Prompt wording for a user-stated section list. Shared by the universal answer shape and the
 * composition path so both tell the model the same thing: use these headings, keep the counts,
 * and do not substitute a generic template.
 */
export function formatRequestedSectionContract(sections: string[]): string {
  if (sections.length === 0) return "";
  // Long items ("its percentage share of the paid total rounded to one decimal place") are
  // deliverables, not section titles: cover each in order in the format the user asked for.
  if (sections.some((section) => section.split(/\s+/).filter(Boolean).length > 7)) {
    return `REQUIRED DELIVERABLES: cover every one of these, in this order: ${sections.join("; ")}. Keep the user's requested format (for example a table, then the numbers); do not turn each item into its own heading. Preserve every stated count. Do not add generic recommendation, tradeoff, evidence, or source-category sections.`;
  }
  const headings = sections.map(toSectionHeading);
  return `REQUIRED SECTION CONTRACT: use these headings, in Title Case, in this exact order: ${headings.join(", ")}. Use one consistent heading style for all of them. Preserve every stated semantic count inside them (for example, two alternatives or five checks). Do not substitute generic recommendation, tradeoff, evidence, or source-category sections.`;
}

const LOWERCASE_HEADING_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "per", "the", "to", "via", "vs", "with"]);

/** "next five checks in order" -> "Next Five Checks in Order". Acronyms and mixed-case words are kept. */
export function toSectionHeading(section: string): string {
  return section
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      if (/[A-Z]/.test(word)) return word;
      if (index > 0 && LOWERCASE_HEADING_WORDS.has(word.toLowerCase())) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function normalizeHeadingLabel(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+|next|in\s+order)\b/g, " ")
    .replace(/\b(?:the|a|an)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Index of the requested section a heading label names, or -1. */
function requestedSectionIndex(label: string, sections: string[]): number {
  const heading = normalizeHeadingLabel(label);
  if (heading.length < 3) return -1;
  return sections.findIndex((section) => {
    const wanted = normalizeHeadingLabel(section);
    return wanted.length >= 3 && (heading === wanted || heading.includes(wanted) || wanted.includes(heading));
  });
}

/**
 * Presentation fix for a user-stated section list. When the answer writes some requested sections
 * as markdown headings and others as a bold line ("**Customer Impact**") or a bold lead-in
 * ("**Actions:** ..."), the bold ones are rewritten at the heading level the others use. Text is
 * never changed or reordered, and an answer that uses one style throughout is returned unchanged.
 */
export function normalizeRequestedSectionHeadings(
  answer: string,
  sections: string[],
): { answer: string; changed: boolean } {
  const text = String(answer || "");
  if (sections.length < 2 || !text.trim()) return { answer: text, changed: false };
  const lines = text.split("\n");
  type Found = { index: number; section: number; style: "markdown" | "bold"; level?: number; label: string; rest?: string };
  const found: Found[] = [];
  let inFence = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const markdown = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (markdown) {
      const label = markdown[2].replace(/\*\*/g, "").replace(/\s*:\s*$/, "").trim();
      const section = requestedSectionIndex(label, sections);
      if (section >= 0) found.push({ index, section, style: "markdown", level: markdown[1].length, label });
      continue;
    }
    const boldLine = /^\s*\*\*([^*\n]{2,80}?)\s*:?\s*\*\*\s*:?\s*$/.exec(line);
    if (boldLine) {
      const section = requestedSectionIndex(boldLine[1], sections);
      if (section >= 0) found.push({ index, section, style: "bold", label: boldLine[1].trim() });
      continue;
    }
    const boldLead = /^\s*\*\*([^*\n]{2,80}?)\s*:?\s*\*\*\s*:?\s+(\S.*)$/.exec(line);
    if (boldLead) {
      const section = requestedSectionIndex(boldLead[1], sections);
      if (section >= 0) found.push({ index, section, style: "bold", label: boldLead[1].trim(), rest: boldLead[2] });
    }
  }
  const markdownLevels = found.filter((item) => item.style === "markdown").map((item) => item.level ?? 2);
  // Only the first bold occurrence of a section that has no markdown heading is a heading; a later
  // bold lead-in with the same words is body text.
  const sectionsWithHeading = new Set(found.filter((item) => item.style === "markdown").map((item) => item.section));
  const bold: Found[] = [];
  for (const item of found) {
    if (item.style !== "bold" || sectionsWithHeading.has(item.section)) continue;
    sectionsWithHeading.add(item.section);
    bold.push(item);
  }
  if (markdownLevels.length === 0 || bold.length === 0) return { answer: text, changed: false };
  const counts = new Map<number, number>();
  for (const level of markdownLevels) counts.set(level, (counts.get(level) ?? 0) + 1);
  const level = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const hashes = "#".repeat(level);
  for (const item of bold) {
    lines[item.index] = item.rest ? `${hashes} ${item.label}\n${item.rest}` : `${hashes} ${item.label}`;
  }
  return { answer: lines.join("\n"), changed: true };
}

export function inferUniversalAnswerShape(input: {
  message: string;
  plan?: UniversalInvestigationPlan | null;
  dossier?: UniversalEvidenceDossier | null;
  taskHints?: Record<string, unknown>;
}): UniversalAnswerShape {
  // A response-only plan's wording is boundary text ("do not claim repository evidence"), not the
  // user's subject, so only the request itself is read then.
  const planText = isResponseOnlyPlan(input.plan)
    ? ""
    : `${input.plan?.taskSummary ?? ""}\n${input.plan?.finalAnswerCriteria.join("\n") ?? ""}`;
  const text = `${input.message}\n${planText}`;
  const lower = text.toLowerCase();
  // "Implementation" or "architecture" points at this code only with a determiner ("the current
  // implementation"), never in "a two-week implementation plan" for some other app.
  const hasRepo = input.plan?.dimensions.some((dimension) => dimension.evidenceNeeded.includes("repo")) ||
    /\b(?:repo|codebase|source file|security audit|file:line)\b/i.test(lower) ||
    /\b(?:this|the|our|current|existing)\s+(?:(?:app|project|repo|code)'?s?\s+)?(?:implementation|architecture)\b(?!\s+plan)/i.test(lower);
  const hasWeb = input.plan?.dimensions.some((dimension) => dimension.evidenceNeeded.includes("web")) ||
    /\b(?:research|current|latest|source|sources|citation|official docs|compare|recommend)\b/i.test(lower);
  const hasWorkflow = /\b(?:workflow|automation|node|trigger|webhook|cron|schedule)\b/i.test(lower);
  const hasCapability = /\b(?:implemented|configured|callable|available now|capability|feature status|missing provider|fallback)\b/i.test(lower);
  // "Do not edit files" is a read-only boundary, not a request to change code.
  const hasCodeChange = /\b(?:edit|change code|modify|patch|implement|fix bug|refactor)\b/i.test(stripProhibitedEditPhrases(lower));
  const hasGoal = Boolean(input.taskHints?.standingGoal) || /\b(?:goal|subgoal|long-horizon|daemon|board task)\b/i.test(lower);

  // A short factual repo question ("which file defines X, how many entries, cite lines") wants a
  // direct answer plus its evidence, not the audit sections.
  const repoLookup =
    (hasRepo || input.taskHints?.likelyNeedsRepo === true) &&
    !hasCodeChange &&
    input.taskHints?.likelyNeedsWeb !== true &&
    isRepoFactLookupRequest(input.message);

  let intent: UniversalAnswerShape["intent"] = "direct_answer";
  if (hasCodeChange) intent = "code_change";
  else if (repoLookup) intent = "direct_answer";
  else if (hasCapability) intent = "capability_status";
  else if (hasRepo) intent = "repo_audit";
  else if (hasWorkflow) intent = "workflow_design";
  else if (hasWeb) intent = "research_synthesis";
  else if (hasGoal) intent = "goal_update";

  const evidenceCount = input.dossier
    ? input.dossier.sourceMap.length + input.dossier.coverage.web + input.dossier.coverage.repo + input.dossier.coverage.app_state
    : 0;
  const depth: UniversalAnswerShape["depth"] = asksForBriefResponse(input.message)
    ? "brief"
    : asksForRich(text) || evidenceCount >= 10 || intent === "repo_audit"
      ? "rich"
      : "standard";

  const sectionMap: Record<UniversalAnswerShape["intent"], string[]> = {
    // No generic section names for a direct answer: a plan, brief or explanation takes the shape the
    // request implies, and a suggested "Answer" heading ended up as a literal "## Answer" on top of it.
    direct_answer: [],
    research_synthesis: ["Recommendation", "Evidence", "Tradeoffs", "Verification Gaps"],
    repo_audit: ["Finding", "Evidence", "Risk", "Fix", "Verification"],
    capability_status: ["Capability", "Implemented", "Configured/Callable", "Fallback/Missing", "Evidence"],
    workflow_design: ["Trigger", "Nodes", "Data Flow", "Risks", "Tests"],
    code_change: ["Changes", "Files", "Verification", "Risks"],
    goal_update: ["Progress", "Judgment", "Next Task", "Blockers"],
  };

  const maxTargetChars = depth === "brief" ? 1800 : depth === "rich" ? 9000 : 5200;
  const requestedSections = extractRequestedAnswerSections(input.message);
  return {
    intent,
    depth,
    preferredSections: requestedSections.length > 0
      ? requestedSections
      : repoLookup
        ? ["Answer", "Evidence"]
        : sectionMap[intent],
    maxTargetChars,
    mustPreserve: [
      "directly answer the user request",
      requestedSections.length > 0
        ? `use the requested sections in order: ${requestedSections.join(", ")}`
        : "",
      "cite concrete file paths or source URLs when evidence exists",
      "state unknowns and blockers plainly",
      "separate evidence-backed facts from inference",
    ].filter(Boolean),
    avoid: [
      "generic templates",
      "benchmark IDs or prior comparison artifacts",
      "overstating configuration/callability",
      "source links that do not support nearby claims",
    ],
    explicitFormat: extractExplicitFormatConstraint(input.message),
    requestedSections,
  };
}

export function formatAnswerShapeForPrompt(shape: UniversalAnswerShape): string {
  return [
    `Answer intent: ${shape.intent}`,
    `Target depth: ${shape.depth}`,
    `Target length: up to about ${shape.maxTargetChars} characters unless the user's explicit format requires otherwise.`,
    shape.explicitFormat
      ? `HARD FORMAT CONTRACT: the user asked for ${shape.explicitFormat}. The final answer must contain exactly that — no extra sentences, headers, sections, evidence blocks, recommendations, or preambles. Format/count compliance overrides every depth and section guideline above.`
      : "",
    shape.explicitFormat
      ? ""
      : shape.requestedSections.length > 0
        ? formatRequestedSectionContract(shape.requestedSections)
        : shape.preferredSections.length > 0
          ? `Useful sections: ${shape.preferredSections.join(", ")}`
          : "",
    `Must preserve: ${shape.mustPreserve.join("; ")}`,
    `Avoid: ${shape.avoid.join("; ")}`,
  ].filter(Boolean).join("\n");
}


// ── Deterministic post-format enforcement ──
// Models drift on exact counts even with a hard contract in the prompt. When
// the user asked for N bullets/sentences/lines and the answer exceeds N, trim
// deterministically (keep the first N) instead of trusting a retry.
const WORD_TO_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

export function enforceExplicitFormat(answer: string, constraint: string | null): { answer: string; trimmed: boolean } {
  if (!constraint) return { answer, trimmed: false };
  const match = constraint.match(/^(\d{1,3}|[a-z]+)\s+(sentences?|bullets?|bullet\s+points?|lines?|items?)/i);
  if (!match) return { answer, trimmed: false };
  const n = WORD_TO_NUM[match[1].toLowerCase()] ?? Number(match[1]);
  if (!Number.isFinite(n) || n < 1) return { answer, trimmed: false };
  const unit = match[2].toLowerCase();

  if (/bullet|item|line/.test(unit)) {
    const lines = answer.split("\n");
    const bulletIdx = lines.map((line, i) => (/^\s*(?:[-*•]|\d+[.)])\s+/.test(line) ? i : -1)).filter((i) => i >= 0);
    const perBullet = constraint.match(/each\s+(under|at\s+most|no\s+more\s+than)\s+(\d{1,3})\s+words/i);
    const maxWords = perBullet ? Math.max(1, Number(perBullet[2]) - (perBullet[1].toLowerCase() === "under" ? 1 : 0)) : null;
    const existingBullets = bulletIdx.map((index) => lines[index]!
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .trim());
    const proseClauses = answer
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
      .split(/\r?\n+|;\s+|(?<=[.!?])\s+/)
      .map((clause) => clause
        .replace(/^#{1,6}\s*/, "")
        .replace(/^(?:use|answer|proven|likely|unknown|recommendation)\s*:\s*/i, "")
        .trim())
      .filter((clause) => clause.length > 0);
    const candidates = [...existingBullets, ...proseClauses]
      .filter((clause, index, all) => all.findIndex((item) => item.toLowerCase() === clause.toLowerCase()) === index);
    if (candidates.length < n) {
      const words = answer
        .replace(/[#*_`]/g, " ")
        .replace(/^(?:use|answer|proven|likely|unknown|recommendation)\s*:\s*/gim, "")
        .split(/\s+/)
        .filter(Boolean);
      const chunkSize = Math.ceil(words.length / n);
      for (let start = 0; start < words.length && candidates.length < n; start += chunkSize) {
        candidates.push(words.slice(start, start + chunkSize).join(" "));
      }
    }
    if (candidates.length < n) return { answer, trimmed: false };
    const bullets = candidates.slice(0, n).map((candidate) => {
      const words = candidate.split(/\s+/).filter(Boolean);
      return `- ${(maxWords ? words.slice(0, maxWords) : words).join(" ")}`;
    });
    const normalized = bullets.join("\n").trim();
    return { answer: normalized, trimmed: normalized !== answer.trim() };
  }

  if (/sentence/.test(unit)) {
    const flat = answer.replace(/\s+/g, " ").trim();
    const sentences = flat.match(/[^.!?]+[.!?]+(?:\s|$)/g) ?? [];
    if (sentences.length <= n) return { answer, trimmed: false };
    return { answer: sentences.slice(0, n).join("").trim(), trimmed: true };
  }

  return { answer, trimmed: false };
}
