/**
 * Detects a model answer that copied the instruction/reference context it was given instead of
 * writing a user-facing answer. Generic by design: it compares an answer against any context
 * text and knows nothing about the feature that produced the context.
 *
 * A leak is either
 *   - the context's own heading appearing in the answer, or
 *   - more than a small share of the context's sentences (40+ characters) appearing verbatim in
 *     the answer, after whitespace and markdown-emphasis normalisation.
 *
 * Pass the instruction/rules part of a context. Reference data that a good answer may quote
 * (for example a catalogue of valid names) should be left out of `context`, otherwise a faithful
 * answer that names those entries would be flagged.
 */

export type ContextLeakReason = "context_heading" | "verbatim_sentences";

export type ContextLeakOptions = {
  answer: string;
  context: string;
  /** Headings that identify the context. Defaults to the first markdown heading in `context`. */
  headings?: string[];
  /** Shortest sentence (after normalisation) that counts as a verbatim copy. Default 40. */
  minSentenceChars?: number;
  /** More than this many verbatim sentences is a leak. Default 3. */
  maxVerbatimSentences?: number;
  /** A verbatim share above this (with at least two sentences) is a leak. Default 0.1. */
  maxVerbatimShare?: number;
};

export type ContextLeakResult = {
  leaked: boolean;
  reasons: ContextLeakReason[];
  matchedHeading: string | null;
  contextSentences: number;
  verbatimSentences: number;
  verbatimShare: number;
};

const DEFAULT_MIN_SENTENCE_CHARS = 40;
const DEFAULT_MAX_VERBATIM_SENTENCES = 3;
const DEFAULT_MAX_VERBATIM_SHARE = 0.1;
const MIN_HEADING_PHRASE_CHARS = 12;

/** Lowercase, drop markdown emphasis/code marks, and collapse every run of whitespace. */
export function normalizeForLeakCompare(text: string): string {
  return String(text || "")
    .replace(/[`*_]/g, "")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Sentences of at least `minChars` normalised characters, de-duplicated, in context order. */
export function splitContextSentences(context: string, minChars = DEFAULT_MIN_SENTENCE_CHARS): string[] {
  const seen = new Set<string>();
  const sentences: string[] = [];
  for (const line of String(context || "").split(/\r?\n/)) {
    const trimmed = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (!trimmed || /^#{1,6}\s/.test(trimmed)) continue;
    for (const piece of trimmed.split(/(?<=[.!?])\s+/)) {
      const normalized = normalizeForLeakCompare(piece);
      if (normalized.length < minChars || seen.has(normalized)) continue;
      seen.add(normalized);
      sentences.push(normalized);
    }
  }
  return sentences;
}

function firstMarkdownHeading(context: string): string | null {
  const match = String(context || "").match(/^\s*#{1,6}\s+(.+?)\s*$/m);
  return match?.[1]?.trim() || null;
}

export function detectContextLeak(options: ContextLeakOptions): ContextLeakResult {
  const answerText = normalizeForLeakCompare(options.answer);
  const minChars = options.minSentenceChars ?? DEFAULT_MIN_SENTENCE_CHARS;
  const maxSentences = options.maxVerbatimSentences ?? DEFAULT_MAX_VERBATIM_SENTENCES;
  const maxShare = options.maxVerbatimShare ?? DEFAULT_MAX_VERBATIM_SHARE;
  const reasons: ContextLeakReason[] = [];

  const headings = (options.headings ?? [firstMarkdownHeading(options.context)])
    .map((heading) => normalizeForLeakCompare(heading ?? ""))
    .filter((heading) => heading.length > 0);
  let matchedHeading: string | null = null;
  for (const heading of headings) {
    if (!answerText.includes(heading)) continue;
    // A short heading is only a leak when the answer reproduces it as a heading line.
    const asHeadingLine = String(options.answer || "")
      .split(/\r?\n/)
      .some((line) => normalizeForLeakCompare(line.replace(/^\s*#{1,6}\s+/, "")) === heading && /^\s*#{1,6}\s/.test(line));
    if (heading.length >= MIN_HEADING_PHRASE_CHARS || asHeadingLine) {
      matchedHeading = heading;
      reasons.push("context_heading");
      break;
    }
  }

  const sentences = splitContextSentences(options.context, minChars);
  const verbatim = sentences.filter((sentence) => answerText.includes(sentence)).length;
  const share = sentences.length > 0 ? verbatim / sentences.length : 0;
  if (verbatim > maxSentences || (verbatim >= 2 && share > maxShare)) {
    reasons.push("verbatim_sentences");
  }

  return {
    leaked: reasons.length > 0,
    reasons,
    matchedHeading,
    contextSentences: sentences.length,
    verbatimSentences: verbatim,
    verbatimShare: Number(share.toFixed(3)),
  };
}
