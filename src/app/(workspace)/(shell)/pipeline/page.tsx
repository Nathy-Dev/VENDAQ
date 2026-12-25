import type { Metadata } from "next";
import WorkspaceRoute from "@/components/WorkspaceRoute";

export const metadata: Metadata = { title: "Inbox" };

export default function PipelinePage() {
  return <WorkspaceRoute screen="inbox" />;
}
