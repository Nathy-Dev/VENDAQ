import type { Metadata } from "next";
import AdminConsole from "@/components/admin/AdminConsole";

export const metadata: Metadata = {
  title: "Admin Console",
  description: "Pipelixr operations, customers, and revenue administration.",
};

export default function AdminPage() {
  return <AdminConsole />;
}
