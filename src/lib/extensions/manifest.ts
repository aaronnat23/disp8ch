import path from "node:path";
import { z } from "zod";

/**
 * The extension manifest (`disp8ch.plugin.json`), parsed in one place.
 *
 * Fields that existed before stay as lenient as the old installer was, so every installed
 * extension keeps loading. Newer fields (`version`, `engines`, `keywords`, `mcpServers`) are
 * optional but checked when present. Unknown fields are dropped. That is also how a manifest
 * that tries to set an MCP server's trust tier, approval mode, tool policies or environment
 * values is ignored: those belong to the operator, not to the extension.
 */

export const MANIFEST_FILE = "disp8ch.plugin.json";
/** Stands for the extension's install folder in an MCP server's command and arguments. */
export const EXTENSION_ROOT_TOKEN = "${EXTENSION_ROOT}";

const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ENV_KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const KEYWORD = /^[a-z0-9](?:[a-z0-9 -]*[a-z0-9])?$/;

const extensionMcpServerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .regex(MCP_SERVER_NAME, "must be 1 to 32 lowercase letters, digits, hyphens or underscores"),
    transport: z.enum(["stdio", "http"]),
    command: z.string().trim().min(1).max(500).optional(),
    args: z.array(z.string().max(1000)).max(64).optional(),
    url: z.string().trim().min(1).max(2000).optional(),
    envKeys: z.array(z.string().trim().regex(ENV_KEY_NAME, "must be an environment variable name")).max(32).optional(),
  })
  .superRefine((server, context) => {
    if (server.transport === "stdio" && !server.command) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "a stdio server needs a command", path: ["command"] });
    }
    if (server.transport === "http" && !server.url) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "an http server needs a url", path: ["url"] });
    }
  });

const legacyStringList = z.preprocess(
  (value) => (Array.isArray(value) ? value.map((entry) => String(entry ?? "")) : []),
  z.array(z.string()),
);
const legacyOptionalString = z.preprocess(
  // Same rule as the old installer: any falsy value means "not given".
  (value) => (value ? String(value) : undefined),
  z.string().optional(),
);
const legacyOptionalRecord = z.preprocess(
  (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : undefined),
  z.record(z.unknown()).optional(),
);

const extensionManifestSchema = z.object({
  id: z.string().trim(),
  name: z.string().trim(),
  description: z.string().trim(),
  skills: legacyStringList,
  runtime: legacyOptionalString,
  configSchema: legacyOptionalRecord,
  uiHints: legacyOptionalRecord,
  version: z.preprocess(
    (value) => (typeof value === "number" ? String(value) : value),
    z.string().trim().min(1).max(64).optional(),
  ),
  engines: z.object({ disp8ch: z.string().trim().max(200).optional() }).optional(),
  keywords: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .min(3)
        .max(40)
        .regex(KEYWORD, "keywords are letters, digits, spaces and hyphens"),
    )
    .max(8)
    .optional(),
  mcpServers: z.array(extensionMcpServerSchema).max(8).optional(),
});

export type ExtensionManifest = z.infer<typeof extensionManifestSchema>;
export type ExtensionMcpServerDeclaration = z.infer<typeof extensionMcpServerSchema>;

export type ManifestParseResult = { ok: true; manifest: ExtensionManifest } | { ok: false; error: string };

function describeIssue(issue: z.ZodIssue): string {
  const where = issue.path.length > 0 ? issue.path.join(".") : "manifest";
  return `${where}: ${issue.message}`;
}

export function parseExtensionManifest(raw: unknown): ManifestParseResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Extension manifest must be a JSON object" };
  }
  const record = raw as Record<string, unknown>;
  // These three keep the messages the installer has always used.
  const id = String(record.id ?? "").trim();
  if (!id) return { ok: false, error: "Extension manifest id is required" };
  if (!String(record.name ?? "").trim()) return { ok: false, error: `Extension ${id} is missing a name` };
  if (!String(record.description ?? "").trim()) return { ok: false, error: `Extension ${id} is missing a description` };

  const parsed = extensionManifestSchema.safeParse({
    ...record,
    id,
    name: String(record.name).trim(),
    description: String(record.description).trim(),
  });
  if (!parsed.success) {
    return { ok: false, error: `Extension ${id} has an invalid manifest. ${describeIssue(parsed.error.issues[0])}` };
  }
  const servers = parsed.data.mcpServers ?? [];
  const names = new Set<string>();
  for (const server of servers) {
    if (names.has(server.name)) {
      return { ok: false, error: `Extension ${id} declares the MCP server "${server.name}" twice` };
    }
    names.add(server.name);
  }
  return { ok: true, manifest: parsed.data };
}

/** Resolve a relative path inside an extension folder, refusing absolute paths and escapes. */
export function resolveInside(rootDir: string, relPath: string, label: string): string {
  const trimmed = String(relPath || "").trim();
  if (!trimmed) {
    throw new Error(`${label} path is required`);
  }
  if (path.isAbsolute(trimmed)) {
    throw new Error(`${label} path must be relative`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, trimmed);
  const normalizedRoot = `${resolvedRoot}${path.sep}`;
  if (resolved !== resolvedRoot && !resolved.startsWith(normalizedRoot)) {
    throw new Error(`${label} path escapes the extension root`);
  }
  return resolved;
}

export function expandExtensionRoot(value: string, rootDir: string): string {
  return value.split(EXTENSION_ROOT_TOKEN).join(path.resolve(rootDir));
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export type ResolvedExtensionMcpServer = {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
};

/**
 * Check one declared MCP server against its extension folder and return it ready to run.
 *
 * - A bare command name (`node`, `python`) is looked up on PATH, as any MCP server's is.
 * - A command that is a path, or that starts with `${EXTENSION_ROOT}`, must stay inside the
 *   extension folder. Absolute paths are refused.
 * - An http server must use https, unless it is on this machine.
 */
export function resolveExtensionMcpServer(
  rootDir: string,
  server: ExtensionMcpServerDeclaration,
): { ok: true; server: ResolvedExtensionMcpServer } | { ok: false; error: string } {
  const envKeys = server.envKeys ?? [];
  try {
    if (server.transport === "http") {
      const raw = String(server.url || "");
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return { ok: false, error: `MCP server "${server.name}" has an invalid url` };
      }
      const httpsOrLocal = url.protocol === "https:" || (url.protocol === "http:" && isLocalHost(url.hostname));
      if (!httpsOrLocal) {
        return { ok: false, error: `MCP server "${server.name}" must use https unless it runs on this machine` };
      }
      return { ok: true, server: { name: server.name, transport: "http", url: url.toString(), envKeys } };
    }

    const rawCommand = String(server.command || "").trim();
    let command: string;
    if (rawCommand.startsWith(EXTENSION_ROOT_TOKEN)) {
      const relative = rawCommand.slice(EXTENSION_ROOT_TOKEN.length).replace(/^[\\/]+/, "");
      command = resolveInside(rootDir, relative, `MCP server "${server.name}" command`);
    } else if (path.isAbsolute(rawCommand) || /^[A-Za-z]:/.test(rawCommand)) {
      return { ok: false, error: `MCP server "${server.name}" command must not be an absolute path` };
    } else if (/[\\/]/.test(rawCommand) || rawCommand.startsWith(".")) {
      command = resolveInside(rootDir, rawCommand, `MCP server "${server.name}" command`);
    } else {
      command = rawCommand;
    }
    const args = (server.args ?? []).map((arg) => expandExtensionRoot(arg, rootDir));
    return { ok: true, server: { name: server.name, transport: "stdio", command, args, envKeys } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
