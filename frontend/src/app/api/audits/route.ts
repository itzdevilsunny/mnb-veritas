import { NextRequest, NextResponse } from "next/server";
import { fetchBackend, getBackendUrl, getBackendApiKey } from "@/lib/backend";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const backendUrl = getBackendUrl();
  const apiKey = getBackendApiKey();
  const verdict = req.nextUrl.searchParams.get("verdict");
  const limit = req.nextUrl.searchParams.get("limit") || "100";
  const url = new URL(`${backendUrl}/v1/audits`);
  url.searchParams.set("limit", limit);
  if (verdict && verdict !== "ALL") {
    url.searchParams.set("verdict", verdict);
  }

  try {
    const res = await fetchBackend(url.toString(), {
      headers: apiKey ? { "X-Veritas-Key": apiKey } : {},
      cache: "no-store",
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ detail: "Backend unreachable" }, { status: 502 });
  }
}

export async function DELETE() {
  const backendUrl = getBackendUrl();
  const apiKey = getBackendApiKey();

  try {
    const res = await fetch(`${backendUrl}/v1/audits`, {
      method: "DELETE",
      headers: apiKey ? { "X-Veritas-Key": apiKey } : {},
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ detail: "Backend unreachable" }, { status: 502 });
  }
}
