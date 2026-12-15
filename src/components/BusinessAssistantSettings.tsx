"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AudioLines, Bot, Check, Mic, Pencil, ShieldCheck, Sparkles, Square } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { buttonClass } from "./dashboard-ui";
import type { Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsNote, SettingsPanel, SettingsRow, Switch, settingsStyles as styles } from "./SettingsUI";

type FeedbackScope = "voice" | "generate" | "save";
type ScopedFeedback = Exclude<Feedback, null> & { scope: FeedbackScope };

export default function BusinessAssistantSettings({ workspace, compact = false }: { workspace: Workspace; compact?: boolean }) {
  const profile = useQuery(api.businessProfile.get, { businessId: workspace.businessId });
  const qualificationPolicy = useQuery(api.leadQualification.policy, { businessId: workspace.businessId });
  return <div className={styles.stack}>
    <AiAssistantControl workspace={workspace} embedded={compact} />
    {!profile || !qualificationPolicy
      ? <div className={styles.loading} role="status"><span className={styles.spinner} aria-hidden="true" />Loading your playbook…</div>
      : <BusinessAssistantForm key={`${profile.updatedAt ?? 0}:${profile.customerAutoReplyEnabled}:${profile.groupAutoReplyEnabled}`} workspace={workspace} compact={compact} profile={profile} qualificationPolicy={qualificationPolicy} />}
  </div>;
}

