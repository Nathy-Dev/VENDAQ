import Link from "next/link";
import { PageState } from "@/components/PageState";
import { buttonClass } from "@/components/dashboard-ui";

export default function NotFound() {
  return <PageState title="Page not found" description="This link may be outdated, or the page may have moved."><Link href="/" className={buttonClass.primary}>Back to home</Link><Link href="/dashboard" className={buttonClass.secondary}>Open workspace</Link></PageState>;
}
