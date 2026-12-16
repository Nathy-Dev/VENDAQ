"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation } from "convex/react";
import {
  Activity, ArrowLeft, BookOpenCheck, Bot, Building2, CalendarDays, ChevronRight, Clock3,
  LifeBuoy, Link2, Package, Search, ShieldCheck, SlidersHorizontal, UsersRound, type LucideIcon,
} from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { initials } from "@/lib/workspace-ui";
import { buttonClass } from "./dashboard-ui";
import { type Feedback } from "./WorkspaceFeedback";
import ConnectionPanel from "./WorkspaceConnection";
import { ExtensionPreferences } from "./WorkspaceAccount";
import FollowUpRules from "./WorkspaceFollowUpRules";
import WorkspaceHealth from "./WorkspaceHealth";
import WorkspaceSupport from "./WorkspaceSupport";
import BusinessAssistantSettings from "./BusinessAssistantSettings";
import WorkspaceGroups from "./WorkspaceGroups";
import BusinessKnowledgeSettings from "./BusinessKnowledgeSettings";
import CatalogSettings from "./CatalogSettings";
import AppointmentsSettings from "./AppointmentsSettings";
import PrivacyCenter from "./PrivacyCenter";
import { SettingsCard, SettingsFeedback, SettingsPill, SettingsRow, SettingsNote, settingsStyles as styles } from "./SettingsUI";

export { default as ConnectionPanel } from "./WorkspaceConnection";
export { ViewersPanel, ProfilePanel } from "./WorkspaceAccount";

type SectionValue =
  | "general" | "connection" | "assistant" | "knowledge" | "catalog" | "appointments"
  | "groups" | "rules" | "preferences" | "privacy" | "health" | "support";

const sections: Array<{
  value: SectionValue;
  label: string;
  icon: LucideIcon;
  group: "Business" | "Account";
  blurb: string;
  keywords?: string;
}> = [
  { value: "general", label: "General", icon: Building2, group: "Business", blurb: "Your business details and how quickly you aim to reply.", keywords: "business name timezone retention" },
  { value: "connection", label: "WhatsApp connection", icon: Link2, group: "Business", blurb: "The number Pipelixr reads and replies from.", keywords: "provider meta evolution qr pairing number" },
  { value: "assistant", label: "AI Assistant", icon: Bot, group: "Business", blurb: "What Pipelixr knows about your business, and where it may reply.", keywords: "playbook auto reply prompt voice" },
  { value: "knowledge", label: "Business knowledge", icon: BookOpenCheck, group: "Business", blurb: "Facts, prices and policies Pipelixr can rely on.", keywords: "facts prices policies discount" },
  { value: "catalog", label: "Products & services", icon: Package, group: "Business", blurb: "What you sell, and the amounts Pipelixr may quote automatically.", keywords: "catalogue product service item price quote inventory photos videos" },
  { value: "appointments", label: "Appointments", icon: CalendarDays, group: "Business", blurb: "Let customers book a time inside WhatsApp.", keywords: "calendar google booking services availability" },
  { value: "groups", label: "Groups & communities", icon: UsersRound, group: "Business", blurb: "Choose the groups Pipelixr may help in, one by one.", keywords: "group community admin" },
  { value: "rules", label: "Follow-up rules", icon: Clock3, group: "Business", blurb: "How Pipelixr follows up when a conversation goes quiet.", keywords: "reminder quiet hours working hours template automatic" },
  { value: "preferences", label: "Preferences", icon: SlidersHorizontal, group: "Account", blurb: "Optional features and what we may build next.", keywords: "status viewers automated sending" },
  { value: "privacy", label: "Privacy center", icon: ShieldCheck, group: "Account", blurb: "Export your data, make a rights request, or delete this account.", keywords: "export delete erasure data rights gdpr" },
  { value: "health", label: "System health", icon: Activity, group: "Account", blurb: "Connection status, processing issues and deletion progress.", keywords: "status incidents errors retry" },
  { value: "support", label: "Help & support", icon: LifeBuoy, group: "Account", blurb: "Ask us anything and follow the replies here.", keywords: "contact help billing problem" },
];

const groups = ["Business", "Account"] as const;

