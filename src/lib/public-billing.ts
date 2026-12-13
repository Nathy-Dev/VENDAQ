import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { PublicBillingCatalog } from "../../convex/lib/billingCatalog";

export async function publicBillingCatalog(): Promise<PublicBillingCatalog | null> {
  const deployment = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!deployment) return null;
  try {
    const client = new ConvexHttpClient(deployment, {
      logger: false,
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(2_500) }),
    });
    return await client.query(api.billing.catalog, {});
  } catch {
    return null;
  }
}
