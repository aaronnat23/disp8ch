/**
 * Consistency between a capability answer's blanket verdict ("Neither is callable without setup")
 * and its own status rows ("Callable now | ✅ Yes, locally").
 *
 * The rows are where the answer records per-capability evidence, so a blanket line that disagrees
 * with them is the error. Detection is deterministic; the fix is a short model rewrite of only the
 * contradicting lines (`buildCapabilityVerdictRepairPrompt` / `applyCapabilityVerdictRepair`), which
 * is accepted only when the contradiction is gone afterwards.
 */

export type CapabilityRowStatus = "yes" | "no" | "partial";

export type CapabilityStatusRow = {
  /** The capability the row describes (first cell, or the nearest heading for a layer table). */
  label: string;
  status: CapabilityRowStatus;
  /** Line index in the answer. */
  line: number;
  /** The row as written, for the repair prompt. */
  text: string;
};

export type CapabilityVerdictContradiction = {
  /**
   * negative/positive_verdict_*: a blanket line outside the tables disagrees with the rows.
   * unverified_callable_row: a row claims "callable now" while its own text says it was not probed,
   * tested or verified.
   */
  direction: "negative_verdict_positive_row" | "positive_verdict_negative_row" | "unverified_callable_row";
  /** Line indexes to rewrite: blanket verdict lines, or the unverified table rows themselves. */
  verdictLines: number[];
  /** The rows the verdict lines disagree with. */
  conflictingRows: CapabilityStatusRow[];
};

