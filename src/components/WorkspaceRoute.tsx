"use client";

import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import type { Workspace } from "@/types/workspace";
import { WorkspacePageSkeleton } from "./Skeleton";
import { useWorkspace } from "./WorkspaceShell";

type ShellScreen = "overview" | "inbox" | "actions" | "settings" | "profile" | "billing";

const screens: Record<Exclude<ShellScreen, "billing">, ComponentType<{ workspace: Workspace }>> = {
  overview: dynamic(() => import("./WorkspaceOverview"), { loading: () => <WorkspacePageSkeleton /> }),
  inbox: dynamic(() => import("./WorkspaceInbox"), { loading: () => <WorkspacePageSkeleton variant="inbox" /> }),
  actions: dynamic(() => import("./SellerWorkspacePanels"), { loading: () => <WorkspacePageSkeleton /> }),
  settings: dynamic(() => import("./WorkspaceSettings"), { loading: () => <WorkspacePageSkeleton variant="settings" /> }),
  profile: dynamic(() => import("./WorkspaceProfile"), { loading: () => <WorkspacePageSkeleton variant="settings" /> }),
};

const BillingWorkspace = dynamic(() => import("./BillingWorkspace"), {
  loading: () => <WorkspacePageSkeleton />,
});

/**
 * Renders only the screen chunk for the active route. Each `dynamic` import is
 * its own client bundle, so opening /dashboard never downloads the inbox,
 * settings, actions, or billing screens.
 */
export default function WorkspaceRoute({ screen }: { screen: ShellScreen }) {
  const workspace = useWorkspace();
  if (screen === "billing") return <BillingWorkspace timezone={workspace.timezone} />;
  const Screen = screens[screen];
  return <Screen workspace={workspace} />;
}
