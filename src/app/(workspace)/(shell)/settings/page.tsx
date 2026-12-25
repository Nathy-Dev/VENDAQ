import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return <WorkspaceRoute screen="settings" />;
}
