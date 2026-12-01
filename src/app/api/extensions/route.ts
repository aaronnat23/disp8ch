import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAgentById, getDefaultAgent, listAgentsFresh } from "@/lib/agents/registry";
import { buildAgentSkillEntries } from "@/lib/extensions/registry";
import { getExtensionRuntimeStatus, reloadExtensionRuntimeRegistry } from "@/lib/extensions/runtime";
import { buildGlobalExtensionEntries, setGlobalExtensionConfig, setGlobalExtensionEnabled } from "@/lib/extensions/state";
import { inspectExternalExtension } from "@/lib/extensions/installer";
import {
  applyExtensionServerChanges,
  installExtension,
  uninstallExtension,
  updateExtension,
} from "@/lib/extensions/lifecycle";
import { requireOperatorAccess } from "@/lib/security/admin";

export const dynamic = "force-dynamic";

const UpdateExtensionSchema = z
  .object({
    extensionId: z.string().min(1),
    globallyEnabled: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => value.globallyEnabled !== undefined || value.config !== undefined, {
    message: "Provide globallyEnabled and/or config",
  });

const InspectExtensionSchema = z.object({
  action: z.literal("inspect"),
  source: z.string().min(1),
  ref: z.string().optional(),
});

const InstallExtensionSchema = z.object({
  action: z.literal("install"),
  source: z.string().min(1),
  ref: z.string().optional(),
  /** The contentDigest from the inspect preview. Install refuses if the source changed since. */
  expectedDigest: z.string().optional(),
});

const UpdateInstalledExtensionSchema = z.object({
  action: z.literal("update"),
  extensionId: z.string().min(1),
  expectedDigest: z.string().optional(),
});

const UninstallExtensionSchema = z.object({
  action: z.literal("uninstall"),
  extensionId: z.string().min(1),
});

const ExtensionActionSchema = z.discriminatedUnion("action", [
  InspectExtensionSchema,
  InstallExtensionSchema,
  UpdateInstalledExtensionSchema,
  UninstallExtensionSchema,
]);

export async function GET(request: NextRequest) {
  try {
    const denied = await requireOperatorAccess(request);
    if (denied) return denied;
    const { searchParams } = new URL(request.url);
    const requestedAgentId = String(searchParams.get("agentId") || "").trim();
    const agent = requestedAgentId ? getAgentById(requestedAgentId) ?? getDefaultAgent() : getDefaultAgent();
    const runtime = await getExtensionRuntimeStatus();
    // How many agents use each extension, so turning one off for everyone can say so first.
    const agentCounts = new Map<string, number>();
    for (const entry of listAgentsFresh()) {
      for (const extensionId of entry.enabledExtensions) agentCounts.set(extensionId, (agentCounts.get(extensionId) ?? 0) + 1);
    }
    const extensions = buildGlobalExtensionEntries(agent.enabledExtensions).map((entry) => ({
      ...entry,
      agentCount: agentCounts.get(entry.id) ?? 0,
    }));
    const globallyEnabled = new Set(
      extensions.filter((entry) => entry.globallyEnabled).map((entry) => entry.id),
    );
    return NextResponse.json({
      success: true,
      data: {
        agentId: agent.id,
        extensions,
        skills: buildAgentSkillEntries({
          enabledExtensions: agent.enabledExtensions.filter((entry) => globallyEnabled.has(entry)),
          enabledSkills: agent.enabledSkills,
          agentWorkspacePath: agent.workspacePath,
        }),
        runtime,
      },
    });
  } catch (error) {
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const denied = await requireOperatorAccess(request);
    if (denied) return denied;
    const body = await request.json();
    const parsed = UpdateExtensionSchema.parse(body);
    if (parsed.globallyEnabled !== undefined) {
      setGlobalExtensionEnabled(parsed.extensionId, parsed.globallyEnabled);
    }
    if (parsed.config !== undefined) {
      setGlobalExtensionConfig(parsed.extensionId, parsed.config);
    }
    await reloadExtensionRuntimeRegistry(parsed.globallyEnabled === false ? "disable" : "reload", parsed.extensionId);
    // The global switch decides whether the extension's MCP servers may run.
    await applyExtensionServerChanges();
    const runtime = await getExtensionRuntimeStatus();
    return NextResponse.json({
      success: true,
      data: {
        extensions: buildGlobalExtensionEntries(),
        runtime,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if (String(error).includes("not found")) {
      return NextResponse.json({ success: false, error: String(error) }, { status: 404 });
    }
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const denied = await requireOperatorAccess(request);
    if (denied) return denied;
    const body = await request.json();
    const parsed = ExtensionActionSchema.parse(body);
    if (parsed.action === "inspect") {
      // Reads and checks the source. Writes nothing and changes no state.
      const inspection = inspectExternalExtension({ source: parsed.source, ref: parsed.ref ?? null });
      return NextResponse.json({ success: true, data: { inspection } });
    }

    // Install, update and uninstall share one ordered path (lifecycle.ts): a new install
    // starts off, servers stop before a folder changes, and the runtime and servers resync.
    if (parsed.action === "install") {
      await installExtension({
        source: parsed.source,
        ref: parsed.ref ?? null,
        expectedDigest: parsed.expectedDigest ?? null,
      });
    } else if (parsed.action === "update") {
      await updateExtension(parsed.extensionId, { expectedDigest: parsed.expectedDigest ?? null });
    } else {
      const removed = await uninstallExtension(parsed.extensionId);
      if (!removed) {
        return NextResponse.json({ success: false, error: "External extension not found" }, { status: 404 });
      }
    }

    const runtime = await getExtensionRuntimeStatus();
    return NextResponse.json({
      success: true,
      data: {
        extensions: buildGlobalExtensionEntries(),
        runtime,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}
