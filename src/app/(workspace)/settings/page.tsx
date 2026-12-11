import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return <FoundationWorkspace screen="settings" />;
}
