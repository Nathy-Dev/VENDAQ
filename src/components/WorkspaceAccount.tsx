"use client";

import { useState } from "react";
import Link from "next/link";
import { useSession, signOut } from "next-auth/react";
import { useQuery } from "convex/react";
import { Eye, Settings, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { formatDate, initials, titleCase } from "@/lib/workspace-ui";
import { useOptimisticExtensionSettings } from "@/lib/optimistic";
import { buttonClass, PageHeader } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import {
  SettingsCard, SettingsEmpty, SettingsFeedback, SettingsNote, SettingsPill, SettingsRow, Switch, settingsStyles as styles,
} from "./SettingsUI";

export function ViewersPanel({ workspace }: { workspace: Workspace }) {
  return <ExtensionPreferences workspace={workspace} showViewers />;
}

export function ExtensionPreferences({ workspace, showViewers = false }: { workspace: Workspace; showViewers?: boolean }) {
  const settings = useQuery(api.extensions.settings, { businessId: workspace.businessId });
  const observations = useQuery(api.extensions.statusViewers, showViewers && settings?.statusViewerListEnabled ? { businessId: workspace.businessId } : "skip");
  const update = useOptimisticExtensionSettings();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  async function change(field: "statusViewerListEnabled" | "automatedSendingRequested", value: boolean) {
    if (!settings || busy) return;
    setBusy(true); setFeedback(null);
    try {
      await update({ businessId: workspace.businessId, statusViewerListEnabled: settings.statusViewerListEnabled, automatedSendingRequested: settings.automatedSendingRequested, [field]: value });
      setFeedback({ text: field === "statusViewerListEnabled" ? `Status observations ${value ? "enabled" : "disabled"}. No contacts or follow-ups are created.` : "Preference saved. Automated sending remains disabled." });
    } catch { setFeedback({ text: "We couldn't save this preference. Please try again.", error: true }); }
    finally { setBusy(false); }
  }

  return <div className={styles.stack}>
    <SettingsCard title={showViewers ? "Status observations" : "Workspace preferences"} description="Optional features you can switch on or off at any time." icon={SlidersHorizontal}>
      {settings === undefined ? <LoadingRows label="Loading preferences" /> : <>
        <SettingsRow
          title="Record Status observations"
          description="See when your Status is viewed, using private hashed keys. These are observations, not verified people."
          control={<Switch label="Record Status observations" checked={settings.statusViewerListEnabled} disabled={busy} onChange={(value) => void change("statusViewerListEnabled", value)} />}
        />
        {!showViewers && <SettingsRow
          title="Future automatic sending"
          description="Registers your interest only. Nothing is scheduled or sent, and your manual-first workflow stays the same."
          control={<Switch label="Interested in future automatic sending" checked={settings.automatedSendingRequested} disabled={busy} onChange={(value) => void change("automatedSendingRequested", value)} />}
        />}
      </>}
      {feedback && <div style={{ marginTop: 14 }}><SettingsFeedback feedback={feedback} /></div>}
    </SettingsCard>

    {showViewers && <>
      <SettingsNote icon={ShieldCheck}>Viewer keys are private hashes, not phone numbers. Viewing this list never creates a lead or sends a message.</SettingsNote>
      <SettingsCard title="Recent observations" description="Up to 100 recent views, with identity deliberately kept private.">
        {settings === undefined ? <LoadingRows label="Loading Status preferences" /> : !settings.statusViewerListEnabled
          ? <SettingsEmpty icon={Eye} title="Status observations are off" description="Switch them on above to keep a private observation list." />
          : observations === undefined ? <LoadingRows label="Loading Status observations" />
            : observations.length === 0 ? <SettingsEmpty icon={Eye} title="Nothing observed yet" description="New views appear here when your connected number receives them." />
              : <div className={styles.tableScroll}><table className={styles.table}><caption className="sr-only">Recent private WhatsApp Status observations</caption><thead><tr><th scope="col">Private viewer key</th><th scope="col">Status reference</th><th scope="col">Observed</th></tr></thead><tbody>{observations.map((entry) => <tr key={entry.observationId}><td><span className={styles.mono}>{entry.opaqueViewerKey}</span></td><td><span className={styles.mono}>{entry.statusMessageId}</span></td><td>{formatDate(entry.observedAt, workspace.timezone)}</td></tr>)}</tbody></table></div>}
      </SettingsCard>
    </>}
  </div>;
}

export function ProfilePanel({ workspace }: { workspace: Workspace }) {
  const { data: session } = useSession();
  const name = session?.user?.name || "Your account";
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  return (
    <div className={styles.stack}>
      <PageHeader title="Your profile" description="Your account and the business connected to it." />
      <div className={styles.stack}>
        <SettingsCard title="Your account" description="Manage the account and business connected to Pipelixr.">
          <div className={styles.profileHeader}>
            <span className={styles.avatar} aria-hidden="true">{initials(name)}</span>
            <div>
              <strong className={styles.rowTitle} style={{ fontSize: 16 }}>{name}</strong>
              <p className={styles.rowDesc}>{session?.user?.email || "No email available"}</p>
            </div>
          </div>
          <div>
            <SettingsRow title="Business" control={<span className={styles.rowValue}>{workspace.name}</span>} />
            <SettingsRow title="WhatsApp" control={<SettingsPill dot tone={workspace.state === "connected" ? "positive" : "neutral"}>{titleCase(workspace.state)}</SettingsPill>} />
            <SettingsRow title="Timezone" control={<span className={styles.rowValue}>{workspace.timezone.replaceAll("_", " ")}</span>} />
            <SettingsRow title="Message retention" control={<span className={styles.rowValue}>{workspace.retentionDays} days</span>} />
          </div>
          <div className={styles.cardFooter}>
            <button type="button" className={buttonClass.secondary} disabled={busy} onClick={async () => {
              if (busy) return;
              setBusy(true);
              try { await signOut({ callbackUrl: "/login" }); }
              catch { setFeedback({ text: "We couldn't sign you out. Please try again.", error: true }); setBusy(false); }
            }}>{busy ? "Signing out…" : "Sign out"}</button>
            <Link href="/settings" className={buttonClass.ghost}><Settings size={14} aria-hidden="true" />Workspace settings</Link>
          </div>
          <SettingsFeedback feedback={feedback} />
        </SettingsCard>
        <SettingsCard title="Legal documents" description="How we handle your data and your agreement with us.">
          <div className={styles.legalLinks}><Link href="/legal/terms">Terms</Link><Link href="/legal/privacy">Privacy</Link><Link href="/legal/dpa">DPA</Link><Link href="/legal/billing">Billing</Link><Link href="/legal/subprocessors">Subprocessors</Link></div>
        </SettingsCard>
      </div>
    </div>
  );
}
