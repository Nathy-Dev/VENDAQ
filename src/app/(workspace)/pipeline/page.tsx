import type { Metadata } from "next";
import FoundationWorkspace from "@/components/FoundationWorkspace";

export const metadata: Metadata = { title: "Inbox" };

export default function PipelinePage() {
  return <FoundationWorkspace screen="inbox" />;
}
