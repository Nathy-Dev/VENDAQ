"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  BILLING_PLAN_KEYS, BILLING_PLANS, DEFAULT_BILLING_POLICY, defaultPlanContent,
  type BillingInterval, type BillingPlan, type PublicBillingCatalog,
} from "../../convex/lib/billingCatalog";
import { billingChargeNote, nairaFromKobo } from "@/lib/plan-presentation";
import {
  ArrowRight, AudioWaveform, BadgeCheck, Boxes, CakeSlice, CalendarCheck2, Check, CheckCheck, ChevronDown,
  Clock3, Cpu, Eye, House, Languages, ListChecks, LockKeyhole, Menu, MessageSquareText,
  ReceiptText, ShieldCheck, Shirt, Smartphone, Sparkles, Tag, UserCheck, UsersRound, X,
} from "lucide-react";
import Brand from "./Brand";
import styles from "./LandingPage.module.css";

const navigation = [
  { href: "#product", label: "How it works" },
  { href: "#capabilities", label: "Capabilities" },
  { href: "#pricing", label: "Pricing" },
  { href: "#questions", label: "FAQ" },
];

const metaTrustPoints = [
  {
    icon: BadgeCheck,
    title: "Meta Embedded Signup",
    text: "Connect eligible numbers through Meta's official onboarding flow.",
  },
  {
    icon: Smartphone,
    title: "Keep your Business app",
    text: "Use Pipelixr alongside your existing WhatsApp Business app.",
  },
  {
    icon: LockKeyhole,
    title: "Verified & encrypted",
    text: "Signed webhook delivery, encrypted credentials, and disconnect anytime.",
  },
] as const;

const painPoints = [
  "40+ unread “How much?” chats waiting every morning",
  "Ready buyers buried under casual messages",
  "Typing the same prices and delivery fees all day",
  "Forgotten follow-ups that quietly turn into lost orders",
];

const agentOutcomes = [
  "Hot buying intent surfaced the moment a buyer chats",
  "Saved catalog prices, stock, and delivery pulled automatically",
  "On-brand drafts or approved replies in English and Pidgin",
  "Follow-ups queued, receipts flagged, and orders tracked",
];

const agentLoop = [
  {
    step: "01",
    label: "Sense",
    icon: Eye,
    title: "Reads the real message",
    text: "Text, Pidgin, voice notes, product photos, and transfer receipts.",
    tag: "Multimodal input",
  },
  {
    step: "02",
    label: "Check",
    icon: Cpu,
    title: "Checks your business rules",
    text: "Matches saved items, exact prices, stock, and quote permissions.",
    tag: "Grounded lookup",
  },
  {
    step: "03",
    label: "Act",
    icon: Sparkles,
    title: "Drafts or sends safely",
    text: "Prepares the reply or sends automatically in authorized chats.",
    tag: "Policy guarded",
  },
  {
    step: "04",
    label: "Follow up",
    icon: Clock3,
    title: "Keeps the deal moving",
    text: "Queues check-ins for silent buyers and hands edge cases to you.",
    tag: "Action queue",
  },
];

const actionQueuePreview = [
  {
    initials: "AO",
    name: "Amara",
    summary: "Brown linen set · Medium · Abuja by Friday",
    action: "Reply ready · ₦38,000",
    tone: "ready",
  },
  {
    initials: "TA",
    name: "Tobi",
    summary: "20-piece wholesale order · Ready to pay",
    action: "Follow-up in 2 hrs",
    tone: "queued",
  },
  {
    initials: "CN",
    name: "Chidinma",
    summary: "Transfer receipt uploaded · Lekki delivery",
    action: "Needs your check",
    tone: "review",
  },
] as const;

const capabilities = [
  { icon: Languages, title: "English & Pidgin", text: "Understands natural Nigerian chat, slang, and buying urgency." },
  { icon: AudioWaveform, title: "Voice notes & receipts", text: "Transcribes voice notes and inspects product photos and payment proofs." },
  { icon: Tag, title: "Catalog-grounded quotes", text: "States only your approved prices. Holds bargaining and discounts for you." },
  { icon: ListChecks, title: "Smart follow-up queue", text: "Spots silent high-intent buyers and queues timely check-ins." },
  { icon: CalendarCheck2, title: "Booking coordination", text: "Captures dates and keeps appointment requests moving from chat." },
  { icon: ShieldCheck, title: "Human-in-the-loop safety", text: "Unclear, payment, or sensitive chats pause for your sign-off." },
];

