"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { ShieldCheck, UsersRound } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { useOptimisticSetGroupEnabled, useOptimisticSetGroupGovernance } from "@/lib/optimistic";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsEmpty, SettingsNote, SettingsPill, settingsStyles as styles } from "./SettingsUI";
import { customSafeguardsReady, groupSafeguardSelection, MIN_CUSTOM_INSTRUCTION_LENGTH, type GovernanceMode } from "@/lib/groupSafeguards";

type GroupFilter = "managed" | "member" | "all";
type CustomDraft = { groupJid: string; instructions: string; allowPrivateHandoff: boolean } | null;

const modes: Array<{ value: GovernanceMode; label: string; help: string }> = [
  { value: "watch", label: "Just watch", help: "Notice opportunities, but never reply." },
  { value: "suggest", label: "Suggest replies", help: "Prepare replies for you to handle." },
  { value: "mentions", label: "Reply when mentioned", help: "Reply only when someone tags your business." },
  { value: "common_questions", label: "Answer common questions", help: "Reply to clear questions and mentions." },
  { value: "custom", label: "Custom instructions", help: "Use your own simple rules for this group." },
];

const filters: Array<{ value: GroupFilter; label: string }> = [
  { value: "managed", label: "Groups I manage" },
  { value: "member", label: "Groups I'm in" },
  { value: "all", label: "All groups" },
];

