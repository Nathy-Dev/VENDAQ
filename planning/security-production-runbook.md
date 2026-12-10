# Production security rollout

This runbook describes a coordinated release of the Next.js app and Convex backend. It does not authorize a production deployment, secret rotation, or data cleanup. First confirm the exact target deployment serves the intended site. Rehearse on an isolated preview with synthetic data, separate credentials, and a team-controlled inbox.

## 1. Set up Resend

1. In Resend, add **`pipelixr.com`** under **Domains** (not `www.pipelixr.com`). At your DNS provider, add the exact sending records Resend gives you for SPF and DKIM. Confirm Resend shows the domain as **Verified** before continuing. Do not replace your existing inbound mail records. See [Resend domain setup](https://resend.com/docs/add-a-domain).
2. Under the verified domain's settings, keep **Click Tracking** and **Open Tracking** off for these account-security messages. The verification code is in the part of the link after `#`; click tracking must not rewrite that link. See [Resend tracking settings](https://resend.com/docs/dashboard/domains/tracking).
3. Create a **Sending access** API key restricted to `pipelixr.com`. In **Convex Dashboard → production deployment → Settings → Environment Variables**, set `RESEND_API_KEY` to that key. Do not put it in Vercel, a `NEXT_PUBLIC_` variable, or Git. The display name and address are fixed in code: **Pipelixr <verify@pipelixr.com>**. No sender variable or incoming mailbox is required to send. See [Resend key permissions](https://resend.com/docs/api-reference/api-keys/create-api-key) and [Convex environment variables](https://docs.convex.dev/production/environment-variables).

## 2. Check the production environment

| Where | Variable | Value or purpose |
| --- | --- | --- |
| Next.js and Convex | `AUTH_JWT_ISSUER` | `https://www.pipelixr.com` if this is the live site's canonical origin. Use the exact same HTTPS origin on both sides, without a trailing slash. This is also where account email links go. |
| Next.js | `AUTH_URL`, `NEXT_PUBLIC_SITE_URL` | The same canonical origin. Send any alternative hostname to the canonical one before sign-in. |
| Next.js | `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL` | The production deployment's API (`.convex.cloud`) and HTTP actions (`.convex.site`) URLs respectively. |
| Next.js server only | `AUTH_SECRET`, `AUTH_JWT_KEY_ID`, `AUTH_JWT_PRIVATE_KEY` | Keep the Auth.js secret and current signing-key ID and base64 PKCS#8 private key. Never paste the private key into Convex. Keep `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` for Google sign-in. |
| Convex | `AUTH_JWT_JWKS` | `https://www.pipelixr.com/api/auth/jwks` (or the equivalent URL for your chosen canonical origin). It serves the public key, not the private key. |
| Convex only | `SESSION_ENCRYPTION_KEYS`, `SESSION_ENCRYPTION_KEY_VERSION`, `IDENTITY_HASH_KEY` | Keep the versioned encryption keys and the separate identity-hash key in place. The encryption key protects temporary email links as well as provider secrets. Do not casually replace the identity-hash key: existing contact identities and suppression records depend on it. |
| Next.js server, non-Vercel only | `AUTH_TRUSTED_IP_HEADER` | Name of a header set to exactly one client IP by your trusted reverse proxy. It must strip any incoming value and overwrite it. Prevent direct access around that proxy. Vercel uses its managed `x-vercel-forwarded-for` header automatically; verify that it contains the client IP for your deployment architecture. |
| Convex | `ADMIN_USER_IDS`, `ADMIN_TOTP_SECRETS` | Exact operator subjects and a unique authenticator secret for each operator. Set `ADMIN_DELETE_USER_IDS` only if needed; deletion requires two members of this subset. See the [admin runbook](admin-dashboard-runbook.md). |

Replace `FOUNDATION_AUTH_GLOBAL_LIMIT` with the optional `FOUNDATION_AUTH_SOURCE_LIMIT` (default `40` attempts per source and operation). `FOUNDATION_AUTH_WINDOW_MS` defaults to `900000` (15 minutes), and `FOUNDATION_AUTH_ACCOUNT_LIMIT` defaults to `10` attempts per source and target. Login also has a separate per-account ceiling across sources. Signup, login, and password recovery do not share their counters.

## 3. Rehearse and cut over

1. Test on one matching HTTPS preview origin. Verify a new password account cannot sign in before using its email link, the link works only once and expires within 30 minutes, and reset signs out other browsers. Confirm Google sign-in still opens the same workspace. Register the staged origin's `/api/auth/callback/google` with its Google OAuth client if testing Google.
2. Check that real mail reaches the controlled inbox as **Pipelixr <verify@pipelixr.com>**. Test the styled button and plain-text link. Create no accounts in production until the preview succeeds. Verify admin login, seller separation, and the two-person deletion flow with throwaway preview workspaces. Check both WhatsApp provider setup paths and a Paystack test-mode renewal where applicable.
3. Announce that everyone must sign in again. Existing Google accounts continue through **Continue with Google**. Older password accounts without a verified email must open **Forgot your password or need to verify your email?**, follow the email link, and enter their **current password** before choosing a new one. This preserves the existing workspace and stops a reassigned inbox from taking it over. If a user lacks their old password or inbox access, use a reviewed account-ownership support process; never ask for their password or mark an email verified based on a support message.
4. Set the production variables first. Approve a release window and deploy the new Convex functions, then the matching Next.js app without delay. The old frontend cannot use the new session checks; do not leave the two releases mismatched. Smoke-test sign-in, email delivery, admin access, and one pilot seller workspace before announcing completion. Do not roll back to unsecured session checks or obsolete endpoints to fix a configuration problem.

## 4. Clean up older data and keys

1. Take an access-controlled backup. Identify and retire any separately hosted legacy worker. Revoke or rotate credentials previously used by removed components or stored in old connection records; scrubbed values may still exist in old backups, source history, or build artifacts. Confirm any live connections are re-keyed before revoking their keys. Keep necessary encryption key versions available until active encrypted records are migrated and older account links expire.
2. Rehearse `migrations:scrubLegacyCredentials` with `{"dryRun":true}`. This counts old connection details and pairing credentials without changing them. Repeat with each returned `cursor` until `complete` is true. Confirm affected workspaces will not need these old values to reconnect.
3. Rehearse `migrations:scrubOldSecurityData` with `{"dryRun":true,"scope":"contactAliases"}`. Repeat separately for `paymentProofs`, `customerMemories`, `conversations`, `accounts`, `sessions`, and `verificationTokens`, each with its own cursor. These passes handle leftover deleted-contact aliases, older receipt matches, memory approvals, AI thread titles, and credentials left by retired sign-in code. The last three scopes do not remove current users or browser sessions.
4. Review counts and results against the preview. With explicit production approval, repeat in production, dry-run first and then with `dryRun: false`, starting each pass without a cursor. Follow any scheduled deletion jobs through completion. Keep cleanup evidence and backups restricted and on your retention schedule.

## 5. Monitor

- `account_email_delivery_failed` or `account_email_request_failed`: check the new key, domain verification, canonical origin and encryption settings; inspect Resend's delivery and bounce status. A generic confirmation on screen does not mean Resend accepted or delivered the email.
- `auth_rate_limit_reached`: investigate traffic spikes and proxy configuration without logging email addresses, IP addresses, or passwords. Check `session_revocation_failed` separately in Next.js; treat it as a sign-out failure requiring investigation.
- Keep receipt screenshots in manual review until a trusted order integration can bind them to a confirmed transaction. Follow the [billing runbook](billing-production-runbook.md) for subscription exceptions.
