import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Connect WhatsApp" };

export default function ConnectPage() {
  return <FoundationWorkspace screen="connect" />;
}
