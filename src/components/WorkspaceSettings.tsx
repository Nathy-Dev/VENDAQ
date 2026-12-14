"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation } from "convex/react";
import { ShieldCheck } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { PageHeader, buttonClass } from "./dashboard-ui";
import { Notice, type Feedback } from "./WorkspaceFeedback";
import ConnectionPanel from "./WorkspaceConnection";
import { ExtensionPreferences } from "./WorkspaceAccount";
import FollowUpRules from "./WorkspaceFollowUpRules";
import WorkspaceHealth from "./WorkspaceHealth";
import WorkspaceSupport from "./WorkspaceSupport";
import BusinessAssistantSettings from "./BusinessAssistantSettings";
import WorkspaceGroups from "./WorkspaceGroups";
import BusinessKnowledgeSettings from "./BusinessKnowledgeSettings";
import AppointmentsSettings from "./AppointmentsSettings";
import PrivacyCenter from "./PrivacyCenter";
import styles from "./FoundationWorkspace.module.css";

export { default as ConnectionPanel } from "./WorkspaceConnection";
export { ViewersPanel, ProfilePanel } from "./WorkspaceAccount";

const sections = [
  { value: "general", label: "General" },
  { value: "connection", label: "Connection" },
  { value: "assistant", label: "AI Assistant" },
  { value: "knowledge", label: "Business knowledge" },
  { value: "appointments", label: "Appointments" },
  { value: "groups", label: "Groups & communities" },
  { value: "rules", label: "Follow-up rules" },
  { value: "privacy", label: "Privacy center" },
  { value: "health", label: "System health" },
  { value: "support", label: "Support" },
  { value: "preferences", label: "Preferences" },
] as const;

export default function WorkspaceSettings({ workspace }: { workspace: Workspace }) {
  const searchParams = useSearchParams();
  const requestedSection = searchParams.get("section");
  const section = sections.find((entry) => entry.value === requestedSection)?.value ?? "general";
  const billingSupport = searchParams.get("topic") === "billing";
  return (
    <div className={styles.settingsScreen}>
      <div className={styles.settingsHeader}><PageHeader title="Settings" description="A few clear controls for the way you work." /></div>
      <div className={styles.settingsLayout}>
        <nav className={styles.settingsNav} aria-label="Settings sections">{sections.map((entry) => <Link key={entry.value} href={entry.value === "general" ? "/settings" : `/settings?section=${entry.value}`} aria-current={section === entry.value ? "page" : undefined} scroll={false}>{entry.label}</Link>)}</nav>
        <div className={`${styles.stack} ${styles.settingsContent}`}>
          {section === "general" && <GeneralSettings workspace={workspace} />}
          {section === "connection" && <ConnectionPanel workspace={workspace} />}
          {section === "assistant" && <BusinessAssistantSettings workspace={workspace} />}
          {section === "knowledge" && <BusinessKnowledgeSettings workspace={workspace} />}
          {section === "appointments" && <AppointmentsSettings workspace={workspace} />}
          {section === "groups" && <WorkspaceGroups workspace={workspace} />}
          {section === "rules" && <FollowUpRules workspace={workspace} />}
          {section === "privacy" && <PrivacyCenter workspace={workspace} />}
          {section === "health" && <WorkspaceHealth workspace={workspace} />}
          {section === "support" && <WorkspaceSupport key={billingSupport ? "billing" : "general"} workspace={workspace} initialCategory={billingSupport ? "billing" : undefined} />}
          {section === "preferences" && <ExtensionPreferences workspace={workspace} />}
        </div>
      </div>
    </div>
  );
}

function GeneralSettings({ workspace }: { workspace: Workspace }) {
  const update = useMutation(api.readOnly.setResponseWindow);
  const [windowMinutes, setWindowMinutes] = useState(String(workspace.responseWindowMinutes));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  return <>
    <section className={styles.card}>
      <div className={styles.sectionHeading}><div><h2>Business details</h2><p>The essentials behind this workspace.</p></div></div>
      <dl className={styles.profileDetails}><div><dt>Business name</dt><dd>{workspace.name}</dd></div><div><dt>Timezone</dt><dd>{workspace.timezone.replaceAll("_", " ")}</dd></div><div><dt>Message retention</dt><dd>{workspace.retentionDays} days</dd></div><div><dt>AI Assistant</dt><dd>{workspace.aiEnabled ? "On" : "Off · Human-only"}</dd></div><div><dt>Auto-reply</dt><dd>{workspace.aiEnabled && (workspace.customerAutoReplyEnabled || workspace.groupAutoReplyEnabled) ? "Authorized scopes only" : "Off"}</dd></div></dl>
    </section>
    <section className={styles.card}>
      <div className={styles.sectionHeading}><div><h2>Response window</h2><p>When an unanswered buying signal should be considered overdue.</p></div></div>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (busy || workspace.readOnly) return;
        const responseWindowMinutes = Number(windowMinutes);
        if (!Number.isInteger(responseWindowMinutes) || responseWindowMinutes < 15 || responseWindowMinutes > 1440) { setFeedback({ text: "Choose a whole number between 15 and 1,440 minutes.", error: true }); return; }
        setBusy(true); setFeedback(null);
        try { await update({ businessId: workspace.businessId, responseWindowMinutes }); setFeedback({ text: "Response window saved for new buying signals." }); }
        catch { setFeedback({ text: "We couldn't save the response window. Please try again.", error: true }); }
        finally { setBusy(false); }
      }}>
        <label className={styles.field}>Minutes before overdue<input className={styles.input} type="number" min="15" max="1440" step="1" required value={windowMinutes} disabled={busy || workspace.readOnly} onChange={(event) => setWindowMinutes(event.target.value)} /><span className={styles.fieldHelp}>15 minutes to 24 hours. Existing signals keep their recorded response window.</span></label>
        <Notice feedback={feedback} /><div className={styles.formFooter}><button type="submit" className={buttonClass.primary} disabled={busy || workspace.readOnly || Number(windowMinutes) === workspace.responseWindowMinutes}>{busy ? "Saving…" : "Save changes"}</button></div>
      </form>
    </section>
    <div className={styles.infoBanner}><ShieldCheck size={17} aria-hidden="true" /><p>Opening a conversation never marks it read. Automated replies are controlled by the saved Pipelixr playbook, one-to-one authorization, and per-group opt-in.</p></div>
  </>;
}