const businessTypes = [
  { icon: Shirt, title: "Fashion & beauty", text: "Sizes, shades, prices, and delivery answered before buyers move on." },
  { icon: CakeSlice, title: "Food, cakes & events", text: "Capture dates, quantities, and locations to keep quotes moving." },
  { icon: House, title: "Retail & gadgets", text: "Compare options, confirm stock, and follow up on hot interest." },
  { icon: Boxes, title: "Wholesalers & bulk", text: "Qualify quantities and revisit big quotes before they go cold." },
];

const steps = [
  { number: "01", title: "Create your workspace", text: "Explore the action queue and set up your business before connecting WhatsApp." },
  { number: "02", title: "Connect WhatsApp", text: "Link an authorized number after reviewing the provider options and terms." },
  { number: "03", title: "Teach & set rules", text: "Add products, prices, and policies. Start in draft mode, then enable approved automation." },
];

const questions = [
  {
    question: "Who is Pipelixr built for?",
    answer: "Chat-first businesses selling on WhatsApp that answer repeat questions about prices, stock, delivery, bookings, or payment, and want fewer buyers slipping through the scroll.",
  },
  {
    question: "Does the agent send messages automatically?",
    answer: "Only if you turn it on. Complete Teach Pipelixr first, then separately authorize one-to-one replies or individual groups. Draft-only mode is always available, and groups stay silent until enabled individually.",
  },
  {
    question: "Can it handle Pidgin, voice notes, and images?",
    answer: "Yes. It works with English and Pidgin chats, transcribes supported voice notes, and analyses supported product images and payment receipts. Unclear, unsupported, or sensitive cases can be held for review instead of guessing.",
  },
  {
    question: "How does WhatsApp connection work?",
    answer: "Depending on workspace availability, connect an eligible WhatsApp Business app number via the official Meta Cloud API, or pair with Evolution Go using a QR or pairing code. Evolution Go is an unofficial provider: WhatsApp may restrict or ban the number, and you must accept that risk before pairing.",
  },
  {
    question: "What counts as an AI-assisted customer chat?",
    answer: "Each customer conversation counts once per usage period when Pipelixr assists it. Paid allowances reset monthly (including annual plans). The free trial carries a single allowance.",
  },
  {
    question: "When does the free trial start?",
    answer: "When you connect WhatsApp or Pipelixr assists your first customer chat, whichever comes first. You can set up your business details earlier, subject to a setup deadline.",
  },
  {
    question: "Can I control replies and customer data?",
    answer: "Yes. You control where the agent may reply, can pause automation anytime, and can monitor connection health. Your workspace includes retention settings and deletion requests for contact records.",
  },
];

const salesScenarios = [
  {
    name: "Amara",
    initials: "AO",
    buyer: "Brown linen set in Medium? Need it in Abuja by Friday.",
    tools: [
      { name: "parse_intent", result: "High intent · Abuja" },
      { name: "catalog_lookup", result: "In stock · ₦38,000" },
      { name: "guardrail_check", result: "Auto-reply allowed" },
    ],
    reply: "Yes, Medium is ₦38,000. Abuja delivery is 2–3 days, so it arrives by Friday!",
    followUp: "Tomorrow, 10:00 AM",
    status: "Sent",
    tone: "sent",
  },
  {
    name: "Tobi",
    initials: "TA",
    buyer: "Discount for 20 pieces? Ready to pay today.",
    tools: [
      { name: "parse_intent", result: "Bulk · 20 units" },
      { name: "catalog_lookup", result: "Wholesale tier" },
      { name: "guardrail_check", result: "Owner review" },
    ],
    reply: "Flagged your 20-piece order for our wholesale rate. Total coming shortly!",
    followUp: "Owner alert sent",
    status: "For review",
    tone: "review",
  },
  {
    name: "Chidinma",
    initials: "CN",
    buyer: "Sent transfer receipt. Confirm for Lekki today?",
    tools: [
      { name: "read_image", result: "Receipt detected" },
      { name: "extract_context", result: "Lekki · Same day" },
      { name: "guardrail_check", result: "Verify payment" },
    ],
    reply: "Receipt received and flagged. I’ll confirm Lekki dispatch once cleared.",
    followUp: "Verify in 30 mins",
    status: "Flagged",
    tone: "flagged",
  },
  {
    name: "Seyi",
    initials: "SO",
    buyer: "How much delivery go Ibadan? I wan order two.",
    tools: [
      { name: "parse_pidgin", result: "2 items · Ibadan" },
      { name: "delivery_lookup", result: "Shipping · ₦3,500" },
      { name: "guardrail_check", result: "Fee approved" },
    ],
    reply: "Ibadan delivery is ₦3,500. Reserving two now. Which colours?",
    followUp: "Check-in today",
    status: "Draft ready",
    tone: "ready",
  },
] as const;

