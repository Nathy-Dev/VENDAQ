"use client";

import { Component, type ReactNode, useCallback, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import { useConvexAuth } from "convex/react";
import { workspaceDestination } from "@/lib/workspace-ui";
import { useWorkspaceAuthRecovery } from "@/lib/workspace-auth-recovery";
import DocumentLink from "./DocumentLink";
import Loader from "./Loader";
import { buttonClass } from "./dashboard-ui";
import LegalAcceptanceGate from "./LegalAcceptanceGate";
import { PageState } from "./PageState";

const CONNECTION_TIMEOUT_MS = 12000;
const RECOVERY_RETRY_INTERVAL_MS = 10000;

export default function FoundationGate({ children }: { children: ReactNode }) {
  return <FoundationErrorBoundary><FoundationAccess>{children}</FoundationAccess></FoundationErrorBoundary>;
}

function FoundationAccess({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const { status, data: session } = useSession();
  const { isAuthenticated } = useConvexAuth();
  const { expired } = useWorkspaceAuthRecovery();
  const loginHref = `/login?${new URLSearchParams({ next: workspaceDestination(query ? `${pathname}?${query}` : pathname) })}`;

  if (status === "unauthenticated") return <PageState title="Sign in to your workspace" description="Sign in to return to the page you were opening."><DocumentLink href={loginHref} className={buttonClass.primary}>Sign in</DocumentLink><DocumentLink href="/" className={buttonClass.secondary}>Back to home</DocumentLink></PageState>;
  if (status === "authenticated" && !session?.user?.id) return <PageState title="Please sign in again" description="Your session needs to be renewed to securely open this workspace."><button type="button" className={buttonClass.primary} onClick={() => void signOut({ redirectTo: loginHref })}>Sign in again</button></PageState>;
  if (status === "authenticated" && expired) return <SessionExpired loginHref={loginHref} />;
  if (status === "loading" || !isAuthenticated) return <SecureConnectionPending loginHref={loginHref} sessionLoading={status === "loading"} />;
  return <LegalAcceptanceGate>{children}</LegalAcceptanceGate>;
}

function SessionExpired({ loginHref }: { loginHref: string }) {
  const { retry } = useWorkspaceAuthRecovery();
  return <PageState title="Please sign in again" description="Your session needs to be renewed to securely open this workspace.">
    <button type="button" className={buttonClass.primary} onClick={() => void signOut({ redirectTo: loginHref })}>Sign in again</button>
    <button type="button" className={buttonClass.secondary} onClick={retry}>Try again</button>
  </PageState>;
}

function SecureConnectionPending({ loginHref, sessionLoading }: { loginHref: string; sessionLoading: boolean }) {
  const { retry } = useWorkspaceAuthRecovery();
  const [timedOut, setTimedOut] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (timedOut) return;
    const timer = setTimeout(() => setTimedOut(true), CONNECTION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [attempt, timedOut]);

  const reconnect = useCallback(() => {
    if (sessionLoading) {
      window.location.reload();
      return;
    }
    retry();
  }, [retry, sessionLoading]);

  useEffect(() => {
    if (!timedOut) return;
    const handleOnline = () => reconnect();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") reconnect();
    };
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", handleVisibility);
    const interval = sessionLoading ? null : setInterval(reconnect, RECOVERY_RETRY_INTERVAL_MS);
    return () => {
      if (interval) clearInterval(interval);
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [reconnect, sessionLoading, timedOut]);

  const tryAgain = () => {
    if (sessionLoading) {
      window.location.reload();
      return;
    }
    retry();
    setTimedOut(false);
    setAttempt((value) => value + 1);
  };

  return timedOut ? <PageState title="Workspace connection unavailable" description="We couldn’t open a secure connection. Check your internet connection, then try again or sign in again."><button type="button" className={buttonClass.primary} onClick={tryAgain}>Try again</button><button type="button" className={buttonClass.secondary} onClick={() => void signOut({ redirectTo: loginHref })}>Sign in again</button></PageState> : <Loader label="Opening your secure workspace…" />;
}

// Do not expose server error payloads, identifiers, or configuration values in UI.
class FoundationErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <PageState title="Workspace unavailable" description="We couldn’t load your workspace. Try again, or contact support if the issue continues."><button type="button" className={buttonClass.primary} onClick={() => window.location.reload()}>Retry connection</button><DocumentLink href="/" className={buttonClass.secondary}>Back to home</DocumentLink></PageState>;
    return this.props.children;
  }
}
