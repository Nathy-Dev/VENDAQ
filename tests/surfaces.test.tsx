import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/dashboard", query: "", authenticated: false }));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname, useSearchParams: () => new URLSearchParams(state.query) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ status: "unauthenticated" }), signOut: vi.fn() }));
vi.mock("convex/react", () => ({ useConvexAuth: () => ({ isAuthenticated: state.authenticated }) }));
import FoundationGate from "../src/components/FoundationGate";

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
});
