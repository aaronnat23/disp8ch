export const READ_ONLY_BOUNDARY_NOTE = "Read-only boundary: I have not created, saved, scheduled, run, or changed anything.";

/**
 * When the user asked for a plan or answer without any change ("do not create or save anything",
 * "design only"), and the reply does not already say nothing was changed, the reply gets one line
 * saying so. The line goes last: it is a footnote to the answer, and opening every such reply with
 * the same sentence pushed the actual answer down and read as boilerplate.
 */
export function appendReadOnlyBoundaryNote(response: string, message: string): string {
  const explicitlyReadOnlyPlan =
    /\b(?:do\s+not|don't)\s+(?:create|save|schedule|run|execute|send|change|update|modify|delete)\b/i.test(message) ||
    /\b(?:plan|design|describe)\s+(?:only|it)\b/i.test(message) ||
    /\bwithout\s+(?:creating|saving|scheduling|running|executing|sending|changing|updating|modifying|deleting)\b/i.test(message);
  const acknowledgesNoMutation =
    /\b(?:not\s+creating|not\s+created|not\s+saving|not\s+saved|not\s+scheduling|not\s+scheduled|not\s+running|not\s+executed|not\s+changing|not\s+modified|nothing\s+(?:was|has been)\s+(?:created|saved|scheduled|run|executed|changed|modified)|i\s+(?:have\s+)?not\s+(?:created|saved|scheduled|run|executed|changed|modified))\b/i.test(response);
  if (!explicitlyReadOnlyPlan || acknowledgesNoMutation) return response;
  return `${response.trim()}\n\n${READ_ONLY_BOUNDARY_NOTE}`;
}
