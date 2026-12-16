# PIPELIXR

Revenue recovery for solo WhatsApp sellers in Nigeria. The [production readiness audit and release checklist](planning/production-readiness-audit.md) records the verified changes, known limits, and launch gates. Local verification does not certify a deployment.

## Discovery and implementation approval

Start with the [Phase 0 discovery packet](planning/phase-0-discovery.md), [source audit](planning/repository-audit.md), accepted [architecture](planning/adr/0001-stack-and-queues.md), [send-safety](planning/adr/0002-send-safety-and-evidence.md), [Phase 1 foundation handoff](planning/phase-1-foundation.md), [Phase 2 read-only handoff](planning/phase-2-read-only.md), [Phase 3 suggest-first handoff](planning/phase-3-suggest-first.md), [Phase 4 seller actions](planning/phase-4-seller-actions.md), [Phase 5 measurement](planning/phase-5-measurement.md), and [Phase 6 extensions and hardening](planning/phase-6-extensions-and-hardening.md). Automatic follow-ups are described in [ADR 0007](planning/adr/0007-automatic-follow-ups.md).

The [billing production runbook](planning/billing-production-runbook.md) covers Paystack setup, test-mode qualification, legacy reconciliation, and explicit approval before live billing.

## Production Security

Password signup and recovery use single-use email links from `Pipelixr <verify@pipelixr.com>`. Set `RESEND_API_KEY` only on the production Convex deployment, and set the same canonical HTTPS `AUTH_JWT_ISSUER` in Next.js and Convex. Follow the [security rollout runbook](planning/security-production-runbook.md) for domain verification, all required settings, the one-time sign-in cutover, and old-data cleanup. Admin access and deletion approvals are covered in the [admin dashboard runbook](planning/admin-dashboard-runbook.md).

## WhatsApp Workspace

The workspace includes a ranked seller action queue, seller-recorded orders and outcomes, payment reminders, and connection health. WhatsApp replies require a qualified connection and separately authorized sending scopes. Status viewer collection and unsolicited outreach are not available. Seller-recorded outcomes do not count as independently confirmed recovered revenue.

Onboarding and **Settings → Connection** offer **Meta Cloud API** (recommended for eligible WhatsApp Business app numbers) and **Evolution Go** (unofficial QR or pairing-code setup). Options are enabled independently on the Convex deployment. Pipelixr does not automatically migrate or replace a provider that still has a connection or an in-progress setup.

- **Meta Cloud API:** Complete the [Meta Cloud API Coexistence runbook](planning/meta-whatsapp-runbook.md), then enable signup with `META_WHATSAPP_ENABLED=true`. Outbound messaging has a separate gate.
- **Evolution Go:** Configure the provider and webhook URL, then enable `FOUNDATION_PROVIDER_ENABLED` and `FOUNDATION_PROVIDER_CONTRACT_VERIFIED` after qualifying the deployed build using the [Phase 1 runbook](planning/phase-1-runbook.md).

Deploy the Convex functions before releasing the matching frontend. Test each option with a separate pilot workspace and number. To switch an existing Evolution Go workspace, revoke it and reset it after the remote instance is removed. To switch an existing Meta workspace, disconnect the official link in the WhatsApp Business app and wait for Meta’s offboarding webhook to release the binding.

## Products and services catalogue

**Settings → Products & services** stores what the business sells, one item at a time: name, customer aliases, category, description, options, availability, photos/videos, and an amount in naira. Each item has its own quote setting, so owners choose per item whether Pipelixr may state the saved amount.

- **Quote this amount automatically** answers product and amount questions with the exact saved figure, using a deterministic matcher rather than the language model. The reply can only use fields stored on that item.
- **Off (the default)** still answers availability and product questions, but sends the amount request to the owner before anything about the amount is sent.
- Bargaining, discounts, payment details, delivery fees, and stated customer amounts always go through the existing commercial-review gate. A workspace-level **never quote prices** setting overrides every item.
- Requests that match no saved item are counted in **Customers asked for**, where the owner can add the missing item or dismiss it. Adding the item marks the request converted.

Catalogue media is uploaded directly from the browser to Cloudinary with a short-lived signature minted by Convex. Configure these on the **Convex deployment** (not as `NEXT_PUBLIC` variables):

```bash
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

Uploads are restricted to `businesses/<businessId>/catalog` and re-validated when an item is saved: images up to 10 MB, videos up to 50 MB, six assets per item. The API secret never reaches the browser. Without these variables the catalogue still works and the media controls stay hidden. Pipelixr holds media requests for the owner; it does not yet send images or video from WhatsApp.

Legacy `inventory` rows can be imported once with `internal.migrations.catalogFromLegacyInventory` (`{ dryRun: true }` first). The import keeps names and naira amounts, defaults each item to owner-confirmed quoting, and does not copy legacy images.

## Local Development

Use Node.js 24. The public pages can run without a real provider. For signed-in work, configure a separate development or preview deployment using `.env.example` and the [security runbook](planning/security-production-runbook.md); don't copy live credentials into local test runs.

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

### Verify a release candidate

Run in a checkout with no production `.env.local`. Set `NEXT_PUBLIC_CONVEX_URL` to `https://local-audit.invalid` in the build environment for the isolated browser smoke.

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm exec -- playwright install chromium
npm run test:browser
```

Run type generation and build sequentially; both write `.next`. The smoke starts a loopback server, blocks external browser requests, and exercises signed-out routes and signed-in billing with local fixtures. It does not use a real sign-in or payment account. To use an installed Chrome instead of downloading Chromium, set `PIPELIXR_BROWSER_CHANNEL=chrome`.

### Search and link previews

The canonical origin defaults to `https://www.pipelixr.com`. If the production domain changes, set `NEXT_PUBLIC_SITE_URL` to the new HTTPS origin before building so canonical URLs, social cards, and the sitemap all agree. Public metadata and the sitemap page list live in `src/lib/seo.ts`. Auth and workspace pages use `noindex` and are not in the sitemap.

After deploying, submit `/sitemap.xml` for the canonical domain in Google Search Console. Social apps and browsers may cache old previews and icons.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
