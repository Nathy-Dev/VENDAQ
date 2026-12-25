import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { PublicBillingCatalog } from "../../convex/lib/billingCatalog";

const SUCCESS_TTL_MS = 60_000;
const FAILURE_TTL_MS = 5_000;

type CachedCatalog = { value: PublicBillingCatalog | null; expiresAt: number };

let cached: CachedCatalog | null = null;
let inFlight: Promise<PublicBillingCatalog | null> | null = null;

/**
 * Public pricing is read on every landing-page render but changes rarely.
 * Cache successful reads briefly per server instance and deduplicate
 * concurrent requests so traffic spikes don't fan out to Convex.
 */
export async function publicBillingCatalog(): Promise<PublicBillingCatalog | null> {
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (inFlight) return inFlight;

  inFlight = loadCatalog().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function loadCatalog(): Promise<PublicBillingCatalog | null> {
  const deployment = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!deployment) return null;
  try {
    const client = new ConvexHttpClient(deployment, {
      logger: false,
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(2_500) }),
    });
    const value = await client.query(api.billing.catalog, {});
    cached = { value, expiresAt: Date.now() + SUCCESS_TTL_MS };
    return value;
  } catch {
    cached = { value: null, expiresAt: Date.now() + FAILURE_TTL_MS };
    return null;
  }
}
