"use client";

import { useQuery } from "convex/react";
import { CalendarDays } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Pill } from "./dashboard-ui";
import styles from "./FoundationWorkspace.module.css";

function label(at: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

export default function ConversationAppointments({ businessId, customerId, timezone }: { businessId: Id<"businesses">; customerId: Id<"customers">; timezone: string }) {
  const appointments = useQuery(api.appointments.forCustomer, { businessId, customerId });
  if (!appointments?.length) return null;
  return <section className={styles.detailsSection}>
    <div className={styles.detailsSectionHead}><h3><CalendarDays size={14} />Appointments</h3></div>
    <ul className={styles.detailList}>{appointments.map((appointment) => <li key={appointment.id}>
      <div className={styles.detailItemMain}>
        <strong>{appointment.serviceName}</strong>
        <span>{label(appointment.startAt, timezone)}</span>
      </div>
      <Pill tone={appointment.state === "confirmed" ? "positive" : appointment.state === "pending_approval" ? "neutral" : "neutral"}>{appointment.state === "pending_approval" ? "Awaiting approval" : appointment.state === "confirmed" ? "Confirmed" : appointment.state.replaceAll("_", " ")}</Pill>
    </li>)}</ul>
  </section>;
}