export default function WorkspaceGroups({ workspace, embedded = false }: { workspace: Workspace; embedded?: boolean }) {
  const groups = useQuery(api.groups.list, { businessId: workspace.businessId });
  const profile = useQuery(api.businessProfile.get, { businessId: workspace.businessId });
  const setEnabled = useOptimisticSetGroupEnabled();
  const setGovernance = useOptimisticSetGroupGovernance();
  const [filter, setFilter] = useState<GroupFilter>("managed");
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [customDraft, setCustomDraft] = useState<CustomDraft>(null);
  const visible = useMemo(() => (groups ?? []).filter((group) => filter === "all" || (filter === "managed" ? group.role === "owner" || group.role === "admin" : group.role === "member")), [filter, groups]);
  const ready = workspace.state === "connected" && workspace.hasBusinessSystemPrompt && (profile?.groupAutoReplyEnabled ?? false);
  const enabledCount = (groups ?? []).filter((group) => group.isEnabled).length;

  async function toggle(groupJid: string, enabled: boolean) {
    setBusy(groupJid);
    setFeedback(null);
    try {
      await setEnabled({ businessId: workspace.businessId, groupJid, isEnabled: enabled });
    } catch {
      setFeedback({ text: "We couldn't update that group. Finish Teach Pipelixr and group authorization first.", error: true });
    } finally {
      setBusy(null);
    }
  }

  async function govern(groupJid: string, mode: GovernanceMode, allowPrivateHandoff: boolean, customInstructions = "") {
    setBusy(groupJid);
    setFeedback(null);
    try {
      await setGovernance({ businessId: workspace.businessId, groupJid, mode, allowPrivateHandoff, customInstructions });
      setCustomDraft((draft) => draft?.groupJid === groupJid ? null : draft);
      setFeedback({ text: mode === "custom" ? "Custom instructions saved." : "Group updated." });
    } catch {
      setFeedback({ text: "We couldn't save those changes. Please try again.", error: true });
    } finally {
      setBusy(null);
    }
  }

  function chooseMode(group: NonNullable<typeof groups>[number], mode: GovernanceMode) {
    setFeedback(null);
    const selection = groupSafeguardSelection(mode, group.customInstructions, group.allowPrivateHandoff);
    if (selection.kind === "draft") {
      setCustomDraft({ groupJid: group.groupJid, instructions: selection.instructions, allowPrivateHandoff: selection.allowPrivateHandoff });
      return;
    }
    setCustomDraft((draft) => draft?.groupJid === group.groupJid ? null : draft);
    void govern(group.groupJid, selection.mode, selection.allowPrivateHandoff, selection.customInstructions);
  }

  function updateDraft(groupJid: string, changes: Partial<NonNullable<CustomDraft>>) {
    setCustomDraft((draft) => draft?.groupJid === groupJid ? { ...draft, ...changes } : draft);
  }

  const body = <>
    {!ready && <SettingsNote icon={ShieldCheck}>Before enabling a group: connect WhatsApp, save your business details, and allow group replies in AI Assistant.</SettingsNote>}
    <div className={styles.chipRow} role="group" aria-label="Filter groups" style={{ marginTop: ready ? 0 : 14 }}>
      {filters.map((entry) => (
        <button key={entry.value} type="button" className={styles.chip} aria-pressed={filter === entry.value} onClick={() => setFilter(entry.value)}>{entry.label}</button>
      ))}
      {groups && <span className={styles.pill} data-tone={enabledCount > 0 ? "positive" : undefined}>{enabledCount > 0 ? `${enabledCount} on` : "All off"}</span>}
    </div>
    <SettingsFeedback feedback={feedback} />
    {groups === undefined ? <LoadingRows label="Loading groups" rows={4} /> : visible.length === 0 ? (
      <SettingsEmpty icon={UsersRound} title={filter === "managed" ? "No groups you manage" : filter === "member" ? "No groups you're in" : "No groups found"} description="This list stays in sync with your connected WhatsApp account." />
    ) : (
      <div className={styles.groupList}>
        {visible.map((group) => {
          const draft = customDraft?.groupJid === group.groupJid ? customDraft : null;
          const selectedMode = draft ? "custom" : group.governanceMode;
          const canSaveCustom = draft ? customSafeguardsReady(draft.instructions) : false;
          return (
            <article key={group.groupJid} className={styles.groupRow} data-enabled={group.isEnabled}>
              <div className={styles.groupInfo}>
                <div className={styles.groupTitleRow}>
                  <strong>{group.groupName}</strong>
                  <SettingsPill tone={group.role === "member" ? "neutral" : "positive"}>{group.role === "owner" ? "Owner" : group.role === "admin" ? "Admin" : "Member"}</SettingsPill>
                </div>
                <p>{group.memberCount ? `${group.memberCount} members · ` : ""}{group.isEnabled ? modes.find((mode) => mode.value === selectedMode)?.help : "Silent — Pipelixr won't reply here"}</p>
                {group.isEnabled && <div className={styles.groupPolicy}>
                  <label className={styles.field}>How Pipelixr should help
                    <select className={styles.input} value={selectedMode} disabled={busy !== null} onChange={(event) => chooseMode(group, event.target.value as GovernanceMode)}>
                      {modes.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
                    </select>
                  </label>
                  {draft && <div className={styles.customEditor}>
                    <label className={styles.field} htmlFor={`custom-safeguard-${group.groupJid}`}>What should Pipelixr do in this group?
                      <textarea
                        id={`custom-safeguard-${group.groupJid}`}
                        className={styles.input}
                        value={draft.instructions}
                        maxLength={1_000}
                        rows={3}
                        autoFocus
                        placeholder="Example: Only answer delivery questions and stay silent on prices."
                        onChange={(event) => updateDraft(group.groupJid, { instructions: event.target.value })}
                      />
                      <span className={styles.fieldHelp}>Use at least {MIN_CUSTOM_INSTRUCTION_LENGTH} characters. Nothing changes until you save.</span>
                    </label>
                    <label className={styles.check}><input type="checkbox" checked={draft.allowPrivateHandoff} disabled={busy !== null} onChange={(event) => updateDraft(group.groupJid, { allowPrivateHandoff: event.target.checked })} /><span>Allow a private chat after the person agrees</span></label>
                    <div className={styles.customActions}>
                      <button type="button" className={buttonClass.ghost} disabled={busy !== null} onClick={() => setCustomDraft(null)}>Cancel</button>
                      <button type="button" className={buttonClass.primary} disabled={busy !== null || !canSaveCustom} onClick={() => void govern(group.groupJid, "custom", draft.allowPrivateHandoff, draft.instructions)}>{busy === group.groupJid ? "Saving…" : "Save"}</button>
                    </div>
                  </div>}
                  {!draft && group.governanceMode === "custom" && <div className={styles.savedRule}>
                    <div><strong>Current instructions</strong><p>{group.customInstructions}</p></div>
                    <button type="button" className={buttonClass.ghost} disabled={busy !== null} onClick={() => setCustomDraft({ groupJid: group.groupJid, instructions: group.customInstructions, allowPrivateHandoff: group.allowPrivateHandoff })}>Edit</button>
                  </div>}
                  {!draft && group.governanceMode !== "custom" && <label className={styles.check}><input type="checkbox" checked={group.allowPrivateHandoff} disabled={busy !== null} onChange={(event) => void govern(group.groupJid, group.governanceMode, event.target.checked, group.customInstructions)} /><span>Allow a private chat after the person agrees</span></label>}
                </div>}
              </div>
              <div className={styles.groupControls}>
                <button type="button" className={group.isEnabled ? buttonClass.ghost : buttonClass.secondary} disabled={busy !== null || (!group.isEnabled && !ready)} onClick={() => void toggle(group.groupJid, !group.isEnabled)}>{busy === group.groupJid ? "Saving…" : group.isEnabled ? "Turn off" : "Turn on"}</button>
              </div>
            </article>
          );
        })}
      </div>
    )}
  </>;

  if (embedded) return <section className={styles.stack}>{body}</section>;

  return <div className={styles.stack}>
    <SettingsCard title="Groups & communities" description="Choose each group and how much help Pipelixr may give. Every group starts silent." icon={UsersRound}>
      {body}
    </SettingsCard>
  </div>;
}
