import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Billing" };

export default function BillingPage() {
  return <FoundationWorkspace screen="billing" />;
}