const SCENARIO_DURATION_MS = 8200;
const STAGE_TIMINGS = [
  { stage: 1, at: 650 },
  { stage: 2, at: 1650 },
  { stage: 3, at: 2650 },
  { stage: 4, at: 3650 },
  { stage: 5, at: 4550 },
  { stage: 6, at: 5250 },
] as const;

function fallbackPlan(planKey: BillingPlan) {
  const { assistedConversationLimit, automation, enabledGroupLimit } = BILLING_PLANS[planKey];
  const benefits = { assistedConversationLimit, automation, enabledGroupLimit };
  const unavailable = { amountKobo: 0, enabled: false, available: false };
  return {
    benefits,
    content: defaultPlanContent(planKey, benefits),
    prices: { monthly: unavailable, annual: unavailable },
  };
}

const fallbackBillingCatalog: PublicBillingCatalog = {
  policy: { ...DEFAULT_BILLING_POLICY, checkoutEnabled: false, trialDays: 0, trialChatLimit: 0 },
  plans: {
    starter: fallbackPlan("starter"),
    growth: fallbackPlan("growth"),
    scale: fallbackPlan("scale"),
  },
};

function annualSavingPercent(catalog: PublicBillingCatalog) {
  const plans = Object.values(catalog.plans);
  const plan = plans.find((entry) => entry.prices.monthly.enabled && entry.prices.annual.enabled && entry.prices.monthly.amountKobo > 0);
  if (!plan) return 0;
  const fullYear = plan.prices.monthly.amountKobo * 12;
  const saved = fullYear - plan.prices.annual.amountKobo;
  return saved > 0 ? Math.round((saved / fullYear) * 100) : 0;
}