const TABLE_LINE = /^\s*\|.*\|\s*$/;
// A separator row has at least one pipe; a bare "---" is a horizontal rule.
const TABLE_SEPARATOR = /^(?=[^|]*\|)\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function stripCellMarkup(cell: string): string {
  return cell.replace(/\*\*|__|`/g, "").trim();
}

function splitCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

/** Status a cell states at its start; null when it states none. */
export function capabilityCellStatus(cell: string): CapabilityRowStatus | null {
  const value = stripCellMarkup(cell).toLowerCase();
  if (!value) return null;
  if (/^(?:⚠️?|🟡|partial(?:ly)?\b|conditional(?:ly)?\b|depends\b|unknown\b|unclear\b|maybe\b)/u.test(value)) return "partial";
  if (/^(?:✅|✔️?|☑️?|🟢|yes\b|callable(?:\s+now)?\s*$|available(?:\s+now)?\s*$|works\b)/u.test(value)) return "yes";
  if (/^(?:❌|✖️?|✗|🚫|🔴|no\b|not\b|none\b|missing\b|unavailable\b|blocked\b)/u.test(value)) return "no";
  return null;
}

function isCallableHeader(cell: string): boolean {
  return /\bcallable\b/i.test(stripCellMarkup(cell));
}

function isCallableLayerLabel(cell: string): boolean {
  return /^(?:runtime\s+|configured\s*(?:\/|and|&)\s*)?callab(?:le|ility)(?:\s+(?:now|today|currently))?\s*[:?]?$/i.test(stripCellMarkup(cell));
}

function isStatusHeader(cell: string): boolean {
  return /^(?:status|state)$/i.test(stripCellMarkup(cell));
}

/** A status cell that itself claims the capability is callable ("Callable now (conditional)"). */
function claimsCallable(cell: string): boolean {
  return /^callable\b/i.test(stripCellMarkup(cell));
}

/** Row text that records a successful check of the capability. */
const EXERCISED = /\b(?:successfully|succeeded|passed|confirmed\s+by|verified\s+by|probe\s+(?:captured|launched|returned|produced))\b/i;

/** Row text that says the capability was not actually exercised. */
const NOT_EXERCISED = /\b(?:not|never)\s+(?:been\s+)?(?:separately\s+|independently\s+|directly\s+|actually\s+)?(?:probed|tested|verified|checked|exercised|run)\b|\b(?:untested|unprobed|unverified)\b|\bdid\s+not\s+(?:test|probe|verify|check|run)\b/i;

function nearestHeadingBefore(lines: string[], index: number): string {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const line = lines[cursor].trim();
    const markdown = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (markdown) return stripCellMarkup(markdown[1]);
    const boldLine = /^\*\*([^*]{2,100})\*\*:?$/.exec(line);
    if (boldLine) return boldLine[1].trim();
  }
  return "capability";
}

/**
 * Status rows from every table in the answer that has a "callable" column, a "callable now" layer
 * row, or a status column whose cell claims "callable". Each header row followed by a separator
 * starts a new table, so two tables written back to back are read separately.
 */
export function extractCapabilityStatusRows(answer: string): CapabilityStatusRow[] {
  const lines = String(answer || "").split("\n");
  const rows: CapabilityStatusRow[] = [];
  const startsTable = (index: number) =>
    TABLE_LINE.test(lines[index] ?? "") &&
    !TABLE_SEPARATOR.test(lines[index] ?? "") &&
    TABLE_SEPARATOR.test(lines[index + 1] ?? "");
  let index = 0;
  while (index < lines.length) {
    if (!startsTable(index)) {
      index++;
      continue;
    }
    const start = index;
    const header = splitCells(lines[start]);
    const callableColumn = header.findIndex(isCallableHeader);
    const statusColumn = header.findIndex(isStatusHeader);
    // A layer table may have no column header: its first row is already "Callable now | ✅".
    if (isCallableLayerLabel(header[0] ?? "")) {
      const status = capabilityCellStatus(header[1] ?? "");
      if (status) rows.push({ label: nearestHeadingBefore(lines, start), status, line: start, text: lines[start].trim() });
    }
    index = start + 2;
    while (index < lines.length && TABLE_LINE.test(lines[index]) && !startsTable(index)) {
      const cells = splitCells(lines[index]);
      const text = lines[index].trim();
      if (isCallableLayerLabel(cells[0] ?? "")) {
        const status = capabilityCellStatus(cells[1] ?? "");
        if (status) rows.push({ label: nearestHeadingBefore(lines, start), status, line: index, text });
      } else if (callableColumn > 0 && callableColumn < cells.length) {
        const status = capabilityCellStatus(cells[callableColumn]);
        if (status) rows.push({ label: stripCellMarkup(cells[0] ?? "") || "capability", status, line: index, text });
      } else if (statusColumn > 0 && statusColumn < cells.length && claimsCallable(cells[statusColumn])) {
        rows.push({ label: stripCellMarkup(cells[0] ?? "") || "capability", status: "yes", line: index, text });
      }
      index++;
    }
  }
  return rows;
}

const NEGATIVE_VERDICT: RegExp[] = [
  /\bneither\b[^.\n|]{0,60}?\b(?:is|are)\b[^.\n|]{0,20}?\b(?:callable|usable|available)\b/i,
  /\bneither\s+(?:capability|feature|tool|one|of\s+them)?\s*(?:is\s+)?(?:currently\s+)?(?:callable|usable|available)\b/i,
  /\bnot\s+(?:currently\s+)?(?:callable|usable|available)\s+for\s+(?:either|any|both)\b/i,
  /\bboth\b[^.\n|]{0,60}?\b(?:are\s+)?not\s+(?:currently\s+)?(?:callable|usable|available)\b/i,
  /\bnone\s+of\s+(?:them|these|the\s+(?:capabilities|features|tools|requested\s+\w+))\b[^.\n|]{0,40}?\b(?:is|are)\s+(?:currently\s+)?(?:callable|usable|available)\b/i,
];

const POSITIVE_VERDICT =
  /\b(?:both|all(?:\s+of\s+them)?)\b(?:\s+(?:capabilities|features|tools))?\s+(?:are|is)\s+(?:currently\s+|already\s+)?(?:callable|usable|available)(?:\s+(?:now|right\s+now|today|currently))?\b/i;

/** The blanket verdict a non-table line states, if any. */
export function blanketCapabilityVerdict(line: string): "negative" | "positive" | null {
  const text = String(line || "");
  if (TABLE_LINE.test(text)) return null;
  // "Neither the app ID nor the password is available" is about two named items, not a verdict.
  const namesItems = /\bneither\b[^.\n]*\bnor\b/i.test(text);
  if (!namesItems && NEGATIVE_VERDICT.some((pattern) => pattern.test(text))) return "negative";
  const positive = POSITIVE_VERDICT.exec(text);
  if (positive && !/\b(?:not|neither|never)\b/i.test(positive[0])) return "positive";
  return null;
}

export function findCapabilityVerdictContradiction(answer: string): CapabilityVerdictContradiction | null {
  const rows = extractCapabilityStatusRows(answer);
  if (rows.length === 0) return null;
  const lines = String(answer || "").split("\n");
  const positiveRows = rows.filter((row) => row.status === "yes");
  const negativeRows = rows.filter((row) => row.status === "no");
  const negativeLines: number[] = [];
  const positiveLines: number[] = [];
  let inFence = false;
  lines.forEach((line, index) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    const verdict = blanketCapabilityVerdict(line);
    if (verdict === "negative") negativeLines.push(index);
    if (verdict === "positive") positiveLines.push(index);
  });
  if (negativeLines.length > 0 && positiveRows.length > 0) {
    return { direction: "negative_verdict_positive_row", verdictLines: negativeLines, conflictingRows: positiveRows };
  }
  if (positiveLines.length > 0 && negativeRows.length > 0) {
    return { direction: "positive_verdict_negative_row", verdictLines: positiveLines, conflictingRows: negativeRows };
  }
  // A row that also records a successful check ("probe succeeded", "verified by") is caveating some
  // other mode, not admitting the claim is untested.
  const unverified = positiveRows.filter((row) => NOT_EXERCISED.test(row.text) && !EXERCISED.test(row.text));
  if (unverified.length > 0) {
    return { direction: "unverified_callable_row", verdictLines: unverified.map((row) => row.line), conflictingRows: unverified };
  }
  return null;
}

/** Prompt for a model rewrite of only the contradicting lines. */
export function buildCapabilityVerdictRepairPrompt(
  answer: string,
  contradiction: CapabilityVerdictContradiction,
): { systemPrompt: string; userMessage: string } {
  const lines = String(answer || "").split("\n");
  const rows = extractCapabilityStatusRows(answer);
  if (contradiction.direction === "unverified_callable_row") {
    return {
      systemPrompt: [
        "You fix one consistency error in a capability-status answer.",
        "Each listed table row marks a capability as callable now, but the same row says it was not probed, tested or verified.",
        "Rewrite each row so its status says 'Not verified' (for example '⚠️ Not verified') instead of callable, and drop any claim in that row that the row itself says was not checked.",
        "Keep the row a markdown table row with exactly the same number of | cells, and keep the other cells as written.",
        "Use only facts already present in the answer.",
        'Return only JSON: {"lines": ["replacement row 1", ...]} with exactly one replacement per listed row, in order.',
      ].join("\n"),
      userMessage: [
        "Rows to rewrite:",
        ...contradiction.verdictLines.map((index, position) => `${position + 1}. ${lines[index]}`),
      ].join("\n"),
    };
  }
  return {
    systemPrompt: [
      "You fix one consistency error in a capability-status answer.",
      "Some summary lines state a blanket verdict that contradicts the status rows of the same answer.",
      "The status rows carry the per-capability evidence. Rewrite only the listed lines so they agree with every status row.",
      "Name which capability is callable now and which is not when they differ. Keep each line's markdown style (bold label, bullet) and roughly its length.",
      "Use only facts already present in the answer. Do not add capabilities, files, probes, or credentials.",
      'Return only JSON: {"lines": ["replacement for line 1", ...]} with exactly one replacement per listed line, in order.',
    ].join("\n"),
    userMessage: [
      "Status rows in the answer:",
      ...rows.map((row) => `- [${row.label}] ${row.status === "yes" ? "callable now" : row.status === "no" ? "not callable now" : "partial/conditional"}: ${row.text.slice(0, 400)}`),
      "",
      "Lines to rewrite:",
      ...contradiction.verdictLines.map((index, position) => `${position + 1}. ${lines[index]}`),
    ].join("\n"),
  };
}

/**
 * Splice the model's replacement lines in. Returns null unless the reply has exactly one line per
 * verdict line and the answer no longer contradicts its rows afterwards.
 */
export function applyCapabilityVerdictRepair(
  answer: string,
  contradiction: CapabilityVerdictContradiction,
  modelReply: string,
): string | null {
  const raw = String(modelReply || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let replacements: unknown;
  try {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    replacements = (JSON.parse(start >= 0 && end > start ? raw.slice(start, end + 1) : raw) as { lines?: unknown }).lines;
  } catch {
    return null;
  }
  if (!Array.isArray(replacements) || replacements.length !== contradiction.verdictLines.length) return null;
  if (replacements.some((line) => typeof line !== "string" || !line.trim() || line.includes("\n") || line.length > 1200)) return null;
  const lines = String(answer || "").split("\n");
  // A rewritten table row must stay a row of the same table.
  const keepsTableShape = contradiction.verdictLines.every((index, position) => {
    const original = lines[index];
    if (!TABLE_LINE.test(original)) return true;
    const replacement = String(replacements[position]);
    return TABLE_LINE.test(replacement) && splitCells(replacement).length === splitCells(original).length;
  });
  if (!keepsTableShape) return null;
  contradiction.verdictLines.forEach((index, position) => {
    lines[index] = String(replacements[position]).trim();
  });
  const repaired = lines.join("\n");
  return findCapabilityVerdictContradiction(repaired) ? null : repaired;
}
