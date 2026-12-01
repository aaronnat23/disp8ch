/**
 * Edit verbs that appear only inside a prohibition ("do not edit files", "don't change anything",
 * "without modifying", "no edits") are not edit requests. Strip those phrases before deciding
 * whether a message asks for a code change.
 */

const EDIT_VERB_STEMS =
  "edit|modify|update|change|patch|fix|replace|implement|write|create|alter|touch|rewrite|refactor|delete|remove";
const EDIT_GERUNDS =
  "editing|modifying|updating|changing|patching|fixing|replacing|implementing|writing|creating|altering|touching|rewriting|refactoring|deleting|removing";
const PROHIBITION_OBJECT = String.raw`(?:\s+(?:any|the|my|a|an|these|those|this|that|existing|source|code|files?|anything|them|it|repo|repository|codebase|workspace)\b)*`;
const PROHIBITED_EDIT_PATTERNS: RegExp[] = [
  // "do not edit files", "don't modify anything", "never change the code", "must not patch it"
  new RegExp(
    String.raw`\b(?:do\s+not|don['\u2019]?t|never|must\s+not|mustn['\u2019]?t|should\s+not|shouldn['\u2019]?t|cannot|can['\u2019]?t|won['\u2019]?t|not\s+to)\s+(?:(?:actually|really|try\s+to|need\s+to|go\s+ahead\s+and)\s+)?(?:${EDIT_VERB_STEMS})\b${PROHIBITION_OBJECT}`,
    "gi",
  ),
  // "without editing anything", "without modifying files"
  new RegExp(String.raw`\bwithout\s+(?:${EDIT_GERUNDS})\b${PROHIBITION_OBJECT}`, "gi"),
  // "instead of editing", "rather than modifying"
  new RegExp(String.raw`\b(?:instead\s+of|rather\s+than)\s+(?:${EDIT_GERUNDS})\b${PROHIBITION_OBJECT}`, "gi"),
  // "no edits", "no file changes", "no patches"
  /\bno\s+(?:file\s+|code\s+|source\s+)?(?:edits?|changes?|modifications?|patch(?:es)?|writes?|updates?)\b/gi,
];

/**
 * Removes edit verbs that only appear inside a prohibition ("do not edit files", "don't change
 * anything", "without modifying", "no edits") so they are not mistaken for an edit request.
 * Positive instructions are left untouched, so "propose a minimal diff, do not edit files" still
 * reads as a patch proposal.
 */
export function stripProhibitedEditPhrases(text: string): string {
  let next = String(text || "");
  for (const pattern of PROHIBITED_EDIT_PATTERNS) {
    next = next.replace(pattern, " ");
  }
  return next.replace(/\s+/g, " ").trim();
}
