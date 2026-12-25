import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/dashboard", query: "", authenticated: false, status: "unauthenticated" }));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname, useSearchParams: () => new URLSearchParams(state.query) }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: state.status, data: state.status === "authenticated" ? { user: { id: "credentials:user-1" } } : null }),
  signOut: vi.fn(),
}));
vi.mock("convex/react", () => ({ useConvexAuth: () => ({ isAuthenticated: state.authenticated }) }));
import FoundationGate from "../src/components/FoundationGate";
import { WorkspaceAuthRecoveryContext } from "../src/lib/workspace-auth-recovery";

const recovery = {
  attempt: 0,
  expired: false,
  retry: vi.fn(),
  reportTokenFailure: vi.fn(),
  reportTokenSuccess: vi.fn(),
  isCurrentAttempt: () => true,
};

beforeEach(() => {
  state.pathname = "/dashboard";
  state.query = "";
  state.authenticated = false;
  state.status = "unauthenticated";
});

describe("workspace access gate", () => {
  it.each(["/dashboard", "/onboarding/connect", "/pipeline", "/status", "/revenue", "/settings", "/profile", "/billing", "/admin"])("does not mount private children at %s while signed out", (pathname) => {
    state.pathname = pathname;
    function PrivateChild(): React.ReactNode { throw new Error("Private content must not mount"); }
    const html = renderToStaticMarkup(<FoundationGate><PrivateChild /></FoundationGate>);
    expect(html).toContain("Sign in to your workspace");
  });
  it("preserves a pending billing return path through sign-in", () => {
    state.pathname = "/billing";
    state.query = "reference=px-test-reference";
    const html = renderToStaticMarkup(<FoundationGate><div>Private billing</div></FoundationGate>);
    expect(html).toContain('href="/login?next=%2Fbilling%3Freference%3Dpx-test-reference"');
    expect(html).not.toContain("Private billing");
  });
  it("shows the loader while the Convex auth handshake is pending", () => {
    state.pathname = "/billing";
    state.status = "authenticated";
    const html = renderToStaticMarkup(<FoundationGate><div>Private billing</div></FoundationGate>);
    expect(html).toContain("Opening your secure workspace…");
    expect(html).not.toContain("Private billing");
  });
  it("asks the user to sign in again when the session token is rejected", () => {
    state.pathname = "/billing";
    state.status = "authenticated";
    const html = renderToStaticMarkup(
      <WorkspaceAuthRecoveryContext.Provider value={{ ...recovery, expired: true }}>
        <FoundationGate><div>Private billing</div></FoundationGate>
      </WorkspaceAuthRecoveryContext.Provider>
    );
    expect(html).toContain("Please sign in again");
    expect(html).toContain("Sign in again");
    expect(html).not.toContain("Private billing");
  });
});
