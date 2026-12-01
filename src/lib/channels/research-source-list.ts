/**
 * Helpers for the source list a research answer may get appended. A dossier label is often the
 * search query that found a URL or a raw "URL: ..." line, so links show the page address instead.
 */

/** Link text for a source: host and path, which always describe the page that is linked. */
export function sourceLinkText(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.hostname.replace(/^www\./i, "")}${path}`;
  } catch {
    return url;
  }
}

export function sourceListLine(source: { url: string }): string {
  return `- [${sourceLinkText(source.url)}](${source.url})`;
}

function normalizeUrl(url: string): string {
  return url.replace(/[.,;:]+$/, "").replace(/\/+$/, "");
}

export function externalUrlsIn(text: string): Set<string> {
  const urls = new Set<string>();
  for (const match of String(text || "").matchAll(/https?:\/\/(?!localhost\b|127\.0\.0\.1\b)[^\s)\]"'<>]+/gi)) {
    urls.add(normalizeUrl(match[0]));
  }
  return urls;
}

/** True when the answer already has its own sources section ("## Sources Used", "**References**", "Sources:"). */
export function hasSourcesSection(text: string): boolean {
  return /^\s*(?:#{1,6}\s*|\*\*)?(?:sources?(?:\s+(?:used|cited|consulted))?|references?|citations?|links?)\s*(?:\*\*)?\s*:?\s*(?:\*\*)?\s*$/im.test(text) ||
    /^\s*(?:\*\*)?(?:sources?|references?)(?:\*\*)?\s*:/im.test(text);
}

/**
 * The gathered sources worth listing under an answer: only for an answer that under-cites (no
 * sources section of its own and fewer than two linked pages), and only the ones it did not link.
 * An answer that already lists or links its sources gets nothing, so no list is ever repeated.
 */
export function uncitedSourcesToList<T extends { url: string }>(answer: string, sources: T[]): T[] {
  const cited = externalUrlsIn(answer);
  if (hasSourcesSection(answer) || cited.size >= 2) return [];
  return sources.filter((source) => !cited.has(normalizeUrl(source.url)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Turns bare page mentions ("vitest.dev/guide/") into links, for pages this turn actually gathered.
 * A model often writes its sources list as host/path text; the user asked for links, and appending a
 * second linked list would repeat it. Text already inside a link is left alone.
 */
export function linkBareSourceMentions(answer: string, sources: Array<{ url: string }>): string {
  let text = String(answer || "");
  const byText = new Map<string, string>();
  for (const source of sources) {
    const label = sourceLinkText(source.url);
    if (label.includes("/") || label.includes(".")) {
      if (!byText.has(label)) byText.set(label, source.url);
    }
  }
  // Longest first, so "vitest.dev/guide/cli" is linked before "vitest.dev/guide".
  for (const [label, url] of [...byText.entries()].sort((a, b) => b[0].length - a[0].length)) {
    const pattern = new RegExp(`(^|[\\s(—–:,;*])(${escapeRegExp(label)})(/?)(?=$|[\\s)*,.;:])`, "gm");
    text = text.replace(pattern, (match, before: string, found: string, slash: string, offset: number, whole: string) => {
      const start = offset + before.length;
      const lineStart = whole.lastIndexOf("\n", start) + 1;
      const linePrefix = whole.slice(lineStart, start);
      // Skip text inside an existing markdown link label or target, and inline code.
      if (/\[[^\]]*$/.test(linePrefix) || /\]\([^)]*$/.test(linePrefix) || (linePrefix.split("`").length - 1) % 2 === 1) return match;
      return `${before}[${found}${slash}](${url})`;
    });
  }
  return text;
}
