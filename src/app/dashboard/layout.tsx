import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Your Pipelixr workspace for WhatsApp sales, leads, and follow-ups.",
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return children;
}
