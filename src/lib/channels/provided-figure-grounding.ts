/**
 * Figures in an answer worked out from evidence the user supplied (a diagnosis from stated metrics,
 * for example) must come from that evidence. A model sometimes adds a precise-sounding magnitude
 * ("a sustained 40-minute brownout", "a 3-5 minute spike") that nothing in the evidence states.
 *
 * `findUnsupportedFigures` lists each such figure with the sentence that carries it. A figure is
 * supported when it appears in the evidence, or follows from evidence figures by one step of plain
 * arithmetic (a unit conversion, a ratio, a difference, or the minutes between two stated clock
 * times), so "4x the retries" from "2 to 8" is not flagged. List numbering, ordinals,
 * percentile names (p95), status classes (5xx) and HTTP status codes are not figures.
 *
 * The repair is a single short model call that rewrites only the listed sentences; the result is
 * applied by exact sentence replacement and accepted only when it removes the flagged figures.
 */

export type UnsupportedFigure = { figure: string; sentence: string };

const NUMBER = /\d+(?:[.,]\d+)*/g;

function toValue(raw: string): number | null {
  // "12,500" is a thousands separator; "4,8" style decimals are not used in this app's languages.
  const cleaned = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replace(/,/g, "") : raw.replace(/,/g, ".");
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

const CLOCK_TIME = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;

function clockMinutes(text: string): number[] {
  return [...text.matchAll(CLOCK_TIME)].map((match) => Number(match[1]) * 60 + Number(match[2]));
}

/** Plain evidence numbers (clock times count as times, not as two numbers) plus clock minutes. */
function evidenceValues(evidence: string): { numbers: number[]; clocks: number[] } {
  const numbers = new Set<number>();
  for (const raw of evidence.replace(CLOCK_TIME, " ").match(NUMBER) ?? []) {
    const value = toValue(raw);
    if (value !== null) numbers.add(value);
  }
  return { numbers: [...numbers], clocks: clockMinutes(evidence) };
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 0.01);
}

const UNIT_FACTORS = [60, 100, 1000];

function nearRatio(value: number, ratio: number): boolean {
  // Ratios are often rounded ("about 20x", "roughly 900 times").
  return close(value, ratio) || (ratio >= 10 && Math.abs(value - ratio) <= 0.5);
}

/**
 * One step of plain arithmetic from stated figures: the figure itself, a unit conversion of it, a
 * ratio of two figures (rounded ratios count; seconds may be set against milliseconds, as in
 * 4.8 s / 240 ms = 20x), or the exact difference between two figures or two clock times. Sums,
 * products, chains and loose tolerances are not accepted: with them almost any number looks derived.
 */
function derivable(value: number, base: { numbers: number[]; clocks: number[] }): boolean {
  const { numbers, clocks } = base;
  if (numbers.some((a) => close(value, a) || UNIT_FACTORS.some((k) => close(value, a * k) || close(value, a / k)))) return true;
  for (const a of numbers) {
    for (const b of numbers) {
      if (a === b || b === 0) continue;
      // Ratios may mix seconds and milliseconds (4.8 s against 240 ms), nothing else.
      if (nearRatio(value, a / b) || nearRatio(value, (a * 1000) / b)) return true;
      // A difference is stated as computed, not rounded: 900 - 99 is 801, never "800".
      if (Math.abs(value - Math.abs(a - b)) < 0.5) return true;
    }
  }
  for (const a of clocks) {
    for (const b of clocks) {
      if (a !== b && value === Math.abs(a - b)) return true;
    }
  }
  return false;
}

