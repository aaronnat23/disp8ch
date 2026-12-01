"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAfterUseful } from "@/lib/client/use-after-useful";
import { setExtensionForAgent } from "@/lib/client/extension-agent-toggle";

type AgentSummary = {
  id: string;
  name: string;
  isDefault: boolean;
};

type RuntimeEntry = {
  id: string;
  name: string;
  globallyEnabled: boolean;
  hasRuntime: boolean;
  hooks: string[];
  status: Record<string, unknown> | null;
  incompatibleReason?: string | null;
};

type ScanFinding = {
  ruleId: string;
  severity: "warn" | "error";
  title: string;
  summary: string;
  filePath: string;
  line: number | null;
  excerpt: string | null;
};

type McpServerDeclaration = {
  name: string;
  transport: "stdio" | "http";
  command?: string | null;
  args?: string[];
  url?: string | null;
  envKeys?: string[];
};

type ExtensionEntry = {
  id: string;
  name: string;
  description: string;
  source: "bundled" | "external";
  skillCount: number;
  configurable: boolean;
  manifestPath: string;
  installed: boolean;
  installSource: "bundled" | "git" | "local";
  globallyEnabled: boolean;
  config: Record<string, unknown>;
  agentEnabled?: boolean;
  agentCount?: number;
  sourceRef?: string | null;
  sourceRevision?: string | null;
  runtimePath?: string | null;
  scanStatus?: "pass" | "warn" | "blocked" | null;
  scanSummary?: string | null;
  scanFindings?: ScanFinding[] | null;
  scannedAt?: string | null;
  installedAt?: string | null;
  updatedAt?: string | null;
  version?: string | null;
  incompatibleReason?: string | null;
  mcpServers?: McpServerDeclaration[];
};

type Inspection = {
  id: string;
  name: string;
  description: string;
  version: string | null;
  source: { kind: "git" | "local"; ref: string; revision: string | null; installRef: string | null };
  contentDigest: string;
  skills: { count: number; names: string[] };
  runsCodeInApp: boolean;
  runtimeFile: string | null;
  mcpServers: Array<{ name: string; transport: "stdio" | "http"; command: string | null; args: string[]; url: string | null; envKeys: string[] }>;
  scan: { status: "pass" | "warn" | "blocked"; summary: string; findings: ScanFinding[] };
  compatibility: { ok: boolean; reason: string | null; required: string | null; running: string };
  conflict: null | "bundled-id" | { installedVersion: string | null };
  canInstall: boolean;
  blockers: string[];
};

/** A confirmation shown inside a row before an action that deserves a second look. */
type PendingConfirm =
  | { kind: "enable"; extension: ExtensionEntry }
  | { kind: "global-off"; extension: ExtensionEntry }
  | { kind: "uninstall"; extension: ExtensionEntry };

function stringifyConfig(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return "{}";
  }
}

function sourceBadge(extension: ExtensionEntry): string {
  if (extension.source === "bundled") return "Built in";
  if (extension.installSource === "local") return "Local";
  return /github\.com/i.test(extension.sourceRef ?? "") ? "GitHub" : "Git";
}

function serverCommandLine(server: { transport: "stdio" | "http"; command?: string | null; args?: string[]; url?: string | null }): string {
  if (server.transport === "http") return server.url ?? "";
  return [server.command ?? "", ...(server.args ?? [])].filter(Boolean).join(" ");
}

function folderOf(manifestPath: string): string {
  return manifestPath.replace(/[\\/][^\\/]+$/, "");
}

