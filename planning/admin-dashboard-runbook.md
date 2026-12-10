# Admin dashboard runbook

The production admin console is available at `/admin`. Overview, learning, operations, and billing are read-only; the businesses section also supports guarded account deletion.

## Access

Admin authorization is enforced inside every Convex admin query. The browser route is not the security boundary.

1. Find the exact Auth.js subject for each operator. Subjects use the existing canonical forms, such as `google:<provider-account-id>` or `credentials:<convex-user-id>`.
2. Set `ADMIN_USER_IDS` in the target Convex deployment to a comma-separated list of those subjects.
3. Set `ADMIN_TOTP_SECRETS` in the same Convex deployment. Use a JSON object such as `{"google:1234567890":"<OPERATOR_SECRET>","google:9876543210":"<OTHER_SECRET>"}`. Replace each placeholder with a separate randomly generated, 32-character uppercase base32 secret (letters A–Z and digits 2–7, no padding; generate from 20 random bytes). Transfer each secret privately to its own operator. Enroll it as a time-based code with six digits, a 30-second period, and SHA-1. Do not reuse the secrets across users or deployments, or store them in tickets or Git.
4. Leave `ADMIN_DELETE_USER_IDS` unset unless deletion is needed. If enabled, set it to a comma-separated subset of `ADMIN_USER_IDS` with at least two distinct operators.
5. Follow the [security rollout runbook](security-production-runbook.md). Sign in, open `/admin`, and enter the six-digit code from your authenticator. An admin sign-in lasts at most eight hours; after that the operator must sign in and verify again. If a device is lost, remove the operator's allowlist entry immediately, investigate, and enroll a new secret privately before restoring access.

If `ADMIN_USER_IDS` is absent or empty, the console fails closed for everyone. Removing a subject revokes its access on the next check. Changing an operator's authenticator secret invalidates earlier admin verification and pending deletion approvals for that operator.

## Data and safety

- The first deletion operator types the exact business name and requests deletion. A different deletion operator must review and approve the same workspace within 30 minutes. Both operators need an authenticator check from the last five minutes at their respective step.
- A paid workspace must pass Paystack cancellation before deletion starts. Once it starts, the workspace and automation are disabled and tenant records are removed in bounded background batches. If WhatsApp disconnection then fails, the workspace stays disabled for operator review.
- Account deletion removes the local user record for both credentials and Google sign-ins. It does not delete the account at Google.
- Dashboard sessions are bound to the local user record. After deletion, the old session no longer grants access, even if that Google account signs up again. Roll out the Convex functions and Next.js app together; existing sessions require a fresh sign-in once.
- After deploying the Convex functions and then the web app, existing Google users appear in `users` the next time they sign in with Google. Their workspace ownership does not change.
- Queries are bounded to protect production database reads. The UI shows a snapshot notice when a safety limit is reached.
- Customer message bodies, WhatsApp tokens, Paystack secrets, payment references, and provider credentials are never returned.
- The business CSV export is generated in the operator’s browser from the already authorized table data. Keep exports restricted to authorized staff.

## Verification

Before release, run:

```bash
npm run typecheck
npm test
npm run lint
npm run build
```

The authorization regression tests are in `tests/admin.test.ts`.
