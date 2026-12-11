import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  return <FoundationWorkspace screen="overview" />;
}
