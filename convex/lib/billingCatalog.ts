export const PURCHASABLE_PLANS = ["starter", "growth"] as const;
export type PurchasablePlan = typeof PURCHASABLE_PLANS[number];
export type BillingPlan = PurchasablePlan | "scale";
export type BillingInterval = "monthly" | "annual";
export const BILLING_PLAN_KEYS = ["starter", "growth", "scale"] as const;
export const BILLING_INTERVALS = ["monthly", "annual"] as const;

export const TRIAL_DAYS = 14;
export const TRIAL_ASSISTED_CONVERSATIONS = 100;
export const PAYMENT_GRACE_DAYS = 7;
export const MIN_BILLING_AMOUNT_KOBO = 10_000;
export const MAX_BILLING_AMOUNT_KOBO = 100_000_000;

export const BILLING_PLANS = {
  starter: { name: "Starter", monthlyAmountKobo: 990_000, annualAmountKobo: 9_900_000, assistedConversationLimit: 300, enabledGroupLimit: 0, automation: false },
  growth: { name: "Growth", monthlyAmountKobo: 2_490_000, annualAmountKobo: 24_900_000, assistedConversationLimit: 1_500, enabledGroupLimit: 5, automation: true },
  scale: { name: "Scale", monthlyAmountKobo: 5_990_000, annualAmountKobo: 59_900_000, assistedConversationLimit: 5_000, enabledGroupLimit: 25, automation: true },
} as const;

export function amountFor(plan: BillingPlan, interval: BillingInterval): number {
  return interval === "annual" ? BILLING_PLANS[plan].annualAmountKobo : BILLING_PLANS[plan].monthlyAmountKobo;
}

export type PlanBenefits = { assistedConversationLimit: number; enabledGroupLimit: number; automation: boolean };

// "What the plan sells" is editable copy shown on the landing page and in the
// seller's Billing workspace. Structured limits stay separate so operators can
// change positioning without accidentally changing what a customer receives.
export type PlanContent = { description: string; highlights: string[] };

const PLAN_DESCRIPTIONS: Record<BillingPlan, string> = {
  starter: "For sellers getting their inbox and follow-ups organized.",
  growth: "For sellers handling more conversations as their business grows.",
  scale: "For busy businesses that need room for more customer conversations.",
};

export function defaultPlanContent(plan: BillingPlan, benefits: PlanBenefits): PlanContent {
  return {
    description: PLAN_DESCRIPTIONS[plan],
    highlights: [
      "One connected WhatsApp number",
      "Lead capture, sales actions, and recorded orders",
      benefits.automation ? "Optional replies for authorized chats on supported connections" : "AI-assisted reply drafts for one-to-one chats",
      ...(benefits.enabledGroupLimit ? [`Up to ${benefits.enabledGroupLimit} opted-in groups on supported connections`] : []),
    ],
  };
}

export type BillingPolicy = {
  checkoutEnabled: boolean;
  trialDays: number;
  trialChatLimit: number;
  graceDays: number;
  contactEmail: string;
};

export const DEFAULT_BILLING_POLICY: BillingPolicy = {
  checkoutEnabled: true,
  trialDays: TRIAL_DAYS,
  trialChatLimit: TRIAL_ASSISTED_CONVERSATIONS,
  graceDays: PAYMENT_GRACE_DAYS,
  contactEmail: "support@pipelixr.com",
};

export type PublicPrice = { amountKobo: number; enabled: boolean; available: boolean };
export type PublicBillingCatalog = {
  policy: BillingPolicy;
  plans: Record<BillingPlan, {
    benefits: PlanBenefits;
    content: PlanContent;
    prices: Record<BillingInterval, PublicPrice>;
  }>;
};

export type CheckoutPricing = { listAmountKobo: number; amountKobo: number; renewalAmountKobo: number | null };

export function discountedAmount(amountKobo: number, kind: "percent" | "fixed", discount: number) {
  return amountKobo - (kind === "percent" ? Math.floor(amountKobo * discount / 100) : discount);
}
