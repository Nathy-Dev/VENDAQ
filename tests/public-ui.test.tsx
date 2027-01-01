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
  it("positions Pipelixr as an agentic AI sales agent for WhatsApp sellers", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("Stop losing buyers");
    expect(html).toContain("to slow replies.");
    expect(html).toContain("Your WhatsApp sales AI agent");
    expect(html).toContain("Your AI sales agent reads every WhatsApp chat, checks your catalog and rules, answers ready buyers, and queues every follow-up, all under your control.");
    expect(html).not.toContain("—");
    expect(html).toContain('data-live-agent-demo="true"');
    expect(html).toContain("pipelixr-agent-typing-still.webp");
    expect(html).not.toContain('/pipelixr-agent-typing.webp');
    expect(html).toContain("rules_verified");
    expect(html).toContain("Sent");
    expect(html).toContain("Next action queued");
    expect(html).not.toContain("Next example");
    expect(html).toContain("Start free trial");
    expect(html).toContain("No card to sign up");
  });

  it("describes seller-controlled automation and connection limits accurately", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("You control customer authorization, every enabled group, and pause anytime.");
    expect(html).toContain("Complete Teach Pipelixr first");
    expect(html).toContain("groups stay silent until enabled individually");
    expect(html).toContain("official Meta Cloud API");
    expect(html).toContain("Official Meta Tech Provider");
    expect(html).toContain('id="meta-provider"');
    expect(html).toContain("meta-logo.svg");
    expect(html).toContain("Meta Embedded Signup");
    expect(html).toContain("Keep your Business app");
    expect(html).toContain("Signed webhook delivery");
    expect(html).toContain("Evolution Go is an unofficial provider");
    expect(html).toContain("Unclear, unsupported, or sensitive cases can be held for review");
  });

  it("addresses seller pain points and shows who Pipelixr is built for", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("Sales leak while you reply manually.");
    expect(html).toContain("Every buyer gets a grounded next move.");
    expect(html).toContain("Built for chat-first sellers");
    expect(html).toContain("Fashion &amp; beauty");
    expect(html).toContain("Food, cakes &amp; events");
    expect(html).toContain("Retail &amp; gadgets");
    expect(html).toContain("Wholesalers &amp; bulk");
  });

  it("shows the four-step agent execution loop and action queue", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("How the agent works");
    expect(html).toContain("Not a script. An agent that moves deals forward.");
    expect(html).toContain("Reads the real message");
    expect(html).toContain("Checks your business rules");
    expect(html).toContain("Drafts or sends safely");
    expect(html).toContain("Keeps the deal moving");
    expect(html).toContain("Agent action queue");
  });

  it("shows the available plans without unsupported multi-number sales promises", () => {
    const html = renderToStaticMarkup(<LandingPage billing={billing} />);
    expect(html).toContain("₦9,900");
    expect(html).toContain("₦24,900");
    expect(html).toContain("No card, no auto-renewal.");
    expect(html).toContain("Clock starts when you connect WhatsApp");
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
