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
  starter: { name: "Starter", monthlyAmountKobo: 990_000, annualAmountKobo: 9_900_000, assistedConversationLimit: 300, whatsappNumberLimit: 1, enabledGroupLimit: 0, automation: false },
  growth: { name: "Growth", monthlyAmountKobo: 2_490_000, annualAmountKobo: 24_900_000, assistedConversationLimit: 1_500, whatsappNumberLimit: 1, enabledGroupLimit: 5, automation: true },
  scale: { name: "Scale", monthlyAmountKobo: 5_990_000, annualAmountKobo: 59_900_000, assistedConversationLimit: 5_000, whatsappNumberLimit: 3, enabledGroupLimit: 25, automation: true },
} as const;

export function amountFor(plan: BillingPlan, interval: BillingInterval): number {
  return interval === "annual" ? BILLING_PLANS[plan].annualAmountKobo : BILLING_PLANS[plan].monthlyAmountKobo;
}

export type PlanBenefits = { assistedConversationLimit: number; enabledGroupLimit: number; automation: boolean };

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
    prices: Record<BillingInterval, PublicPrice>;
  }>;
};

export type CheckoutPricing = { listAmountKobo: number; amountKobo: number; renewalAmountKobo: number | null };

export function discountedAmount(amountKobo: number, kind: "percent" | "fixed", discount: number) {
  return amountKobo - (kind === "percent" ? Math.floor(amountKobo * discount / 100) : discount);
}
