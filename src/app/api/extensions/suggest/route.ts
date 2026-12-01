import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireOperatorAccess } from "@/lib/security/admin";
import { suggestExtensionForMessage } from "@/lib/extensions/suggestions";

export const dynamic = "force-dynamic";

const SuggestSchema = z.object({
  message: z.string().max(20_000),
  agentId: z.string().optional(),
});

/**
 * Which off extension, if any, the message names. Reads only: no state change, no model call.
 */
export async function POST(request: NextRequest) {
  try {
    const denied = await requireOperatorAccess(request);
    if (denied) return denied;
    const parsed = SuggestSchema.parse(await request.json());
    const suggestion = suggestExtensionForMessage({ message: parsed.message, agentId: parsed.agentId ?? null });
    return NextResponse.json({ success: true, data: { suggestion } });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}
