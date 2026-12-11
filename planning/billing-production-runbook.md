# Billing production runbook

This runbook activates the Paystack subscription system after the [release gates](production-readiness-audit.md#release-gates) pass. It does not authorize a production change by itself. Identify the exact Convex production deployment, take a backup, and obtain fresh approval before every production environment, migration, or deploy command.

## Commercial model

| Plan | Monthly | Annual | AI-assisted customer chats | Automation | Enabled groups |
| --- | ---: | ---: | ---: | --- | ---: |
| Starter | NGN 9,900 | NGN 99,000 | 300 | No | 0 |
| Growth | NGN 24,900 | NGN 249,000 | 1,500 | Yes | 5 |
| Scale | From NGN 59,900 | Contract | 5,000 baseline | Yes | 25 baseline |

New businesses receive one 14-day Growth trial capped at 100 AI-assisted customer chats. A chat is counted once per allowance period when Pipelixr first generates an AI draft or automated reply for it, regardless of how many messages follow in that chat. Failed renewals receive one fixed seven-day grace period. The system blocks further paid-feature use at the allowance; it never creates an unapproved overage charge. Scale is sales-assisted and is not self-serve.

## 1. Create Paystack plans

Create four recurring plans in test mode first. After test-mode qualification and production approval, create the same plans in live mode. Amount, currency and interval must match exactly. Checkout checks the configured provider plan before it initializes a transaction.

- Starter monthly: NGN 9,900, monthly interval.
- Starter annual: NGN 99,000, annually.
- Growth monthly: NGN 24,900, monthly interval.
- Growth annual: NGN 249,000, annually.

Record each `PLN_...` code. Do not reuse test plan codes in production.

## 2. Configure the production Convex environment

Set these values only after the deployment guard confirms the production target:

```text
PAYSTACK_SECRET_KEY=sk_live_...
PAYSTACK_PLAN_STARTER_MONTHLY=PLN_...
PAYSTACK_PLAN_STARTER_ANNUAL=PLN_...
PAYSTACK_PLAN_GROWTH_MONTHLY=PLN_...
PAYSTACK_PLAN_GROWTH_ANNUAL=PLN_...
SITE_URL=https://www.pipelixr.com
```

The existing `SESSION_ENCRYPTION_KEYS` and `SESSION_ENCRYPTION_KEY_VERSION` values protect Paystack cancellation tokens at rest. The existing `IDENTITY_HASH_KEY` also protects the payer identity used for concurrent checkout checks. Keep it stable. `SITE_URL` must match the canonical HTTPS origin used for sign-in; checkout returns to `/billing`.

Configure a nonzero Paystack payment session timeout. The app reads `/integration/payment_session_timeout` before opening checkout, requires a whole number of seconds from 1 to 86,400, and will not open another checkout based on local expiry alone. Treat provider timeout changes as a finance configuration change and rehearse the effect on existing open sessions.

Never expose the Paystack secret or plan codes through `NEXT_PUBLIC_*` variables. Keep `sk_test_...` in non-production and `sk_live_...` only in production.

## 3. Register the Paystack webhook

Use this URL in the live Paystack dashboard:

```text
https://<production-deployment>.convex.site/api/webhook/paystack
```

This endpoint expects Paystack events signed with `x-paystack-signature` and HMAC-SHA512. Confirm that signing format for the target integration before using this URL. The handler verifies before parsing or storing the event and rejects bodies over 256,000 bytes. The implementation handles:

- `charge.success`
- `charge.failed`
- `invoice.payment_failed`
- `subscription.create`
- `subscription.enable`
- `subscription.disable`
- `subscription.not_renew`

Unknown signed events are acknowledged and recorded as ignored. Failed matches are recorded for operator review without granting access or guessing a subscription. Event processing and payment recording are idempotent. A `subscription.create` that arrives before the verified charge can be retained for up to seven days with the token encrypted. Automatic binding requires matching customer, plan, authorization fingerprint, amount, and a creation time within ten minutes of the payment; ambiguous events require manual reconciliation. A subscription creation event alone grants no entitlement.

## 4. Validate before deployment

Run the local verification matrix:

```powershell
npm run typecheck
npm test
npm run lint
npm run build
npm run test:browser
git diff --check
```

On an isolated non-production deployment, install the smoke-test browser if needed and use only Paystack test credentials and designated test sellers. Confirm the exact response fields and supported signing format, not just checkouts created by a mock:

1. Exercise all four plan/interval combinations. Compare displayed amount, plan, NGN currency, paid period, usage reset, and provider records. Verify payment on the return page after a fresh sign-in and independently through the signed webhook.
2. Test two concurrent checkout attempts, abandoned checkout before and after the timeout, and a lost initialization response. Check that restoring or checking a payment does not charge again and bad provider URLs are never used.
3. Replay the same signed creation and charge events, deliver them in both orders, and confirm one payment and the right subscription and cancellation. Test one real renewal event and one failed renewal; verify fixed grace, expiry and read-only safeguards. Record redacted examples of any field or event differences and resolve them before live billing.
4. Cancel before renewal, compare the provider's state with `/billing`, and test deletion with a pending checkout, an expired but still renewing subscription, and an already cancelled subscription. Demonstrate the refund and dispute escalation and name its owner.

## 5. Migrate existing businesses

Back up production first. Run `internal.migrations.billingV1` with `dryRun: true`, starting without a cursor and continuing with each returned cursor until `complete` is true. Review the processed count.

After fresh production approval, repeat with `dryRun: false`, page by page. The migration is additive and idempotent: every foundation business without a subscription receives one 14-day Growth trial; businesses that already have a subscription are skipped.

Do not restart a partial run from an invented cursor. Use the exact cursor returned by the preceding page.

Before enabling new checkout, reconcile legacy checkout intents, recent failed or ignored subscription events, and paid subscriptions without cancellation details. Older code can mark an intent expired without a provider confirmation. Match each at-risk record by exact provider reference, plan, amount, workspace and payment or subscription state in a restricted finance register. Do not release the checkout or start a second charge while status is uncertain. Recover bindings only with unambiguous provider evidence and a reviewed data repair; keep unprovable cases on the exception queue. Compare the candidate schema and all indexes on the preview first.

## 6. Production smoke test

1. Create a designated internal seller account and confirm one Growth trial exists.
2. Complete a live, low-risk Starter monthly checkout with an approved company payment method.
3. Confirm `/billing` shows the active plan, exact amount, renewal date, and zero usage.
4. Confirm the Paystack dashboard shows the same customer, subscription, plan, and transaction reference.
5. Replay the same signed webhook body and confirm no second payment or subscription is created.
6. Cancel renewal from `/billing`; confirm Paystack disables renewal while access remains active through period end.
7. Refund or otherwise reconcile the smoke transaction according to finance policy. A refund does not currently auto-revoke access; handle it operationally and record the decision.

## 7. Operations and support

- Active subscribers cannot self-switch plans. Checkout returns `PLAN_CHANGE_REQUIRES_SUPPORT`; support must cancel the old renewal and coordinate the replacement plan to avoid duplicate subscriptions.
- If checkout is pending without a resume link, have the seller use **Check payment status**. If the result is inconclusive, route the request to billing support. Never tell the seller to pay again until finance confirms the prior attempt cannot produce a charge. An expired workspace is not proof Paystack renewal stopped.
- **Renewal details aren’t ready** means a charge is recorded but online cancellation cannot be confirmed. In **Admin → Operations**, review billing errors and support requests. Acknowledge the seller's intent to cancel, reconcile in Paystack, and only claim cancellation after confirmation. Do not request card details, sign-in codes, or provider tokens in tickets.
- A failed renewal starts a fixed seven-day grace period. Repeated failure events do not extend it.
- A successful renewal must match the subscription and expected amount and currency, use a new payment reference, and fall within the expected renewal window. Receiving the same payment event again does not extend access a second time. Check signed events and the Paystack dashboard before adjusting a rejected renewal manually.
- A customer's receipt screenshot is not Paystack subscription evidence or proof that the seller was paid. The current seller order flow does not bind receipts to trusted order references, so keep `PAYMENT_VERIFICATION_URL` and `PAYMENT_VERIFICATION_API_KEY` unset and review receipts against the seller's payment records. A future verified adapter needs an exact workspace, customer, order, amount, currency, reference and unique transaction match.
- After expiry, the workspace is read-only and automation is disabled. Sellers can still cancel, suppress contact communication, revoke a provider, and request support or privacy actions. Deletion waits for checkout reconciliation and confirmation that any renewal is off; expiry alone does not bypass either check.
- No add-on or overage purchases are implemented. Never promise or manually charge an overage that the product cannot represent.
- Refund and dispute webhooks do not automate access changes. Before live billing, designate a finance owner to reconcile provider records and record the amount, timing, entitlement decision and seller communication. Report Paystack transactions separately from net bank settlements and from seller-recorded revenue.

## 8. Rollback

To stop new purchases, remove or invalidate the live Paystack plan-code variables or disable the plans in Paystack; expect checkout to fail closed. To stop webhook processing, rotate the Paystack live secret in both systems in a coordinated incident procedure. Do not delete billing tables or subscription records.

Application rollback must retain compatible reads for the additive billing schema. If access must be restored during an incident, use a reviewed data repair against the exact business and preserve the provider references and payment audit trail.