const LIST_MARKER = /^\s*(?:#{1,6}\s*)?(?:[-*+]\s+)?(?:\*\*)?\d{1,2}[.)](?:\*\*)?\s+/;

/** Removes numbers that are labels, not quantities. */
function stripNonFigures(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s*)?(?:[-*+]\s+)?(?:\*\*)?\d{1,2}[.)](?:\*\*)?\s+/, "")
    .replace(/\|\s*\d{1,2}\s*\|/g, "| |")
    .replace(/\b\d+(?:st|nd|rd|th)\b/gi, "")
    .replace(/\b[pP]\d{2,3}(?:\.\d)?\b/g, "")
    .replace(/\b[1-5]xx\b/gi, "")
    .replace(/\b(?:HTTP|status(?:\s+code)?|code)\s*[1-5]\d\d\b/gi, "")
    .replace(/\b[1-5]\d\d\s+(?:responses?|errors?|status(?:es)?|codes?)\b/gi, "")
    .replace(/\b(?:v|version\s*)\d+(?:\.\d+)*\b/gi, "")
    // Numbers inside names: N+1 queries, OAuth2, IPv4, EC2, UTF-8, SHA-256, HTTP/2.
    .replace(/\b[A-Za-z]\+\d+\b/g, "")
    .replace(/\b[A-Za-z]+\d+[A-Za-z\d]*\b/g, "")
    .replace(/\b[A-Za-z]{2,}[-/]\d+(?:\.\d+)?\b/g, "")
    .replace(/`[^`]*`/g, "");
}

function sentencesOf(line: string): string[] {
  return line.split(/(?<=[.!?])\s+(?=[A-Z*(\["'])/).map((part) => part.trim()).filter(Boolean);
}

export function findUnsupportedFigures(answer: string, evidence: string): UnsupportedFigure[] {
  const base = evidenceValues(evidence);
  const findings: UnsupportedFigure[] = [];
  const seen = new Set<string>();
  const add = (figure: string, sentence: string) => {
    const key = `${figure}::${sentence}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ figure, sentence });
  };
  for (const rawLine of String(answer || "").split(/\r?\n/)) {
    if (!rawLine.trim() || /^\s*```/.test(rawLine)) continue;
    // A list marker ("1.", "- **2)**") is not a sentence of its own and not a figure.
    const line = rawLine.slice(rawLine.match(LIST_MARKER)?.[0].length ?? 0);
    for (const sentence of sentencesOf(line)) {
      let checked = stripNonFigures(sentence);
      for (const match of checked.matchAll(CLOCK_TIME)) {
        const minutes = Number(match[1]) * 60 + Number(match[2]);
        if (!base.clocks.includes(minutes)) add(match[0], sentence);
      }
      checked = checked.replace(CLOCK_TIME, " ");
      for (const raw of checked.match(NUMBER) ?? []) {
        const value = toValue(raw);
        // Zero is a setting ("retries to 0"), not an invented magnitude.
        if (value === null || value === 0 || derivable(value, base)) continue;
        add(raw, sentence);
      }
    }
  }
  return findings;
}

export function buildFigureGroundingRepairPrompt(input: {
  evidence: string;
  findings: UnsupportedFigure[];
}): { systemPrompt: string; userMessage: string } {
  const sentences = uniqueSentences(input.findings);
  return {
    systemPrompt: [
      "You correct sentences in an answer that was written from evidence the user supplied.",
      "Each listed sentence states a figure that the evidence does not contain.",
      "Rewrite each sentence so it no longer states that figure: describe the magnitude in words or drop that clause. Keep every other word, figure and meaning, and keep any markdown at the start of the sentence.",
      "Return only the rewritten sentences, one per line, each starting with its number and a period, in the same order.",
    ].join("\n"),
    userMessage: [
      `Evidence:\n${input.evidence.slice(0, 6000)}`,
      "Sentences to rewrite:",
      ...sentences.map((sentence, index) => {
        const figures = input.findings.filter((finding) => finding.sentence === sentence).map((finding) => finding.figure);
        return `${index + 1}. ${sentence}\n   (figures not in the evidence: ${[...new Set(figures)].join(", ")})`;
      }),
    ].join("\n\n"),
  };
}

function uniqueSentences(findings: UnsupportedFigure[]): string[] {
  return [...new Set(findings.map((finding) => finding.sentence))];
}

/**
 * Applies the model's numbered rewrites by exact sentence replacement. Returns null unless every
 * listed sentence got a rewrite and the result no longer carries any of the flagged figures.
 */
export function applyFigureGroundingRepair(input: {
  answer: string;
  evidence: string;
  findings: UnsupportedFigure[];
  modelOutput: string;
}): string | null {
  const sentences = uniqueSentences(input.findings);
  const rewrites = new Map<number, string>();
  for (const line of String(input.modelOutput || "").replace(/```[a-z]*\n?|```/gi, "").split(/\r?\n/)) {
    const match = line.match(/^\s*(\d{1,2})[.)]\s+(.+?)\s*$/);
    if (!match) continue;
    const index = Number(match[1]) - 1;
    if (index >= 0 && index < sentences.length && !rewrites.has(index)) rewrites.set(index, match[2]);
  }
  if (rewrites.size !== sentences.length) return null;
  let repaired = input.answer;
  for (const [index, sentence] of sentences.entries()) {
    if (!repaired.includes(sentence)) return null;
    repaired = repaired.replace(sentence, rewrites.get(index) as string);
  }
  const remaining = findUnsupportedFigures(repaired, input.evidence);
  const flagged = new Set(input.findings.map((finding) => finding.figure));
  if (remaining.some((finding) => flagged.has(finding.figure))) return null;
  return repaired;
}

export type FigureGroundingResult = {
  answer: string;
  flagged: string[];
  repaired: boolean;
};

/**
 * Checks an answer against the evidence and, when it states figures the evidence lacks, makes one
 * short rewrite call for just those sentences. The caller supplies the model call. Any failure keeps
 * the original answer; the flagged figures are still reported.
 */
export async function groundProvidedFigures(input: {
  answer: string;
  evidence: string;
  rewrite: (prompt: { systemPrompt: string; userMessage: string }) => Promise<string>;
}): Promise<FigureGroundingResult> {
  const findings = findUnsupportedFigures(input.answer, input.evidence);
  const flagged = [...new Set(findings.map((finding) => finding.figure))];
  if (findings.length === 0) return { answer: input.answer, flagged, repaired: false };
  try {
    const output = await input.rewrite(buildFigureGroundingRepairPrompt({ evidence: input.evidence, findings }));
    const repaired = applyFigureGroundingRepair({ answer: input.answer, evidence: input.evidence, findings, modelOutput: output });
    return repaired ? { answer: repaired, flagged, repaired: true } : { answer: input.answer, flagged, repaired: false };
  } catch {
    return { answer: input.answer, flagged, repaired: false };
  }
}
