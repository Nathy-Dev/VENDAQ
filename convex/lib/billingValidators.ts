import { v } from "convex/values";

export const billingPlan = v.union(v.literal("starter"), v.literal("growth"), v.literal("scale"));
export const billingInterval = v.union(v.literal("monthly"), v.literal("annual"));
export const billingBenefits = v.object({ assistedConversationLimit: v.number(), enabledGroupLimit: v.number(), automation: v.boolean() });
export const billingPlanContent = v.object({ description: v.string(), highlights: v.array(v.string()) });
export const billingPolicy = v.object({
  checkoutEnabled: v.boolean(), trialDays: v.number(), trialChatLimit: v.number(), graceDays: v.number(), contactEmail: v.string(),
});
export const billingDiscountKind = v.union(v.literal("percent"), v.literal("fixed"));
export const billingCouponMode = v.union(v.literal("prepaid"), v.literal("recurring"));
export const checkoutPricing = v.object({ listAmountKobo: v.number(), amountKobo: v.number(), renewalAmountKobo: v.union(v.number(), v.null()) });
export const refundState = v.union(v.literal("submitting"), v.literal("pending"), v.literal("processed"), v.literal("failed"), v.literal("review"));
