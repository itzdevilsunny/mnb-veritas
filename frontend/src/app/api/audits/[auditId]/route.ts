import { NextRequest, NextResponse } from "next/server";
import { getBackendApiKey, getBackendUrl } from "@/lib/backend";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ auditId: string }> }
) {
  const backendUrl = getBackendUrl();
  const apiKey = getBackendApiKey();
  const { auditId } = await context.params;

  try {
    const res = await fetch(
      `${backendUrl}/v1/audits/${encodeURIComponent(auditId)}`,
      {
        method: "DELETE",
        headers: apiKey ? { "X-Veritas-Key": apiKey } : {},
        cache: "no-store",
      }
    );
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ detail: "Backend unreachable" }, { status: 502 });
  }
}
