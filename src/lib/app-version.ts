import pkg from "../../package.json";

/**
 * The version of the running app, as written in package.json.
 *
 * It is a static import, so the value is fixed at build time and does not depend on the
 * directory the server was started from. A package.json without a usable version reads
 * as "0.0.0".
 */
let versionOverride: string | null = null;

export function getAppVersion(): string {
  if (versionOverride) return versionOverride;
  const version = (pkg as { version?: unknown }).version;
  return typeof version === "string" && version.trim() ? version.trim() : "0.0.0";
}

/**
 * Test seam: report this version instead, so a test can check what happens when the app
 * is updated. Pass null to go back to package.json. Not for use outside tests.
 */
export function setAppVersionOverrideForTests(version: string | null): void {
  versionOverride = version && version.trim() ? version.trim() : null;
}
