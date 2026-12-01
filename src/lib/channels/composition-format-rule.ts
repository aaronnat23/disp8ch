import {
  extractExplicitFormatConstraint,
  extractRequestedAnswerSections,
  formatRequestedSectionContract,
} from "@/lib/channels/universal-answer-shape";

/**
 * Format rule prepended to a no-tool composition request.
 *
 * Request shape is read from the user's own words only. A hard count/format constraint ("exactly
 * 3 bullets") wins; otherwise an explicit `Return: a, b, and c` list becomes a section contract
 * so the model keeps the user's headings and counts instead of improvising generic ones.
 * Returns "" when the user stated neither, so the model composes freely.
 */
export function buildCompositionFormatRule(userRequest: string): string {
  const formatConstraint = extractExplicitFormatConstraint(userRequest);
  if (formatConstraint) {
    return [
      `HARD FORMAT CONTRACT: the user asked for ${formatConstraint}.`,
      "Output exactly that and nothing else: no extra sentences, headers, sections, evidence blocks, or preambles.",
      "Every requested line or bullet must be complete and standalone. Do not wrap one sentence across multiple lines or repeat partial fragments.",
      "",
    ].join("\n");
  }
  const sections = extractRequestedAnswerSections(userRequest);
  if (sections.length > 0) {
    return `${formatRequestedSectionContract(sections)}\n\n`;
  }
  return "";
}
