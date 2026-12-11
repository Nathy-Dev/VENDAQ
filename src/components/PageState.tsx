import type { ReactNode } from "react";
import Link from "next/link";
import Brand from "./Brand";
import styles from "./FoundationWorkspace.module.css";

export function PageState({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <main className={styles.gate}><section className={styles.gateCard} aria-label={title}><Link href="/" aria-label="Pipelixr home"><Brand /></Link><h1>{title}</h1><p>{description}</p><div className={styles.actions}>{children}</div></section></main>;
}
