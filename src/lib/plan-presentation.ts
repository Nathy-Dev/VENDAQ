import { BILLING_PLANS, type PurchasablePlan } from "../../convex/lib/billingCatalog";

export const planDescriptions: Record<PurchasablePlan, string> = {
  starter: "For sellers who want an organized inbox and AI-assisted drafts they can review.",
  growth: "For sellers who want lead qualification and more control over assisted replies.",
};

export function planFeatures(planKey: PurchasablePlan) {
  const plan = BILLING_PLANS[planKey];
  return [
    "1 connected WhatsApp number",
    "Lead capture, sales actions, and recorded orders",
    plan.automation ? "Optional replies for authorized chats on supported connections" : "AI-assisted reply drafts for one-to-one chats",
    plan.enabledGroupLimit ? `Up to ${plan.enabledGroupLimit} opted-in groups on supported connections` : null,
  ].filter((feature): feature is string => feature !== null);
}

export function nairaFromKobo(amount: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount / 100);
}
