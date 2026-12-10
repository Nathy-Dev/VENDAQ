import type { Metadata } from "next";
import AccountEmailScreen from "@/components/AccountEmailScreen";

export const metadata: Metadata = { title: "Verify your email", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function VerifyEmailPage() {
  return <AccountEmailScreen purpose="signup" />;
}
