import type { CSSProperties } from "react";
import styles from "./Skeleton.module.css";

function cls(...values: Array<string | false | undefined>) {
  return values.filter(Boolean).join(" ");
}

export function Skeleton({
  width,
  height,
  radius,
  className,
}: {
  width?: CSSProperties["width"];
  height?: CSSProperties["height"];
  radius?: CSSProperties["borderRadius"];
  className?: string;
}) {
  return <span className={cls(styles.skeleton, className)} style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 3, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className={styles.rows} role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={styles.row} aria-hidden="true">
          <Skeleton className={styles.avatar} />
          <div className={styles.rowLines}>
            <Skeleton className={styles.line} />
            <Skeleton className={cls(styles.line, styles.lineShort)} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Content-area placeholder used by route loading boundaries and dynamic screen chunks. */
export function WorkspacePageSkeleton({ variant = "default" }: { variant?: "default" | "settings" | "inbox" }) {
  if (variant === "inbox") {
    return (
      <div className={styles.inbox} aria-hidden="true">
        <div className={styles.inboxList}>
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className={styles.panelRow}>
              <Skeleton className={styles.avatar} />
              <div className={styles.panelRowLines}>
                <Skeleton className={styles.panelRowLine} />
                <Skeleton className={styles.panelRowLineShort} />
              </div>
            </div>
          ))}
        </div>
        <div className={styles.inboxChat}>
          <Skeleton className={styles.chatHeader} />
          <Skeleton className={cls(styles.bubble)} />
          <Skeleton className={cls(styles.bubble, styles.bubbleRight)} />
          <Skeleton className={cls(styles.bubble)} />
          <Skeleton className={styles.composer} />
        </div>
      </div>
    );
  }
  if (variant === "settings") {
    return (
      <div aria-hidden="true">
        <div className={styles.header}>
          <div style={{ flex: 1 }}>
            <Skeleton className={styles.eyebrow} />
            <Skeleton className={styles.title} />
            <Skeleton className={styles.description} />
          </div>
        </div>
        <div className={styles.settingsGrid}>
          <div className={styles.sidebarList}>
            {Array.from({ length: 7 }, (_, index) => <Skeleton key={index} className={styles.sidebarListItem} />)}
          </div>
          <div className={styles.stack}>
            {Array.from({ length: 2 }, (_, index) => (
              <div key={index} className={styles.panel}>
                <div className={styles.panelHead}><Skeleton className={styles.panelTitle} /></div>
                <div className={styles.panelBody}>
                  <Skeleton height={44} width="100%" />
                  <Skeleton height={44} width="100%" />
                  <Skeleton height={44} width="100%" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div aria-hidden="true">
      <div className={styles.header}>
        <div style={{ flex: 1 }}>
          <Skeleton className={styles.eyebrow} />
          <Skeleton className={styles.title} />
          <Skeleton className={styles.description} />
        </div>
        <Skeleton className={styles.headerAction} />
      </div>
      <div className={styles.statGrid}>
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className={styles.statCard}>
            <Skeleton className={styles.statLabel} />
            <Skeleton className={styles.statValue} />
            <Skeleton className={styles.statHint} />
          </div>
        ))}
      </div>
      <div className={styles.panels}>
        <div className={styles.stack}>
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className={styles.panel}>
              <div className={styles.panelHead}>
                <Skeleton className={styles.panelTitle} />
                <Skeleton className={styles.panelAction} />
              </div>
              <div className={styles.panelBody}>
                {Array.from({ length: 4 }, (_, row) => (
                  <div key={row} className={styles.panelRow}>
                    <Skeleton className={styles.avatar} />
                    <div className={styles.panelRowLines}>
                      <Skeleton className={styles.panelRowLine} />
                      <Skeleton className={styles.panelRowLineShort} />
                    </div>
                    <Skeleton className={styles.panelRowMeta} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className={styles.stack}>
          <div className={styles.panel}>
            <div className={styles.panelHead}><Skeleton className={styles.panelTitle} /></div>
            <div className={styles.panelBody}>
              <Skeleton height={48} width="100%" />
              <Skeleton height={12} width="74%" />
              <Skeleton height={12} width="52%" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Full-screen skeleton shown while auth, workspace, or route chunks resolve. */
export function WorkspaceShellSkeleton({ label = "Loading your workspace", variant = "default" }: { label?: string; variant?: "default" | "settings" | "inbox" }) {
  return (
    <div className={styles.shell} role="status" aria-live="polite" aria-label={label}>
      <span className="sr-only">{label}</span>
      <aside className={styles.sidebar} aria-hidden="true">
        <Skeleton className={styles.brand} />
        <div className={styles.navGroup}>
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className={styles.navItem}>
              <Skeleton className={styles.navIcon} />
              <Skeleton className={styles.navLabel} />
            </div>
          ))}
        </div>
        <div className={styles.navSpacer} />
        <div className={styles.navGroup}>
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className={styles.navItem}>
              <Skeleton className={styles.navIcon} />
              <Skeleton className={styles.navLabel} />
            </div>
          ))}
        </div>
      </aside>
      <main className={styles.main}>
        <div className={styles.content}>
          <WorkspacePageSkeleton variant={variant} />
        </div>
      </main>
    </div>
  );
}
