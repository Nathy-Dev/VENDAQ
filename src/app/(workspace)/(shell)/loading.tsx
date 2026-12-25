import { WorkspacePageSkeleton } from "@/components/Skeleton";

export default function ShellLoading() {
  return (
    <div role="status" aria-label="Loading page">
      <span className="sr-only">Loading page</span>
      <WorkspacePageSkeleton />
    </div>
  );
}
