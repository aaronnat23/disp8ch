/**
 * Tool-evidence verifier. A deterministic guard that prevents a final answer
 * from CLAIMING it used capabilities (browser navigation/screenshots, desktop
 * computer use) when no matching tool was actually invoked in the turn.
 *
 * This is allowed runtime structure: a verifier that requires a missing
 * evidence category. It carries no per-topic answers, no benchmark IDs, and no
 * canned conclusions — it only checks whether a first-person capability claim is
 * backed by real tool events, and neutralizes the claim when it is not.
 *
 * It is deliberately conservative: it only acts on explicit first-person "I
 * navigated/opened the browser / took a screenshot / clicked on the desktop"
 * style claims, never on neutral descriptions of what a capability can do.
 * Given the registered tool names, it also checks past-tense claims that a
 * named tool ran ("`take_screenshot` also ran successfully").
 */

export type ToolEvidenceCategory = "browser" | "computer_use" | "named_tool";

export type ToolEvidenceVerifyResult = {
  answer: string;
  changed: boolean;
  /** Categories whose claims were unsupported and neutralized. */
  flagged: ToolEvidenceCategory[];
};

function hasBrowserEvidence(usedToolNames: Iterable<string>): boolean {
  for (const name of usedToolNames) {
    if (typeof name === "string" && name.startsWith("browser_")) return true;
  }
  return false;
}

function hasComputerEvidence(usedToolNames: Iterable<string>): boolean {
  for (const name of usedToolNames) {
    if (typeof name === "string" && name.startsWith("computer_")) return true;
  }
  return false;
}

// First-person claims of having actually driven a browser. Present/past/perfect.
// Requires both an action verb and a browser/page object so neutral prose like
// "you can browse the web with the browser tool" is NOT matched.
const BROWSER_NAV_CLAIM =
  /\b(?:i|i['’]ve|i\s+have|we|we['’]ve|we\s+have)\s+(?:just\s+|already\s+)?(?:navigat\w*|brows\w*|visit\w*|open\w*|load\w*|access\w*|went\s+to|pulled\s+up)\b[^.!?\n]*(?:\b(?:browser|web\s*page|webpage|page|url|website|site)\b|https?:\/\/\S+)/i;

const SCREENSHOT_CLAIM =
  /\b(?:i|i['’]ve|i\s+have|we|we['’]ve|we\s+have)\s+(?:just\s+|already\s+)?(?:took|taken|captured|grabbed|saved|made)\s+(?:a\s+|the\s+)?screenshot/i;

const USED_BROWSER_CLAIM =
  /\b(?:i|we)\s+(?:just\s+)?us(?:ed|ing)\s+(?:the\s+)?browser(?:\s+(?:tool|navigation|automation))?/i;

// First-person claims of having driven the local desktop / computer use.
const COMPUTER_CLAIM =
  /\b(?:i|i['’]ve|i\s+have|we|we['’]ve|we\s+have)\s+(?:just\s+|already\s+)?(?:clicked|typed|controlled|observed|interacted\s+with|automated)\b[^.!?\n]*\b(?:desktop|screen|app\s+window|application\s+window|on\s+your\s+(?:computer|machine|pc))\b/i;

const USED_COMPUTER_CLAIM =
  /\b(?:i|we)\s+(?:just\s+)?us(?:ed|ing)\s+computer[-\s]?use\b/i;

const BROWSER_DISCLAIMER =
  "I could not verify this with browser tools in this session, so treat any browsing-based detail as unconfirmed.";
const COMPUTER_DISCLAIMER =
  "I could not verify this with computer-use tools in this session, so treat any desktop-action detail as unconfirmed.";

// A sentence that names a specific tool and says it ran ("The `take_screenshot` tool also ran
// successfully"). Past tense only: "returns the path" describes what a tool does, not a run.
const NAMED_TOOL_RUN_CLAIM =
  /\b(?:ran|was\s+(?:run|called|invoked|executed|probed|tested|exercised)|executed|succeeded|completed\s+successfully|worked|returned)\b/i;
const HYPOTHETICAL = /\b(?:would|could|can|may|might|if|when|once|should|will|until|unless|not\s+(?:run|called|probed|tested))\b/i;

