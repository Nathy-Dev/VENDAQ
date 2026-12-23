# Google OAuth Verification Reply Draft

Status: DRAFT — do not send until every `REQUIRED` production fact below is
confirmed by the operator. Do not submit Cloud Console until the updated legal
pages are deployed and `https://www.pipelixr.com/legal/privacy` shows the
23 December 2026 version (including "Data protection mechanisms for sensitive
data" and the Limited Use section).

## Subject

Re: OAuth verification for project 885530344119 (Project ID: pipelixr)

## Body

Hello Google Verification Team,

Thank you for reviewing Pipelixr (project 885530344119 / pipelixr). We have
addressed the items below.

### 1. Scope reduction and exact scope matching

The application has always requested only these five scopes:

`openid`, `email`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly`,
`https://www.googleapis.com/auth/calendar.freebusy`, and
`https://www.googleapis.com/auth/calendar.events`.

The extra Calendar scopes that appeared in Cloud Console Data Access have been
removed. Cloud Console now lists only the three requested Calendar scopes, and
the app requests no broad `calendar` scope and no
`calendar.readonly`, `calendar.calendars*`, `calendar.acls*`,
`calendar.settings`, `calendar.events.readonly`, or `calendar.events.owned*`
scope. The OAuth authorization URL no longer sends `include_granted_scopes`, so
previously granted broad scopes cannot be merged into the consent request.

### 2. New comprehensive demo video (public access)

The video is publicly available (YouTube visibility set to **Public**, not
Unlisted) and was recorded after the scope cleanup. We verified it opens in a
signed-out/incognito browser:

- Public demo video URL: `REQUIRED — paste public URL`

The video demonstrates the maximum extent of the user-facing features using
only the requested scopes:

- Pipelixr sign-in, Settings → Appointments, and **Connect Google Calendar**.
- The Google consent screen paused with **all requested scopes fully expanded
  and readable** (clicking **Show all services** / expanding the list if
  collapsed), showing `openid`, `email`, `calendar.calendarlist.readonly`,
  `calendar.freebusy`, and `calendar.events` — and no other scope.
- Selecting the writable calendar and enabling booking.
- A customer booking in WhatsApp, with offered slots filtered against a
  pre-existing busy event on the Google Calendar (demonstrating free/busy).
- **Source-account impact shown in the same Google account that granted
  consent:** the created event appears in the Google Calendar grid with title,
  attendee, description, and reminders; the pre-existing busy event is
  unchanged.
- Reschedule in WhatsApp updates the same event in Google Calendar, and cancel
  permanently deletes the event from Google Calendar (shown directly in the
  source account).
- Disconnect in Settings → Appointments, plus the updated privacy policy
  sections (Google Calendar integration, Limited Use, and data-protection
  mechanisms).

### 3. Updated privacy policy

We updated our privacy policy at:

https://www.pipelixr.com/legal/privacy

The updated policy now specifies data-protection mechanisms for sensitive data,
including:

- HTTPS/TLS encryption in transit.
- AES-GCM encryption at rest for OAuth access/refresh tokens and provider
  secrets using versioned 256-bit application-managed keys, bound to business
  scope, decrypted only in server functions for the authorized provider call,
  and never written to logs or AI prompts.
- Least-privilege OAuth scopes (`openid`, `email`, `calendar.calendarlist.readonly`,
  `calendar.freebusy`, `calendar.events`); no broad `calendar` scope; free/busy
  returns time ranges only; existing events are never listed or read.
- Tenant-scoped authorization, hashed single-use OAuth state with expiry,
  transient processing of customer media, log redaction, configurable retention
  and deletion, audit logging, access controls, and incident-response procedures.
- Purpose limitation and AI isolation: Google Calendar data is never sent to AI
  providers, never used to train/improve AI models, and appointment-derived
  messages are excluded from AI context and seller-intelligence capture.

The policy includes a Google API Services User Data Policy / Limited Use section
confirming that raw, aggregated, anonymized, or derived Google user data is not
used or transferred to create, train, or improve foundational or generalized
ML/AI models.

### 4. Transfer of user data to third-party AI services / AI integration

We re-architected the Google Calendar integration so Google user data cannot
reach AI providers:

- Appointment availability, slot offers, confirmations, reminders, reschedules,
  and cancellations are determined by deterministic booking logic.
- The Google Calendar flow no longer sends conversation history, free/busy
  intervals, offered slots, or any Google-derived data to Groq or any other AI
  provider.
- Appointment-derived messages are marked `appointmentDerived`, excluded from
  AI classification/reply generation/qualification/follow-up and intelligence
  capture, and kept out of seller-response state.
- Legacy appointment-derived records are backfilled/cleaned by an audited
  migration (`appointmentDerivedV1`) that leaves appointments intact and removes
  derived records from seller analytics.
- OpenAI image analysis requests use `store: false`; the optional Convex AI
  Gateway path requests zero data retention (`zdr: true`) and stores no agent
  messages. Google Calendar data is not sent to either path.

### 5. Complete list of third-party AI integrations and plans/tiers

Production configuration must be confirmed before sending. Code-supported AI
providers are:

| Provider | Use | Model configured in production | Plan/tier in production |
|---|---|---|---|
| OpenAI | Image analysis (`OPENAI_VISION_MODEL`, `store: false`) and audio transcription (`OPENAI_TRANSCRIPTION_MODEL`) | `REQUIRED` | `REQUIRED` |
| Groq | AI reply generation and lead-qualification analysis (`GROQ_LLM_MODEL`) | `REQUIRED` | `REQUIRED` |
| Convex AI Gateway (if `CONVEX_AI_GATEWAY_MODEL` is set; otherwise disabled) | Optional assistant reply routing with `zdr: true`; upstream provider: `REQUIRED` | `REQUIRED if enabled` | `REQUIRED if enabled` |

If Convex AI Gateway is enabled in production, its upstream model provider
must be named here with plan/tier. If it is not enabled, state that it is not
used. None of these providers receives Google Calendar user data.

Specific production plan/tier labels must be verified by the operator from the
provider accounts before sending (for example, API pay-as-you-go vs an
Enterprise plan). Do not send the table with placeholders.

### 6. Self-hosted or offline AI models

No self-hosted or offline AI model is configured in the Pipelixr codebase. All
AI processing, when enabled, uses the third-party providers above, and Google
user data is never sent to any of them for training or improvement. Confirm
this matches the production deployment before sending. If the operator has
enabled a self-hosted/offline model in production, replace this paragraph with
the model details and confirm the privacy policy states that user data stays
local and is never shared for training.

### 7. Test credentials and step-by-step navigation

The test account is active and was checked immediately before submission. It
has no phone-verification gate and no credit-card gate, and it does not require
a paid subscription to reach Settings → Appointments or the Google Calendar
connection flow.

- Login URL: https://www.pipelixr.com/login
- Test account email: `REQUIRED — use an operator-controlled reviewer account`
- Test account password: `REQUIRED — active password or invite flow`
- Email verification: if verification is required during review, provide a
  monitored inbox that receives the verification email or a pre-verified
  account; `REQUIRED — confirm no email verification blocker remains`

Step-by-step:

1. Open https://www.pipelixr.com/login and sign in with the test credentials.
2. Complete any legal acceptance prompt if shown.
3. Open **Settings → Appointments** (or visit
   https://www.pipelixr.com/settings?section=appointments).
4. Review the **Appointment booking** card. If Google Calendar is disconnected,
   click **Connect Google Calendar** and use the supplied demo Google account
   `REQUIRED — reviewer Google account` to consent.
5. After returning to Settings → Appointments, click **Refresh calendars**,
   select the demo calendar with **Use this calendar**, and turn on the
   **Appointment booking** switch.
6. Open the WhatsApp test conversation for the demo customer and send
   "Can I book a consultation tomorrow?". Choose an offered time and provide the
   demo email `REQUIRED`.
7. Confirm the event appears in the demo Google Calendar with the attendee,
   reminders, and "Booked through Pipelixr." description.
8. Ask to reschedule and then cancel to verify event update/delete.
9. In Settings → Appointments, click **Disconnect** to show tokens are removed
   and booking turns off.

Please let us know if any further information is needed.

Regards,
Pipelixr Operator
`REQUIRED — operator legal name, support email`

## Pre-send confirmation

This reply must be sent directly in response to the Google verification email
only after the operator confirms: (1) the updated privacy policy is deployed at
the URL above, (2) the new video is Public at the URL above and matches the
narrowed consent screen, (3) Cloud Console Data Access matches the five scopes,
(4) every `REQUIRED` production fact is filled in, and (5) the test credentials
are active with no authentication blockers.
