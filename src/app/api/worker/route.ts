export function POST() {
  return Response.json({ error: "LEGACY_WORKER_DISABLED" }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
