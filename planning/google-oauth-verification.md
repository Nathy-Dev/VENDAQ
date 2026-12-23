# Google Calendar OAuth Verification Pack

Use this document for the Google Cloud Console OAuth consent-screen verification
submission. It contains paste-ready text for each field, the demo-video script,
and the prerequisites that must be true before recording. Replace the operator
name and contact details if they differ from the values configured in
`NEXT_PUBLIC_LEGAL_*`.

## 1. What Google will review

Google verifies four things for a public app requesting sensitive Calendar
scopes:

1. The app's identity and verified domain.
2. A privacy policy on the verified domain that describes Google user data.
3. A video showing the OAuth consent screen and the feature that uses the data.
4. A written justification for every requested scope.

The integration now requests only three narrow Calendar scopes:

- `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
- `https://www.googleapis.com/auth/calendar.freebusy`
- `https://www.googleapis.com/auth/calendar.events`

It also requests `openid` and `email` for account identity. It does not request
the broad `https://www.googleapis.com/auth/calendar` scope.

## 2. Before recording or submitting

Complete these steps in order. The video must show the production behavior.

- [ ] Deploy the Next.js app that contains
      `src/app/api/integrations/google/callback/route.ts`.
- [ ] In Google Cloud Console → APIs & Services → Credentials → OAuth client,
      add this exact authorized redirect URI:
      `https://www.pipelixr.com/api/integrations/google/callback`
- [ ] On the production Convex deployment, set
      `GOOGLE_OAUTH_REDIRECT_URI=https://www.pipelixr.com/api/integrations/google/callback`
      (or remove the old Convex-host override), and confirm
      `GOOGLE_CALENDAR_ENABLED=true`, `GOOGLE_CLIENT_ID`, and
      `GOOGLE_CLIENT_SECRET` are set.
- [ ] In Google Cloud Console → APIs & Services → OAuth consent screen →
      **Data Access**, remove every extra Calendar scope. Keep only the three
      sensitive Calendar scopes Pipelixr actually requests:
      `calendar.calendarlist.readonly`, `calendar.freebusy`, and
      `calendar.events`. Do not add `calendar`, `calendar.readonly`,
      `calendar.calendars*`, `calendar.acls*`, `calendar.settings`,
      `calendar.events.readonly`, or `calendar.events.owned*`.
      The app requests exactly `openid`, `email`, and those three Calendar
      scopes — nothing else. The authorization URL does not set
      `include_granted_scopes`, so a previously granted broad scope cannot be
      merged into the new consent request.
- [ ] Record a new demo video after the scope cleanup. A video recorded while
      the broader scopes were configured does not demonstrate the narrowed
      request and will be rejected again.
- [ ] Set the OAuth consent screen privacy policy URL to
      `https://www.pipelixr.com/legal/privacy`.
- [ ] Add `pipelixr.com` (and `www.pipelixr.com` if required) as an authorized
      domain.
- [ ] Confirm the consent screen shows **Pipelixr** and continues to
      `www.pipelixr.com`, not a `*.convex.site` host.
- [ ] Prepare a demo workspace with one service (for example, "Consultation",
      30 minutes), weekday availability, auto-confirm on, and reminders on.
- [ ] Prepare a Google account and a dedicated demo calendar containing one
      unrelated busy event so the free/busy filtering is visible.
- [ ] Prepare a WhatsApp test conversation with a demo customer name and an
      email address you control.
- [ ] Use only synthetic data. Do not show real customer names, phone numbers,
      email addresses, tokens, client secrets, or private calendar events.

## 3. Paste-ready app description

> Pipelixr is a WhatsApp assistant for small service businesses. Business
> owners connect their own Google Calendar so the assistant can offer customers
> only genuinely free appointment times and write confirmed bookings to the
> owner's chosen calendar. Customers book inside the existing WhatsApp
> conversation, and the owner can review, reschedule, or cancel every
> appointment from Pipelixr.

## 4. Paste-ready scope justifications

### Single-field answer

For the Google Cloud Console field **"How will the scopes be used?"** (1000
character limit), paste this 974-character answer:

