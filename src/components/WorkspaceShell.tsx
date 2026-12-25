"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import DashboardShell from "./DashboardShell";
import { WorkspaceShellSkeleton } from "./Skeleton";
import styles from "./FoundationWorkspace.module.css";

const WorkspaceOnboarding = dynamic(() => import("./WorkspaceOnboarding"), {
  loading: () => <WorkspaceShellSkeleton label="Preparing setup…" />,
});

const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace must be used inside WorkspaceShell");
  return workspace;
}

/**
 * Persistent workspace chrome. Lives in the `(shell)` route group layout so
 * client-side navigation between workspace pages keeps the sidebar, shell,
 * and live workspace query mounted; only the active screen chunk swaps.
 */
export default function WorkspaceShell({ children }: { children: ReactNode }) {
  const workspace = useQuery(api.foundation.workspace, {});
  const touchWorkspace = useMutation(api.productAnalytics.touchWorkspace);
  const pathname = usePathname();
  // Remember where setup started so the screen stays mounted while the router
  // moves a newly created business on to the connect step.
  const [onboardingOrigin, setOnboardingOrigin] = useState<string | null>(null);
  const businessId = workspace?.businessId;

  useEffect(() => {
    if (businessId) void touchWorkspace({ businessId }).catch(() => undefined);
  }, [touchWorkspace, businessId]);

  if (onboardingOrigin !== null && onboardingOrigin !== pathname) setOnboardingOrigin(null);

  if (workspace === undefined) return <WorkspaceShellSkeleton label="Loading your workspace…" />;

  if (workspace === null || onboardingOrigin === pathname) {
    return (
      <main className={styles.setupScreen}>
        {workspace?.readOnly ? (
          <section className={`${styles.card} ${styles.setupCard}`}>
            <h1>Setup is paused</h1>
            <p>Your workspace is read-only. Visit billing to restore access, or return to your dashboard to browse existing records.</p>
            <div className={styles.actions}><Link href="/billing">Open billing</Link><Link href="/dashboard">Return to dashboard</Link></div>
          </section>
        ) : (
          <WorkspaceOnboarding
            workspace={workspace}
            onCreatingChange={(creating) => setOnboardingOrigin(creating ? pathname : null)}
          />
        )}
      </main>
    );
  }

  return (
    <WorkspaceContext.Provider value={workspace}>
      <DashboardShell>
        <div className={`${styles.page} ${pathname.startsWith("/settings") ? styles.settingsPage : ""}`} key={workspace.businessId}>
          {workspace.readOnly && pathname !== "/billing" && (
            <aside className={styles.infoBanner} aria-label="Workspace access">
              <p><strong>Your workspace is read-only.</strong> You can still browse existing records and manage privacy. <Link href="/billing" className={styles.textLink}>Review your subscription</Link>.</p>
            </aside>
          )}
          {children}
        </div>
      </DashboardShell>
    </WorkspaceContext.Provider>
  );
}
