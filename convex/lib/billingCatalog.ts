export const PURCHASABLE_PLANS = ["starter", "growth"] as const;
export type PurchasablePlan = typeof PURCHASABLE_PLANS[number];
export type BillingPlan = PurchasablePlan | "scale";
export type BillingInterval = "monthly" | "annual";

export const TRIAL_DAYS = 14;
export const TRIAL_ASSISTED_CONVERSATIONS = 100;

export const BILLING_PLANS = {
  starter: { name: "Starter", monthlyAmountKobo: 990_000, annualAmountKobo: 9_900_000, assistedConversationLimit: 300, whatsappNumberLimit: 1, enabledGroupLimit: 0, automation: false },
  growth: { name: "Growth", monthlyAmountKobo: 2_490_000, annualAmountKobo: 24_900_000, assistedConversationLimit: 1_500, whatsappNumberLimit: 1, enabledGroupLimit: 5, automation: true },
  scale: { name: "Scale", monthlyAmountKobo: 5_990_000, annualAmountKobo: 59_900_000, assistedConversationLimit: 5_000, whatsappNumberLimit: 3, enabledGroupLimit: 25, automation: true },
} as const;

export function amountFor(plan: BillingPlan, interval: BillingInterval): number {
  return interval === "annual" ? BILLING_PLANS[plan].annualAmountKobo : BILLING_PLANS[plan].monthlyAmountKobo;
}
