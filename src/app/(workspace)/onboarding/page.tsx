import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function OnboardingPage() {
  return <FoundationWorkspace screen="setup" />;
}
