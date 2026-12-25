"use client";

import type { Workspace } from "@/types/workspace";
import { ProfilePanel } from "./WorkspaceAccount";

export default function WorkspaceProfile({ workspace }: { workspace: Workspace }) {
  return <ProfilePanel workspace={workspace} />;
}
