import type { Metadata } from "next";
import AccountEmailScreen from "@/components/AccountEmailScreen";

export const metadata: Metadata = { title: "Reset your password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function ResetPasswordPage() {
  return <AccountEmailScreen purpose="reset" />;
}
