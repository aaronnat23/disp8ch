/**
 * Guards for the final-answer shape repair in the agentic runtime: prefer a deterministic fix for a
 * lead-in line, and never accept a "repair" that shortens a long answer into a summary.
 */

/**
 * A shape repair may reword the answer, not shorten it into a summary. The repair call has a capped
 * output budget, so a long answer it returns much shorter has lost content; the original is kept.
 */
export function repairKeepsTheAnswer(original: string, repaired: string): boolean {
  const before = String(original || "").trim().length;
  if (before < 1500) return true;
  return String(repaired || "").trim().length >= before * 0.7;
}

/**
 * Drops a first line that only introduces the answer ("Here's the three-week plan:", "Below is a
 * summary."), when real content follows. A lead-in that carries its own sentence of substance is
 * longer than this and is left for the model repair.
 */
export function dropLeadInLine(answer: string): string | null {
  const lines = String(answer || "").split("\n");
  const index = lines.findIndex((line) => line.trim().length > 0);
  if (index < 0) return null;
  const first = lines[index].trim().replace(/^\*\*(.*)\*\*$/, "$1");
  const leadIn = /^(?:(?:sure|okay|ok|of course|certainly)[,!.]?\s+)?(?:here(?:'s|’s| is| are)|below (?:is|are))\b/i.test(first);
  if (!leadIn || !(first.endsWith(":") || first.length <= 100)) return null;
  const rest = lines.slice(index + 1).join("\n").trim();
  return rest.length >= 200 ? rest : null;
}
