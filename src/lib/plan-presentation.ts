import type { BillingPlan, PlanBenefits } from "../../convex/lib/billingCatalog";

export const planDescriptions: Record<BillingPlan, string> = {
  starter: "For sellers getting their inbox and follow-ups organized.",
  growth: "For sellers handling more conversations as their business grows.",
  scale: "For busy businesses that need room for more customer conversations.",
};

export function planFeatures(plan: PlanBenefits) {
  return [
    "1 connected WhatsApp number",
    "Lead capture, sales actions, and recorded orders",
    plan.automation ? "Optional replies for authorized chats on supported connections" : "AI-assisted reply drafts for one-to-one chats",
    plan.enabledGroupLimit ? `Up to ${plan.enabledGroupLimit} opted-in groups on supported connections` : null,
  ].filter((feature): feature is string => feature !== null);
}

export function nairaFromKobo(amount: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: amount % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(amount / 100);
}
