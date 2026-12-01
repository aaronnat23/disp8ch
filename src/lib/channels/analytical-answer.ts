/**
 * Short answers that have to be worked out from content the user supplied or the conversation
 * already holds, rather than written up from it:
 *
 * - selection: picking items out of an earlier list or table ("which of those have no owner");
 * - diagnosis: inferring a cause from stated evidence;
 * - count: an explicit count ("how many", "number of").
 *
 * These are where a model answering without guidance drops an item or picks a step that
 * contradicts the evidence. Each gets a working method (below). Selections and counts also run their
 * single no-tool answer call with light reasoning (`analyticalKindUsesReasoning`); a diagnosis does
 * not, see there. The patterns describe the kind of question, never a specific prompt.
 */
export type AnalyticalAnswerKind = "selection" | "diagnosis" | "count";

/** A question that refers back to a set already on the page and asks which members qualify. */
const SELECTION_OVER_CONTENT =
  /\b(?:which|what)\s+(?:of\s+)?(?:those|these|them|the\s+(?:above|earlier|previous|listed|following))\b/i;

/** A request to infer a cause from evidence. */
const DIAGNOSIS_FROM_EVIDENCE =
  /\b(?:diagnos(?:e|is|ing)|root[-\s]?cause|(?:likely|probable|most\s+likely)\s+(?:cause|trigger|explanation)|what\s+caused|why\s+did\b[^?.\n]{0,60}\b(?:fail|break|crash|slow|spike|drop|stop))/i;

/** An explicit count. Shared with the final synthesizer's precision check. */
export const EXPLICIT_COUNT_REQUEST = /\b(?:exactly\s+how\s+many|how\s+many|number\s+of|count\s+(?:the|of|how))\b/i;

/**
 * An answer worked out from given evidence restates the evidence's own numbers; any other duration,
 * percentage, count or threshold is invented. `provided-figure-grounding.ts` checks the result.
 */
export const NO_NEW_FIGURES_RULE =
  "Use only the figures, times and quantities stated in the evidence. Do not introduce new durations, percentages, counts or thresholds; describe any other magnitude in words.";

/**
 * Working method for each kind, added to the answer call's system prompt. In a direct probe on
 * DeepSeek V4 Flash (OpenRouter, 5 runs each) a two-condition selection over a five-row table was
 * fully right 1/5 with reasoning off, 3/5 with low reasoning, and 5/5 with this instruction.
 */
export function analyticalAnswerInstruction(kind: AnalyticalAnswerKind | null): string {
  switch (kind) {
    case "selection":
      return "This question selects items from content given earlier. Before answering, go through every item of that content and test it against each condition the user named; an item can meet more than one condition. List every item that meets each condition, and keep the user's length limit.";
    case "diagnosis":
      return `This asks for a diagnosis from stated evidence. Rank candidate causes by how many evidence items each explains and say which items each leaves unexplained. Check every containment or remediation step against all of the evidence and leave out any step the evidence suggests would make the failure worse. Mark inference as inference and do not claim a check was run. Do not write 'confirms' or 'proves' for something the evidence only suggests. ${NO_NEW_FIGURES_RULE}`;
    case "count":
      return "This asks for a count. Count by going through the items one at a time, apply every stated filter, and make the stated total match the items you counted. When the items are lines of a list, name the first and last item lines and do not count the line that opens or closes the list.";
    default:
      return "";
  }
}

export function classifyAnalyticalAnswer(message: string): AnalyticalAnswerKind | null {
  const text = String(message || "");
  if (!text.trim()) return null;
  if (SELECTION_OVER_CONTENT.test(text)) return "selection";
  if (DIAGNOSIS_FROM_EVIDENCE.test(text)) return "diagnosis";
  if (EXPLICIT_COUNT_REQUEST.test(text)) return "count";
  return null;
}

/**
 * Whether the kind's answer call runs with light reasoning. Selections and counts keep it: they are
 * exactness questions where earlier runs dropped items and miscounted. A diagnosis does not.
 * On DeepSeek V4 Flash (OpenRouter, 2026-11-30, 10 runs each, diagnosis method and figure rule in
 * the prompt) reasoning off answered in 3-7 s and low reasoning in 6-22 s. Neither setting added a
 * figure absent from the evidence, overclaimed, or proposed a containment step that would worsen the
 * failure, so reasoning only added latency.
 */
export function analyticalKindUsesReasoning(kind: AnalyticalAnswerKind | null): boolean {
  return kind === "selection" || kind === "count";
}
