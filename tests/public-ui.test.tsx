import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BILLING_PLANS, DEFAULT_BILLING_POLICY, defaultPlanContent, type PublicBillingCatalog } from "../convex/lib/billingCatalog";

vi.mock("next-auth/react", () => ({
  signIn: vi.fn(),
  useSession: () => ({ status: "unauthenticated", data: null }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("convex/react", () => ({ useAction: () => vi.fn() }));

import AuthScreen from "../src/components/AuthScreen";
import LandingPage from "../src/components/LandingPage";

function plan(planKey: keyof typeof BILLING_PLANS, enabled = true) {
  const { monthlyAmountKobo, annualAmountKobo, assistedConversationLimit, automation, enabledGroupLimit } = BILLING_PLANS[planKey];
  const benefits = { assistedConversationLimit, automation, enabledGroupLimit };
  return { benefits, content: defaultPlanContent(planKey, benefits), prices: {
    monthly: { amountKobo: monthlyAmountKobo, enabled, available: enabled }, annual: { amountKobo: annualAmountKobo, enabled, available: enabled },
  } };
}

const billing: PublicBillingCatalog = { policy: DEFAULT_BILLING_POLICY, plans: { starter: plan("starter"), growth: plan("growth"), scale: plan("scale", false) } };

describe("public UI", () => {
  it("positions Pipelixr as a live AI sales assistant for WhatsApp businesses", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("Turn busy WhatsApp chats");
    expect(html).toContain("into sales.");
    expect(html).toContain("Spot buying signals in WhatsApp, draft replies using your business details, and keep track of follow-ups and seller-recorded orders.");
    expect(html).toContain('data-live-agent-demo="true"');
    expect(html).toContain('src="/pipelixr-agent-typing-still.webp"');
    expect(html).not.toContain('/pipelixr-agent-typing.webp');
    expect(html).toContain("Buyer detected");
    expect(html).toContain("Draft ready");
    expect(html).toContain("Follow-up to review");
    expect(html).toContain("Next example");
    expect(html).toContain("Start free trial");
    expect(html).toContain("No card to sign up");
  });

  it("describes seller-controlled automation and connection limits accurately", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("You control customer authorization and every enabled group");
    expect(html).toContain("Complete Teach Pipelixr");
    expect(html).toContain("groups stay silent until enabled individually");
    expect(html).toContain("official Meta Cloud API");
    expect(html).toContain("Evolution Go is an unofficial provider");
    expect(html).toContain("Unclear, unsupported, or sensitive cases can be held for review");
  });

  it("shows which WhatsApp-selling businesses Pipelixr is for", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("Built for chat-first selling");
    expect(html).toContain("Fashion, beauty &amp; personal care");
    expect(html).toContain("Food, cakes &amp; event vendors");
    expect(html).toContain("Home, gadgets &amp; specialty retail");
    expect(html).toContain("Wholesalers &amp; distributors");
    expect(html).toContain("WhatsApp is a key sales channel");
  });

  it("shows how Pipelixr turns a customer message into a grounded next action", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("From message to next move");
    expect(html).toContain("Pipelixr understands the sale hiding inside the chat.");
    expect(html).toContain("Brown linen set");
    expect(html).toContain("Checks your business details");
    expect(html).toContain("Reply prepared");
    expect(html).toContain("Suggested next step");
  });

  it("shows the available plans without unsupported multi-number sales promises", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("₦9,900");
    expect(html).toContain("₦24,900");
    expect(html).toContain("No card and no automatic renewal");
    expect(html).toContain("The clock starts when you connect WhatsApp");
    expect(html).toContain("One connected WhatsApp number");
    expect(html).not.toContain("Up to 3 WhatsApp numbers");
    expect(html).not.toContain("Most popular");
  });

  it("renders admin-managed plan presentation and full-charge clarity", () => {
    const custom = structuredClone(billing);
    custom.plans.growth.content = { description: "Custom wording for growing sellers.", highlights: ["Custom highlight one", "Custom highlight two"] };
    const html = renderToStaticMarkup(<LandingPage billing={custom} />);
    expect(html).toContain("Custom wording for growing sellers.");
    expect(html).toContain("Custom highlight one");
    expect(html).toContain("full charge in Nigerian naira");
    expect(html).toContain("Any applicable tax is shown before you pay");
  });

  it("renders the published price and stops advertising disabled trials", () => {
    const changed = structuredClone(billing);
    changed.policy.trialDays = 0;
    changed.plans.starter.prices.monthly.amountKobo = 1_234_550;
    const html = renderToStaticMarkup(<LandingPage billing={changed} />);
    expect(html).toContain("₦12,345.50");
    expect(html).not.toContain("₦9,900");
    expect(html).not.toContain("Start free trial");
    expect(renderToStaticMarkup(<LandingPage billing={null} />)).toContain("Prices aren’t available right now");
  });

  it("renders accessible login fields and password visibility control", () => {
    const html = renderToStaticMarkup(<AuthScreen mode="login" />);
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('aria-label="Show password"');
  });

  it("shows Google only when available and explains a provider error", () => {
    expect(renderToStaticMarkup(<AuthScreen mode="login" />)).not.toContain("Continue with Google");
    const html = renderToStaticMarkup(<AuthScreen mode="login" googleEnabled signInFailed />);
    expect(html).toContain("Continue with Google");
    expect(html).toContain('role="alert"');
  });

  it("asks for email before letting a new user choose a password", () => {
    const html = renderToStaticMarkup(<AuthScreen mode="signup" />);
    expect(html).toContain('autoComplete="email"');
    expect(html).not.toContain('type="password"');
  });
});
