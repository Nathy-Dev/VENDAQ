"use client";

import { useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { ImagePlus, Package, Plus, Search, Trash2, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Workspace } from "@/types/workspace";
import { useOptimisticArchiveCatalogItem, useOptimisticDismissCatalogGap, useOptimisticRestoreCatalogItem } from "@/lib/optimistic";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsEmpty, SettingsNote, SettingsPill, Switch, settingsStyles as styles } from "./SettingsUI";

const availabilityLabels = {
  in_stock: "In stock",
  made_to_order: "Made to order",
  out_of_stock: "Out of stock",
} as const;

type Availability = keyof typeof availabilityLabels;
type ItemKind = "product" | "service";

type MediaDraft = {
  publicId: string;
  url: string;
  resourceType: "image" | "video";
  format?: string;
  bytes?: number;
  width?: number;
  height?: number;
  durationMs?: number;
  thumbnailUrl?: string;
};

type Draft = {
  kind: ItemKind;
  name: string;
  aliases: string;
  category: string;
  description: string;
  price: string;
  priceNote: string;
  options: string;
  availability: Availability;
  stockCount: string;
  quoteAuto: boolean;
  media: MediaDraft[];
};

function money(kobo: number): string {
  const whole = Math.floor(Math.abs(kobo) / 100);
  const remainder = Math.abs(kobo) % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return remainder === 0 ? `₦${grouped}` : `₦${grouped}.${String(remainder).padStart(2, "0")}`;
}

function emptyDraft(name = ""): Draft {
  return {
    kind: "product",
    name,
    aliases: "",
    category: "",
    description: "",
    price: "",
    priceNote: "",
    options: "",
    availability: "in_stock",
    stockCount: "",
    quoteAuto: false,
    media: [],
  };
}

function parseVariants(value: string) {
  return value
    .split(";")
    .map((part) => {
      const separator = part.indexOf(":");
      if (separator < 0) return null;
      const label = part.slice(0, separator).trim();
      const options = part.slice(separator + 1).split(",").map((option) => option.trim()).filter(Boolean);
      return label && options.length ? { label, options } : null;
    })
    .filter((variant): variant is { label: string; options: string[] } => variant !== null);
}

export default function CatalogSettings({ workspace }: { workspace: Workspace }) {
  const data = useQuery(api.catalog.workspace, { businessId: workspace.businessId });
  if (data === undefined) return <LoadingRows label="Loading products and services" />;
  return <CatalogForm workspace={workspace} data={data} />;
}

