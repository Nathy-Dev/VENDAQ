"use client";

import { useSession } from "next-auth/react";
import { useEffect, type ReactNode } from "react";
import Loader from "./Loader";

export default function HomeSessionGate({ children }: { children: ReactNode }) {
  const { status } = useSession();

  useEffect(() => {
    if (status === "authenticated") window.location.replace("/dashboard");
  }, [status]);

  return status === "authenticated" ? <Loader /> : children;
}
