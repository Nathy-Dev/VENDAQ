"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { BadgePercent, BookOpenCheck, Plus, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { titleCase } from "@/lib/workspace-ui";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsEmpty, SettingsNote, SettingsPill, settingsStyles as styles } from "./SettingsUI";

const knowledgeKinds = ["business_fact", "product", "price", "inventory", "delivery", "payment", "returns", "warranty", "policy", "faq"] as const;

const kindLabels: Record<(typeof knowledgeKinds)[number], string> = {
  business_fact: "About the business",
  product: "Product",
  price: "Price",
  inventory: "Stock",
  delivery: "Delivery",
  payment: "Payment",
  returns: "Returns",
  warranty: "Warranty",
  policy: "Policy",
  faq: "Common question",
};

export default function BusinessKnowledgeSettings({ workspace }: { workspace: Workspace }) {
  const knowledge = useQuery(api.commerceIntelligence.listKnowledge, { businessId: workspace.businessId });
  const negotiation = useQuery(api.commerceIntelligence.negotiationPolicy, { businessId: workspace.businessId });
  if (knowledge === undefined || negotiation === undefined) return <LoadingRows label="Loading business knowledge" />;
  return <BusinessKnowledgeForm key={negotiation?.id ?? "no-policy"} workspace={workspace} knowledge={knowledge} negotiation={negotiation} />;
}

