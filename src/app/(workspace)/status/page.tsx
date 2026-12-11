import type { Metadata } from "next";
import Link from "next/link";
import { PageState } from "@/components/PageState";
import { buttonClass } from "@/components/dashboard-ui";

export const metadata: Metadata = { title: "WhatsApp Status" };

export default function StatusPage() {
  return <PageState title="Status insights aren’t available yet" description="Your inbox and sales actions are available now. Pipelixr does not collect Status viewers or contact them."><Link href="/pipeline" className={buttonClass.primary}>Open inbox</Link><Link href="/dashboard" className={buttonClass.secondary}>Back to dashboard</Link></PageState>;
}