function AiAssistantControl({ workspace, embedded }: { workspace: Workspace; embedded: boolean }) {
  const setEnabled = useMutation(api.businessProfile.setAssistantEnabled);
  const descriptionId = useId();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  async function change(enabled: boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      await setEnabled({ businessId: workspace.businessId, enabled });
      setFeedback({ text: enabled ? "AI Assistant is on for new messages." : "AI Assistant is off. Your inbox stays connected." });
    } catch (error) {
      const needsPlan = error instanceof Error && error.message.includes("BILLING_UPGRADE_REQUIRED");
      setFeedback({ text: needsPlan ? "Check your plan and usage limits before turning on AI Assistant." : "We couldn't change the AI setting. Please try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <SettingsPanel
    embedded={embedded}
    title="AI Assistant"
    description="Lets Pipelixr read new messages, understand voice notes, and prepare replies."
    icon={Bot}
    status={<Switch label="AI Assistant" describedBy={descriptionId} checked={workspace.aiEnabled} disabled={busy} onChange={(value) => void change(value)} />}
  >
    <p id={descriptionId} className={styles.muted}>
      {workspace.aiEnabled
        ? "On. New messages can be read and answered by Pipelixr, within the permissions you set below."
        : "Off. Messages still arrive and you can reply in WhatsApp. Pipelixr won't analyze, transcribe, or draft anything."}
    </p>
    <SettingsFeedback feedback={feedback} />
  </SettingsPanel>;
}

function BusinessAssistantForm({ workspace, compact, profile, qualificationPolicy }: { workspace: Workspace; compact: boolean; profile: NonNullable<ReturnType<typeof useQuery<typeof api.businessProfile.get>>>; qualificationPolicy: NonNullable<ReturnType<typeof useQuery<typeof api.leadQualification.policy>>> }) {
  const save = useMutation(api.businessProfile.save);
  const [description, setDescription] = useState("");
  const [systemPrompt, setSystemPrompt] = useState(profile.systemPrompt);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [streamingPrompt, setStreamingPrompt] = useState(false);
  const [customerReplies, setCustomerReplies] = useState(profile.customerAutoReplyEnabled);
  const [groupReplies, setGroupReplies] = useState(profile.groupAutoReplyEnabled);
  const [qualificationEnabled, setQualificationEnabled] = useState(qualificationPolicy.enabled);
  const [qualificationCriteria, setQualificationCriteria] = useState(qualificationPolicy.criteria);
  const [qualificationFields, setQualificationFields] = useState(qualificationPolicy.requiredFields);
  const [busy, setBusy] = useState<"generate" | "transcribe" | "save" | null>(null);
  const [feedback, setFeedback] = useState<ScopedFeedback | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    if (recorderRef.current?.state === "recording") {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  async function convexToken(): Promise<string> {
    const response = await fetch("/api/auth/convex-token", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("AUTHENTICATION_REQUIRED");
    const result = await response.json() as { token?: string };
    if (!result.token) throw new Error("AUTHENTICATION_REQUIRED");
    return result.token;
  }

  function siteUrl(): string {
    const url = process.env.NEXT_PUBLIC_CONVEX_SITE_URL?.replace(/\/$/, "");
    if (!url) throw new Error("BUSINESS_AI_ENDPOINT_NOT_CONFIGURED");
    return url;
  }

  function formatRecordingTime(seconds: number): string {
    const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
    const remainder = (seconds % 60).toString().padStart(2, "0");
    return `${minutes}:${remainder}`;
  }

  async function transcribeRecording(blob: Blob) {
    if (blob.size > 10 * 1024 * 1024) {
      setFeedback({ scope: "voice", text: "That recording is too large. Please record a shorter description.", error: true });
      return;
    }
    setBusy("transcribe"); setFeedback(null);
    try {
      const token = await convexToken();
      const form = new FormData();
      form.append("businessId", workspace.businessId);
      form.append("recording", blob, "business-description.webm");
      const response = await fetch(`${siteUrl()}/api/business-ai/transcribe`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      const result = await response.json().catch(() => ({})) as { transcript?: string; error?: string };
      if (!response.ok) throw new Error(result.error || "TRANSCRIPTION_FAILED");
      const transcript = result.transcript?.trim();
      if (!transcript) throw new Error("EMPTY_TRANSCRIPT");
      setDescription((current) => [current.trim(), transcript].filter(Boolean).join("\n\n").slice(0, 4_000));
      setFeedback({ scope: "voice", text: "Voice description added. You can correct the transcript or add more details before generating." });
    } catch (error) {
      const code = error instanceof Error ? error.message : "TRANSCRIPTION_FAILED";
      const message = code === "BUSINESS_AI_RATE_LIMITED"
        ? "You've used the voice helper several times this hour. Please try again later."
        : code === "OPENAI_TRANSCRIPTION_RATE_LIMITED"
          ? "The voice service is busy right now. Please wait a minute and try again."
          : code === "OPENAI_TRANSCRIPTION_QUOTA_EXHAUSTED"
            ? "Voice transcription is temporarily unavailable. You can still type your business description."
            : code === "AUDIO_SIZE_NOT_SUPPORTED"
              ? "That recording could not be processed. Please make a shorter recording and try again."
              : "We couldn't transcribe that recording. Check your connection and try again.";
      setFeedback({ scope: "voice", text: message, error: true });
    } finally {
      setBusy(null);
    }
  }

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setFeedback({ scope: "voice", text: "Voice recording is not supported by this browser. You can still type your business description.", error: true });
      return;
    }
    setFeedback(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const supportedType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, supportedType ? { mimeType: supportedType, audioBitsPerSecond: 64_000 } : { audioBitsPerSecond: 64_000 });
      recorderRef.current = recorder;
      streamRef.current = stream;
      chunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunksRef.current.push(event.data); };
      recorder.onerror = () => setFeedback({ scope: "voice", text: "The recording stopped unexpectedly. Please try again.", error: true });
      recorder.onstop = () => {
        if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (blob.size >= 512) void transcribeRecording(blob);
        else setFeedback({ scope: "voice", text: "We couldn't hear enough audio. Please try recording again.", error: true });
      };
      recorder.start(1_000);
      setRecordingSeconds(0);
      setRecording(true);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((seconds) => {
          if (seconds >= 179 && recorderRef.current?.state === "recording") recorderRef.current.stop();
          return Math.min(180, seconds + 1);
        });
      }, 1_000);
    } catch {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      setFeedback({ scope: "voice", text: "Microphone access was not available. Allow microphone access in your browser, then try again.", error: true });
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  async function generatePrompt() {
    const source = description.trim();
    if (source.length < 40) {
      setFeedback({ scope: "generate", text: "Add at least a few sentences about what you sell, how orders work, and what customers usually ask.", error: true });
      return;
    }
    const previousPrompt = systemPrompt;
    setBusy("generate"); setStreamingPrompt(true); setEditingPrompt(false); setFeedback(null); setSystemPrompt("");
    try {
      const token = await convexToken();
      const response = await fetch(`${siteUrl()}/api/business-ai/generate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ businessId: workspace.businessId, businessDescription: source }),
        signal: AbortSignal.timeout(45_000),
      });
      if (response.status === 429) throw new Error("BUSINESS_AI_RATE_LIMITED");
      if (!response.ok || !response.body) throw new Error("AI_GENERATION_FAILED");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let generated = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        generated += decoder.decode(chunk.value, { stream: true });
        setSystemPrompt(generated);
      }
      generated += decoder.decode();
      const complete = generated.replaceAll("\u0000", "").trim().slice(0, 8_000);
      if (complete.length < 120) throw new Error("AI_GENERATION_FAILED");
      setSystemPrompt(complete);
      setFeedback({ scope: "generate", text: "Your playbook is ready. Review it, make any changes, then save." });
    } catch (error) {
      setSystemPrompt(previousPrompt);
      setFeedback({ scope: "generate", text: error instanceof Error && error.message === "BUSINESS_AI_RATE_LIMITED" ? "You've generated several playbooks this hour. Please try again later. Your existing playbook has not changed." : "We couldn't generate the playbook right now. Your existing playbook has not changed.", error: true });
    } finally {
      setBusy(null); setStreamingPrompt(false);
    }
  }

  async function saveProfile() {
    if (systemPrompt.trim().length < 120) {
      setFeedback({ scope: "save", text: "The playbook needs a little more detail before Pipelixr can reply accurately.", error: true });
      return;
    }
    setBusy("save"); setFeedback(null);
    try {
      await save({ businessId: workspace.businessId, systemPrompt: systemPrompt.trim(), customerAutoReplyEnabled: customerReplies, groupAutoReplyEnabled: groupReplies, assistantSettingsVersion: 2, leadQualificationEnabled: qualificationEnabled, leadQualificationCriteria: qualificationCriteria.trim(), leadQualificationRequiredFields: qualificationFields });
      setEditingPrompt(false);
      setFeedback({ scope: "save", text: !workspace.aiEnabled ? "Saved. AI Assistant is still off." : customerReplies || groupReplies ? "Saved. Pipelixr can now reply where you allowed it." : "Saved. Pipelixr won't reply automatically until you allow it." });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      const needsAutomationPlan = code.includes("BILLING_UPGRADE_REQUIRED") || code.includes("BILLING_READ_ONLY");
      setFeedback({
        scope: "save",
        text: needsAutomationPlan
          ? "Your knowledge is ready, but automatic replies need an active automation plan. Turn off reply permissions to save now, or activate a plan."
          : "We couldn't save these assistant settings. Please try again.",
        error: true,
      });
    } finally { setBusy(null); }
  }

  const replyCount = Number(customerReplies) + Number(groupReplies);

  return <div className={styles.stack}>
    <SettingsCard title="Teach Pipelixr" description="Describe your business in your own words. Pipelixr turns it into a playbook it follows in every conversation." icon={Bot}>
      <div className={styles.form}>
        <label className={styles.field}>
          About your business
          <textarea className={`${styles.input} ${styles.textarea}`} rows={compact ? 5 : 6} maxLength={4000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What do you sell? Who do you serve? How do customers order and pay? What should Pipelixr never promise?" />
          <span className={styles.fieldHelp}>Type, record, or combine both. This is only used to build the playbook below.</span>
        </label>

        <div className={styles.voiceComposer} data-recording={recording}>
          <div className={styles.voiceComposerMain}>
            <span className={styles.voiceIcon} aria-hidden="true">{recording ? <AudioLines size={19} /> : <Mic size={19} />}</span>
            <div><strong>{recording ? "Listening…" : busy === "transcribe" ? "Turning your voice into text…" : "Prefer to talk it through?"}</strong><p>{recording ? `Recording ${formatRecordingTime(recordingSeconds)} of 03:00` : busy === "transcribe" ? "This usually takes a few seconds." : "Speak naturally. The transcript is added above, and you can edit it."}</p></div>
          </div>
          {recording && <div className={styles.voiceWave} aria-hidden="true">{Array.from({ length: 16 }, (_, index) => <span key={index} style={{ animationDelay: `${index * -70}ms` }} />)}</div>}
          <button type="button" className={recording ? buttonClass.danger : buttonClass.secondary} disabled={busy !== null} onClick={recording ? stopRecording : () => void startRecording()}>{recording ? <><Square size={13} fill="currentColor" />Stop</> : <><Mic size={14} />Record</>}</button>
        </div>
        <SettingsFeedback feedback={feedback?.scope === "voice" ? feedback : null} />

        <div className={styles.cardFooter} style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
          <button type="button" className={buttonClass.secondary} disabled={busy !== null || recording || description.trim().length < 40} onClick={() => void generatePrompt()}><Sparkles size={14} />{busy === "generate" ? "Writing your playbook…" : "Create playbook"}</button>
          <span className={styles.fieldHelp}>Uses the description above.</span>
        </div>
        <SettingsFeedback feedback={feedback?.scope === "generate" ? feedback : null} />

        <div className={styles.promptField}>
          <div className={styles.promptHeader}>
            <div><span>Playbook Pipelixr follows</span><small>{editingPrompt ? "Editing is on. Save when you're happy with it." : "Locked to prevent accidental changes."}</small></div>
            <button type="button" className={buttonClass.ghost} disabled={streamingPrompt || busy === "save"} onClick={() => setEditingPrompt((value) => !value)}>{editingPrompt ? <><Check size={14} />Done</> : <><Pencil size={14} />Edit</>}</button>
          </div>
          {editingPrompt ? <textarea autoFocus className={`${styles.input} ${styles.textarea} ${styles.promptTextarea}`} rows={compact ? 12 : 16} minLength={120} maxLength={8000} required value={systemPrompt} onChange={(event) => setSystemPrompt(event.target.value)} placeholder="Describe your business, products, sales process, policies, tone, and what Pipelixr must never invent." /> : <div className={styles.promptViewer} data-streaming={streamingPrompt} data-empty={!systemPrompt}><pre>{systemPrompt || "Your playbook will appear here once it's created."}{streamingPrompt && <span className={styles.streamingCursor} aria-hidden="true" />}</pre></div>}
          <div className={styles.promptMeta}><span>{systemPrompt.trim().length.toLocaleString()} / 8,000 characters</span><span>{streamingPrompt ? "Writing live" : editingPrompt ? "Editable" : "Protected"}</span></div>
        </div>

        <div className={styles.divider} />

        <div>
          <SettingsRow
            title="Reply to one-to-one chats"
            description="Answer customers directly when AI Assistant is on."
            control={<Switch label="Reply to one-to-one chats" checked={customerReplies} onChange={setCustomerReplies} />}
          />
          <SettingsRow
            title="Reply in enabled groups"
            description="A global permission. Each group stays off until you switch it on in Groups & communities."
            control={<Switch label="Reply in enabled groups" checked={groupReplies} onChange={setGroupReplies} />}
          />
        </div>

        <div className={styles.divider} />

        <SettingsRow
          title="Qualify leads automatically"
          description="Pipelixr asks for missing details during normal conversation and marks a lead ready when your criteria are met."
          control={<Switch label="Qualify leads automatically" checked={qualificationEnabled} onChange={setQualificationEnabled} />}
        />
        {qualificationEnabled && <div className={styles.form}>
          <label className={styles.field}>
            What makes a good lead?
            <textarea className={`${styles.input} ${styles.textarea}`} rows={4} minLength={30} maxLength={2000} value={qualificationCriteria} onChange={(event) => setQualificationCriteria(event.target.value)} placeholder="Who is a good fit, where you serve, workable budgets, timing, and what ready to proceed means for your business." />
            <span className={styles.fieldHelp}>Pipelixr uses this alongside your playbook and never shows customers an internal score.</span>
          </label>
          <div className={styles.field}>
            <span>Details Pipelixr should confirm</span>
            <div className={styles.checkGrid}>
              {qualificationPolicy.availableFields.map((entry) => <label className={styles.check} key={entry.field}>
                <input type="checkbox" checked={qualificationFields.includes(entry.field)} onChange={(event) => setQualificationFields((current) => event.target.checked ? [...new Set([...current, entry.field])] : current.filter((field) => field !== entry.field))} />
                <span><strong>{entry.label}</strong><p>{entry.question}</p></span>
              </label>)}
            </div>
            <span className={styles.fieldHelp}>Pipelixr asks at most one missing question per reply and doesn&apos;t repeat itself.</span>
          </div>
        </div>}

        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button type="button" className={buttonClass.primary} disabled={busy !== null || recording || systemPrompt.trim().length < 120} onClick={() => void saveProfile()}>{busy === "save" ? "Saving…" : compact ? "Save and continue" : "Save changes"}</button>
          <span className={styles.fieldHelp}>{replyCount > 0 ? `Replies allowed in ${replyCount === 2 ? "chats and enabled groups" : customerReplies ? "chats" : "enabled groups"}.` : "Nothing will be sent automatically."}</span>
        </div>
        <SettingsFeedback feedback={feedback?.scope === "save" ? feedback : null} />
      </div>
      <SettingsNote icon={ShieldCheck}>Only include business details you are happy to use in customer conversations. Never paste passwords, private keys, card details, or customer data.</SettingsNote>
    </SettingsCard>
  </div>;
}
