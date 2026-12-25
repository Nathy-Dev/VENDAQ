"use client";

import { createContext, useContext } from "react";

export type WorkspaceAuthRecovery = {
  attempt: number;
  expired: boolean;
  retry: () => void;
  reportTokenFailure: (sessionExpired: boolean) => void;
  reportTokenSuccess: () => void;
  isCurrentAttempt: (attempt: number) => boolean;
};

const noop = () => undefined;

export const WorkspaceAuthRecoveryContext = createContext<WorkspaceAuthRecovery>({
  attempt: 0,
  expired: false,
  retry: noop,
  reportTokenFailure: noop,
  reportTokenSuccess: noop,
  isCurrentAttempt: () => true,
});

export function useWorkspaceAuthRecovery() {
  return useContext(WorkspaceAuthRecoveryContext);
}