function CatalogForm({ workspace, data }: {
  workspace: Workspace;
  data: NonNullable<ReturnType<typeof useQuery<typeof api.catalog.workspace>>>;
}) {
  const saveItem = useMutation(api.catalog.saveItem);
  const archiveItem = useOptimisticArchiveCatalogItem();
  const restoreItem = useOptimisticRestoreCatalogItem();
  const dismissGap = useOptimisticDismissCatalogGap();
  const signMedia = useAction(api.catalog.mediaSignature);
  const fileInput = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<Id<"catalogItems"> | null>(null);
  const [gapId, setGapId] = useState<Id<"catalogGaps"> | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  function openAdd(name = "", gap?: Id<"catalogGaps">) {
    setForm(emptyDraft(name));
    setEditingId(null);
    setGapId(gap ?? null);
    setFeedback(null);
  }

  function openEdit(item: (typeof data.items)[number]) {
    setForm({
      kind: item.kind,
      name: item.name,
      aliases: item.aliases.join(", "),
      category: item.category ?? "",
      description: item.description ?? "",
      price: item.priceKobo === undefined ? "" : String(item.priceKobo / 100),
      priceNote: item.priceNote ?? "",
      options: item.variants.map((variant) => `${variant.label}: ${variant.options.join(", ")}`).join("; "),
      availability: item.availability,
      stockCount: item.stockCount === undefined ? "" : String(item.stockCount),
      quoteAuto: item.quoteMode === "auto",
      media: item.media,
    });
    setEditingId(item.id);
    setGapId(null);
    setFeedback(null);
  }

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(true); setFeedback(null);
    try { await action(); setFeedback({ text: success }); }
    catch { setFeedback({ text: "We couldn't save that change. Check the details and try again.", error: true }); }
    finally { setBusy(false); }
  }

  async function uploadMedia(file: File): Promise<MediaDraft> {
    const isVideo = file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|avi|mkv|3gp)$/i.test(file.name);
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const supported = isVideo ? extension === "mp4" : ["jpg", "jpeg", "png", "webp"].includes(extension);
    if (!supported) throw new Error("UNSUPPORTED_MEDIA_FORMAT");
    const limit = isVideo ? 16 * 1024 * 1024 : 5 * 1024 * 1024;
    if (file.size > limit) throw new Error("FILE_TOO_LARGE");
    const signature = await signMedia({ businessId: workspace.businessId });
    const resource = isVideo ? "video" : "image";
    const body = new FormData();
    body.append("file", file);
    body.append("api_key", signature.apiKey);
    body.append("timestamp", String(signature.timestamp));
    body.append("signature", signature.signature);
    body.append("folder", signature.folder);
    let response: Response;
    try {
      response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(signature.cloudName)}/${resource}/upload`, { method: "POST", body });
    } catch {
      throw new Error("UPLOAD_NETWORK");
    }
    const text = await response.text();
    let uploaded: Record<string, unknown> = {};
    try { uploaded = JSON.parse(text) as Record<string, unknown>; } catch { /* Cloudinary returned a non-JSON error page. */ }
    if (!response.ok) {
      const detail = typeof (uploaded.error as { message?: unknown } | undefined)?.message === "string"
        ? (uploaded.error as { message: string }).message
        : text.slice(0, 160);
      throw new Error(`UPLOAD_REJECTED ${response.status}: ${detail}`);
    }
    const url = typeof uploaded.secure_url === "string" ? uploaded.secure_url : "";
    const publicId = typeof uploaded.public_id === "string" ? uploaded.public_id : "";
    if (!url || !publicId) throw new Error("UPLOAD_REJECTED 200: Cloudinary returned no asset details");
    return {
      publicId,
      url,
      resourceType: resource,
      ...(typeof uploaded.format === "string" ? { format: uploaded.format } : {}),
      ...(typeof uploaded.bytes === "number" ? { bytes: uploaded.bytes } : {}),
      ...(typeof uploaded.width === "number" ? { width: uploaded.width } : {}),
      ...(typeof uploaded.height === "number" ? { height: uploaded.height } : {}),
      ...(isVideo && typeof uploaded.duration === "number" ? { durationMs: Math.round(uploaded.duration * 1000) } : {}),
      ...(isVideo ? { thumbnailUrl: url.replace(/\.(\w+)(\?.*)?$/, ".jpg$2") } : {}),
    };
  }

  function uploadErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : "";
    if (message === "UNSUPPORTED_MEDIA_FORMAT") return "WhatsApp can show JPG, PNG or WebP images and MP4 videos. Please upload one of those formats.";
    if (message === "FILE_TOO_LARGE") return "That file is too large for WhatsApp. Use images under 5 MB or MP4 videos under 16 MB.";
    if (message === "UPLOAD_NETWORK") return "This browser blocked the upload to Cloudinary. Turn off any ad-blocker or strict privacy extension, reload the page, and try again.";
    if (message.startsWith("UPLOAD_REJECTED")) return `Cloudinary rejected that file. ${message.slice("UPLOAD_REJECTED".length).trim()}`;
    if (!data.mediaConfigured || message.includes("MEDIA_NOT_CONFIGURED")) return "Media uploads are not configured on this deployment yet.";
    if (message.includes("BILLING_READ_ONLY")) return "Your plan is read-only right now, so changes cannot be saved. Update billing and try again.";
    if (message.includes("UNAUTHENTICATED") || message.includes("NOT_FOUND")) return "Your session expired. Sign in again and retry the upload.";
    return `That upload didn't finish. ${message.slice(0, 180)}`;
  }

  async function chooseFiles(files: FileList | null) {
    if (!files?.length || !form) return;
    setUploading(true); setFeedback(null);
    try {
      for (const file of Array.from(files).slice(0, Math.max(0, 6 - form.media.length))) {
        const uploaded = await uploadMedia(file);
        setForm((current) => current ? { ...current, media: [...current.media, uploaded].slice(0, 6) } : current);
      }
    } catch (error) {
      console.error("catalog_media_upload_failed", error);
      setFeedback({ text: uploadErrorMessage(error), error: true });
    } finally { setUploading(false); }
  }

  function submit() {
    if (!form) return;
    const priceText = form.price.trim().replaceAll(",", "");
    const stockText = form.stockCount.trim().replaceAll(",", "");
    const price = priceText ? Number(priceText) : undefined;
    const stockCount = stockText ? Number(stockText) : undefined;
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) { setFeedback({ text: "Enter a valid amount in naira.", error: true }); return; }
    if (form.quoteAuto && price === undefined) { setFeedback({ text: "Add an amount before turning on automatic quoting.", error: true }); return; }
    void run(async () => {
      await saveItem({
        businessId: workspace.businessId,
        ...(editingId ? { itemId: editingId } : {}),
        kind: form.kind,
        name: form.name,
        aliases: form.aliases.split(",").map((alias) => alias.trim()).filter(Boolean),
        ...(form.category.trim() ? { category: form.category.trim() } : {}),
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
        ...(price !== undefined ? { priceKobo: Math.round(price * 100) } : {}),
        ...(form.priceNote.trim() ? { priceNote: form.priceNote.trim() } : {}),
        variants: parseVariants(form.options),
        availability: form.availability,
        ...(stockCount !== undefined && Number.isFinite(stockCount) ? { stockCount: Math.max(0, Math.round(stockCount)) } : {}),
        quoteMode: form.quoteAuto ? "auto" : "owner_only",
        media: form.media,
        ...(gapId ? { gapId } : {}),
      });
      setForm(null); setEditingId(null); setGapId(null);
    }, editingId ? "Item updated." : "Item added. Pipelixr can use it in replies right away.");
  }

  return <div className={styles.stack}>
    <SettingsCard
      title="Products and services"
      description="What you sell, with the saved amount Pipelixr may share automatically for each item."
      icon={Package}
      action={<button type="button" className={buttonClass.secondary} onClick={() => (form ? setForm(null) : openAdd())}><Plus size={14} aria-hidden="true" />{form ? "Close" : "Add item"}</button>}
    >
      {form && <form className={styles.form} style={{ marginBottom: 16 }} onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>Name<input className={styles.input} value={form.name} maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Black Ankara Abaya" /></label>
          <label className={styles.field}>Type<select className={styles.input} value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as ItemKind })}><option value="product">Product</option><option value="service">Service</option></select></label>
          <label className={styles.field}>Other names customers use<input className={styles.input} value={form.aliases} onChange={(event) => setForm({ ...form, aliases: event.target.value })} placeholder="ankara, abaya, lace gown" /><span className={styles.fieldHelp}>Separate with commas. Include pidgin or misspelt names.</span></label>
          <label className={styles.field}>Category<input className={styles.input} value={form.category} maxLength={60} onChange={(event) => setForm({ ...form, category: event.target.value })} placeholder="Dresses" /></label>
          <label className={`${styles.field} ${styles.fullWidth}`}>Short description<textarea className={`${styles.input} ${styles.textarea}`} value={form.description} maxLength={600} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="Flowing abaya with matching head tie. Available in black or navy." /></label>
          <label className={styles.field}>Amount (NGN)<input className={styles.input} inputMode="decimal" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} placeholder="12500" /><span className={styles.fieldHelp}>Leave empty if you always confirm the amount yourself.</span></label>
          <label className={styles.field}>Note after amount<input className={styles.input} maxLength={40} value={form.priceNote} onChange={(event) => setForm({ ...form, priceNote: event.target.value })} placeholder="per yard" /></label>
          <label className={styles.field}>Availability<select className={styles.input} value={form.availability} onChange={(event) => setForm({ ...form, availability: event.target.value as Availability })}>{Object.entries(availabilityLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label className={styles.field}>Stock count<input className={styles.input} type="number" min="0" value={form.stockCount} onChange={(event) => setForm({ ...form, stockCount: event.target.value })} placeholder="Optional" /></label>
          <label className={`${styles.field} ${styles.fullWidth}`}>Options<input className={styles.input} value={form.options} onChange={(event) => setForm({ ...form, options: event.target.value })} placeholder="Size: M, L, XL; Colour: Black, Navy" /><span className={styles.fieldHelp}>Use “group: option, option” and separate groups with semicolons.</span></label>
        </div>

        <div className={styles.row} style={{ borderTop: "1px solid var(--settings-line, rgba(0,0,0,0.08))", paddingTop: 12 }}>
          <div className={styles.rowMain}>
            <p className={styles.rowTitle}>Quote this amount automatically</p>
            <p className={styles.rowDesc}>When off, Pipelixr answers what it can and asks you before mentioning the amount.</p>
          </div>
          <div className={styles.rowControl}>
            <Switch checked={form.quoteAuto} onChange={(checked) => setForm({ ...form, quoteAuto: checked })} label="Quote this amount automatically" />
          </div>
        </div>

        <div style={{ marginTop: 12 }}>
          <p className={styles.rowTitle}>Photos and videos</p>
          <p className={styles.rowDesc}>Up to 6. JPG, PNG or WebP images under 5 MB; MP4 videos under 16 MB. When customers ask to see this item, Pipelixr sends these photos and videos automatically.</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
            {form.media.map((asset) => <div key={asset.publicId} style={{ position: "relative" }}>
              <div
                role="img"
                aria-label={asset.resourceType === "video" ? "Video preview" : "Image preview"}
                style={{ width: 84, height: 84, borderRadius: 10, background: "#e9ecef center/cover no-repeat", backgroundImage: asset.thumbnailUrl || asset.resourceType === "image" ? `url(${asset.thumbnailUrl ?? asset.url})` : undefined, display: "grid", placeItems: "center", fontSize: 11, color: "#4b5563" }}
              >{asset.resourceType === "video" && !asset.thumbnailUrl ? "Video" : null}</div>
              <button type="button" aria-label="Remove media" className={buttonClass.ghost} style={{ position: "absolute", top: -6, right: -6, padding: 2 }} onClick={() => setForm({ ...form, media: form.media.filter((entry) => entry.publicId !== asset.publicId) })}><X size={13} aria-hidden="true" /></button>
            </div>)}
            {form.media.length < 6 && <>
              <button type="button" className={buttonClass.secondary} disabled={uploading || busy || !data.mediaConfigured} onClick={() => fileInput.current?.click()}>
                <ImagePlus size={14} aria-hidden="true" />{uploading ? "Uploading…" : "Add media"}
              </button>
              <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,.jpg,.jpeg,.png,.webp,.mp4" multiple hidden onChange={(event) => { void chooseFiles(event.target.files); event.target.value = ""; }} />
            </>}
          </div>
          {!data.mediaConfigured && <p className={styles.fieldHelp}>Media uploads are not configured on this deployment.</p>}
        </div>

        <div className={styles.cardFooter} style={{ marginTop: 12 }}>
          <button className={buttonClass.primary} disabled={busy || uploading || form.name.trim().length < 2}>{editingId ? "Save changes" : "Add item"}</button>
          <span className={styles.fieldHelp}>Only amounts you save here can be quoted automatically.</span>
        </div>
      </form>}

      <SettingsFeedback feedback={feedback} />

      {data.items.length === 0 ? <SettingsEmpty icon={Package} title="No products or services yet" description="Add what you sell so Pipelixr can answer questions about it, and quote the amount only when you allow it." /> : <ul className={styles.auditList}>{data.items.map((item) => <li key={item.id}>
        <div className={styles.auditHead}>
          <div>
            <strong>{item.name}</strong>
            <p>{item.priceKobo === undefined ? "No amount saved" : money(item.priceKobo)}{item.priceNote ? ` ${item.priceNote}` : ""} · {availabilityLabels[item.availability]}{item.category ? ` · ${item.category}` : ""}</p>
            {item.aliases.length > 0 && <p className={styles.fieldHelp}>Also called: {item.aliases.join(", ")}</p>}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {item.media.length > 0 && <SettingsPill>{item.media.some((asset) => asset.resourceType === "video") ? `${item.media.length} media` : `${item.media.length} photo${item.media.length === 1 ? "" : "s"}`}</SettingsPill>}
            <SettingsPill tone={item.quoteMode === "auto" ? "positive" : "neutral"} dot>{item.quoteMode === "auto" ? "Quotes amount" : "Asks you first"}</SettingsPill>
            {!item.isActive && <SettingsPill tone="warning">Removed</SettingsPill>}
          </div>
        </div>
        <div className={styles.cardFooter} style={{ marginTop: 8, paddingTop: 0, borderTop: 0 }}>
          <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => openEdit(item)}>Edit</button>
          {item.isActive && <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => archiveItem({ businessId: workspace.businessId, itemId: item.id }), "Removed. Pipelixr will stop using it.")}><Trash2 size={13} aria-hidden="true" />Remove</button>}
          {!item.isActive && <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => restoreItem({ businessId: workspace.businessId, itemId: item.id }), "Restored. Pipelixr can use it again.")}>Restore</button>}
        </div>
      </li>)}</ul>}
    </SettingsCard>

    <SettingsCard title="Customers asked for" description="Questions the catalogue could not answer. Adding an item stops the same question reaching you again." icon={Search}>
      {data.gaps.length === 0 ? <SettingsEmpty icon={Search} title="Nothing missing" description="When a customer asks about something that is not in the catalogue, it appears here." /> : <ul className={styles.auditList}>{data.gaps.map((gap) => <li key={gap.id}>
        <div className={styles.auditHead}>
          <div><strong>{gap.query}</strong><p>{gap.count === 1 ? "Asked once" : `Asked ${gap.count} times`}</p></div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className={buttonClass.secondary} disabled={busy} onClick={() => openAdd(gap.query, gap.id)}>Add item</button>
            <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => dismissGap({ businessId: workspace.businessId, gapId: gap.id }), "Dismissed.")}>Dismiss</button>
          </div>
        </div>
      </li>)}</ul>}
    </SettingsCard>

    <SettingsNote>Pipelixr quotes only the amount saved on an item you marked for automatic quoting. Discounts, bargaining, free delivery, payment details, and anything not in the catalogue still go to you first.</SettingsNote>
  </div>;
}
