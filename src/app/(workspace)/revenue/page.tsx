import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Sales actions" };

export default function RevenuePage() {
  return <FoundationWorkspace screen="actions" />;
}
