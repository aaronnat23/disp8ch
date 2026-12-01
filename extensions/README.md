# Writing a Disp8ch extension

An extension is a folder with a `disp8ch.plugin.json` manifest. It can add skill packs (guidance an agent
reads), a runtime module (code that runs inside the app), and MCP servers (tools an agent can call). The
folders next to this file are the built-in extensions. They show real manifests and skill packs; their runtime code
is part of the app itself, so the runtime example below is the one to copy.

Extensions stay off until an operator turns them on for an agent on the Extensions page.

## Folder layout

```text
notes-helper/
  disp8ch.plugin.json      required: the manifest
  skills/
    note-taking/
      SKILL.md             one folder per skill, each with a SKILL.md
  runtime.mjs              optional: code that runs inside the app
  mcp/
    server.mjs             optional: a single-file MCP server
```

The installer copies the folder, except `.git`, `node_modules`, `.next`, `dist` and `coverage`. Symlinks are
refused. Because `node_modules` is not copied, a runtime or MCP server must not depend on packages installed next
to it: bundle it into one file (for example with esbuild), or run a published package with a pinned version through
`npx` (see below).

## The manifest

A complete example, the one the installer test installs:

<!-- example-file: disp8ch.plugin.json -->
```json
{
  "id": "notes-helper",
  "name": "Notes Helper",
  "description": "Guidance and a status check for keeping meeting notes tidy.",
  "version": "1.0.0",
  "engines": { "disp8ch": ">=1.5.0" },
  "skills": ["./skills"],
  "runtime": "./runtime.mjs",
  "configSchema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "style": { "type": "string", "enum": ["short", "detailed"] }
    }
  },
  "mcpServers": [
    {
      "name": "notes",
      "transport": "stdio",
      "command": "node",
      "args": ["${EXTENSION_ROOT}/mcp/server.mjs"],
      "envKeys": ["NOTES_FOLDER"]
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Stable identifier. Skills are named `<id>:<folder>`. It must not match a built-in extension's id. |
| `name` | yes | Shown on the Extensions page. |
| `description` | yes | One sentence. |
| `version` | no | Your version, for example `1.0.0`. Shown in the install preview and on the page. |
| `engines.disp8ch` | no | The app versions you support, as a range (see below). Absent means any version. |
| `keywords` | no | Explicit product names only, such as `"acme cloud"`: 3 to 40 lowercase letters, digits, spaces or hyphens, at most 8. When a WebChat message names one and the extension is off for that agent, WebChat offers to turn it on once. Never use ordinary words. |
| `skills` | no | Folders, relative to the manifest, that contain skill folders. |
| `runtime` | no | A module, relative to the manifest. Without it, `runtime.mjs`, `runtime.js` or `runtime.cjs` is used when present. |
| `configSchema` | no | A small JSON schema (`type`, `properties`, `additionalProperties`, `enum`) the config editor checks. |
| `uiHints` | no | Free-form hints for the page. |
| `mcpServers` | no | MCP servers the extension brings (see below). At most 8. |

Unknown fields are ignored. Paths must stay inside the extension folder.

## Version ranges

`engines.disp8ch` accepts `*`, an exact version (`1.5.0`), `=`, `>`, `>=`, `<`, `<=`, `^` and `~`, and several of these
separated by spaces, which must all hold (`>=1.5.0 <2.0.0`). Partial versions work as in npm: `1.5` means
`>=1.5.0 <1.6.0`, `^1.2` means `>=1.2.0 <2.0.0`. Alternatives with `||` and hyphen ranges are not supported.

An extension whose range the app does not satisfy cannot be installed. If an app update stops satisfying it later,
its runtime is not loaded, its skills and MCP servers are withdrawn, and the Extensions page says why. Agents keep
their selection, so it works again once the versions match.

## Skills

Each skill is a folder with a `SKILL.md`. The first `#` heading is its label. Optional frontmatter tells the
operator what it needs:

