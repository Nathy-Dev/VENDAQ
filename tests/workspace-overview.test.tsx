import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Workspace, WorkspaceContact } from "../src/types/workspace";

type Data = {
  metrics: unknown;
  demo: { completedAt: number | null; dismissedAt: number | null } | undefined;
  actions: unknown[] | undefined;
  contacts: WorkspaceContact[] | undefined;
};
const context = vi.hoisted(() => ({
  workspace: null as unknown as Workspace,
  data: { metrics: undefined, demo: undefined, actions: [], contacts: [] } as Data,
}));
vi.mock("convex/react", () => ({
  useMutation: () => {
    const mutation = vi.fn();
    return Object.assign(mutation, { withOptimisticUpdate: () => mutation });
  },
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "measurement:dashboard") return context.data.metrics;
    if (name === "productAnalytics:demoState") return context.data.demo;
    if (name === "sellerActions:actionQueue") return context.data.actions;
    if (name === "foundation:customers") return context.data.contacts;
    return undefined;
  },
}));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { name: "Ada Lovelace" } } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("../src/components/DashboardTour", () => ({ default: () => <button type="button">Take a tour</button> }));

import WorkspaceOverview from "../src/components/WorkspaceOverview";

const baseWorkspace: Workspace = {
  businessId: "business-1" as Workspace["businessId"],
  name: "Ada's Studio",
  timezone: "Africa/Lagos",
  retentionDays: 90,
  responseWindowMinutes: 120,
  state: "connected",
  lastError: null,
  lastHealthAt: 1_760_000_000_000,
  aiEnabled: true,
  customerAutoReplyEnabled: true,
  groupAutoReplyEnabled: false,
  hasBusinessSystemPrompt: true,
  launchReady: true,
  readOnly: false,
  canChooseConnectionProvider: false,
  connectionProvider: "meta",
};

const metrics = {
  leadsCaptured: 12,
  buyersRepliedAfterFollowUp: 3,
  manualFollowUpClaims: 4,
  missedOpportunities: 1,
  orders: 5,
  paidOrders: 2,
  claimedRecoveredRevenue: 25000,
  confirmedRecoveredRevenue: 0,
  recordLimit: 1000,
  mayBeTruncated: false,
};

const action = {
  taskId: "task-1" as never,
  customerId: "customer-1" as never,
  customerName: "Chidi Okafor",
  identity: "2348000000001@s.whatsapp.net",
  reason: "awaiting_payment",
  reasonText: "Seller recorded an order as awaiting payment.",
  journeyStage: "awaiting_payment",
  triggerMessage: "I will pay tomorrow.",
  draftText: "Hi Chidi, just checking whether you still need help completing your order.",
  availableAt: 1_760_000_000_000,
  priorityScore: 90,
  estimatedValue: 15000,
  routablePhone: "2348000000001",
  sourceTaskHasSendClaim: false,
};

const contact: WorkspaceContact = {
  customerId: "customer-2" as never,
  name: "Tolu Bakare",
  identity: "2348000000002@s.whatsapp.net",
  isGroup: false,
  lastActivityAt: 1_760_000_000_000,
  firstInboundAt: 1_759_000_000_000,
  conversationId: "conversation-2" as never,
  lastMessageText: "Is the blue set still available?",
  lastMessageRole: "customer",
  lastMessageType: "text",
  aiPaused: false,
};

beforeEach(() => {
  context.workspace = { ...baseWorkspace };
  context.data = { metrics, demo: { completedAt: 1, dismissedAt: 1 }, actions: [action], contacts: [contact] };
});

function render(workspace: Workspace = context.workspace) {
  return renderToStaticMarkup(<WorkspaceOverview workspace={workspace} />);
}

describe("workspace overview", () => {
  it("renders a greeting, stat values, and deep links to the matching actions view", () => {
    const html = render();
    expect(html).toContain("Hey, Ada.");
    expect(html).toContain("12");
    expect(html).toContain("₦25,000");
    expect(html).toContain('href="/revenue?tab=queue"');
    expect(html).toContain('href="/revenue?tab=orders"');
    expect(html).toContain('href="/pipeline?view=conversations"');
    expect(html).toContain("Payment reminder");
    expect(html).toContain("₦15,000");
  });

  it("shows a message preview and a needs-reply cue for recent conversations", () => {
    const html = render();
    expect(html).toContain("Is the blue set still available?");
    expect(html).toContain("Needs reply");
    expect(html).toContain("data-tone=");
    expect(html).not.toContain("View captured conversation");
    expect(html).toContain('href="/pipeline?view=conversations&amp;contact=customer-2"');
  });

  it("uses the same loading placeholder across stats while queries resolve", () => {
    context.data = { metrics: undefined, demo: undefined, actions: undefined, contacts: undefined };
    const html = render();
    expect(html).toContain("—");
    expect(html).not.toContain(">N/A<");
    expect(html).toContain("Loading your actions");
    expect(html).toContain("Loading conversations");
  });

  it("does not offer actionable rows while the workspace is read-only", () => {
    const html = render({ ...baseWorkspace, readOnly: true });
    expect(html).toContain("Read-only while billing is paused");
    expect(html).toMatch(/<li><div class="_focusRow_/);
    expect(html).toContain("Chidi Okafor");
    expect(html).toContain("Payment reminder");
  });

  it("surfaces connection health problems on the dashboard", () => {
    const dropped = render({ ...baseWorkspace, metaDrops: { dropped: 3, inactive: true, lastSeenAt: 1_760_000_000_000 } });
    expect(dropped).toContain("Meta sent 3 updates");
    expect(dropped).toContain("Check the connection");
    const failed = render({ ...baseWorkspace, lastError: "SYNTHETIC_PROVIDER_FAILURE" });
    expect(failed).toContain("WhatsApp reported a connection problem");
    expect(failed).toContain("Open connection settings");
  });

  it("explains truncation and zero claimed revenue next to the stats", () => {
    context.data.metrics = { ...metrics, claimedRecoveredRevenue: 0, paidOrders: 2, mayBeTruncated: true };
    const html = render();
    expect(html).toContain("reached the 1000-record review limit");
    expect(html).toContain("Review revenue evidence");
  });

  it("lets a returning seller reopen the workflow preview after dismissing it", () => {
    const html = render();
    expect(html).toContain("Workflow preview");
    expect(html).not.toContain("Sales workflow preview");
    context.data.demo = { completedAt: null, dismissedAt: null };
    expect(render()).toContain("Sales workflow preview");
  });

  it("notes that recent conversations are capped at 50", () => {
    context.data.contacts = Array.from({ length: 50 }, (_, index) => ({ ...contact, customerId: `customer-${index}` as never, name: `Contact ${index}` }));
    const html = render();
    expect(html).toContain("Showing the 50 most recent conversations.");
  });
});
