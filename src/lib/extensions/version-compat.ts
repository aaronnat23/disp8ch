/**
 * A small version-range checker for extension manifests (`engines.disp8ch`).
 *
 * Supported: `*`, an exact version, `=`, `>`, `>=`, `<`, `<=`, `^`, `~`, and several of these
 * separated by spaces, all of which must hold. Partial versions work as they do in npm:
 * `1.5` means `>=1.5.0 <1.6.0`, `^1.2` means `>=1.2.0 <2.0.0`. Not supported: `||`, hyphen
 * ranges and dist tags. An invalid range is reported as incompatible with a reason; it is
 * never guessed at.
 *
 * Pre-release tags only matter when two versions are otherwise equal (1.6.0-rc.1 is below
 * 1.6.0 but above 1.5.0). This is more lenient than npm, on purpose: a pre-release build of
 * the app should still run extensions that ask for an older minimum.
 */

export type CompatibilityResult = {
  ok: boolean;
  /** Plain-language reason when `ok` is false, otherwise null. */
  reason: string | null;
  /** The range the extension asked for, or null when it asked for none. */
  required: string | null;
  /** The app version the range was checked against. */
  running: string;
};

type Version = { major: number; minor: number; patch: number; pre: string[] };
type PartialVersion = { major: number | null; minor: number | null; patch: number | null; pre: string[] };
type Comparator = { op: "=" | ">" | ">=" | "<" | "<="; version: Version };

const PARTIAL_PATTERN =
  /^v?([0-9]+|[xX*])(?:\.([0-9]+|[xX*]))?(?:\.([0-9]+|[xX*]))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const OPERATOR_PATTERN = /^(>=|<=|>|<|=|\^|~)?(.*)$/;

function parsePartial(text: string): PartialVersion | null {
  const match = PARTIAL_PATTERN.exec(text);
  if (!match) return null;
  const parts: Array<number | null> = [];
  for (const raw of [match[1], match[2], match[3]]) {
    if (raw === undefined || /^[xX*]$/.test(raw)) {
      parts.push(null);
      continue;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) return null;
    parts.push(value);
  }
  // A wildcard or missing part can only be followed by more of the same: 1.x.3 is not a version.
  for (let index = 1; index < parts.length; index += 1) {
    if (parts[index - 1] === null && parts[index] !== null) return null;
  }
  const pre = match[4] ? match[4].split(".") : [];
  // A pre-release tag needs a full version.
  if (pre.length > 0 && parts.some((part) => part === null)) return null;
  return { major: parts[0], minor: parts[1], patch: parts[2], pre };
}

function isFull(version: PartialVersion): version is PartialVersion & { major: number; minor: number; patch: number } {
  return version.major !== null && version.minor !== null && version.patch !== null;
}

function version(major: number, minor: number, patch: number, pre: string[] = []): Version {
  return { major, minor, patch, pre };
}

/** The lowest version a partial covers: 1.5 is 1.5.0. */
function lowest(partial: PartialVersion): Version {
  return version(partial.major ?? 0, partial.minor ?? 0, partial.patch ?? 0, partial.pre);
}

/** The first version after everything a partial covers: 1.5 is followed by 1.6.0, 1 by 2.0.0. */
function nextAfter(partial: PartialVersion & { major: number }): Version {
  if (partial.minor === null) return version(partial.major + 1, 0, 0);
  if (partial.patch === null) return version(partial.major, partial.minor + 1, 0);
  return version(partial.major, partial.minor, partial.patch + 1);
}

