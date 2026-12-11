import type { ReactNode } from "react";
import { ConvexClientProvider } from "@/components/ConvexClientProvider";
import FoundationGate from "@/components/FoundationGate";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <ConvexClientProvider><FoundationGate>{children}</FoundationGate></ConvexClientProvider>;
}
