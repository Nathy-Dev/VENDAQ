"use client";

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Check, CircleAlert, Info } from "lucide-react";
import styles from "./SettingsUI.module.css";

/* ── Card ────────────────────────────────────────────────── */

export function SettingsCard({
  title,
  description,
  icon: Icon,
  action,
  children,
  tone,
  titleTabIndex,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  children?: ReactNode;
  tone?: "danger";
  titleTabIndex?: number;
}) {
  return (
    <section className={styles.card} data-tone={tone}>
      <div className={styles.cardHead}>
        <div className={styles.cardHeadMain}>
          {Icon && <span className={styles.cardIcon} aria-hidden="true"><Icon size={16} /></span>}
          <div style={{ minWidth: 0 }}>
            <h2 className={styles.cardTitle} tabIndex={titleTabIndex}>{title}</h2>
            {description && <p className={styles.cardDesc}>{description}</p>}
          </div>
        </div>
        {action && <div className={styles.cardAction}>{action}</div>}
      </div>
      {children && <div className={styles.cardBody}>{children}</div>}
    </section>
  );
}

/* ── Embedded panel (onboarding) ───────────────────────────── */

export function SettingsPanel({
  embedded = false,
  title,
  description,
  icon: Icon,
  status,
  children,
  footer,
}: {
  embedded?: boolean;
  title: string;
  description?: string;
  icon?: LucideIcon;
  status?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  if (!embedded) {
    return <SettingsCard title={title} description={description} icon={Icon} action={status} titleTabIndex={-1}>
      <div className={styles.panelStack}>{children}</div>
      {footer}
    </SettingsCard>;
  }
  return (
    <section className={styles.embedded}>
      <div className={styles.embeddedHead}>
        {Icon && <span className={styles.embeddedIcon} aria-hidden="true"><Icon size={19} /></span>}
        <div className={styles.embeddedText}>
          <h2 className={styles.embeddedTitle} tabIndex={-1}>{title}</h2>
          {description && <p className={styles.embeddedDesc}>{description}</p>}
        </div>
        {status && <div className={styles.embeddedStatus}>{status}</div>}
      </div>
      {children && <div className={styles.embeddedBody}><div className={styles.panelStack}>{children}</div></div>}
      {footer && <div className={styles.cardFooter}>{footer}</div>}
    </section>
  );
}

/* ── Row ─────────────────────────────────────────────────── */

export function SettingsRow({
  title,
  description,
  control,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      {(title || description) && (
        <div className={styles.rowMain}>
          {title && <p className={styles.rowTitle}>{title}</p>}
          {description && <p className={styles.rowDesc}>{description}</p>}
        </div>
      )}
      {control && <div className={styles.rowControl}>{control}</div>}
      {children}
    </div>
  );
}

/* ── Switch ──────────────────────────────────────────────── */

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  describedBy,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className={styles.switch}
      data-on={checked}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.switchThumb} aria-hidden="true" />
    </button>
  );
}

/* ── Note ────────────────────────────────────────────────── */

export function SettingsNote({
  children,
  tone = "info",
  icon,
}: {
  children: ReactNode;
  tone?: "info" | "warning" | "danger";
  icon?: LucideIcon;
}) {
  const Icon = icon ?? (tone === "danger" || tone === "warning" ? CircleAlert : Info);
  return (
    <div className={styles.note} data-tone={tone === "info" ? undefined : tone} role={tone === "danger" ? "alert" : undefined}>
      <Icon size={16} aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

/* ── Empty ───────────────────────────────────────────────── */

export function SettingsEmpty({ icon: Icon, title, description }: { icon?: LucideIcon; title: string; description?: string }) {
  return (
    <div className={styles.empty}>
      {Icon && <Icon size={22} aria-hidden="true" />}
      <strong>{title}</strong>
      {description && <p>{description}</p>}
    </div>
  );
}

/* ── Pills ───────────────────────────────────────────────── */

export function SettingsPill({ children, tone = "neutral", dot = false }: { children: ReactNode; tone?: "neutral" | "positive" | "warning" | "danger"; dot?: boolean }) {
  return (
    <span className={styles.pill} data-tone={tone === "neutral" ? undefined : tone}>
      {dot && <span className={styles.pillDot} aria-hidden="true" />}
      {children}
    </span>
  );
}

/* ── Inline feedback ─────────────────────────────────────── */

export type SettingsMessage = { text: string; error?: boolean } | null;

export function SettingsFeedback({ feedback }: { feedback: SettingsMessage }) {
  if (!feedback) return null;
  const Icon = feedback.error ? CircleAlert : Check;
  return (
    <SettingsNote tone={feedback.error ? "danger" : "info"} icon={Icon}>
      {feedback.text}
    </SettingsNote>
  );
}

export { styles as settingsStyles };
