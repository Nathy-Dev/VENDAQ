import type { Metadata } from "next";
import WorkspaceOnboardingRoute from "@/components/WorkspaceOnboardingRoute";

export const metadata: Metadata = { title: "Connect WhatsApp" };

export default function ConnectPage() {
  return <WorkspaceOnboardingRoute />;
}