> Pipelixr lets service businesses book appointments inside WhatsApp. The owner
> connects Google Calendar so customers see only free times and bookings appear
> there.
>
> calendar.calendarlist.readonly: shows the calendars the owner can write to so
> they choose where bookings go; we store the selected ID and name.
>
> calendar.freebusy: returns busy intervals for that calendar when offering
> slots — only start/end times, never event titles, guests, or descriptions.
>
> calendar.events: creates the appointment event when a customer confirms, updates it
> when the appointment is rescheduled, and deletes it when either party
> cancels. Events contain the service, customer name, time, and an internal
> appointment reference in the event's private properties. If the customer
> provides an email address, it is added as an attendee so Google can send the
> invitation. Pipelixr never calls events.list or events.get to read existing
> events.
>
> Limited scopes cannot support this: freebusy cannot write, calendarlist is
> needed for owner selection, and events is the narrowest write scope for the
> owner's chosen calendar. An app-created calendar would not meet this
> requirement.

### Per-scope answers

### `calendar.calendarlist.readonly`

> Pipelixr shows the business owner the list of calendars they can write to so
> they can choose which calendar receives bookings. This is read when the owner
> connects Google Calendar or refreshes the list. Pipelixr stores only the
> selected calendar's identifier and display name; it does not read or store
> events through this scope.

### `calendar.freebusy`

> Pipelixr calls freeBusy for the single calendar the owner selected to find
> which appointment slots are genuinely free. The response contains only
> start and end busy intervals and is used transiently to filter the slots
> offered to a customer. It does not expose event titles, descriptions, guests,
> locations, or attachments.

### `calendar.events`

> Pipelixr creates, updates, and deletes only the appointment events it books.
> The event title is the service and customer name; the description says it was
> booked through Pipelixr and includes the guest email only if the customer
> supplied one; an internal appointment ID is stored in private extended
> properties. Google Calendar email reminders are set at 2 hours, 1 hour, 30
> minutes, and 10 minutes, with a 10-minute popup, and Pipelixr also sends
> matching WhatsApp reminders. Pipelixr does not call events.list or events.get
> to read the owner's existing events.

### `openid email`

> Used to display which Google account is connected and to prevent connecting
> the wrong account. Only the account email address is read and stored with the
> connection record.

### Data handling statement

Use this where the form asks how Google user data is handled:

> Google user data is encrypted in transit using TLS and sensitive credentials
> are encrypted at rest with AES-GCM using versioned 256-bit application-managed
> keys; OAuth access and refresh tokens are never written to logs or AI prompts.
> Access is least-privilege (the five scopes above, never the broad Calendar
> scope), tenant-scoped, and limited to the owner-selected calendar. Free/busy
> responses are not retained as calendar history. Google Calendar data is never
> sent to OpenAI, Groq, Convex AI Gateway, or any other AI/ML provider and is
> never used to train, improve, or create AI models; appointment availability,
> confirmations, reminders, reschedules, and cancellations are produced by
> deterministic code, and appointment-derived messages are excluded from AI
> context and seller-intelligence capture. Calendar access is used solely to
> provide appointment booking; it is not used for advertising, profiling,
> credit decisions, or sale, and is not shared except with Google as the API
> provider, hosting/security subprocessors under equivalent obligations, or as
> required by law. Business owners can disconnect at any time in Settings →
> Appointments, which deletes the stored tokens and stops all Calendar API
> access, or revoke access at https://myaccount.google.com/permissions.
> Pipelixr's use of Google API data adheres to the Google API Services User Data
> Policy, including the Limited Use requirements.

## 5. Demo video script

Target length: 4–5 minutes, one continuous screen recording, 1080p, English
narration or on-screen captions. Keep the browser address bar visible for every
step so the reviewer can see `www.pipelixr.com`.

### 0:00–0:10 — Opening

Show `https://www.pipelixr.com` in the address bar, then a title card:

> Pipelixr — Google Calendar integration
> Appointment booking inside WhatsApp

Narration: "This is the Pipelixr Google Calendar integration. A business owner
connects their calendar so Pipelixr can offer only free appointment times and
write confirmed bookings to that calendar."

