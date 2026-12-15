# ADR 0007: Automatic, zero-configuration follow-ups

## Status

Accepted. Supersedes the dispatch restriction and the suggest-only default in
[ADR 0004](0004-suggest-first-journey-and-draft-safety.md); ADR 0004's journey
transitions and draft safety rules remain in force.

## Context

ADR 0004 deliberately stopped at suggestions: a follow-up was created for the
seller to copy and send themselves, and Evolution Go dispatch stayed blocked.
That kept Phase 3 conservative, but it put the whole job on the owner. A
workspace had to write a playbook prompt, enable auto-reply, pick a template,
and work the queue for a follow-up to happen at all. The product promise is the
opposite: a new workspace connects WhatsApp and the follow-ups just happen.

Two constraints drove the design:

1. Automatic sending must not weaken consent, billing, or provider-window
   guarantees. Reusing the existing `assistantDispatches` ledger means the same
   at-most-once dispatch, the same `submit` path, and the same re-authorization
   immediately before the provider call.
2. The conversational reply gates are the wrong gates for this feature. A
   hand-written `businessSystemPrompt` (120 characters minimum) and
   `customerAutoReplyEnabled` exist to authorize the assistant to answer
   inbound messages. A follow-up reopens a conversation the customer started
   after the owner had a chance to answer, which is a different act.

## Decision

- Add a `follow_up` dispatch kind and a small lifecycle on `followUpTasks`
  (`autoState`: `none`, `scheduled`, `drafted`, `dispatching`, `sent`,
  `suppressed`, plus `autoDispatchId`, `autoScheduledAt`, `autoSentAt`,
  `autoSkippedReason`). Existing suggest-first rows keep `autoState: "none"`.
- Enable the engine by default (`FOLLOW_UPS_AUTOMATIC_ENABLED`, unset means on)
  and let each workspace pause it (`businesses.followUpsAutomaticEnabled`).
- Draft from real context — recent turns, verified non-commercial knowledge,
  tone, and a business description derived from the workspace name and
  industry — so no setup prompt is required. An unset `GROQ_*` configuration
  leaves the deterministic template in place; it never blocks the send.
- Keep every deterministic guard: `validateSuggestion`, the commercial-claim
  guard (price, payment, link, figure), the 1,000-character channel limit, and
  a neutral-wording fallback. Unsafe drafts are replaced, never sent.
- Authorize at two points. `prepareAutomaticDispatch` runs the full gate stack
  before reserving a dispatch; `dispatchForSubmit` re-runs
  `automaticDeliveryCheck` before the provider call. Both require consent, an
  AI-enabled workspace, a connected session, paid automation entitlement, an
  unchanged conversation revision, work/quiet hours, the daily send cap, and
  (for Meta) an open service window.
- Treat `killSwitch` correctly. It is both the emergency stop and the flag set
  when one-to-one auto-reply is off, so follow-ups ignore the second meaning and
  honor the first through `isAiAssistantEnabled` plus the workspace pause.
- Defer, don't drop, when the blocker is temporary (outside hours, daily cap)
  and cancel with an audited reason when it is permanent (consent withdrawn,
  billing paused, conversation moved on, no connected number). `maintenance.sweep`
  re-drives due tasks whose scheduled function was lost.

## Consequences

- A fresh workspace gets useful follow-ups with no configuration, and the owner
  can still pause them or send anything by hand.
- Automatic sending is now a live capability behind the same ledger that already
  guards conversational replies. The blast radius is bounded by consent, the
  provider window, the daily cap, and the at-most-once dispatch.
- Because the engine honors the live work-hour and quiet-hour policy rather than
  the snapshot on the task, changing settings affects follow-ups already
  queued. The snapshot remains on the task for audit.
- Existing suites that assert suggest-first behaviour pin
  `FOLLOW_UPS_AUTOMATIC_ENABLED=false` in the shared test setup; the dedicated
  suite turns it on.
