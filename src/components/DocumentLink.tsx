"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

type Props = Omit<ComponentProps<typeof Link>, "href" | "onNavigate" | "prefetch"> & { href: string };

export default function DocumentLink({ href, ...props }: Props) {
  return <Link {...props} href={href} prefetch={false} onNavigate={(event) => {
    event.preventDefault();
    window.location.assign(href);
  }} />;
}
