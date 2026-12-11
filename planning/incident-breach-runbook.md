# Security Incident and Personal-Data Breach Runbook

## Immediate response

1. Open an incident record with UTC time, reporter, systems, suspected data, affected tenants, and current owner.
2. Preserve logs and evidence. Do not alter source evidence or share customer data in general chat channels.
3. Contain safely: revoke affected credentials, disable automation or the workspace kill switch, restrict access, and isolate compromised integrations. Do not erase evidence.
4. Assess confidentiality, integrity, availability, affected people, categories/volume, likely consequences, ongoing exposure, cross-border impact, and whether customer-controlled data is involved.
5. Notify impacted business controllers without undue delay with known facts, mitigation, and a cadence for updates.

## Operational incidents

- **Billing:** Halt new checkout through the [billing runbook](billing-production-runbook.md) when the provider and workspace disagree. Keep pending intents, signed webhook records and payment evidence. Reconcile provider references before releasing a lock, restoring access or advising a seller to pay again.
- **WhatsApp:** Shut off affected sending scopes if authorization, duplicate sends or delivery is uncertain. Do not automatically retry an unknown send. Use direct WhatsApp as the seller fallback, and qualify disconnect/reconnect with the [provider contingency runbook](provider-contingency-and-incident-strategy.md).
- **Customer updates:** Track affected accounts in the restricted incident register. Where the workspace is available, publish useful progress through its support request; maintain a verified alternate communication path for auth or workspace outages. Do not include secrets or message bodies in support updates.

## Regulatory clock

The privacy lead starts the clock at awareness, not at final confirmation. Where the Nigeria Data Protection Act duty applies and the breach is likely to risk individuals' rights and freedoms, prepare notification to the Nigeria Data Protection Commission within 72 hours of awareness. If notification is late, document reasons. Controllers decide their own notifications; as processor, Pipelixr supplies facts without undue delay. Seek counsel for the exact duty and current NDPC channel.

Notification assessment must document: nature of breach; affected categories and approximate numbers; likely consequences; containment/remediation; contact point; processor/controller roles; cross-border or other regulator duties; and whether direct notice to affected people is required because of high risk.

## Communications

- Use verified contacts and the minimum necessary detail.
- Do not speculate, assign blame, or promise an outcome before evidence supports it.
- Coordinate regulator, customer, individual, provider, law-enforcement, insurer, and public statements through the incident lead and counsel.
- Give affected people clear protective actions when direct notice is required.

## Recovery and closure

Restore from known-good state, rotate secrets, validate tenant isolation and message suppression, monitor recurrence, and obtain owner approval before re-enabling automation. Within ten business days, complete a post-incident report with root cause, timeline, impact, notifications, evidence, control improvements, owners, and deadlines. Update the DPIA, ROPA, training, vendor record, and tests.

Before launch and after material infrastructure changes, restore an access-controlled snapshot into an isolated preview. Record measured data loss and recovery time against the agreed objectives. Validate workspace access, privacy suppression, billing records, and disabled provider sends before testing recovery. Trigger a synthetic job failure, provider disconnect and billing exception; confirm the named on-call receives and acknowledges the alert and can reach the right runbook. A dashboard alone is not an alert. Never rehearse by overwriting production or delivering to customer numbers.
