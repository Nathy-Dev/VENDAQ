import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return <WorkspaceRoute screen="overview" />;
}