export default function ExtensionsPage() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [extensions, setExtensions] = useState<ExtensionEntry[]>([]);
  const [runtime, setRuntime] = useState<RuntimeEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [configDrafts, setConfigDrafts] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [installSource, setInstallSource] = useState("");
  const [installRef, setInstallRef] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [installing, setInstalling] = useState(false);

  const loadAgents = async (): Promise<string> => {
    const response = await fetch("/api/agents");
    const json = await response.json();
    if (!json.success) return "";
    const nextAgents = (json.data?.agents ?? []) as AgentSummary[];
    const defaultId = (json.data?.defaultId as string | null) ?? nextAgents[0]?.id ?? "";
    setAgents(nextAgents);
    setSelectedAgentId((current) =>
      current && nextAgents.some((agent) => agent.id === current) ? current : defaultId,
    );
    return defaultId;
  };

  const loadExtensions = async (agentId: string) => {
    const query = agentId ? `?agentId=${encodeURIComponent(agentId)}` : "";
    const response = await fetch(`/api/extensions${query}`);
    const json = await response.json();
    if (!json.success) throw new Error(String(json.error || "Failed to load extensions"));
    const nextExtensions = (json.data?.extensions ?? []) as ExtensionEntry[];
    setExtensions(nextExtensions);
    setRuntime((((json.data?.runtime ?? {}) as { extensions?: RuntimeEntry[] }).extensions ?? []) as RuntimeEntry[]);
    setConfigDrafts(
      Object.fromEntries(nextExtensions.map((entry) => [entry.id, stringifyConfig(entry.config)])),
    );
  };

  // Defer agents + extensions list until after useful-ready.
  const extensionsInitDoneRef = useRef(false);
  useAfterUseful(() => {
    void (async () => {
      setLoading(true);
      try {
        const initialAgentId = await loadAgents();
        if (initialAgentId) await loadExtensions(initialAgentId);
      } catch (loadError) {
        setError(String(loadError));
      } finally {
        setLoading(false);
        extensionsInitDoneRef.current = true;
      }
    })();
  }, []);

  useEffect(() => {
    if (!extensionsInitDoneRef.current) return;
    if (!selectedAgentId) return;
    setLoading(true);
    setError(null);
    setConfirm(null);
    void loadExtensions(selectedAgentId)
      .catch((loadError) => setError(String(loadError)))
      .finally(() => setLoading(false));
  }, [selectedAgentId]);

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return extensions;
    return extensions.filter((entry) =>
      `${entry.name} ${entry.id} ${entry.description} ${entry.sourceRef ?? ""}`.toLowerCase().includes(needle),
    );
  }, [extensions, filter]);

  const runtimeById = useMemo(() => new Map(runtime.map((entry) => [entry.id, entry])), [runtime]);
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId) ?? null;
  const agentName = selectedAgent?.name ?? "this agent";
  const onForAgentCount = extensions.filter((entry) => entry.agentEnabled).length;

  const refresh = async () => {
    if (selectedAgentId) await loadExtensions(selectedAgentId);
  };

  const patchExtension = async (extensionId: string, payload: Record<string, unknown>) => {
    setSavingId(extensionId);
    setError(null);
    try {
      const response = await fetch("/api/extensions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extensionId, ...payload }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(String(json.error || "Failed to update extension"));
      await refresh();
    } catch (patchError) {
      setError(String(patchError));
    } finally {
      setSavingId(null);
    }
  };

  const applyAgentToggle = async (extension: ExtensionEntry, enabled: boolean) => {
    if (!selectedAgentId) return;
    setSavingId(extension.id);
    setError(null);
    setNotice(null);
    const result = await setExtensionForAgent({
      extensionId: extension.id,
      agentId: selectedAgentId,
      enabled,
      globallyEnabled: extension.globallyEnabled,
    });
    if (!result.ok) setError(`${extension.name}: ${result.error}`);
    try {
      await refresh();
    } catch (loadError) {
      setError(String(loadError));
    }
    setSavingId(null);
  };

  /** The first time an outside extension that warns or runs a server is turned on, show what it does first. */
  const needsEnableConfirmation = (extension: ExtensionEntry) =>
    extension.source === "external" &&
    (extension.agentCount ?? 0) === 0 &&
    (extension.scanStatus === "warn" || (extension.mcpServers?.length ?? 0) > 0);

  const onSwitch = (extension: ExtensionEntry, enabled: boolean) => {
    if (enabled && needsEnableConfirmation(extension)) {
      setConfirm({ kind: "enable", extension });
      return;
    }
    void applyAgentToggle(extension, enabled);
  };

  const onGlobalSwitch = (extension: ExtensionEntry, enabled: boolean) => {
    if (!enabled && (extension.agentCount ?? 0) > 0) {
      setConfirm({ kind: "global-off", extension });
      return;
    }
    void patchExtension(extension.id, { globallyEnabled: enabled });
  };

  const runExtensionAction = async (payload: Record<string, unknown>) => {
    setError(null);
    setNotice(null);
    setInstalling(true);
    try {
      const response = await fetch("/api/extensions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await response.json();
      if (!json.success) throw new Error(String(json.error || "Extension action failed"));
      await refresh();
      return true;
    } catch (actionError) {
      setError(String(actionError));
      return false;
    } finally {
      setInstalling(false);
    }
  };

  const checkSource = async () => {
    setInspecting(true);
    setInspection(null);
    setInspectError(null);
    setAcknowledged(false);
    setNotice(null);
    try {
      const response = await fetch("/api/extensions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "inspect", source: installSource.trim(), ref: installRef.trim() || undefined }),
      });
      const json = await response.json();
      if (!json.success) throw new Error(String(json.error || "Could not read that source"));
      setInspection(json.data.inspection as Inspection);
    } catch (inspectFailure) {
      setInspectError(String(inspectFailure).replace(/^Error:\s*/, ""));
    } finally {
      setInspecting(false);
    }
  };

  const installChecked = async () => {
    if (!inspection) return;
    const installed = await runExtensionAction({
      action: "install",
      source: installSource.trim(),
      ref: installRef.trim() || undefined,
      expectedDigest: inspection.contentDigest,
    });
    if (installed) {
      setNotice(`Installed ${inspection.name}. It is off until you turn it on for an agent.`);
      setInspection(null);
      setInstallSource("");
      setInstallRef("");
      setAcknowledged(false);
    }
  };

  const toggleDetails = (extensionId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(extensionId)) next.delete(extensionId);
      else next.add(extensionId);
      return next;
    });
  };

  const installBlocked = !inspection || !inspection.canInstall || (inspection.scan.status === "warn" && !acknowledged);

  return (
    <main className="flex-1 overflow-auto p-4 sm:p-6" data-perf-ready="extensions">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">Extensions</h1>
          <p className="text-sm text-muted-foreground" data-testid="extensions-summary">
            {onForAgentCount} on for {agentName}, {extensions.length} installed
          </p>
        </div>
        <Select value={selectedAgentId} onValueChange={setSelectedAgentId}>
          <SelectTrigger className="w-full sm:w-[260px]" aria-label="Agent">
            <SelectValue placeholder="Select agent" />
          </SelectTrigger>
          <SelectContent>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agent.name}
                {agent.isDefault ? " (default)" : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <p className="mb-6 text-sm text-muted-foreground">Extensions stay off until you turn them on for an agent.</p>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Add extension</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 lg:grid-cols-[1.4fr,0.6fr,auto]">
            <Input
              placeholder="GitHub repo, git URL, or local path"
              aria-label="Extension source"
              value={installSource}
              onChange={(event) => {
                setInstallSource(event.target.value);
                setInspection(null);
                setInspectError(null);
              }}
            />
            <Input
              placeholder="Optional ref or branch"
              aria-label="Ref or branch"
              value={installRef}
              onChange={(event) => {
                setInstallRef(event.target.value);
                setInspection(null);
                setInspectError(null);
              }}
            />
            <Button onClick={() => void checkSource()} disabled={inspecting || installing || !installSource.trim()}>
              {inspecting ? "Checking..." : "Check"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Check reads the source and shows what it would add. Nothing is installed until you confirm. Sources: a local folder, a git URL, or <code>owner/repo</code>.
          </p>
          {inspectError ? (
            <div className="text-sm text-destructive" role="alert">{inspectError}</div>
          ) : null}
          {inspection ? (
            <div className="space-y-3 rounded-lg border p-4" data-testid="extension-preview">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-base font-medium">{inspection.name}</div>
                {inspection.version ? <span className="font-mono text-xs text-muted-foreground">v{inspection.version}</span> : null}
                <span className="font-mono text-xs text-muted-foreground">{inspection.id}</span>
              </div>
              <p className="text-sm text-muted-foreground">{inspection.description}</p>
              <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto,1fr]">
                <dt className="text-muted-foreground">Source</dt>
                <dd className="break-all font-mono">
                  {inspection.source.ref}
                  {inspection.source.kind === "git" && inspection.source.revision ? ` @ ${inspection.source.revision.slice(0, 12)}` : ""}
                </dd>
                <dt className="text-muted-foreground">Skills</dt>
                <dd>{inspection.skills.count === 0 ? "None" : `${inspection.skills.count}: ${inspection.skills.names.join(", ")}`}</dd>
                <dt className="text-muted-foreground">Code in the app</dt>
                <dd>
                  {inspection.runsCodeInApp
                    ? `Yes (${inspection.runtimeFile}). It runs inside the app with the app's permissions once you turn it on.`
                    : "No. It adds skills and guidance only."}
                </dd>
                <dt className="text-muted-foreground">Compatibility</dt>
                <dd>
                  {inspection.compatibility.ok
                    ? inspection.compatibility.required
                      ? `Works with this app (${inspection.compatibility.running}; it asks for ${inspection.compatibility.required}).`
                      : "Works with any app version."
                    : inspection.compatibility.reason}
                </dd>
                {inspection.conflict && inspection.conflict !== "bundled-id" ? (
                  <>
                    <dt className="text-muted-foreground">Installed</dt>
                    <dd>
                      Replaces the installed copy{inspection.conflict.installedVersion ? ` (v${inspection.conflict.installedVersion})` : ""}.
                    </dd>
                  </>
                ) : null}
              </dl>
              {inspection.mcpServers.length > 0 ? (
                <div className="space-y-1 text-xs">
                  <div className="font-medium">MCP servers it brings</div>
                  {inspection.mcpServers.map((server) => (
                    <div key={server.name} className="rounded border bg-muted/20 p-2">
                      <div className="font-mono break-all">
                        {server.name}: {serverCommandLine(server)}
                      </div>
                      {server.envKeys.length > 0 ? (
                        <div className="text-muted-foreground">Asks for: {server.envKeys.join(", ")} (you supply these in MCP Servers)</div>
                      ) : null}
                    </div>
                  ))}
                  <p className="text-muted-foreground">
                    A server starts only when you turn the extension on for an agent, is limited to those agents, and asks your approval for each call until you change that in MCP Servers. <code>{"${EXTENSION_ROOT}"}</code> is the extension&apos;s folder.
                  </p>
                </div>
              ) : null}
              <div className="space-y-1 text-xs">
                <div className="font-medium">Security scan: {inspection.scan.status}</div>
                <p className="text-muted-foreground">{inspection.scan.summary}</p>
                {inspection.scan.findings.slice(0, 8).map((finding, index) => (
                  <div key={`preview-finding-${index}`} className="rounded border bg-background/70 p-2">
                    <div>
                      {finding.severity} · {finding.title}
                    </div>
                    <div className="break-all text-muted-foreground">
                      {finding.filePath}
                      {finding.line ? `:${finding.line}` : ""}
                    </div>
                  </div>
                ))}
                <p className="text-muted-foreground">
                  The scan looks for known risky patterns. It is not a sandbox, and a passing scan does not make code safe.
                </p>
              </div>
              {inspection.blockers.length > 0 ? (
                <div className="space-y-1 text-sm text-destructive" role="alert">
                  <div className="font-medium">It cannot be installed:</div>
                  {inspection.blockers.map((blocker) => (
                    <div key={blocker}>{blocker}</div>
                  ))}
                </div>
              ) : null}
              {inspection.canInstall && inspection.scan.status === "warn" ? (
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={acknowledged}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                  />
                  <span>I have read the scan warnings above.</span>
                </label>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void installChecked()} disabled={installBlocked || installing}>
                  {installing ? "Installing..." : "Install"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setInspection(null);
                    setAcknowledged(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="space-y-3">
        <Input
          placeholder="Filter extensions"
          aria-label="Filter extensions"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        {notice ? <div className="text-sm text-muted-foreground" role="status">{notice}</div> : null}
        {error ? <div className="text-sm text-destructive" role="alert">{error}</div> : null}
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading extensions...</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">No extensions matched.</p>
        ) : (
          filtered.map((extension) => {
            const runtimeEntry = runtimeById.get(extension.id);
            const draft = configDrafts[extension.id] ?? stringifyConfig(extension.config);
            const isOpen = expanded.has(extension.id);
            const detailsId = `extension-details-${extension.id}`;
            const incompatible = extension.incompatibleReason || runtimeEntry?.incompatibleReason || null;
            const pending = confirm && confirm.extension.id === extension.id ? confirm : null;
            const busy = savingId === extension.id;
            return (
              <div key={extension.id} className="rounded-lg border p-4" data-extension-id={extension.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="text-sm font-medium">{extension.name}</div>
                      {extension.version ? <span className="font-mono text-xs text-muted-foreground">v{extension.version}</span> : null}
                      <Badge variant="outline">{sourceBadge(extension)}</Badge>
                    </div>
                    <div className="line-clamp-2 text-xs text-muted-foreground">{extension.description}</div>
                    {incompatible ? (
                      <div className="text-xs text-destructive">Not loaded: {incompatible}</div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 text-xs">
                      <Switch
                        checked={Boolean(extension.agentEnabled)}
                        disabled={busy || !selectedAgentId}
                        onCheckedChange={(checked) => onSwitch(extension, checked)}
                        aria-label={`Use ${extension.name} with ${agentName}`}
                      />
                      <span>Use with {agentName}</span>
                    </label>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={isOpen}
                      aria-controls={detailsId}
                      onClick={() => toggleDetails(extension.id)}
                    >
                      {isOpen ? "Hide details" : "Details"}
                    </Button>
                  </div>
                </div>

                {pending ? (
                  <div className="mt-3 space-y-2 rounded-md border p-3 text-sm" role="alertdialog" aria-label={`Confirm ${extension.name}`}>
                    {pending.kind === "enable" ? (
                      <>
                        <div className="font-medium">Turn on {extension.name} for {agentName}?</div>
                        {extension.scanStatus === "warn" ? (
                          <div className="text-xs text-muted-foreground">Its security scan has warnings: {extension.scanSummary}</div>
                        ) : null}
                        {(extension.mcpServers ?? []).map((server) => (
                          <div key={server.name} className="break-all font-mono text-xs">
                            Starts MCP server {server.name}: {serverCommandLine(server)}
                          </div>
                        ))}
                        {(extension.mcpServers?.length ?? 0) > 0 ? (
                          <div className="text-xs text-muted-foreground">Each call asks for your approval until you change that in MCP Servers.</div>
                        ) : null}
                      </>
                    ) : pending.kind === "global-off" ? (
                      <div>
                        {extension.agentCount === 1 ? "1 agent uses" : `${extension.agentCount} agents use`} {extension.name}. Turn it off for every agent?
                      </div>
                    ) : (
                      <div>Uninstall {extension.name}? Agents that use it lose it, and its files are deleted.</div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          setConfirm(null);
                          if (pending.kind === "enable") void applyAgentToggle(extension, true);
                          else if (pending.kind === "global-off") void patchExtension(extension.id, { globallyEnabled: false });
                          else void runExtensionAction({ action: "uninstall", extensionId: extension.id });
                        }}
                      >
                        {pending.kind === "enable" ? "Turn on" : pending.kind === "global-off" ? "Turn off for everyone" : "Uninstall"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}

                {isOpen ? (
                  <div id={detailsId} className="mt-4 space-y-4 border-t pt-4 text-xs">
                    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto,1fr]">
                      <dt className="text-muted-foreground">Id</dt>
                      <dd className="font-mono">{extension.id}</dd>
                      <dt className="text-muted-foreground">Skills</dt>
                      <dd>{extension.skillCount}</dd>
                      <dt className="text-muted-foreground">Used by</dt>
                      <dd>{extension.agentCount === 1 ? "1 agent" : `${extension.agentCount ?? 0} agents`}</dd>
                      {extension.sourceRef ? (
                        <>
                          <dt className="text-muted-foreground">Source</dt>
                          <dd className="break-all font-mono">{extension.sourceRef}</dd>
                        </>
                      ) : null}
                      {extension.sourceRevision && extension.installSource === "git" ? (
                        <>
                          <dt className="text-muted-foreground">Revision</dt>
                          <dd className="font-mono">{extension.sourceRevision.slice(0, 12)}</dd>
                        </>
                      ) : null}
                      <dt className="text-muted-foreground">Folder</dt>
                      <dd className="break-all font-mono">{folderOf(extension.manifestPath)}</dd>
                    </dl>

                    <div className="space-y-1">
                      <div className="font-medium">Runtime</div>
                      <div>
                        {runtimeEntry?.hasRuntime ? "Loaded" : "No runtime"}
                        {runtimeEntry?.hooks?.length ? ` · hooks: ${runtimeEntry.hooks.join(", ")}` : ""}
                      </div>
                      {runtimeEntry?.status ? (
                        <pre className="overflow-auto whitespace-pre-wrap break-words rounded border bg-muted/20 p-2">
                          {JSON.stringify(runtimeEntry.status, null, 2)}
                        </pre>
                      ) : null}
                    </div>

                    {extension.configurable ? (
                      <div className="space-y-2">
                        <div className="font-medium">Config</div>
                        <Textarea
                          className="min-h-[140px] font-mono text-xs"
                          aria-label={`${extension.name} config`}
                          value={draft}
                          onChange={(event) =>
                            setConfigDrafts((current) => ({ ...current, [extension.id]: event.target.value }))
                          }
                        />
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            onClick={() => {
                              try {
                                const parsed = JSON.parse(configDrafts[extension.id] || "{}") as Record<string, unknown>;
                                void patchExtension(extension.id, { config: parsed });
                              } catch (parseError) {
                                setError(`Invalid JSON for ${extension.name}: ${String(parseError)}`);
                              }
                            }}
                            disabled={busy}
                          >
                            Save Config
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setConfigDrafts((current) => ({ ...current, [extension.id]: stringifyConfig(extension.config) }))
                            }
                          >
                            Reset
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {extension.source === "external" ? (
                      <div className="space-y-1">
                        <div className="font-medium">Security scan {extension.scanStatus ? `(${extension.scanStatus})` : ""}</div>
                        <div className="text-muted-foreground">{extension.scanSummary || "No scan summary recorded."}</div>
                        {(extension.scanFindings ?? []).map((finding, index) => (
                          <div key={`${extension.id}:scan:${index}`} className="rounded border bg-background/70 p-2">
                            <div>
                              {finding.severity} · {finding.title}
                            </div>
                            <div className="break-all text-muted-foreground">
                              {finding.filePath}
                              {finding.line ? `:${finding.line}` : ""}
                            </div>
                            <div className="text-muted-foreground">{finding.summary}</div>
                            {finding.excerpt ? (
                              <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words">{finding.excerpt}</pre>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {(extension.mcpServers?.length ?? 0) > 0 ? (
                      <div className="space-y-1">
                        <div className="font-medium">MCP servers</div>
                        {(extension.mcpServers ?? []).map((server) => (
                          <div key={server.name} className="break-all font-mono">
                            {server.name}: {serverCommandLine(server)}
                          </div>
                        ))}
                        <Link href="/mcp" className="underline">
                          Approval, tools and values in MCP Servers
                        </Link>
                      </div>
                    ) : null}

                    <label className="flex items-center gap-2">
                      <Switch
                        checked={extension.globallyEnabled}
                        disabled={busy}
                        onCheckedChange={(checked) => onGlobalSwitch(extension, checked)}
                        aria-label={`${extension.name} available to all agents`}
                      />
                      <span>Available to all agents</span>
                    </label>

                    {extension.source === "external" ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={installing}
                          onClick={() => void runExtensionAction({ action: "update", extensionId: extension.id })}
                        >
                          Update
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={installing}
                          onClick={() => setConfirm({ kind: "uninstall", extension })}
                        >
                          Uninstall
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </main>
  );
}
