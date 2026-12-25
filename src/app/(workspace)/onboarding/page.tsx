import type { Metadata } from "next";
import WorkspaceOnboardingRoute from "@/components/WorkspaceOnboardingRoute";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function OnboardingPage() {
  return <WorkspaceOnboardingRoute />;
}
