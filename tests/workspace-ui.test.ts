import { describe, expect, it } from "vitest";
import { launchOnboardingStage, workspaceDestination } from "../src/lib/workspace-ui";

describe("workspace return paths", () => {
  it.each(["/billing?reference=px-sample-payment", "/settings?section=health", "/admin/businesses", "/pipeline?contact=sample"])("preserves %s", (destination) => {
    expect(workspaceDestination(destination)).toBe(destination);
  });

  it.each([undefined, "https://example.test/billing", "//example.test/billing", "/\\example.test/billing", "/api/auth/session", "/settings/not-a-page", "/admin/unrecognized", "/login"])("falls back for a non-workspace destination (%s)", (destination) => {
    expect(workspaceDestination(destination)).toBe("/dashboard");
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
