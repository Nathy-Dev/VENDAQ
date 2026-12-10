export async function accountEmail(body: Record<string, string>): Promise<string> {
  const response = await fetch("/api/auth/account-email", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("ACCOUNT_EMAIL_UNAVAILABLE");
  return (await response.json()).status;
}
