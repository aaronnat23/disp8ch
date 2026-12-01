import { extractRequestedAnswerSections } from "@/lib/channels/universal-answer-shape";

/**
 * A repo fact lookup is a short, direct factual question about this repository ("which file defines
 * X and how many entries does it have", "where is Y set", "what does Z return"). It wants one
 * answer with a file:line citation, not an audit: no verdict prefix, risk list, or verification
 * commands.
 *
 * Request shape only. It never looks at file names, product names, or the wording of any
 * particular prompt.
 */

const FACTUAL_QUESTION =
  /\b(?:which|what|where|who|when|how\s+many|how\s+much|how\s+long|how\s+often)\b/i;

// Anything that asks for judgement, analysis, planning, explanation, or comparison is not a lookup.
const BROADER_THAN_A_LOOKUP =
  /\b(?:audit|review|assess|evaluat\w*|inspect|investigat\w*|analy[sz]\w*|diagnos\w*|plan|propos\w*|design|compare|comparison|versus|vs|gaps?|risks?|weakness\w*|vulnerab\w*|improv\w*|recommend\w*|should|why|explain|walk\s+(?:me\s+)?through|trade-?offs?|pros|cons|architecture|end[-\s]to[-\s]end|release[-\s]ready|readiness|root\s+cause|step[-\s]by[-\s]step|how\s+(?:does|do|did|is|are|would|can|could|should))\b/i;

const REPO_SCOPE =
  /\b(?:repo|repository|codebase|workspace|this\s+(?:app|project|code)|files?|modules?|functions?|scripts?|constants?|arrays?|classes|class|handlers?|routes?|src\/|server\/|scripts\/|lines?\s*\d*)\b/i;

const MAX_LOOKUP_CHARS = 420;

export function isRepoFactLookupRequest(message: string): boolean {
  const text = String(message || "").trim();
  if (!text || text.length > MAX_LOOKUP_CHARS) return false;
  if (!FACTUAL_QUESTION.test(text)) return false;
  if (BROADER_THAN_A_LOOKUP.test(text)) return false;
  if (!REPO_SCOPE.test(text)) return false;
  // An explicit "Return: a, b, c" list is its own contract.
  if (extractRequestedAnswerSections(text).length > 0) return false;
  return true;
}