### 0:10–0:35 — Open appointment settings

Sign in as the demo business owner. Open **Settings → Appointments**. Show:

- Google Calendar: **Not connected**
- Calendar: **None**
- Services and weekly availability

Narration: "Appointment booking lives in the business settings. The owner has
already configured their services, weekly hours, and booking rules. Google
Calendar is not connected yet, so booking cannot be switched on."

### 0:35–1:00 — Start the OAuth flow

Click **Connect Google Calendar**. The browser leaves Pipelixr and opens
Google's account chooser. Pause on the account chooser and make sure the text
reads "to continue to **www.pipelixr.com**". Select the demo account.

Narration: "The owner starts the connection from Pipelixr. Google shows the
product domain, www.pipelixr.com, as the app that will receive access."

### 1:00–1:40 — Show the consent screen (all scopes expanded)

On the consent screen, pause for at least ten seconds so every scope is
readable. If Google groups the permissions under a collapsed control, click
**Show all services** / expand the list first. Show:

- App name: Pipelixr
- The Google account being connected
- Every requested scope, fully expanded and readable:
  - `openid` and `email` (account identity)
  - `calendar.calendarlist.readonly` — see the calendars the owner can write
    to so they can choose where bookings go
  - `calendar.freebusy` — see which time ranges are busy so only free slots are
    offered
  - `calendar.events` — create, update, and delete appointment events
- The link to the privacy policy

Make sure no other Calendar scope appears and the list matches what is
configured in Cloud Console → Data Access. Then click **Continue** or **Allow**.

Narration: "Google lists exactly the five scopes Pipelixr requests and no
broader Calendar access. The three Calendar permissions each support a
specific visible feature: choosing the booking calendar, filtering offered
times against busy intervals, and creating, moving, or deleting the appointment
event. The privacy policy link opens the Pipelixr notice that describes this
use."

### 1:30–2:00 — Choose the calendar

Pipelixr returns to **Settings → Appointments** with the banner "Google
Calendar connected". Click **Refresh calendars**. Show the list of writable
calendars, select the demo calendar with **Use this calendar**, and point at
the connected account email and selected calendar name.

Narration: "After consent, Pipelixr returns to the owner's settings. The owner
chooses which of their writable calendars should receive bookings. Only this
one calendar is used."

### 2:00–2:25 — Turn booking on