function BusinessKnowledgeForm({ workspace, knowledge, negotiation }: {
  workspace: Workspace;
  knowledge: NonNullable<ReturnType<typeof useQuery<typeof api.commerceIntelligence.listKnowledge>>>;
  negotiation: NonNullable<ReturnType<typeof useQuery<typeof api.commerceIntelligence.negotiationPolicy>>> | null;
}) {
  const saveKnowledge = useMutation(api.commerceIntelligence.saveKnowledge);
  const archiveKnowledge = useMutation(api.commerceIntelligence.archiveKnowledge);
  const saveNegotiation = useMutation(api.commerceIntelligence.saveNegotiationPolicy);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [kind, setKind] = useState<(typeof knowledgeKinds)[number]>("business_fact");
  const [adding, setAdding] = useState(false);
  const [discount, setDiscount] = useState(String(negotiation?.maximumDiscountPercent ?? 0));
  const [minimumPrice, setMinimumPrice] = useState(negotiation?.minimumPrice == null ? "" : String(negotiation.minimumPrice));
  const [freeDelivery, setFreeDelivery] = useState(negotiation?.freeDeliveryThreshold == null ? "" : String(negotiation.freeDeliveryThreshold));
  const [approvalBelow, setApprovalBelow] = useState(negotiation?.requireApprovalBelow == null ? "" : String(negotiation.requireApprovalBelow));
  const [bundles, setBundles] = useState(negotiation?.allowedBundles.join(", ") ?? "");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setFeedback(null);
    try { await action(); setFeedback({ text: success }); }
    catch { setFeedback({ text: "We couldn't save that change. Please check the details and try again.", error: true }); }
    finally { setBusy(false); }
  }

  const optionalMoney = (value: string) => value.trim() ? Number(value) : undefined;

  return <div className={styles.stack}>
    <SettingsCard
      title="What Pipelixr knows"
      description="Simple, verified facts Pipelixr can safely use when replying."
      icon={BookOpenCheck}
      action={<button type="button" className={buttonClass.secondary} onClick={() => setAdding((value) => !value)}><Plus size={14} aria-hidden="true" />{adding ? "Close" : "Add a fact"}</button>}
    >
      {adding && <form className={styles.form} style={{ marginBottom: 16 }} onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await saveKnowledge({ businessId: workspace.businessId, title, content, kind, sourceType: "owner" });
          setTitle(""); setContent(""); setAdding(false);
        }, "Added. Pipelixr can use it right away.");
      }}>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>Short title<input className={styles.input} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} placeholder="Delivery within Lagos" /></label>
          <label className={styles.field}>Type<select className={styles.input} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>{knowledgeKinds.map((value) => <option value={value} key={value}>{kindLabels[value]}</option>)}</select></label>
          <label className={`${styles.field} ${styles.fullWidth}`}>The correct information<textarea className={`${styles.input} ${styles.textarea}`} value={content} maxLength={8000} onChange={(event) => setContent(event.target.value)} placeholder="We deliver within Lagos in 1 to 2 business days. The fee depends on location and is confirmed before payment." /></label>
        </div>
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button className={buttonClass.primary} disabled={busy || title.trim().length < 2 || content.trim().length < 3}>Add fact</button>
          <span className={styles.fieldHelp}>Only add information you know is current.</span>
        </div>
      </form>}

      {knowledge.length === 0 ? <SettingsEmpty icon={BookOpenCheck} title="No facts yet" description="Add delivery, price, product, policy, and common-question details. Pipelixr will use them in replies." /> : <ul className={styles.auditList}>{knowledge.map((item) => <li key={item.id}><div className={styles.auditHead}><div><strong>{item.title}</strong><p>{item.content}</p></div><SettingsPill>{kindLabels[item.kind as (typeof knowledgeKinds)[number]] ?? titleCase(item.kind)}</SettingsPill></div><div className={styles.cardFooter} style={{ marginTop: 8, paddingTop: 0, borderTop: 0 }}><button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => archiveKnowledge({ businessId: workspace.businessId, knowledgeId: item.id }), "Removed. Pipelixr will stop using it.")}><Trash2 size={13} aria-hidden="true" />Remove</button></div></li>)}</ul>}
      <SettingsFeedback feedback={feedback} />
    </SettingsCard>

    <SettingsCard title="Price and discount limits" description="What Pipelixr may offer without asking you first." icon={BadgePercent}>
      <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void run(() => saveNegotiation({ businessId: workspace.businessId, name: "Default customer pricing limits", maximumDiscountPercent: Number(discount), minimumPrice: optionalMoney(minimumPrice), freeDeliveryThreshold: optionalMoney(freeDelivery), requireApprovalBelow: optionalMoney(approvalBelow), allowedBundles: bundles.split(",").map((value) => value.trim()).filter(Boolean) }), "Price and discount limits saved."); }}>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>Largest discount (%)<input className={styles.input} type="number" min="0" max="100" step="0.1" value={discount} onChange={(event) => setDiscount(event.target.value)} /></label>
          <label className={styles.field}>Never sell below (NGN)<input className={styles.input} type="number" min="0" step="1" value={minimumPrice} onChange={(event) => setMinimumPrice(event.target.value)} placeholder="Optional" /></label>
          <label className={styles.field}>Free delivery from (NGN)<input className={styles.input} type="number" min="0" step="1" value={freeDelivery} onChange={(event) => setFreeDelivery(event.target.value)} placeholder="Optional" /></label>
          <label className={styles.field}>Ask me before going below (NGN)<input className={styles.input} type="number" min="0" step="1" value={approvalBelow} onChange={(event) => setApprovalBelow(event.target.value)} placeholder="Optional" /></label>
          <label className={`${styles.field} ${styles.fullWidth}`}>Bundles it may offer<input className={styles.input} value={bundles} onChange={(event) => setBundles(event.target.value)} placeholder="e.g. Buy 2 shirts, get free Lagos delivery" /><span className={styles.fieldHelp}>Separate multiple bundles with commas.</span></label>
        </div>
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button className={buttonClass.primary} disabled={busy || !Number.isFinite(Number(discount)) || Number(discount) < 0 || Number(discount) > 100}>Save limits</button>
        </div>
      </form>
    </SettingsCard>

    <SettingsNote>Only Pipelixr uses these limits. Nothing here changes your prices in WhatsApp or on your website.</SettingsNote>
  </div>;
}