function comparePre(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNumeric = /^[0-9]+$/.test(left);
    const rightNumeric = /^[0-9]+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (leftNumeric) {
      return -1;
    } else if (rightNumeric) {
      return 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

function compareVersions(a: Version, b: Version): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePre(a.pre, b.pre);
}

function comparatorsFor(token: string): Comparator[] | { error: string } {
  const match = OPERATOR_PATTERN.exec(token);
  const op = match?.[1] ?? "";
  const operand = match?.[2] ?? "";
  const partial = parsePartial(operand);
  if (!partial) return { error: `"${token}" is not a version or a version comparison` };

  if (partial.major === null) {
    // A bare wildcard. ">*" and "<*" can match nothing, so they are refused.
    if (op === ">" || op === "<") return { error: `"${token}" needs a version` };
    return [];
  }
  const withMajor = partial as PartialVersion & { major: number };

  switch (op) {
    case "":
    case "=":
      if (isFull(partial)) return [{ op: "=", version: lowest(partial) }];
      return [
        { op: ">=", version: lowest(partial) },
        { op: "<", version: nextAfter(withMajor) },
      ];
    case ">":
      return isFull(partial) ? [{ op: ">", version: lowest(partial) }] : [{ op: ">=", version: nextAfter(withMajor) }];
    case ">=":
      return [{ op: ">=", version: lowest(partial) }];
    case "<":
      return [{ op: "<", version: lowest(partial) }];
    case "<=":
      return isFull(partial) ? [{ op: "<=", version: lowest(partial) }] : [{ op: "<", version: nextAfter(withMajor) }];
    case "~": {
      const upper = partial.minor === null ? version(withMajor.major + 1, 0, 0) : version(withMajor.major, partial.minor + 1, 0);
      return [
        { op: ">=", version: lowest(partial) },
        { op: "<", version: upper },
      ];
    }
    case "^": {
      let upper: Version;
      if (withMajor.major > 0) upper = version(withMajor.major + 1, 0, 0);
      else if (partial.minor === null) upper = version(1, 0, 0);
      else if (partial.minor > 0) upper = version(0, partial.minor + 1, 0);
      else if (partial.patch === null) upper = version(0, 1, 0);
      else upper = version(0, 0, partial.patch + 1);
      return [
        { op: ">=", version: lowest(partial) },
        { op: "<", version: upper },
      ];
    }
    default:
      return { error: `"${token}" uses an unsupported operator` };
  }
}

/** Parse a range into comparators that must all hold, or say why it is invalid. */
export function parseVersionRange(range: string): { comparators: Comparator[] } | { error: string } {
  const text = range.trim();
  if (!text) return { comparators: [] };
  if (text.includes("||")) return { error: "alternatives with || are not supported" };
  // npm accepts a space between an operator and its version (">= 1.5.0"). Join them first.
  const tokens = text.replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).filter(Boolean);
  const comparators: Comparator[] = [];
  for (const token of tokens) {
    const result = comparatorsFor(token);
    if ("error" in result) return result;
    comparators.push(...result);
  }
  return { comparators };
}

function satisfies(running: Version, comparators: Comparator[]): boolean {
  return comparators.every(({ op, version: limit }) => {
    const order = compareVersions(running, limit);
    switch (op) {
      case "=":
        return order === 0;
      case ">":
        return order > 0;
      case ">=":
        return order >= 0;
      case "<":
        return order < 0;
      case "<=":
        return order <= 0;
      default:
        return false;
    }
  });
}

/**
 * Does the running app satisfy the range an extension asks for? A missing or empty range
 * means any version.
 */
export function checkVersionCompatibility(range: string | null | undefined, running: string): CompatibilityResult {
  const required = typeof range === "string" && range.trim() ? range.trim() : null;
  if (required === null) return { ok: true, reason: null, required: null, running };

  const parsed = parseVersionRange(required);
  if ("error" in parsed) {
    return { ok: false, reason: `Invalid version range "${required}": ${parsed.error}.`, required, running };
  }
  const runningVersion = parsePartial(running.trim());
  if (!runningVersion || !isFull(runningVersion)) {
    return {
      ok: false,
      reason: `This app's version "${running}" is not a full version number, so "${required}" cannot be checked.`,
      required,
      running,
    };
  }
  const ok = satisfies(lowest(runningVersion), parsed.comparators);
  return {
    ok,
    reason: ok ? null : `Needs Disp8ch ${required}, but this app is ${running}.`,
    required,
    running,
  };
}