Show the saved service, weekly availability, auto-confirm, and reminder
options. Turn on the **Appointment booking** switch in the card header. Show
the booking status changes to on (toast: "Booking is on. Customers can book in
WhatsApp.").

Narration: "With a service, weekly hours, and a calendar, the owner turns
booking on. Pipelixr will now answer booking requests inside WhatsApp."

### 2:25–3:10 — Customer books in WhatsApp

Show the demo calendar already containing one unrelated busy event, for
example 9:30–10:30. Then switch to the WhatsApp test chat:

1. Customer: "Can I book a consultation tomorrow?"
2. Assistant offers times that do not overlap the busy event.
3. Customer chooses a time, for example 11:00.
4. Assistant asks for a name and email address.
5. Customer provides the demo name and email.
6. Assistant confirms the appointment with the exact date and time.

Narration: "The assistant checks the owner's calendar before offering times, so
the busy morning slot is never shown. The customer confirms, provides an email
for the invitation, and receives a confirmed booking in the same chat."

### 3:10–3:40 — Show the event in Google Calendar

Open Google Calendar in the **same Google account that granted consent** and
show the new event in the calendar grid (source-account impact):

- Title: service and customer name (for example, `Consultation — Ada Buyer`)
- Date and time matching the WhatsApp confirmation
- Customer email as an attendee (if supplied)
- Description: "Booked through Pipelixr." plus "Guest: <email>" if supplied
- Google email reminders at 2 hours, 1 hour, 30 minutes, and 10 minutes, plus
  a 10-minute popup; Pipelixr also sends matching WhatsApp reminders
- The unrelated pre-existing busy event is still present and unchanged

Narration: "Pipelixr created the event on the owner-selected calendar in this
Google account. The customer is an attendee, so Google can deliver the
invitation. The event also carries reminders, and Pipelixr sends matching
WhatsApp reminders so customers see them even if Google notifications are off.
The existing busy event is untouched."

### 3:40–4:15 — Reschedule and cancel shown in the source Google account

Return to WhatsApp. Ask to move the appointment to a different free time. Show
the assistant confirming the new time, then switch to Google Calendar and show
the same event moved to the new time. Then ask to cancel in WhatsApp, confirm
the cancellation reply, and switch to Google Calendar to show the event is
permanently removed from the calendar.

Narration: "Rescheduling updates the same Google event, and cancellation
deletes it, so the owner's calendar in their Google account stays accurate
without manual entry. Deletion is permanent in Google Calendar."

### 4:10–4:30 — Disconnect and revoke

Open **Settings → Appointments**, click **Disconnect**, and show Google
Calendar returning to **Not connected**. Optionally open
`https://myaccount.google.com/permissions` and show that Pipelixr can be
removed there too.

Narration: "The owner can disconnect at any time. Pipelixr deletes the stored
tokens and stops calling Google Calendar. Access can also be revoked from the
Google Account permissions page."

### 4:30–4:50 — Show the privacy notice

Open `https://www.pipelixr.com/legal/privacy` and scroll to the **Google
Calendar integration** and **Google API Services User Data Policy** sections.

Narration: "The privacy notice explains what Pipelixr reads, what it writes,
how long it keeps it, and how to revoke access, including the Limited Use
commitment."

### 4:50–5:00 — Closing card

> Pipelixr — pipelixr.com
> Privacy: pipelixr.com/legal/privacy
> Support: see the contact details in the privacy notice

## 6. Upload the video

1. YouTube Studio → **Create → Upload video**.
2. Title: `Pipelixr Google Calendar integration — OAuth consent and booking demo`.
3. Description: include the scopes, the privacy policy URL, and a one-line
   summary from section 3.
4. Audience: **Not made for kids**.
5. Visibility: **Public** (not Unlisted or Private).
6. Copy the public link and make sure it opens in a signed-out/incognito
   browser, then paste it into the Google verification form.
7. Keep the video available and publicly accessible until verification is
   complete. Do not delete or change its visibility while Google is reviewing.

## 7. Final submission checklist

- [ ] Privacy policy live at `https://www.pipelixr.com/legal/privacy` and
      reachable without signing in.
- [ ] Authorized redirect URI exactly matches the value in Convex.
- [ ] Consent screen shows Pipelixr and `www.pipelixr.com`.
- [ ] All three Calendar scopes are listed and justified individually.
- [ ] Cloud Console → Data Access contains exactly the three requested Calendar
      scopes and no broad Calendar scope; the code requests exactly `openid`,
      `email`, and those three Calendar scopes.
- [ ] The consent screen was recorded with every requested scope fully expanded
      and readable (using **Show all services** if Google collapses the list).
- [ ] The video is **new**, recorded after the scope cleanup, and is **Public**
      (not Unlisted), anyone can view it without signing in, the narration is
      in English, and it shows the consent screen, the calendar selection, a
      booking, the created event, reminders, reschedule, cancellation, and
      disconnect.
- [ ] The video shows source-account impact directly in the Google Calendar
      account that granted consent: the created event in the calendar grid, the
      updated event after reschedule, and the permanently deleted event after
      cancellation.
- [ ] The video and written response state that the app, manifest, and Cloud
      Console data-access scopes match.
- [ ] The video shows the privacy policy sections (Google Calendar integration,
      Limited Use, and data-protection disclosures).
- [ ] Test credentials are active, checked immediately before submission, and
      have no phone-verification or credit-card blocker; step-by-step navigation
      is included in the Cloud Console verification notes/reply.
- [ ] The AI integration reply lists every third-party AI provider with the
      production model and plan/tier (for example, API vs Enterprise), states
      that no Google user data is transferred for AI training, and states
      whether any self-hosted/offline model is used (none are configured in
      code unless the operator confirms otherwise).
- [ ] No real customer data, tokens, client secrets, or private events appear in
      the video.
- [ ] Scope justification text matches what the video demonstrates.
