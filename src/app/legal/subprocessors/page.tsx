import LegalDocument from "@/components/LegalDocument";
import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata("/legal/subprocessors");

export default function SubprocessorsPage() {
  return <LegalDocument title="Subprocessor Register" summary="These providers may process data to deliver Pipelixr. Actual use depends on enabled features and deployment configuration. The operator must confirm contractual entities, locations, and safeguards before launch." sections={[
    { title: "Current service providers", bullets: ["Convex — application backend, database, functions, file and realtime infrastructure; account, workspace, message and operational data.", "Vercel — web application hosting and delivery; request metadata and application pages.", "OpenAI and/or configured AI model providers — requested AI classification, transcription, extraction, and response generation; relevant prompt and conversation context.", "Google — optional OAuth authentication; account identity and authentication metadata.", "Resend — delivery of verification and password recovery emails; recipient email address, message content, and delivery metadata.", "Paystack — checkout, recurring billing and payment verification; payer identity, transaction, plan and subscription records.", "Messaging connection infrastructure configured by the operator — transport of authorized WhatsApp messages and connection metadata."] },
    { title: "Safeguards", paragraphs: ["Providers receive only data needed for their role and are subject to contractual confidentiality, security, deletion, and data-protection obligations appropriate to the service. Cross-border processing must use a lawful transfer basis and documented assessment where required."] },
    { title: "Changes and objections", paragraphs: ["Material additions or replacements will be published here. Business controllers may object on reasonable data-protection grounds by contacting the privacy address before the announced change takes effect. If a reasonable alternative is unavailable, either party may end the affected service."] },
    { title: "Configuration caveat", paragraphs: ["This public register must match the providers actually enabled in production. Before launch and after infrastructure changes, the operator must reconcile this page with vendor contracts, deployment regions, environment configuration, and the internal subprocessor register."] },
  ]} />;
}
