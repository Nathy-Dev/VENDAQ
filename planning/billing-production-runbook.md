# Billing production runbook

This runbook activates the Paystack subscription system after the [release gates](production-readiness-audit.md#release-gates) pass. It does not authorize a production change by itself. Identify the exact Convex production deployment, take a backup, and obtain fresh approval before every production environment, migration, or deploy command.

## Default commercial settings

| Plan | Monthly | Annual | AI-assisted customer chats | Automation | Enabled groups |
| --- | ---: | ---: | ---: | --- | ---: |
| Starter | NGN 9,900 | NGN 99,000 | 300 | No | 0 |
| Growth | NGN 24,900 | NGN 249,000 | 1,500 | Yes | 5 |
| Scale | From NGN 59,900 | Contract | 5,000 baseline | Yes | 25 baseline |

Before an operator changes the defaults, new businesses receive one 14-day Growth trial capped at 100 AI-assisted customer chats. A chat is counted once per allowance period when Pipelixr first generates an AI draft or automated reply for it. The trial clock starts when the seller connects WhatsApp or Pipelixr first assists a customer chat, whichever comes first; a 14-day setup deadline from signup still expires dormant trials so an unused trial cannot be saved indefinitely. A failed renewal receives seven extra days by default; repeat failures do not restart the deadline. The system never creates an overage charge. Scale starts as sales-assisted; it can be offered online by publishing a price. See **Admin → Billing** for the current settings.

The amount shown to a seller is the full charge in Nigerian naira; no extra platform fee is added, and any applicable tax must be shown before payment where required. Pipelixr does not currently calculate or display a separate tax line, so do not advertise one. Each workspace can connect one WhatsApp number; plans do not sell extra numbers.

## 1. Connect Paystack

Set these values in Convex only after confirming the target deployment. Use the test secret on an isolated preview and the live secret only after production approval:

```text
PAYSTACK_SECRET_KEY=sk_live_...
SITE_URL=https://www.pipelixr.com
```

The existing `SESSION_ENCRYPTION_KEYS` and `SESSION_ENCRYPTION_KEY_VERSION` values protect Paystack cancellation tokens at rest. The existing `IDENTITY_HASH_KEY` also protects the payer identity used for concurrent checkout checks. Keep it stable. `SITE_URL` must match the canonical HTTPS origin used for sign-in; checkout returns to `/billing`.

Set a nonzero payment session timeout in Paystack (for example 1800 seconds via `PUT https://api.paystack.co/integration/payment_session_timeout` with `{"timeout":1800}` and the secret key for the same test or live mode). Before opening a checkout, the app checks it is between 1 and 86,400 seconds. A local timer alone never releases a potentially payable checkout. Treat changes to the processor-wide timeout as a finance configuration change and rehearse what happens to open checkouts. In **Billing rules**, use **Check Paystack connection** to confirm the integration responds without making a charge and that every offered price has a matching Paystack plan in the current mode. If a price is reported as not ready (for example after switching from test to live keys), open **Plans & prices** and use **Reconnect with Paystack** on that price to create a new plan in the current mode; existing subscriptions and checkouts are not changed. Checkout leaves Paystack's `channels` parameter unset so the hosted checkout offers every payment channel enabled under Paystack’s payment channel settings in the mode matching the secret key (such as Card, Apple Pay, Bank, Bank transfer, USSD, and Payattitude). If Paystack answers `No active channel to process transaction`, enable at least one channel there (and activate the live business before taking live payments). If Paystack marks the account **dormant** for inactivity, complete a small successful live transaction (for example a Paystack payment page or invoice) or ask Paystack support to reactivate it before enabling checkout; a dormant account can fail initialization the same way.

Never expose the Paystack secret or plan codes through `NEXT_PUBLIC_*` variables. Do not copy checkout, subscription, or provider-rate records from test into live mode. Retain the correct environment’s optional `PAYSTACK_PLAN_*` settings only as a fallback for prices not yet published from Admin. Old fallback plans must match the default amount, currency and interval exactly. Do not edit a Paystack plan in place to reprice subscriptions.

## 2. Publish prices and create coupons

1. In **Billing rules**, pause new online payments while preparing the rollout. Review trial days, the trial chat allowance, the time to pay after a missed renewal, and the customer billing email.
2. In **Plans & prices**, choose a monthly or annual price, enter the naira amount, select **Offer this price online**, and confirm. The app prepares the matching Paystack rate; you don't need to enter a plan code. Changes apply to new checkouts and leave existing prices, benefits, and renewals intact. Save benefits separately; new Growth trials use the Growth benefits with the trial chat allowance. To change the wording customers see under **What this plan sells** on the public pricing page and in seller Billing, open that section and update the description and highlights. Presentation changes are versioned and audited, apply immediately to the public site, and never change entitlements, prices, or existing subscriptions. Keep wording consistent with the plan's real limits; the operator cannot sell features the product does not enforce.
3. In **Coupons**, choose a plan and billing period. Enter a percentage or naira discount and check the customer preview. **One payment · no renewal** buys one prepaid period only. **Every payment · auto-renews** keeps renewing at the discounted price until stopped. The checkout shows the amount due now and the renewal terms. The charge must be at least ₦100; use **Customer billing** for complimentary access instead.
4. Each workspace can redeem a code once. Optional expiry uses Lagos time; the overall usage limit includes held uses until the original checkout is paid or confirmed closed. Pausing a coupon changes future uses, not open checkouts, prepaid access, or existing discounted renewals. A coupon is tied to the regular price it was created for: create a new code after changing the price.
5. In the isolated preview, turn **Accept new payments online** on and compare the public pricing and seller checkout with what you published. Keep production checkout paused until the preview checks pass. Already-open payments and existing renewals are not stopped by this switch.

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
- `refund.pending`, `refund.processing`, `refund.processed`, `refund.failed`, `refund.needs-attention`
- `charge.dispute.create`, `charge.dispute.remind`, `charge.dispute.resolve`

Unknown signed events are acknowledged and recorded as ignored. Failed matches are recorded for operator review without granting access or guessing a subscription. Event processing and payment recording are idempotent. A `subscription.create` that arrives before the verified charge can be retained for up to seven days with the token encrypted. Automatic binding requires matching customer, plan, authorization fingerprint, amount, and a creation time within ten minutes of the payment; ambiguous events require manual reconciliation. A subscription creation event alone grants no entitlement.

## 4. Validate before deployment

Run the local verification matrix against a build that uses the isolated browser fixture host:

```powershell
$env:NEXT_PUBLIC_CONVEX_URL = 'https://local-audit.invalid'
npm run typecheck
npm test
npm run lint
npm run build
npm run test:browser
git diff --check
```

On an isolated non-production deployment, install the smoke-test browser if needed and use only Paystack test credentials and designated test sellers. Confirm the exact response fields and supported signing format, not just checkouts created by a mock:

1. Publish and buy every plan/interval offered online. Compare displayed amount, currency, paid period, usage reset and provider records. Verify payment independently through the signed webhook and on the return page after a fresh sign-in. Publish a new price while one checkout is open and verify that both the open checkout and an existing subscription keep the old terms. Edit **What this plan sells** for one plan and confirm the wording updates on the public pricing page and in seller Billing without changing benefits, prices, or existing subscriptions. Confirm a dormant trial shows its setup deadline, starts the 14-day clock only when WhatsApp connects or the first chat is assisted, and becomes read-only at the setup deadline. Exhaust a plan's AI allowance and confirm paid features remain usable while AI-dependent drafting and automation pause.
2. As an active paid subscriber, schedule a plan change. Confirm no charge is taken today, Paystack renewal is disabled, access continues through the current paid period, and the selected plan can be purchased once the period ends. Confirm cancelling renewal clears the scheduled change, and that completing the new checkout clears it and starts the new plan.
3. Exercise a prepaid coupon and a recurring coupon. Confirm the former has no subscription and the latter renews at the discounted amount. Try a paused, expired and exhausted code; test two businesses claiming the final use, a lost initialization response, an abandoned checkout, and successful release only after confirmed closure.
4. Replay signed creation and charge events in both orders. Confirm one payment and one subscription. Test an actual renewal and a failed renewal in test mode; verify the grace deadline does not slide on duplicate events. Confirm that the card-update email reaches the correct customer.
5. Stop renewal from Customer billing and check Paystack and the seller’s page. Test deletion with a pending checkout, an expired but renewing subscription, and an already cancelled subscription. Test partial and full refunds, an uncertain refund that must not be sent twice, processor-issued refund events, and the dispute handoff. Record redacted event shapes and name the finance owner.

## 5. Migrate existing businesses

Back up production first. Run `internal.migrations.billingV1` with `dryRun: true`, starting without a cursor and continuing with each returned cursor until `complete` is true. Review the processed count.

After fresh production approval, repeat with `dryRun: false`, page by page. The migration is additive and idempotent: foundation businesses without a subscription use the configured new-business trial policy; businesses with a subscription are skipped. Verify the settings before applying the migration.

Do not restart a partial run from an invented cursor. Use the exact cursor returned by the preceding page.

Before enabling new checkout, reconcile legacy checkout intents, recent failed or ignored subscription events, and paid subscriptions without cancellation details. Older code can mark an intent expired without a provider confirmation. Match each at-risk record by exact provider reference, plan, amount, workspace and payment or subscription state in a restricted finance register. Do not release the checkout or start a second charge while status is uncertain. Recover bindings only with unambiguous provider evidence and a reviewed data repair; keep unprovable cases on the exception queue. Compare the candidate schema and all indexes on the preview first.

## 6. Production smoke test

1. Create a designated internal seller account and confirm that access matches the published new-business trial policy.
2. Complete a live, low-risk Starter monthly checkout with an approved company payment method.
3. Confirm `/billing` shows the active plan, exact amount, renewal date, and zero usage.
4. Confirm the Paystack dashboard shows the same customer, subscription, plan, and transaction reference.
5. Replay the same signed webhook body and confirm no second payment or subscription is created.
6. Stop renewal from **Customer billing**; confirm Paystack disables renewal while paid access lasts through period end.
7. Refund or otherwise reconcile the smoke transaction from **Payments & refunds** according to finance policy. A refund does not automatically revoke access or stop renewal.

## 7. Operations and support

- Active subscribers can schedule a plan or interval change for period end from **Billing**. Scheduling stops the current Paystack renewal, takes no payment today, keeps the current plan's access through the paid period, and lets the seller check out the chosen plan after it ends. It does not prorate or refund the current period. Cancelling renewal clears the scheduled change. Use **Customer billing** to confirm the paid-through date and scheduled plan if a seller asks for help.
- If checkout is pending without a resume link, have the seller use **Check payment status**. If Paystack has no record of the reference and the checkout has expired, the status check closes it automatically so the seller can start again. If the result is inconclusive, route the request to billing support. Never tell the seller to pay again until finance confirms the prior attempt cannot produce a charge. An expired workspace is not proof Paystack renewal stopped.
- **Renewal details aren’t ready** means a charge is recorded but online cancellation cannot be confirmed. Look up the payment under **Payments & refunds** and reconcile with Paystack. Only claim cancellation after confirmation. Never request card details, sign-in codes, or provider tokens in a ticket.
- Change the time to pay for future failed renewals under **Billing rules**. An existing deadline stays in place unless an operator gives that customer more time under **Customer billing**.
- A successful renewal must match the subscription and expected amount and currency, use a new payment reference, and fall within the expected renewal window. Receiving the same payment event again does not extend access a second time. Check signed events and the Paystack dashboard before adjusting a rejected renewal manually.
- A customer's receipt screenshot is not Paystack subscription evidence or proof that the seller was paid. The current seller order flow does not bind receipts to trusted order references, so keep `PAYMENT_VERIFICATION_URL` and `PAYMENT_VERIFICATION_API_KEY` unset and review receipts against the seller's payment records. A future verified adapter needs an exact workspace, customer, order, amount, currency, reference and unique transaction match.
- After expiry, the workspace is read-only and automation is disabled. When only the AI allowance is exhausted, paid features, configuration, and manual work stay available while AI-dependent drafting, automation, and analysis pause until the allowance resets or the plan changes. Sellers can still cancel, suppress contact communication, revoke a provider, and request support or privacy actions. Deletion waits for checkout reconciliation and confirmation that any renewal is off; expiry alone does not bypass either check.
- No add-on or overage purchases are implemented. Never promise or manually charge an overage that the product cannot represent.
- When a refund says **Needs attention** or Paystack never confirms it, use **Check refund status**. Do not issue a second refund in the app or Paystack while the original outcome is unclear. The finance owner must reconcile the exact transaction and refund amount with Paystack before a reviewed repair. Provider requests for bank details and formal dispute responses or evidence stay in Paystack; use **Check dispute status** to refresh the result in Admin.
- Refunds and disputes do not change access automatically. Record the entitlement decision and customer communication separately. The overview shows recorded charges and refunds, not bank settlements or seller-recorded revenue.

## 8. Rollback

To stop new purchases, uncheck **Accept new payments online** in **Billing rules** and confirm. Existing renewals, already-open checkouts, and refunds continue. Do not delete billing tables, subscriptions or provider plans; keep webhook delivery and payment verification working during rollback. Any processor-wide emergency change needs the finance owner's approval and a plan to reconcile in-flight events.

Application rollback must retain compatible reads for the additive billing schema. If access must be restored during an incident, use a reviewed data repair against the exact business and preserve the provider references and payment audit trail.
