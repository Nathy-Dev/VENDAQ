"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { accountEmail } from "@/lib/account-email-client";
import Brand from "./Brand";
import styles from "../app/Auth.module.css";

function readEmailToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
}

function subscribeToFragment(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function serverToken() { return null; }

export default function AccountEmailScreen({ purpose }: { purpose: "signup" | "reset" }) {
  const signup = purpose === "signup";
  const fragmentToken = useSyncExternalStore(subscribeToFragment, readEmailToken, serverToken);
  const [discardedToken, setDiscardedToken] = useState<string | null>(null);
  const token = fragmentToken === discardedToken ? "" : fragmentToken;
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [complete, setComplete] = useState(false);
  const [requiresCurrent, setRequiresCurrent] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const form = new FormData(event.currentTarget);
    if (token && (password.length < 12 || new TextEncoder().encode(password).byteLength > 72 || password !== confirmation)) {
      setError("Use at least 12 characters (at most 72 bytes) and enter the same password twice.");
      return;
    }
    setBusy(true);
    try {
      if (!token) {
        await accountEmail({ operation: "request", purpose, email: String(form.get("email") ?? "").trim() });
        setSent(true);
        return;
      }
      const status = await accountEmail({ operation: "complete", purpose, token, password, name: String(form.get("name") ?? ""), currentPassword: String(form.get("currentPassword") ?? "") });
      if (status === "complete") {
        window.history.replaceState(null, "", window.location.pathname);
        setPassword("");
        setConfirmation("");
        setComplete(true);
      } else if (status === "current_password_required") {
        setError(requiresCurrent ? "The current password wasn’t accepted. Try again or contact support." : "For older accounts, enter your current password to safely verify your email.");
        setRequiresCurrent(true);
      } else setError("This link is invalid, expired, or has already been used. Request a new one to continue.");
    } catch { setError("We couldn’t complete the request. Please try again shortly."); }
    finally { setBusy(false); }
  }

  return <div className={styles.authPage}>
    <header className={styles.topbar}><Link href="/" aria-label="Pipelixr home"><Brand /></Link><Link href="/login" className={styles.backLink}>Back to sign in</Link></header>
    <main className={styles.formColumn}>
      <section className={styles.card} aria-labelledby="account-email-title">
        <div className={styles.header}><span className={styles.eyebrow}>Account security</span><h1 id="account-email-title">{complete ? (signup ? "Email verified" : "Password updated") : signup ? "Verify your email" : "Reset your password"}</h1><p>{complete ? "Sign in with your new password to open your Pipelixr workspace." : token ? "Choose a password for your Pipelixr workspace." : signup ? "Use the link from your Pipelixr email to finish creating your account." : "Enter your email and we’ll send you a secure recovery link if your account uses a password."}</p></div>
        {complete ? <Link href="/login" className={styles.submitBtn}>Continue to sign in</Link> : fragmentToken === null ? null : signup && !token ? <Link href="/signup">Request a verification link</Link> : <form className={styles.form} onSubmit={(event) => void submit(event)} aria-busy={busy}>
          {!token && <label className={styles.inputGroup}>Email<input className={styles.input} name="email" type="email" autoComplete="email" required maxLength={254} /></label>}
          {token && <>
            {signup && <label className={styles.inputGroup}>Your name<input className={styles.input} name="name" autoComplete="name" required minLength={2} maxLength={100} /></label>}
            {requiresCurrent && <label className={styles.inputGroup}>Current password<input className={styles.input} name="currentPassword" type="password" autoComplete="current-password" required /></label>}
            <label className={styles.inputGroup}>New password<input className={styles.input} type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby="account-password-hint" /></label>
            <p className={styles.fieldHint} id="account-password-hint">At least 12 characters. Maximum 72 bytes.</p>
            <label className={styles.inputGroup}>Confirm password<input className={styles.input} type="password" autoComplete="new-password" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
          </>}
          {error && <p className={styles.error} role="alert">{error}</p>}
          {sent && <p className={styles.formNote} role="status">If that address is eligible, a recovery link will arrive from verify@pipelixr.com. Check your spam folder if you don’t see it.</p>}
          <button className={styles.submitBtn} disabled={busy}>{busy ? "Please wait…" : token ? (signup ? "Verify email and set password" : "Update password") : "Send recovery link"}</button>
          {token && !signup && <button type="button" className={styles.backLink} onClick={() => { window.history.replaceState(null, "", window.location.pathname); setDiscardedToken(token); setError(""); setRequiresCurrent(false); setPassword(""); setConfirmation(""); }}>Request a new link</button>}
          {token && signup && <Link href="/signup">Request a new link</Link>}
        </form>}
      </section>
    </main>
  </div>;
}
