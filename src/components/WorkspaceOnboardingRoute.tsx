"use client";

import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { useEffect } from "react";
import { api } from "../../convex/_generated/api";
import { WorkspaceShellSkeleton } from "./Skeleton";
import WorkspaceOnboarding from "./WorkspaceOnboarding";
import styles from "./FoundationWorkspace.module.css";

const noop = () => undefined;

/** Standalone setup route, kept outside the persistent shell layout. */
export default function WorkspaceOnboardingRoute() {
  const workspace = useQuery(api.foundation.workspace, {});
  const touchWorkspace = useMutation(api.productAnalytics.touchWorkspace);
  const businessId = workspace?.businessId;

  useEffect(() => {
    if (businessId) void touchWorkspace({ businessId }).catch(() => undefined);
  }, [touchWorkspace, businessId]);

  if (workspace === undefined) return <WorkspaceShellSkeleton label="Loading your workspace…" />;

  return (
    <main className={styles.setupScreen}>
      {workspace?.readOnly ? (
        <section className={`${styles.card} ${styles.setupCard}`}>
          <h1>Setup is paused</h1>
          <p>Your workspace is read-only. Visit billing to restore access, or return to your dashboard to browse existing records.</p>
          <div className={styles.actions}><Link href="/billing">Open billing</Link><Link href="/dashboard">Return to dashboard</Link></div>
        </section>
      ) : (
        <WorkspaceOnboarding workspace={workspace} onCreatingChange={noop} />
      )}
    </main>
  );
}
