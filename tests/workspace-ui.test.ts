import { describe, expect, it } from "vitest";
import { actionReasonLabel, actionsTabFromParam, launchOnboardingStage, workspaceDestination } from "../src/lib/workspace-ui";

describe("workspace return paths", () => {
  it.each(["/billing?reference=px-sample-payment", "/settings?section=health", "/admin/businesses", "/pipeline?contact=sample", "/revenue?tab=queue", "/pipeline?view=conversations"])("preserves %s", (destination) => {
    expect(workspaceDestination(destination)).toBe(destination);
  });

  it.each([undefined, "https://example.test/billing", "//example.test/billing", "/\\example.test/billing", "/api/auth/session", "/settings/not-a-page", "/admin/unrecognized", "/login", "/status"])("falls back for a non-workspace destination (%s)", (destination) => {
    expect(workspaceDestination(destination)).toBe("/dashboard");
  });
});

describe("actions deep links", () => {
  it("maps the tab query parameter to a valid view", () => {
    expect(actionsTabFromParam("queue")).toBe("queue");
    expect(actionsTabFromParam("orders")).toBe("orders");
    expect(actionsTabFromParam("revenue")).toBe("revenue");
    expect(actionsTabFromParam("appointments")).toBe("appointments");
    expect(actionsTabFromParam("operations")).toBe("operations");
    expect(actionsTabFromParam(null)).toBe("operations");
    expect(actionsTabFromParam("unknown")).toBe("operations");
  });

  it("labels each action reason consistently", () => {
    expect(actionReasonLabel("awaiting_payment")).toBe("Payment reminder");
    expect(actionReasonLabel("buying_signal")).toBe("Buying signal");
    expect(actionReasonLabel("asked_no_order")).toBe("Quiet inquiry");
    expect(actionReasonLabel("viewed_no_dm")).toBe("Follow-up");
  });
});

describe("launch onboarding progression", () => {
  it("does not reveal business AI before WhatsApp is connected", () => {
    expect(launchOnboardingStage({ state: "pending", hasBusinessSystemPrompt: false })).toBe("connection");
    expect(launchOnboardingStage({ state: "error", hasBusinessSystemPrompt: true })).toBe("connection");
  });

  it("reveals each next step only after the current requirement is complete", () => {
    expect(launchOnboardingStage({ state: "connected", hasBusinessSystemPrompt: false })).toBe("business_ai");
    expect(launchOnboardingStage({ state: "connected", hasBusinessSystemPrompt: true })).toBe("groups");
  });
});