export default function WorkspaceSettings({ workspace }: { workspace: Workspace }) {
  const searchParams = useSearchParams();
  const requested = searchParams.get("section");
  const active = sections.find((entry) => entry.value === requested) ?? sections[0];
  const detailOpen = Boolean(requested && sections.some((entry) => entry.value === requested));
  const billingSupport = searchParams.get("topic") === "billing";
  const [filter, setFilter] = useState("");
  const ActiveIcon = active.icon;

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return sections;
    return sections.filter((entry) => `${entry.label} ${entry.keywords ?? ""}`.toLowerCase().includes(query));
  }, [filter]);

  return (
    <div className={styles.screen}>
      <div className={styles.layout}>
        <aside className={styles.sidebar} data-mobile-hidden={detailOpen} aria-label="Settings">
          <h1 className={styles.mobileTitle}>Settings</h1>
          <Link href="/profile" className={styles.profileCard}>
            <span className={styles.profileAvatar} aria-hidden="true">{initials(workspace.name)}</span>
            <span className={styles.profileText}>
              <strong>{workspace.name}</strong>
              <span><i className={styles.statusDot} data-connected={workspace.state === "connected"} />{workspace.state === "connected" ? "WhatsApp connected" : "WhatsApp not connected"}</span>
            </span>
            <ChevronRight className={styles.profileChevron} size={16} aria-hidden="true" />
          </Link>

          <div className={styles.search}>
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              className={styles.searchInput}
              placeholder="Search settings"
              aria-label="Search settings"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>

          <nav className={styles.nav} aria-label="Settings sections">
            {matches.length === 0 ? (
              <p className={styles.navEmpty}>No settings match “{filter}”.</p>
            ) : groups.map((group) => {
              const entries = matches.filter((entry) => entry.group === group);
              if (entries.length === 0) return null;
              return (
                <div key={group} className={styles.navGroup}>
                  <p className={styles.navGroupLabel}>{group}</p>
                  {entries.map((entry) => {
                    const Icon = entry.icon;
                    const isActive = active.value === entry.value;
                    return (
                      <Link
                        key={entry.value}
                        href={`/settings?section=${entry.value}`}
                        scroll={false}
                        className={styles.navItem}
                        aria-current={isActive ? "page" : undefined}
                      >
                        <span className={styles.navIcon} aria-hidden="true"><Icon size={16} /></span>
                        <span className={styles.navText}>{entry.label}</span>
                        <ChevronRight className={styles.navChevron} size={14} aria-hidden="true" />
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </nav>

          <div className={styles.sidebarFooter}>
            <Link href="/legal/terms">Terms</Link>
            <Link href="/legal/privacy">Privacy</Link>
            <Link href="/legal/dpa">DPA</Link>
            <Link href="/legal/subprocessors">Subprocessors</Link>
          </div>
        </aside>

        <section className={styles.panel} data-mobile-hidden={!detailOpen} aria-labelledby="settings-section-title">
          <header className={styles.panelHead}>
            <Link href="/settings" className={styles.backLink} aria-label="Back to all settings">
              <ArrowLeft size={19} aria-hidden="true" />
            </Link>
            <div className={styles.panelHeadMain}>
              <span className={styles.panelIcon} aria-hidden="true"><ActiveIcon size={19} /></span>
              <div style={{ minWidth: 0 }}>
                <h2 id="settings-section-title" className={styles.panelTitle}>{active.label}</h2>
                <p className={styles.panelDesc}>{active.blurb}</p>
              </div>
            </div>
          </header>
          <div className={styles.panelBody}>
            {active.value === "general" && <GeneralSettings workspace={workspace} />}
            {active.value === "connection" && <ConnectionPanel workspace={workspace} />}
            {active.value === "assistant" && <BusinessAssistantSettings workspace={workspace} />}
            {active.value === "knowledge" && <BusinessKnowledgeSettings workspace={workspace} />}
            {active.value === "catalog" && <CatalogSettings workspace={workspace} />}
            {active.value === "appointments" && <AppointmentsSettings workspace={workspace} />}
            {active.value === "groups" && <WorkspaceGroups workspace={workspace} />}
            {active.value === "rules" && <FollowUpRules workspace={workspace} />}
            {active.value === "preferences" && <ExtensionPreferences workspace={workspace} />}
            {active.value === "privacy" && <PrivacyCenter workspace={workspace} />}
            {active.value === "health" && <WorkspaceHealth workspace={workspace} />}
            {active.value === "support" && <WorkspaceSupport key={billingSupport ? "billing" : "general"} workspace={workspace} initialCategory={billingSupport ? "billing" : undefined} />}
          </div>
        </section>
      </div>
    </div>
  );
}

function GeneralSettings({ workspace }: { workspace: Workspace }) {
  const update = useMutation(api.readOnly.setResponseWindow);
  const [windowMinutes, setWindowMinutes] = useState(String(workspace.responseWindowMinutes));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const numeric = Number(windowMinutes);
  const valid = Number.isInteger(numeric) && numeric >= 15 && numeric <= 1440;
  const presets = [
    { label: "30 min", value: 30 },
    { label: "1 hour", value: 60 },
    { label: "4 hours", value: 240 },
    { label: "1 day", value: 1440 },
  ];

  return <div className={styles.stack}>
    <SettingsCard title="Business details" description="The essentials behind this workspace." icon={Building2}>
      <div>
        <SettingsRow title="Business name" control={<span className={styles.rowValue}>{workspace.name}</span>} />
        <SettingsRow title="Timezone" control={<span className={styles.rowValue}>{workspace.timezone.replaceAll("_", " ")}</span>} />
        <SettingsRow title="Message retention" control={<span className={styles.rowValue}>{workspace.retentionDays} days</span>} />
        <SettingsRow
          title="AI Assistant"
          control={<SettingsPill dot tone={workspace.aiEnabled ? "positive" : "neutral"}>{workspace.aiEnabled ? "On" : "Off"}</SettingsPill>}
        />
        <SettingsRow
          title="Auto-reply"
          description="Replies to customers who message you first, where you have allowed it. Follow-ups are separate."
          control={<span className={styles.rowValue}>{workspace.aiEnabled && (workspace.customerAutoReplyEnabled || workspace.groupAutoReplyEnabled) ? "Authorized chats" : "Off"}</span>}
        />
      </div>
    </SettingsCard>

    <SettingsCard title="Reply deadline" description="How long you have to reply before a new sales opportunity is marked overdue." icon={Clock3}>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (busy || workspace.readOnly || !valid) return;
        setBusy(true); setFeedback(null);
        try {
          await update({ businessId: workspace.businessId, responseWindowMinutes: numeric });
          setFeedback({ text: "Reply deadline saved. It applies to new opportunities." });
        } catch {
          setFeedback({ text: "We couldn't save the reply deadline. Please try again.", error: true });
        } finally { setBusy(false); }
      }}>
        <div className={styles.chipRow} role="group" aria-label="Suggested reply deadlines">
          {presets.map((preset) => (
            <button
              key={preset.value}
              type="button"
              className={styles.chip}
              aria-pressed={numeric === preset.value}
              disabled={busy || workspace.readOnly}
              onClick={() => setWindowMinutes(String(preset.value))}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <label className={styles.field}>
          Or enter a custom deadline (minutes)
          <input
            className={styles.input}
            type="number"
            min="15"
            max="1440"
            step="1"
            required
            value={windowMinutes}
            disabled={busy || workspace.readOnly}
            onChange={(event) => setWindowMinutes(event.target.value)}
          />
          <span className={styles.fieldHelp}>Anywhere from 15 minutes to 24 hours. Opportunities already created keep their original deadline.</span>
        </label>
        <div className={styles.cardFooter} style={{ marginTop: 0, borderTop: 0, paddingTop: 0 }}>
          <button type="submit" className={buttonClass.primary} disabled={busy || workspace.readOnly || !valid || numeric === workspace.responseWindowMinutes}>
            {busy ? "Saving…" : "Save deadline"}
          </button>
          {!valid && <span className={styles.fieldHelp}>Enter a whole number between 15 and 1,440.</span>}
        </div>
        <SettingsFeedback feedback={feedback} />
      </form>
    </SettingsCard>

    <SettingsNote>
      Opening a conversation never marks it read. Automated replies follow your saved playbook, your one-to-one authorization, and each group&apos;s opt-in. Automatic follow-ups only reopen conversations a customer started, and stop as soon as the thread moves on.
    </SettingsNote>
  </div>;
}
