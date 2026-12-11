"use client";

import Link from "next/link";
import { PageState } from "@/components/PageState";
import { buttonClass } from "@/components/dashboard-ui";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return <PageState title="We couldn’t load this page" description="Try again. If it still doesn’t open, go back home and reopen the page."><button type="button" onClick={retry} className={buttonClass.primary}>Try again</button><Link href="/" className={buttonClass.secondary}>Back to home</Link></PageState>;
}
