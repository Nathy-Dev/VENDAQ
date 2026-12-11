import Brand from "./Brand";
import styles from "./FoundationWorkspace.module.css";

export default function Loader({ label = "Opening your workspace…" }: { label?: string }) {
  return (
    <main className={styles.gate}>
      <div className={styles.gateCard}>
        <Brand />
        <p className={styles.loadingLabel} role="status"><span className={styles.spinner} aria-hidden="true" />{label}</p>
      </div>
    </main>
  );
}