function toolCounted(name: string, used: Set<string>, browserOk: boolean, computerOk: boolean): boolean {
  if (used.has(name)) return true;
  // Browser and computer-use tools share one backend each and have aliases (browser_screenshot runs
  // as browser_action), so any tool of the family counts, as in the checks above.
  if (name.startsWith("browser_")) return browserOk;
  if (name.startsWith("computer_")) return computerOk;
  return false;
}

function unbackedNamedTools(sentence: string, known: Set<string>, used: Set<string>, browserOk: boolean, computerOk: boolean): string[] {
  if (!NAMED_TOOL_RUN_CLAIM.test(sentence) || HYPOTHETICAL.test(sentence)) return [];
  const named = new Set<string>();
  for (const match of sentence.matchAll(/`?\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b`?/g)) {
    if (known.has(match[1])) named.add(match[1]);
  }
  return [...named].filter((name) => !toolCounted(name, used, browserOk, computerOk));
}

function splitSentences(line: string): string[] {
  // Keep the delimiter with the sentence so rejoining is loss-free.
  const parts = line.match(/[^.!?]+[.!?]+|\s*[^.!?]+$/g);
  return parts ?? [line];
}

/**
 * Neutralize unsupported capability claims in a final answer.
 *
 * @param answer the draft final answer
 * @param usedToolNames the tool names actually invoked during the turn
 */
export function verifyToolEvidenceClaims(
  answer: string,
  usedToolNames: Iterable<string>,
  /** Registered tool names. When given, a sentence saying a named tool ran is checked too. */
  knownToolNames?: Iterable<string>,
): ToolEvidenceVerifyResult {
  const text = String(answer || "");
  if (!text.trim()) return { answer: text, changed: false, flagged: [] };

  const used = new Set([...usedToolNames].filter((name): name is string => typeof name === "string"));
  const known = new Set(knownToolNames ? [...knownToolNames] : []);
  const browserOk = hasBrowserEvidence(used);
  const computerOk = hasComputerEvidence(used);
  if (browserOk && computerOk && known.size === 0) return { answer: text, changed: false, flagged: [] };

  const flagged = new Set<ToolEvidenceCategory>();
  const unrunTools = new Set<string>();
  const lines = text.split(/\r?\n/);
  const outLines: string[] = [];

  for (const line of lines) {
    const sentences = splitSentences(line);
    const keptSentences: string[] = [];
    for (const sentence of sentences) {
      const browserClaim =
        !browserOk && (BROWSER_NAV_CLAIM.test(sentence) || SCREENSHOT_CLAIM.test(sentence) || USED_BROWSER_CLAIM.test(sentence));
      const computerClaim =
        !computerOk && (COMPUTER_CLAIM.test(sentence) || USED_COMPUTER_CLAIM.test(sentence));
      if (browserClaim) flagged.add("browser");
      if (computerClaim) flagged.add("computer_use");
      if (browserClaim || computerClaim) {
        // Drop the unsupported claim sentence; the disclaimer is appended once.
        continue;
      }
      const unrun = known.size > 0 ? unbackedNamedTools(sentence, known, used, browserOk, computerOk) : [];
      if (unrun.length > 0) {
        flagged.add("named_tool");
        unrun.forEach((name) => unrunTools.add(name));
        // A whole sentence is dropped; a fragment (for example a table cell cut at a file name's dot)
        // is kept and marked instead, so no surrounding text is lost.
        if (/^\s*[A-Z`*]/.test(sentence) && /[.!?]\s*$/.test(sentence)) continue;
        keptSentences.push(`${sentence.replace(/\s+$/, "")} (not run in this turn)`);
        continue;
      }
      keptSentences.push(sentence);
    }
    outLines.push(keptSentences.join(""));
  }

  if (flagged.size === 0) return { answer: text, changed: false, flagged: [] };

  let next = outLines.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const disclaimers: string[] = [];
  if (flagged.has("browser")) disclaimers.push(BROWSER_DISCLAIMER);
  if (flagged.has("computer_use")) disclaimers.push(COMPUTER_DISCLAIMER);
  if (flagged.has("named_tool")) {
    disclaimers.push(`I did not run ${[...unrunTools].map((name) => `\`${name}\``).join(", ")} in this turn, so any statement here that it ran is unconfirmed.`);
  }
  next = `${next}\n\n${disclaimers.join(" ")}`.trim();

  return { answer: next, changed: true, flagged: [...flagged] };
}
