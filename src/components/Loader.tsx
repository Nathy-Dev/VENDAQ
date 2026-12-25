import { WorkspaceShellSkeleton } from "./Skeleton";

export default function Loader({ label = "Opening your workspace…" }: { label?: string }) {
  return <WorkspaceShellSkeleton label={label} />;
}
