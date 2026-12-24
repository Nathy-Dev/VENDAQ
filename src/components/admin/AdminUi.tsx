"use client";

import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Search, type LucideIcon } from "lucide-react";
import styles from "./AdminConsole.module.css";

export type RangeDays = 7 | 30 | 90;

export function PageHeading({ title: heading, description, controls }: { title: string; description: string; controls?: ReactNode }) {
  return <div className={styles.pageHeading}>
    <div><h1>{heading}</h1><p>{description}</p></div>
    {controls && <div className={styles.headingControls}>{controls}</div>}
  </div>;
}

export function RangeControl({ value, onChange }: { value: RangeDays; onChange: (value: RangeDays) => void }) {
  return <div className={styles.rangeControl} role="group" aria-label="Reporting range">
    {([7, 30, 90] as RangeDays[]).map((days) => <button key={days} type="button" aria-pressed={value === days} onClick={() => onChange(days)} className={value === days ? styles.rangeActive : ""}>{days} days</button>)}
  </div>;
}

export function MetricCard({ label, value, helper, icon: Icon, tone }: { label: string; value: string; helper: string; icon: LucideIcon; tone: string }) {
  return <article className={styles.metricCard} data-tone={tone}>
    <div className={styles.metricTop}><span className={styles.metricLabel}>{label}</span><span className={styles.metricIcon} aria-hidden="true"><Icon size={18} /></span></div>
    <strong className={styles.metricValue}>{value}</strong>
    <small className={styles.metricHelper}>{helper}</small>
  </article>;
}

export function MiniStat({ label, value, icon: Icon }: { label: string; value: number; icon: LucideIcon }) {
  return <article className={styles.miniStat}><Icon size={17} aria-hidden="true" /><div><strong>{number(value)}</strong><span>{label}</span></div></article>;
}

export function CardHeader({ title: heading, description, icon: Icon }: { title: string; description: string; icon: LucideIcon }) {
  return <div className={styles.cardHeader}>
    <div>
      <span className={styles.cardIcon}><Icon size={16} aria-hidden="true" /></span>
      <div><h2>{heading}</h2><p>{description}</p></div>
    </div>
  </div>;
}

export function LegendItem({ label, value, tone }: { label: string; value: number; tone: string }) {
  return <div className={styles.legendItem} data-tone={tone}><span><i />{label}</span><strong>{number(value)}</strong></div>;
}

export function StatusRow({ label, value, total, tone }: { label: string; value: number; total: number; tone: string }) {
  return <div className={styles.statusRow} data-tone={tone}><span><i />{label}</span><div><b style={{ width: `${(value / total) * 100}%` }} /></div><strong>{value}</strong></div>;
}

export function AttentionItem({ icon: Icon, label, value, tone }: { icon: LucideIcon; label: string; value: number; tone: string }) {
  return <div className={styles.attentionItem} data-tone={tone}><span><Icon size={16} aria-hidden="true" /></span><strong>{label}</strong><b>{value}</b></div>;
}

export function Evidence({ label, value }: { label: string; value: number }) {
  return <div className={styles.evidenceItem}><strong>{number(value)}</strong><span>{label}</span></div>;
}

export function Badge({ value }: { value: string }) {
  const normalized = value.toLowerCase();
  return <span className={styles.badge} data-status={normalized}>{title(value)}</span>;
}

export function HealthyState({ label }: { label: string }) {
  return <div className={styles.healthy}><CheckCircle2 size={18} aria-hidden="true" /><span>{label}</span></div>;
}

export function EmptyState({ title: heading, description }: { title: string; description: string }) {
  return <div className={styles.empty}><Search size={20} aria-hidden="true" /><strong>{heading}</strong><p>{description}</p></div>;
}

export function DataNotice() {
  return <div className={styles.dataNotice}><AlertCircle size={16} aria-hidden="true" /><span>This view reached its safety limit. Totals are a bounded operational snapshot, not a full export.</span></div>;
}

export function AdminLoading({ label, embedded = false }: { label: string; embedded?: boolean }) {
  return <div className={`${styles.loading} ${embedded ? styles.loadingEmbedded : ""}`} role="status">
    {embedded ? <div className={styles.skeletonStack} aria-hidden="true"><span /><span /><span /></div> : <span className={styles.spinner} aria-hidden="true" />}
    <strong>{label}</strong>
  </div>;
}

export function initials(value: string) { return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "A"; }
export function title(value: string) { return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
export function compactId(value: string) { return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-6)}` : value; }
export function number(value: number) { return new Intl.NumberFormat("en-NG").format(value); }
export function percent(value: number) { return `${Math.round(value * 100)}%`; }
export function nullablePercent(value: number | null) { return value === null ? "N/A" : percent(value); }
export function signedPercent(value: number | null) { return value === null ? "N/A" : `${value < 0 ? "−" : ""}${Math.abs(Math.round(value * 100))}%`; }
export function duration(value: number | null) { if (value === null) return "N/A"; const minutes = Math.round(value / 60_000); if (minutes < 60) return `${minutes}m`; const hours = Math.round(minutes / 60); if (hours < 48) return `${hours}h`; return `${Math.round(hours / 24)}d`; }
export function date(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "2-digit", month: "short", year: "numeric" }).format(timestamp); }
export function shortDate(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", timeZone: "UTC" }).format(timestamp); }
export function dateTime(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(timestamp); }
export function relative(timestamp: number) { const seconds = Math.round((timestamp - Date.now()) / 1000); const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" }); const abs = Math.abs(seconds); if (abs < 60) return formatter.format(seconds, "second"); if (abs < 3600) return formatter.format(Math.round(seconds / 60), "minute"); if (abs < 86400) return formatter.format(Math.round(seconds / 3600), "hour"); return formatter.format(Math.round(seconds / 86400), "day"); }