export default function LandingPage({ billing }: { billing: PublicBillingCatalog | null }) {
  const catalog = billing ?? fallbackBillingCatalog;
  const trialDays = billing?.policy.trialDays ?? 0;
  const signupLabel = trialDays ? "Start free trial" : "Create workspace";
  const planKeys = billing
    ? BILLING_PLAN_KEYS.filter((key) => key === "scale" || billing.plans[key].prices.monthly.enabled || billing.plans[key].prices.annual.enabled)
    : BILLING_PLAN_KEYS;
  const annualSaving = billing ? annualSavingPercent(billing) : 0;
  const [menuOpen, setMenuOpen] = useState(false);
  const [billingInterval, setBillingInterval] = useState<BillingInterval>("monthly");
  const menuButton = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    function closeOnOutsidePress(event: PointerEvent) {
      if (!header.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    const desktop = window.matchMedia("(min-width: 1001px)");
    function closeOnDesktop() {
      if (desktop.matches) setMenuOpen(false);
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOnOutsidePress);
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      desktop.removeEventListener("change", closeOnDesktop);
    };
  }, [menuOpen]);

  return (
    <div className={styles.page}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header ref={header} className={styles.header}>
        <div className={styles.navbar}>
          <Link href="/" aria-label="Pipelixr home" className={styles.brandLink}><Brand /></Link>
          <nav className={styles.desktopNav} aria-label="Main navigation">
            {navigation.map((entry) => <a href={entry.href} key={entry.href}>{entry.label}</a>)}
          </nav>
          <div className={styles.navActions}>
            <Link href="/login" className={styles.signIn}>Sign in</Link>
            <Link href="/signup" className={`${styles.primaryButton} ${styles.navCta}`}>{signupLabel}<ArrowRight size={15} aria-hidden="true" /></Link>
            <button ref={menuButton} type="button" className={styles.menuButton} aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen} aria-controls="landing-navigation" onClick={() => setMenuOpen((current) => !current)}>
              {menuOpen ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
            </button>
          </div>
        </div>
        <nav id="landing-navigation" className={styles.mobileNav} aria-label="Mobile navigation" hidden={!menuOpen}>
          {navigation.map((entry) => <a key={entry.href} href={entry.href} onClick={() => setMenuOpen(false)}>{entry.label}<ArrowRight size={15} aria-hidden="true" /></a>)}
          <Link href="/signup" onClick={() => setMenuOpen(false)}>{signupLabel}<ArrowRight size={15} aria-hidden="true" /></Link>
        </nav>
      </header>

      <main id="main-content" tabIndex={-1}>
        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.heroGlow} aria-hidden="true" />
          <div className={styles.heroCopy}>
            <span className={styles.kicker}>
              <span className={styles.kickerIcon}><WhatsAppIcon /></span>
              Your WhatsApp sales AI agent
            </span>
            <h1 id="hero-title">Stop losing buyers <span>to slow replies.</span></h1>
            <p className={styles.heroLead}>
              Your AI sales agent reads every WhatsApp chat, checks your catalog and rules, answers ready buyers, and queues every follow-up, all under your control.
            </p>
            <div className={styles.heroActions}>
              <Link href="/signup" className={`${styles.primaryButton} ${styles.heroPrimary}`}>{signupLabel}<ArrowRight size={17} aria-hidden="true" /></Link>
              <a href="#product" className={styles.secondaryButton}>See how the agent works</a>
            </div>
            <ul className={styles.heroTrust} aria-label="Pipelixr product assurances">
              {trialDays > 0 && <li><Check size={14} aria-hidden="true" /> {trialDays}-day free trial</li>}
              <li><Check size={14} aria-hidden="true" /> No card to sign up</li>
              <li><ShieldCheck size={14} aria-hidden="true" /> You set every rule</li>
            </ul>
            <a href="#meta-provider" className={styles.heroMetaBadge} aria-label="Official Meta Tech Provider: learn about Pipelixr's WhatsApp Business Platform integration">
              <span className={styles.heroMetaMark} aria-hidden="true"><MetaIcon size={22} /></span>
              <span className={styles.heroMetaText}>
                <strong>Official Meta Tech Provider</strong>
                <span>WhatsApp Business Platform</span>
              </span>
              <BadgeCheck size={16} className={styles.heroMetaVerified} aria-hidden="true" />
            </a>
          </div>
          <figure className={styles.heroVisual}>
            <LiveAgentDemo />
          </figure>
        </section>

        <section id="meta-provider" className={styles.metaTrustSection} aria-labelledby="meta-provider-title">
          <div className={styles.metaTrustCard}>
            <div className={styles.metaTrustIdentity}>
              <span className={styles.metaTrustEmblem} aria-hidden="true"><MetaIcon size={30} /></span>
              <div>
                <span className={styles.metaTrustEyebrow}>
                  <BadgeCheck size={13} aria-hidden="true" />
                  Verified WhatsApp integration
                </span>
                <h2 id="meta-provider-title">Official Meta Tech Provider</h2>
                <p>Built on the official WhatsApp Business Platform (Cloud API) for eligible business numbers.</p>
              </div>
            </div>
            <ul className={styles.metaTrustGrid} aria-label="Meta Tech Provider assurances">
              {metaTrustPoints.map(({ icon: Icon, title, text }) => (
                <li key={title} className={styles.metaTrustItem}>
                  <span className={styles.metaTrustItemIcon} aria-hidden="true"><Icon size={16} strokeWidth={1.9} /></span>
                  <div>
                    <strong>{title}</strong>
                    <p>{text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className={styles.contrastSection} aria-labelledby="contrast-title">
          <h2 id="contrast-title" className="sr-only">Before and after Pipelixr</h2>
          <div className={styles.contrastGrid}>
            <article className={styles.painCard}>
              <span className={styles.cardTagMuted}>Your inbox today</span>
              <h3>Sales leak while you reply manually.</h3>
              <ul>
                {painPoints.map((item) => (
                  <li key={item}><span className={styles.painDot} aria-hidden="true" />{item}</li>
                ))}
              </ul>
            </article>
            <article className={styles.reliefCard}>
              <span className={styles.cardTagLive}><span className={styles.livePulse} aria-hidden="true" />With Pipelixr agent</span>
              <h3>Every buyer gets a grounded next move.</h3>
              <ul>
                {agentOutcomes.map((item) => (
                  <li key={item}><Check size={15} aria-hidden="true" />{item}</li>
                ))}
              </ul>
            </article>
          </div>
        </section>

        <section id="product" className={styles.agentSection} aria-labelledby="agent-title">
          <div className={styles.sectionHeading}>
            <span className={styles.overline}>How the agent works</span>
            <h2 id="agent-title">Not a script. An agent that moves deals forward.</h2>
            <p>Each message runs through a clear four-step loop, grounded in your catalog and bounded by your rules.</p>
          </div>

          <ol className={styles.agentPipeline} aria-label="Agent execution loop">
            {agentLoop.map(({ step, label, icon: Icon, title, text, tag }) => (
              <li className={styles.pipelineStep} key={step}>
                <div className={styles.pipelineTop}>
                  <span className={styles.pipelineIcon}><Icon size={17} aria-hidden="true" /></span>
                  <span className={styles.pipelineMeta}>{step} · {label}</span>
                </div>
                <h3>{title}</h3>
                <p>{text}</p>
                <span className={styles.pipelineTag}>{tag}</span>
              </li>
            ))}
          </ol>

          <div className={styles.queueShowcase}>
            <div className={styles.queueCopy}>
              <span className={styles.overline}>One prioritized queue</span>
              <h3>Know who to close next at a glance.</h3>
              <p>Instead of scrolling through hundreds of unread chats, open a ranked view of ready buyers, queued follow-ups, and receipts waiting for your eye.</p>
              <Link href="/signup" className={styles.inlineLink}>{signupLabel} <ArrowRight size={16} aria-hidden="true" /></Link>
            </div>
            <div className={styles.queuePanel} aria-label="Illustrative seller action queue">
              <div className={styles.queueHeader}>
                <div><MessageSquareText size={16} aria-hidden="true" /><strong>Agent action queue</strong></div>
                <span>Example · Live state</span>
              </div>
              {actionQueuePreview.map((row) => (
                <div className={styles.queueRow} key={row.name}>
                  <span className={styles.queueAvatar} aria-hidden="true">{row.initials}</span>
                  <div className={styles.queueRowBody}>
                    <strong>{row.name}</strong>
                    <small>{row.summary}</small>
                  </div>
                  <span className={`${styles.queueChip} ${styles[`chip_${row.tone}`]}`}>{row.action}</span>
                </div>
              ))}
              <p className={styles.queueFoot}><Check size={13} aria-hidden="true" /> Connect seller-recorded orders directly to conversations.</p>
            </div>
          </div>
        </section>

        <section id="capabilities" className={styles.capabilitiesSection} aria-labelledby="capabilities-title">
          <div className={styles.sectionHeading}>
            <span className={styles.overline}>Built for how selling actually happens</span>
            <h2 id="capabilities-title">Fluent in real WhatsApp chats.</h2>
          </div>

          <div className={styles.capabilityGrid}>
            {capabilities.map(({ icon: Icon, title, text }) => (
              <article className={styles.capabilityCard} key={title}>
                <span className={styles.capabilityIcon}><Icon size={19} strokeWidth={1.8} aria-hidden="true" /></span>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>

          <div className={styles.businessStrip} aria-labelledby="businesses-title">
            <h3 id="businesses-title">Built for chat-first sellers</h3>
            <div className={styles.businessGrid}>
              {businessTypes.map(({ icon: Icon, title, text }) => (
                <article className={styles.businessCard} key={title}>
                  <span><Icon size={18} strokeWidth={1.8} aria-hidden="true" /></span>
                  <div>
                    <strong>{title}</strong>
                    <p>{text}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="how-it-works" className={styles.processSection} aria-labelledby="process-title">
          <div className={styles.processHeader}>
            <div>
              <span className={styles.overline}>Live in minutes</span>
              <h2 id="process-title">Set the rules once. Let the agent handle the legwork.</h2>
            </div>
            <p>Start safe with suggested replies, then turn on automation where you trust it.</p>
          </div>
          <ol className={styles.steps}>
            {steps.map((step) => (
              <li key={step.number}>
                <span className={styles.stepNumber}>{step.number}</span>
                <div><h3>{step.title}</h3><p>{step.text}</p></div>
              </li>
            ))}
          </ol>
        </section>

        <section id="pricing" className={styles.pricingSection} aria-labelledby="pricing-title">
          <div className={styles.pricingHeader}>
            <div>
              <span className={styles.overline}>Simple, naira-first pricing</span>
              <h2 id="pricing-title">Start free. Scale as chats grow.</h2>
              <p>{billing && trialDays > 0 ? `Includes a free ${trialDays}-day Growth trial with ${billing.policy.trialChatLimit.toLocaleString("en-NG")} AI-assisted customer chats. Clock starts when you connect WhatsApp or assist your first chat. No card, no auto-renewal.` : "No card required to create a workspace. Review plans before choosing to subscribe."}</p>
            </div>
            {billing && <div className={styles.billingToggle} role="group" aria-label="Billing interval">
              <button type="button" aria-pressed={billingInterval === "monthly"} onClick={() => setBillingInterval("monthly")}>Monthly</button>
              <button type="button" aria-pressed={billingInterval === "annual"} onClick={() => setBillingInterval("annual")}>Annual{annualSaving > 0 && <span>Save {annualSaving}%</span>}</button>
            </div>}
          </div>
          <div className={styles.pricingGrid}>
            {planKeys.map((planKey) => {
              const plan = catalog.plans[planKey];
              const name = BILLING_PLANS[planKey].name;
              const featured = planKey === "growth";
              const price = plan.prices[billingInterval];
              const amount = price.amountKobo;
              const unavailable = !price.enabled && planKey !== "scale";
              return (
                <article className={`${styles.pricingCard} ${featured ? styles.featuredPlan : ""}`} key={planKey}>
                  {featured && trialDays > 0 && <span className={styles.popularLabel}>Try this plan free</span>}
                  <div className={styles.planTop}><h3>{name}</h3></div>
                  <p className={styles.planDescription}>{plan.content.description}</p>
                  <div className={styles.price}>
                    <strong className={unavailable ? styles.priceUnavailable : undefined}>{price.enabled ? nairaFromKobo(amount) : planKey === "scale" ? "Talk to us" : "Check at signup"}</strong>
                    {price.enabled && <span>/{billingInterval === "monthly" ? "month" : "year"}</span>}
                  </div>
                  {price.enabled && billingInterval === "annual" && <p className={styles.annualNote}>Billed yearly, upfront</p>}
                  <div className={styles.planDivider} />
                  <strong className={styles.planAllowance}>{plan.benefits.assistedConversationLimit.toLocaleString("en-NG")} AI-assisted chats / month</strong>
                  <ul className={styles.planFeatures}>
                    {plan.content.highlights.map((feature) => <li key={feature}><Check size={15} aria-hidden="true" />{feature}</li>)}
                  </ul>
                  {!price.enabled && planKey === "scale" ? <a href={`mailto:${catalog.policy.contactEmail}`} className={styles.planButton}>Ask about Scale <ArrowRight size={15} aria-hidden="true" /></a> : <Link className={`${styles.planButton} ${featured ? styles.planButtonFeatured : ""}`} href="/signup">{signupLabel} <ArrowRight size={15} aria-hidden="true" /></Link>}
                </article>
              );
            })}
          </div>
          <p className={styles.pricingFootnote}>{!billing ? <>Prices aren’t available right now. <Link href="/login">Sign in to check Billing</Link> or visit again shortly. </> : billing.policy.checkoutEnabled ? null : "New online payments are paused. "}Subscriptions renew until cancelled. Group and reply features depend on your WhatsApp provider and permissions. Paystack processes payments in Nigerian naira. {billingChargeNote} <Link href="/legal/billing">Billing &amp; Refund Terms</Link>.</p>
        </section>

        <section id="safety" className={styles.controlSection} aria-labelledby="control-title">
          <div className={styles.controlCopy}>
            <span className={styles.darkOverline}>Agent guardrails</span>
            <h2 id="control-title">Autonomous where you allow. Silent everywhere else.</h2>
            <p>Draft first, then authorize one-to-one chats or individual groups. Bargaining, payment checks, and sensitive edge cases wait for you.</p>
            <Link href="/signup" className={styles.lightButton}>{signupLabel} <ArrowRight size={16} aria-hidden="true" /></Link>
          </div>
          <div className={styles.controlPanel}>
            <div className={styles.controlPanelHeader}><div><ShieldCheck size={18} aria-hidden="true" /><strong>Agent permissions</strong></div><span>Seller controlled</span></div>
            <ControlRow icon={UserCheck} title="One-to-one customers" note="Requires separate authorization" enabled />
            <ControlRow icon={UsersRound} title="Customer community" note="Enabled individually" enabled />
            <ControlRow icon={UsersRound} title="Wholesale network" note="Silent by default" />
            <ControlRow icon={ReceiptText} title="Receipts & discounts" note="Always held for review" guarded />
            <p><ShieldCheck size={14} aria-hidden="true" /> You control customer authorization, every enabled group, and pause anytime.</p>
          </div>
        </section>

        <section id="questions" className={styles.faqSection} aria-labelledby="faq-title">
          <div className={styles.faqIntro}>
            <span className={styles.overline}>FAQ</span>
            <h2 id="faq-title">Quick answers before you launch.</h2>
            <p>How the agent works, what it costs, and where you stay in control.</p>
          </div>
          <div className={styles.questions}>
            {questions.map((entry) => (
              <details key={entry.question}>
                <summary>{entry.question}<span><ChevronDown size={17} aria-hidden="true" /></span></summary>
                <p>{entry.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <aside id="privacy" className={styles.connectionNote}>
          <ShieldCheck size={20} strokeWidth={1.8} aria-hidden="true" />
          <div>
            <h2>Connection health is monitored</h2>
            <p>Pipelixr logs interruptions and uncertain sends for review. Connect only a number you manage; full provider and retention terms appear before pairing.</p>
          </div>
        </aside>

        <section className={styles.finalCta} aria-labelledby="start-title">
          <div className={styles.finalCtaGlow} aria-hidden="true" />
          <div>
            <span className={styles.finalEyebrow}>Your buyers are already texting</span>
            <h2 id="start-title">Put your WhatsApp sales agent to work.</h2>
            <p>{trialDays > 0 ? `Start free for ${trialDays} days. ` : ""}Set up your workspace, connect when ready, and stop missing warm buyers.</p>
          </div>
          <Link href="/signup" className={styles.finalButton}>{signupLabel} <ArrowRight size={17} aria-hidden="true" /></Link>
        </section>
      </main>

      <footer className={styles.footer}>
        <Link href="/" aria-label="Pipelixr home"><Brand /></Link>
        <p>Built for the business happening in your chats.</p>
        <span className={styles.footerMeta}>
          <MetaIcon size={18} />
          Official Meta Tech Provider
        </span>
        <nav aria-label="Footer navigation">
          <Link href="/legal/terms">Terms</Link>
          <Link href="/legal/privacy">Privacy</Link>
          <Link href="/legal/billing">Billing</Link>
          <Link href="/legal/subprocessors">Subprocessors</Link>
          <Link href="/login">Sign in</Link>
        </nav>
        <small>© {new Date().getFullYear()} Pipelixr</small>
      </footer>
    </div>
  );
}

function ControlRow({ icon: Icon, title, note, enabled = false, guarded = false }: { icon: typeof UsersRound; title: string; note: string; enabled?: boolean; guarded?: boolean }) {
  return (
    <div className={styles.controlRow}>
      <span><Icon size={17} aria-hidden="true" /></span>
      <div>
        <strong>{title}</strong>
        <small>{note}</small>
        <span className="sr-only">{guarded ? "Held for review" : enabled ? "Enabled in this example" : "Disabled in this example"}</span>
      </div>
      {guarded ? (
        <span className={styles.guardBadge} aria-hidden="true">Review</span>
      ) : (
        <span className={`${styles.toggle} ${enabled ? "" : styles.toggleOff}`} aria-hidden="true"><i /></span>
      )}
    </div>
  );
}

function LiveAgentDemo() {
  const [scenarioIndex, setScenarioIndex] = useState(0);
  const [stage, setStage] = useState(6);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const scenario = salesScenarios[scenarioIndex];

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      setReducedMotion(media.matches);
      if (media.matches) setStage(6);
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (reducedMotion || paused) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timers: number[] = [];
    for (const step of STAGE_TIMINGS) {
      timers.push(window.setTimeout(() => setStage(step.stage), step.at));
    }
    timers.push(
      window.setTimeout(() => {
        setStage(0);
        setScenarioIndex((current) => (current + 1) % salesScenarios.length);
      }, SCENARIO_DURATION_MS),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [scenarioIndex, paused, reducedMotion]);

  const activeToolIndex = Math.min(Math.max(stage - 1, 0), scenario.tools.length - 1);
  const activeTool = scenario.tools[activeToolIndex];
  const toolDone = stage >= 4;
  const showToolPill = stage >= 1;
  const showReplyBubble = stage >= 4;
  const showReplyText = stage >= 5;
  const showFollowUp = stage >= 6;

  return (
    <div
      className={styles.agentDemo}
      data-live-agent-demo="true"
      data-paused={paused ? "true" : "false"}
      role="region"
      aria-label="Animated preview showing how the Pipelixr AI sales agent reads a WhatsApp chat, checks your catalog and rules, replies in chat, and queues a follow-up"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className={styles.agentDemoBackdrop} aria-hidden="true" />
      <div className={styles.agentOrbitRing} aria-hidden="true" />

      <div className={styles.bubbleStream} key={scenarioIndex}>
        <div className={`${styles.chatBubble} ${styles.buyerBubble}`}>
          <div className={styles.bubbleMeta}>
            <span className={styles.buyerAvatar} aria-hidden="true">{scenario.initials}</span>
            <strong>{scenario.name}</strong>
            <small>now</small>
          </div>
          <p>{scenario.buyer}</p>
        </div>

        {showToolPill && (
          <div className={styles.agentToolPill} key={toolDone ? "done" : activeToolIndex}>
            <span className={toolDone ? styles.toolCheckIcon : styles.toolSpinIcon} aria-hidden="true">
              {toolDone ? <Check size={10} strokeWidth={3} /> : <i />}
            </span>
            <code>{toolDone ? "rules_verified" : activeTool.name}</code>
            <span>{activeTool.result}</span>
          </div>
        )}

        {showReplyBubble && (
          <div className={`${styles.chatBubble} ${styles.agentBubble} ${showReplyText ? "" : styles.agentBubbleTyping}`}>
            <div className={styles.bubbleMeta}>
              <span className={styles.agentMiniMark} aria-hidden="true"><Brand compact /></span>
              <strong>Pipelixr</strong>
              <small className={`${styles.statusChip} ${styles[`status_${scenario.tone}`]}`}>
                {showReplyText ? (
                  <>
                    {scenario.tone === "sent" && <CheckCheck size={11} strokeWidth={2.5} aria-hidden="true" />}
                    {scenario.status}
                  </>
                ) : "Typing"}
              </small>
            </div>
            {showReplyText ? (
              <p className={styles.replyReveal}>{scenario.reply}</p>
            ) : (
              <div className={styles.typingDots} aria-hidden="true">
                <i /><i /><i />
              </div>
            )}
          </div>
        )}
      </div>

      <div className={styles.agentCenterpiece} aria-hidden="true">
        <div className={styles.agentMascotHalo} />
        <picture>
          <source media="(prefers-reduced-motion: no-preference)" srcSet="/pipelixr-agent-typing-loop.webp" type="image/webp" />
          <Image
            className={styles.agentArtwork}
            src="/pipelixr-agent-typing-still.webp"
            width={340}
            height={255}
            priority
            unoptimized
            alt=""
          />
        </picture>
        <div className={styles.agentFloorShadow} />
      </div>

      <div className={styles.followUpSlot}>
        {showFollowUp && (
          <div className={styles.followUpChip}>
            <span className={styles.followUpIcon} aria-hidden="true"><Clock3 size={13} /></span>
            <div>
              <strong>Next action queued</strong>
              <small>{scenario.followUp}</small>
            </div>
            <span className={styles.followUpCheck} aria-hidden="true"><Check size={11} strokeWidth={2.8} /></span>
          </div>
        )}
      </div>
    </div>
  );
}

function MetaIcon({ size = 24 }: { size?: number }) {
  return (
    <Image
      src="/meta-logo.svg"
      width={size}
      height={Math.round((size * 191) / 287.56)}
      unoptimized
      alt=""
      aria-hidden="true"
    />
  );
}

function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path fill="currentColor" d="M12 2a9.6 9.6 0 0 0-8.3 14.4L2.4 21.6l5.3-1.3A9.6 9.6 0 1 0 12 2Zm0 2a7.6 7.6 0 1 1-3.9 14.1l-.4-.2-2.4.6.6-2.3-.3-.4A7.6 7.6 0 0 1 12 4Zm-3.1 3.7c-.2 0-.5.1-.7.3-.2.2-.8.8-.8 2s.8 2.3.9 2.5c.1.2 1.6 2.5 4 3.4 2 .8 2.4.6 2.8.6.5 0 1.4-.6 1.6-1.1.2-.5.2-1 .1-1.1-.1-.1-.3-.2-.6-.4l-1.7-.8c-.2-.1-.4-.1-.6.2l-.8 1c-.1.2-.3.2-.5.1a6.2 6.2 0 0 1-1.9-1.2 7 7 0 0 1-1.3-1.7c-.1-.2 0-.4.1-.5l.4-.5.2-.4c.1-.2 0-.4 0-.5l-.8-1.8c-.2-.4-.4-.4-.6-.4h-.4Z" />
    </svg>
  );
}
