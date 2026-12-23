# Internal Subprocessor Register

The public page is `/legal/subprocessors`. This register is the operational source of truth and must be reconciled before launch and after every infrastructure change.

| Provider | Service/data | Entity & location | DPA/SCC or safeguard | Security review | Notice date | Owner |
|---|---|---|---|---|---|---|
| Convex | Backend/database/functions; account, workspace, conversation data | REQUIRED | REQUIRED | REQUIRED | Initial | Engineering |
| Vercel | Web hosting/request delivery | REQUIRED | REQUIRED | REQUIRED | Initial | Engineering |
| Groq | AI classification, reply generation, qualification when `GROQ_API_KEY`/`GROQ_LLM_MODEL` are configured; relevant prompt/context and conversation content. Plan/tier/model: REQUIRED from production config. No Google Calendar data sent. | REQUIRED | REQUIRED | REQUIRED | Initial/change | AI owner |
| OpenAI | Audio transcription (`OPENAI_TRANSCRIPTION_MODEL`) and image analysis (`OPENAI_VISION_MODEL`) when configured; supplied audio/image and prompt context. Vision requests set `store: false`. Plan/tier/model: REQUIRED from production config. No Google Calendar data sent. | REQUIRED | REQUIRED | REQUIRED | Initial/change | AI owner |
| Convex AI Gateway / upstream model provider | Optional assistant reply generation when `CONVEX_AI_GATEWAY_MODEL` is configured; requests set `zdr: true` and message storage `none`. The upstream provider, entity, location, plan/tier, and model MUST be recorded here and on the public page before this path is enabled in production. No Google Calendar data sent. | REQUIRED if enabled | REQUIRED if enabled | REQUIRED | Initial/change | AI owner |
| Google | Optional OAuth identity (openid, email); optional Google Calendar API (`calendar.calendarlist.readonly`, `calendar.freebusy`, `calendar.events` only — no broad `calendar` scope) for calendar list, free/busy intervals, and appointment event create/update/delete. No Google Calendar data is sent to AI providers or used to train AI models. | REQUIRED | REQUIRED | REQUIRED | Initial/Calendar change | Auth owner |
| Resend | Account verification and password recovery delivery; recipient address, email content and delivery metadata | REQUIRED | REQUIRED | REQUIRED | Security rollout | Auth owner |
| Paystack | Checkout, payment and subscription records | REQUIRED | REQUIRED | REQUIRED | Initial | Finance |
| Messaging connection infrastructure | Authorized message transport and connection data | REQUIRED | REQUIRED | REQUIRED | Initial/change | Messaging owner |

No provider may receive production personal data until procurement records the contracting entity, processing purpose, data categories, hosting/processing locations, subprocessors, retention/deletion, breach notification, audit terms, transfer basis, security evidence, and business owner approval. Remove providers that are not actually enabled.

## Google Limited Use controls (verified in code)

- Appointment availability, offers, confirmations, reminders, reschedules, and cancellations are deterministic; `interpretTurn` no longer sends conversation history or offered slots to Groq.
- Appointment-derived messages (`appointmentDerived`) are excluded from AI context/classification/reply generation, follow-ups, community capture, commerce intelligence, lead qualification answers, and analytics reads/mutations, and do not advance seller response state.
- Legacy derived rows are marked and cleaned by `internal.migrations.appointmentDerivedV1` (version 7); run dry-run first, then execute with cursor pagination and verify completion.
- Google OAuth tokens are AES-GCM encrypted at rest with versioned 256-bit keys and never logged. Storage is tenant-scoped and access is least-privilege.
- Vision requests use `store: false`; the optional Convex AI Gateway path uses `zdr: true` and does not store agent messages.