<!-- example-file: skills/note-taking/SKILL.md -->
```markdown
---
required_env: [NOTES_FOLDER]
platforms: [windows, macos, linux]
setup_notes:
  - Set NOTES_FOLDER in MCP Servers to the folder the notes live in.
---
# Note Taking

- Start every note with the date and the people present.
- End with decisions and owners, one per line.
```

## The runtime module

A runtime module runs inside the app process, with the app's permissions. Every hook is optional and has a
time limit (5 seconds; 2.5 seconds for `getStatus`).

<!-- example-file: runtime.mjs -->
```js
export default {
  async onStartup() {},
  async onDispose(reason) {},
  getPromptContext(context) {
    const style = context.config.style === "detailed" ? "detailed" : "short";
    return `Notes Helper: keep notes ${style}.`;
  },
  handleCommand(message, context) {
    return null;
  },
  getStatus() {
    return { ready: true };
  },
};
```

- `getPromptContext` adds a short section to the prompt of agents that have the extension on. All extensions together
  are limited to about 3,500 characters.
- `handleCommand` may answer a chat message directly. Return `null` to let the agent answer.
- `getStatus` is shown on the Extensions page.
- `onDispose` receives `reload`, `disable`, `uninstall` or `shutdown`.

## MCP servers

Declare servers in `mcpServers`. The app turns each one into an ordinary entry in MCP Servers, named
`ext-<id>-<name>`, so its tools go through the same scope, approval, trust and audit as any other MCP server.

| Field | Meaning |
|---|---|
| `name` | 1 to 32 lowercase letters, digits, hyphens or underscores, unique within the extension. |
| `transport` | `stdio` (a local process) or `http`. |
| `command`, `args` | For `stdio`. `${EXTENSION_ROOT}` is replaced by the extension's folder. A command that is a path must stay inside the folder; absolute paths are refused. A bare name such as `node` or `npx` is looked up on PATH. |
| `url` | For `http`. Must be `https`, unless it is on this machine. |
| `envKeys` | Names of environment variables the server needs. Never put values in the manifest. |

What the operator keeps control of:

- A server starts only when the extension is on and at least one agent has it on. Only those agents may call it.
- New servers start at trust `low`, and every call needs human approval until the operator changes that.
- The manifest cannot set trust, approval mode, tool policies or environment values. Those fields are ignored.
- The server does not get the app's environment (model keys and other secrets). It gets a minimal system environment
  plus only the values the operator types in for the names in `envKeys`.

A single-file server, with its dependencies bundled in:

<!-- example-file: mcp/server.mjs -->
```js
// Build this file with a bundler so it needs nothing next to it. This stand-in only shows the
// shape: read the folder the operator configured, and answer over stdio.
const folder = globalThis.process.env.NOTES_FOLDER ?? "";
globalThis.process.stdin.on("data", () => {});
globalThis.process.stdout.write("");
void folder;
```

Running a published package instead (pin the version):

```json
{ "name": "notes", "transport": "stdio", "command": "npx", "args": ["-y", "@example/notes-mcp@1.2.3"] }
```

## Installing, updating and removing

On the Extensions page, enter a local folder, a git URL or `owner/repo`, then **Check**. Nothing is installed yet. The
preview shows the version, the source and revision, the skills, whether code runs in the app, each MCP server's exact
command, the security scan, compatibility, and anything that blocks the install. **Install** then installs exactly
what was checked: if the source changed since, the install is refused and you check again. If the scan raised
warnings, you confirm you have read them first.

A new install starts off. An update replaces the folder only after the new version has been copied and checked; if
anything fails, the previous version stays. Uninstalling stops the extension's MCP servers, deletes its folder, and
removes it from every agent.

## The security reality

- A runtime module runs inside the app with the app's permissions. Treat installing one like installing any program.
- The security scan looks for known risky patterns (destructive commands, secrets sent over the network, prompt
  injection phrases). It is not a sandbox, and a scan that passes does not make code safe. A `blocked` result
  refuses the install; `warn` asks you to read the findings first.
- MCP servers run as separate processes with a minimal environment, limited to the agents that have the extension on,
  and ask for approval per call by default. That limits what they can reach. It does not make them trustworthy.
- Install only from sources you trust, and read what the preview shows before you install.
