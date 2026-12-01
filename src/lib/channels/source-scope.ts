/**
 * Whether the user limited research to official sources: they asked for official documentation (or
 * official sources/guides) and did not also ask for community, third-party, forum or field evidence.
 * Wording about the kind of source, never about a particular product or prompt.
 */
const OFFICIAL_SOURCES = /\bofficial\s+(?:docs?|documentation|sources?|guides?|guidance|references?)\b/i;
const NON_OFFICIAL_SOURCES =
  /\b(?:community|third[- ]party|non[- ]official|unofficial|forums?|reddit|stack\s*overflow|blogs?|field\s+reports?|user\s+reports?|real[- ]world\s+reports?|github\s+issues?)\b/i;

export function asksForOfficialSourcesOnly(message: string): boolean {
  const text = String(message || "");
  return OFFICIAL_SOURCES.test(text) && !NON_OFFICIAL_SOURCES.test(text);
}

export const OFFICIAL_SOURCES_ONLY_GUIDANCE = [
  "Official-sources discipline (the user asked for official documentation):",
  "- Base every documented fact on official/primary documentation from the projects or vendors involved, and link those pages.",
  "- Do not search for or cite blogs, third-party comparisons, forums or community posts.",
  "- If official documentation does not cover a requested point, say so and give your own reasoning for it, labelled as your inference.",
].join("\n");
