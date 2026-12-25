import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Sales actions" };

export default function RevenuePage() {
  return <WorkspaceRoute screen="actions" />;
}
