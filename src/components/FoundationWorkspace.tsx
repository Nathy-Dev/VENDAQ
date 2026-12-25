"use client";

import { useMutation, useQuery } from "convex/react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "../../convex/_generated/api";
import type { WorkspaceScreen } from "@/lib/workspace-ui";
import DashboardShell from "./DashboardShell";
import WorkspaceOverview from "./WorkspaceOverview";
import WorkspaceInbox from "./WorkspaceInbox";
import SellerWorkspacePanels from "./SellerWorkspacePanels";
import WorkspaceSettings, { ProfilePanel } from "./WorkspaceSettings";
import WorkspaceOnboarding from "./WorkspaceOnboarding";
import BillingWorkspace from "./BillingWorkspace";
import styles from "./FoundationWorkspace.module.css";

export default function FoundationWorkspace({ screen }: { screen: WorkspaceScreen }) {
  const workspace = useQuery(api.foundation.workspace, {});
  const touchWorkspace = useMutation(api.productAnalytics.touchWorkspace);
  const pathname = usePathname();
  const isOnboarding = screen === "setup" || screen === "connect";
  // `onboardingOrigin` remembers the pathname where the user started creating
  // their business, so the setup screen stays mounted until the router moves
  // them on to the next onboarding step.
  const [onboardingOrigin, setOnboardingOrigin] = useState<string | null>(null);
  const businessId = workspace?.businessId;
  useEffect(() => { if (businessId) void touchWorkspace({ businessId }).catch(() => undefined); }, [touchWorkspace, businessId]);
  if (onboardingOrigin !== null && onboardingOrigin !== pathname) setOnboardingOrigin(null);

  if (workspace === undefined || !workspace || isOnboarding || onboardingOrigin === pathname) {
    return (
      <main className={styles.setupScreen}>
        {workspace === undefined ? <div className={styles.loading} role="status"><span className={styles.spinner} aria-hidden="true" />Loading your workspace…</div> :
          workspace?.readOnly ? <section className={`${styles.card} ${styles.setupCard}`}><h1>Setup is paused</h1><p>Your workspace is read-only. Visit billing to restore access, or return to your dashboard to browse existing records.</p><div className={styles.actions}><Link href="/billing">Open billing</Link><Link href="/dashboard">Return to dashboard</Link></div></section> : <WorkspaceOnboarding workspace={workspace} onCreatingChange={(creating) => setOnboardingOrigin(creating ? pathname : null)} />}
      </main>
    );
  }

  return (
    <DashboardShell>
      <div className={`${styles.page} ${screen === "settings" ? styles.settingsPage : ""}`} key={workspace.businessId}>
        {workspace.readOnly && screen !== "billing" && <aside className={styles.infoBanner} aria-label="Workspace access"><p><strong>Your workspace is read-only.</strong> You can still browse existing records and manage privacy. <Link href="/billing" className={styles.textLink}>Review your subscription</Link>.</p></aside>}
        {screen === "overview" && <WorkspaceOverview workspace={workspace} />}
        {screen === "inbox" && <WorkspaceInbox workspace={workspace} />}
        {screen === "actions" && <SellerWorkspacePanels workspace={workspace} />}
        {screen === "settings" && <WorkspaceSettings workspace={workspace} />}
        {screen === "profile" && <ProfilePanel workspace={workspace} />}
        {screen === "billing" && <BillingWorkspace timezone={workspace.timezone} />}
      </div>
    </DashboardShell>
  );
}
