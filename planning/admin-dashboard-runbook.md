# Admin dashboard runbook

The admin console is available at `/admin`. Overview and Learning are read-only. Billing manages commercial settings and customer payments. Operations supports seller replies, and Businesses supports guarded account deletion.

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
- An open checkout must be reconciled, and a paid workspace that can still renew must pass Paystack cancellation before deletion starts, even if its access has expired. Once deletion starts, the workspace and automation are disabled and tenant records are removed in bounded background batches. If WhatsApp disconnection then fails, the workspace stays disabled for operator review.
- Account deletion removes the local user record for both credentials and Google sign-ins. It does not delete the account at Google.
- Dashboard sessions are bound to the local user record. After deletion, the old session no longer grants access, even if that Google account signs up again. Roll out the Convex functions and Next.js app together; existing sessions require a fresh sign-in once.
- After deploying the Convex functions and then the web app, existing Google users appear in `users` the next time they sign in with Google. Their workspace ownership does not change.
- Queries are bounded to protect production database reads. The UI shows a snapshot notice when a safety limit is reached.
- Customer message bodies, WhatsApp tokens, Paystack secrets, cancellation tokens, and card details are not returned. Payment references are visible only where needed in the verified billing console and to the seller who owns the payment. Treat references and operator notes as confidential.
- The business CSV export is generated in the operator’s browser from the already authorized table data. Keep exports restricted to authorized staff.

## Billing controls

Start at `/admin/billing`:

| To do this | Open |
| --- | --- |
| See billing health and open a business that needs attention | **Overview** |
| Change what new customers pay, what a plan includes, or the wording shown under **What this plan sells** | **Plans & prices** |
| Find a code, create a discount, pause or resume it, or edit its expiry and usage limit | **Coupons** |
| Find a business, extend access, stop a renewal, or send a card-update email | **Customer billing** |
| Check a payment, refund it, review an exception, or check a dispute | **Payments & refunds** |
| Change trial length, trial allowance, time to pay, or billing contact; pause new checkout | **Billing rules** |
| See who made a change and when | **Change history** |

Check the review message before saving. Refunds and stopping a renewal need an authenticator check from the last five minutes. Confirm the outcome before contacting a customer. A refund does not cancel a subscription; stopping renewal does not issue a refund. Use the [billing runbook](billing-production-runbook.md) for uncertain payments and processor-only workflows.

## Seller support and reporting

1. Open **Operations → Support requests** and review **Open** and **Investigating** during the staffed shift. Use **Load more** where available; the top-level operational cards are bounded summaries, not the complete queue.
2. Confirm the workspace, topic and severity. Assign a named owner in the operations register. Publish a short seller-visible update when investigation starts, and resolve only when the outcome and next steps are clear. The seller sees the latest update in **Settings → Support**. No email notification or dedicated support-only role is provided.
3. For billing, reconcile through the [billing runbook](billing-production-runbook.md). Don't request passwords, payment-card data, provider credentials or customer conversations. Escalate privacy-rights requests to the privacy lead and keep any full export in the secure workflow described in the [privacy runbook](privacy-rights-dsar-runbook.md).
4. Treat MRR as a snapshot estimate. Collected platform charges are not bank settlements, and seller outcomes are not platform subscription revenue. Use the date selector and truncation notices when interpreting the overview; reconcile financial reports using processor and bank records.

## Verification

Before release, set `NEXT_PUBLIC_CONVEX_URL` to `https://local-audit.invalid` in the build environment and run:

```bash
npm run typecheck
npm test
npm run lint
npm run build
npm run test:browser
```

Authorization and billing regressions are in `tests/admin.test.ts`, `tests/support.test.ts`, and `tests/billing-admin.test.ts`. The browser smoke tests signed-out access and selected admin and seller billing workflows with fixtures. Rehearse the real sign-in and operator handoff on preview before launch.
