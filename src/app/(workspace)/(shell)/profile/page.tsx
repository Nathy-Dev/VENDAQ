import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return <WorkspaceRoute screen="profile" />;
}
