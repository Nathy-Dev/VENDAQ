import type { Metadata } from "next";
import { redirect } from "next/navigation";
import AuthScreen from "@/components/AuthScreen";
import { workspaceDestination } from "@/lib/workspace-ui";
import { auth, googleSignInEnabled } from "../../../auth";

export const metadata: Metadata = {
  title: "Log In",
  description: "Sign in to your Pipelixr workspace to manage WhatsApp leads, follow-ups, and sales.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; callbackUrl?: string | string[]; error?: string | string[] }> }) {
  const { next, callbackUrl, error } = await searchParams;
  const requested = next ?? callbackUrl;
  const destination = workspaceDestination(typeof requested === "string" ? requested : undefined);
  if (!error && (await auth())?.user?.id) redirect(destination);
  return <AuthScreen mode="login" destination={destination} googleEnabled={googleSignInEnabled} signInFailed={Boolean(error)} />;
}
