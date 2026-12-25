import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Billing" };

export default function BillingPage() {
  return <WorkspaceRoute screen="billing" />;
}
