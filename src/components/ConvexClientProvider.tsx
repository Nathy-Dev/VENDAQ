"use client";

import { ConvexProviderWithAuth, ConvexReactClient } from "convex/react";
import { ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { SessionProvider, useSession } from "next-auth/react";
import { WorkspaceAuthRecoveryContext } from "@/lib/workspace-auth-recovery";

const convex = new ConvexReactClient(
  process.env.NEXT_PUBLIC_CONVEX_URL || "https://unconfigured.invalid"
);

const TOKEN_REQUEST_TIMEOUT_MS = 8000;
const TOKEN_RETRY_DELAYS_MS = [600];
const INITIAL_RECOVERY_DELAY_MS = 2000;
const MAX_RECOVERY_DELAY_MS = 30000;

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <WorkspaceAuthRecoveryProvider>{children}</WorkspaceAuthRecoveryProvider>
    </SessionProvider>
  );
}

function WorkspaceAuthRecoveryProvider({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const attemptRef = useRef(0);
  const failures = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryTimer = useCallback(() => {
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const bumpAttempt = useCallback(() => {
    attemptRef.current += 1;
    setAttempt(attemptRef.current);
  }, []);

  const retry = useCallback(() => {
    clearRetryTimer();
    failures.current = 0;
    setExpired(false);
    bumpAttempt();
  }, [bumpAttempt, clearRetryTimer]);

  const reportTokenFailure = useCallback((sessionExpired: boolean) => {
    if (sessionExpired) {
      clearRetryTimer();
      setExpired(true);
      return;
    }
    if (retryTimer.current !== null) return;
    const delay = Math.min(MAX_RECOVERY_DELAY_MS, INITIAL_RECOVERY_DELAY_MS * 2 ** Math.min(failures.current, 4));
    failures.current += 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      bumpAttempt();
    }, delay);
  }, [bumpAttempt, clearRetryTimer]);

  const reportTokenSuccess = useCallback(() => {
    failures.current = 0;
    clearRetryTimer();
    setExpired(false);
  }, [clearRetryTimer]);

  const isCurrentAttempt = useCallback((value: number) => attemptRef.current === value, []);

  useEffect(() => () => {
    attemptRef.current += 1;
    clearRetryTimer();
  }, [clearRetryTimer]);

  const value = useMemo(
    () => ({ attempt, expired, retry, reportTokenFailure, reportTokenSuccess, isCurrentAttempt }),
    [attempt, expired, retry, reportTokenFailure, reportTokenSuccess, isCurrentAttempt],
  );

  return (
    <WorkspaceAuthRecoveryContext.Provider value={value}>
      <ConvexProviderWithAuth client={convex} useAuth={useConvexSession}>
        {children}
      </ConvexProviderWithAuth>
    </WorkspaceAuthRecoveryContext.Provider>
  );
}

function useConvexSession() {
  const { status, data } = useSession();
  const { attempt, isCurrentAttempt, reportTokenFailure, reportTokenSuccess } = useContext(WorkspaceAuthRecoveryContext);
  const subject = data?.user?.id;
  const fetchAccessToken = useCallback(async () => {
    if (status !== "authenticated" || !subject) return null;
    // Reading `attempt` changes this callback's identity after a recovery retry so Convex re-runs its auth handshake.
    const requestAttempt = attempt;
    const result = await requestConvexToken();
    if (!isCurrentAttempt(requestAttempt)) return null;
    if (result.token) {
      reportTokenSuccess();
      return result.token;
    }
    reportTokenFailure(result.expired);
    return null;
  }, [attempt, isCurrentAttempt, reportTokenFailure, reportTokenSuccess, status, subject]);
  return useMemo(() => ({ isLoading: status === "loading", isAuthenticated: status === "authenticated" && Boolean(subject), fetchAccessToken }), [status, subject, fetchAccessToken]);
}

type TokenResult = { token: string | null; expired: boolean };

async function requestConvexToken(): Promise<TokenResult> {
  for (let index = 0; index <= TOKEN_RETRY_DELAYS_MS.length; index += 1) {
    if (index > 0) await wait(TOKEN_RETRY_DELAYS_MS[index - 1]);
    const result = await requestConvexTokenOnce();
    if (result.token || result.expired) return result;
  }
  return { token: null, expired: false };
}

async function requestConvexTokenOnce(): Promise<TokenResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TOKEN_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch("/api/auth/convex-token", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status === 401) return { token: null, expired: true };
    if (!response.ok) return { token: null, expired: false };
    const result = await response.json() as { token?: unknown };
    return { token: typeof result.token === "string" && result.token ? result.token : null, expired: false };
  } catch {
    return { token: null, expired: false };
  } finally {
    clearTimeout(timeout);
  }
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
