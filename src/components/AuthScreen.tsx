"use client";

import { useEffect, useId, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Eye, EyeOff, MessageCircle, Check, CircleAlert } from "lucide-react";
import { accountEmail } from "@/lib/account-email-client";
import Brand from "./Brand";
import styles from "../app/Auth.module.css";

export default function AuthScreen({ mode, destination = "/dashboard", googleEnabled = false, signInFailed = false }: { mode: "login" | "signup"; destination?: string; googleEnabled?: boolean; signInFailed?: boolean }) {
  const signup = mode === "signup";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState<"credentials" | "google" | null>(null);
  const [error, setError] = useState(signInFailed ? "We couldn’t finish signing you in. Try again or use your email." : "");
  const [emailRequested, setEmailRequested] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const errorId = `${id}-error`;

  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy("credentials");
    setEmailRequested(false);
    try {
      const address = email.trim().toLowerCase();
      if (signup) {
        await accountEmail({ operation: "request", purpose: "signup", email: address });
        setEmailRequested(true);
        return;
      }
      const result = await signIn("credentials", { email: address, password, redirect: false, redirectTo: destination });
      if (!result?.ok || result.error) setError("We couldn't sign you in. Check your details, reset your password, or try again shortly.");
      else window.location.replace(destination);
    } catch { setError(signup ? "We couldn't process the request. Please try again shortly." : "Sign-in is temporarily unavailable. Please try again shortly."); }
    finally { setBusy(null); }
  }

  async function google() {
    if (busy) return;
    setBusy("google"); setError("");
    try { await signIn("google", { redirectTo: destination }); }
    catch { setError("Google sign-in is unavailable. Please use your email instead."); setBusy(null); }
  }

  return (
    <div className={styles.authPage}>
      <a href="#auth-form" className="skip-link">{signup ? "Skip to signup form" : "Skip to sign-in form"}</a>
      <header className={styles.topbar}><Link href="/" aria-label="Pipelixr home"><Brand /></Link><Link href="/" className={styles.backLink}><ArrowLeft size={14} aria-hidden="true" />Back to home</Link></header>
      <main className={styles.authLayout}>
        <aside className={styles.story} aria-label="About your workspace">
          <span className={styles.eyebrow}>A little more clarity. Every day.</span>
          <h2>Less noise.<br />More follow-through.</h2>
          <p>Your conversations, next steps, and orders. Together in a workspace that stays out of your way.</p>
          <div className={styles.storyPreview} aria-hidden="true"><div className={styles.previewHeading}><MessageCircle size={19} strokeWidth={1.7} /><strong>Everything in its place.</strong></div><div className={styles.previewRow}><span>01</span><div><strong>Keep the conversation close</strong><p>A clean inbox for the details that matter.</p></div></div><div className={styles.previewRow}><span>02</span><div><strong>Know your next step</strong><p>Review a draft. Send it yourself.</p></div></div><div className={styles.previewRow}><Check size={17} /><div><strong>Record the outcome</strong><p>Real orders. Clearly recorded.</p></div></div></div>
          <p className={styles.storyNote}>Built for the way you already sell. Not another noisy dashboard.</p>
        </aside>
        <div className={styles.formColumn}>
          <section id="auth-form" tabIndex={-1} className={styles.card} aria-labelledby={`${id}-title`}>
            <div className={styles.header}><span className={styles.eyebrow}>{signup ? "Your next chapter" : "Right where you left off"}</span><h1 id={`${id}-title`}>{signup ? "Make room for better work." : "Welcome back."}</h1><p>{signup ? "Create an account to organize your WhatsApp business." : "Sign in to your Pipelixr workspace."}</p></div>
            {googleEnabled && <><button type="button" disabled={busy !== null} onClick={() => void google()} className={styles.googleBtn}><span className={styles.googleMark} aria-hidden="true">G</span>{busy === "google" ? "Opening Google…" : "Continue with Google"}</button>
            <div className={styles.divider}><span>or use your email</span></div></>}
            <form onSubmit={(event) => void submit(event)} className={styles.form} aria-busy={busy === "credentials"}>
              <div className={styles.inputGroup}><label htmlFor={`${id}-email`}>Email</label><input id={`${id}-email`} name="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" required maxLength={254} disabled={busy !== null} value={email} onChange={(event) => setEmail(event.target.value)} className={styles.input} /></div>
              {!signup && <div className={styles.inputGroup}><label htmlFor={`${id}-password`}>Password</label><div className={styles.passwordWrapper}><input id={`${id}-password`} name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Your password" required disabled={busy !== null} value={password} onChange={(event) => setPassword(event.target.value)} className={styles.input} /><button type="button" className={styles.passwordToggle} disabled={busy !== null} onClick={() => setShowPassword((current) => !current)} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>{showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}</button></div><Link href="/reset-password">Forgot your password or need to verify your email?</Link></div>}
              {emailRequested && <p className={styles.formNote} role="status">If this email can be used to create an account, you’ll receive a link from verify@pipelixr.com. Open it to verify your email and choose a password. Check your spam folder if it doesn’t arrive.</p>}
              {error && <div ref={errorRef} id={errorId} className={styles.error} role="alert" tabIndex={-1}><CircleAlert size={15} aria-hidden="true" /><div>{error}</div></div>}
              <button type="submit" disabled={busy !== null} className={styles.submitBtn}>{busy === "credentials" ? <><span className={styles.spinner} aria-hidden="true" />{signup ? "Sending request…" : "Signing in…"}</> : <>{signup ? (emailRequested ? "Resend verification link" : "Send verification link") : "Sign in"}<ArrowRight size={15} aria-hidden="true" /></>}</button>
            </form>
            {signup && <p className={styles.formNote}>Connecting WhatsApp is a separate, optional step. Review the unofficial-provider risks before pairing a number. Before using the workspace you will be asked to accept the <Link href="/legal/terms" target="_blank">Terms</Link>, <Link href="/legal/privacy" target="_blank">Privacy Notice</Link>, <Link href="/legal/acceptable-use" target="_blank">Acceptable Use Policy</Link>, and <Link href="/legal/dpa" target="_blank">DPA</Link>.</p>}
          </section>
          <p className={styles.footer}>{signup ? "Already have an account?" : "New to Pipelixr?"}<Link href={signup ? "/login" : "/signup"}>{signup ? "Sign in" : "Create an account"}</Link></p>
        </div>
      </main>
      <footer className={styles.pageFooter}><span>Pipelixr</span><span><Link href="/legal/terms">Terms</Link> · <Link href="/legal/privacy">Privacy</Link> · <Link href="/legal/billing">Billing</Link></span></footer>
    </div>
  );
}
