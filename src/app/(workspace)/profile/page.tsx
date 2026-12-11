import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return <FoundationWorkspace screen="profile" />;
}
