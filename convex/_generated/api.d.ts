/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as adminDeletion from "../adminDeletion.js";
import type * as aiRouter from "../aiRouter.js";
import type * as appointments from "../appointments.js";
import type * as assistantReply from "../assistantReply.js";
import type * as auth from "../auth.js";
import type * as billing from "../billing.js";
import type * as billingAccounts from "../billingAccounts.js";
import type * as billingAdmin from "../billingAdmin.js";
import type * as billingMoney from "../billingMoney.js";
import type * as businessProfile from "../businessProfile.js";
import type * as businessProfileHttp from "../businessProfileHttp.js";
import type * as catalog from "../catalog.js";
import type * as commerceIntelligence from "../commerceIntelligence.js";
import type * as communityEngine from "../communityEngine.js";
import type * as compliance from "../compliance.js";
import type * as connections from "../connections.js";
import type * as crons from "../crons.js";
import type * as directorySync from "../directorySync.js";
import type * as extensions from "../extensions.js";
import type * as followUps from "../followUps.js";
import type * as foundation from "../foundation.js";
import type * as foundationHttp from "../foundationHttp.js";
import type * as groups from "../groups.js";
import type * as http from "../http.js";
import type * as imageAnalysis from "../imageAnalysis.js";
import type * as ingestion from "../ingestion.js";
import type * as leadQualification from "../leadQualification.js";
import type * as lib_adminAuthorization from "../lib/adminAuthorization.js";
import type * as lib_aiRouter from "../lib/aiRouter.js";
import type * as lib_appointments from "../lib/appointments.js";
import type * as lib_assistantStyle from "../lib/assistantStyle.js";
import type * as lib_authEmail from "../lib/authEmail.js";
import type * as lib_authentication from "../lib/authentication.js";
import type * as lib_authorization from "../lib/authorization.js";
import type * as lib_billingAccess from "../lib/billingAccess.js";
import type * as lib_billingCatalog from "../lib/billingCatalog.js";
import type * as lib_billingLedger from "../lib/billingLedger.js";
import type * as lib_billingPlans from "../lib/billingPlans.js";
import type * as lib_billingSettings from "../lib/billingSettings.js";
import type * as lib_billingValidators from "../lib/billingValidators.js";
import type * as lib_businessPrompt from "../lib/businessPrompt.js";
import type * as lib_catalog from "../lib/catalog.js";
import type * as lib_classifier from "../lib/classifier.js";
import type * as lib_cloudinary from "../lib/cloudinary.js";
import type * as lib_commerceIntelligence from "../lib/commerceIntelligence.js";
import type * as lib_compliance from "../lib/compliance.js";
import type * as lib_contactPrivacy from "../lib/contactPrivacy.js";
import type * as lib_conversation from "../lib/conversation.js";
import type * as lib_conversationAi from "../lib/conversationAi.js";
import type * as lib_conversationRelevance from "../lib/conversationRelevance.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_events from "../lib/events.js";
import type * as lib_evolution from "../lib/evolution.js";
import type * as lib_googleCalendar from "../lib/googleCalendar.js";
import type * as lib_groq from "../lib/groq.js";
import type * as lib_groupGovernance from "../lib/groupGovernance.js";
import type * as lib_inboxAi from "../lib/inboxAi.js";
import type * as lib_journey from "../lib/journey.js";
import type * as lib_launch from "../lib/launch.js";
import type * as lib_meta from "../lib/meta.js";
import type * as lib_openaiTranscription from "../lib/openaiTranscription.js";
import type * as lib_paystack from "../lib/paystack.js";
import type * as lib_policy from "../lib/policy.js";
import type * as lib_sellerActions from "../lib/sellerActions.js";
import type * as lib_suggestions from "../lib/suggestions.js";
import type * as lib_totp from "../lib/totp.js";
import type * as lib_validators from "../lib/validators.js";
import type * as maintenance from "../maintenance.js";
import type * as measurement from "../measurement.js";
import type * as metaConnections from "../metaConnections.js";
import type * as metaHttp from "../metaHttp.js";
import type * as migrations from "../migrations.js";
import type * as productAnalytics from "../productAnalytics.js";
import type * as readOnly from "../readOnly.js";
import type * as sellerActions from "../sellerActions.js";
import type * as transcription from "../transcription.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  adminDeletion: typeof adminDeletion;
  aiRouter: typeof aiRouter;
  appointments: typeof appointments;
  assistantReply: typeof assistantReply;
  auth: typeof auth;
  billing: typeof billing;
  billingAccounts: typeof billingAccounts;
  billingAdmin: typeof billingAdmin;
  billingMoney: typeof billingMoney;
  businessProfile: typeof businessProfile;
  businessProfileHttp: typeof businessProfileHttp;
  catalog: typeof catalog;
  commerceIntelligence: typeof commerceIntelligence;
  communityEngine: typeof communityEngine;
  compliance: typeof compliance;
  connections: typeof connections;
  crons: typeof crons;
  directorySync: typeof directorySync;
  extensions: typeof extensions;
  followUps: typeof followUps;
  foundation: typeof foundation;
  foundationHttp: typeof foundationHttp;
  groups: typeof groups;
  http: typeof http;
  imageAnalysis: typeof imageAnalysis;
  ingestion: typeof ingestion;
  leadQualification: typeof leadQualification;
  "lib/adminAuthorization": typeof lib_adminAuthorization;
  "lib/aiRouter": typeof lib_aiRouter;
  "lib/appointments": typeof lib_appointments;
  "lib/assistantStyle": typeof lib_assistantStyle;
  "lib/authEmail": typeof lib_authEmail;
  "lib/authentication": typeof lib_authentication;
  "lib/authorization": typeof lib_authorization;
  "lib/billingAccess": typeof lib_billingAccess;
  "lib/billingCatalog": typeof lib_billingCatalog;
  "lib/billingLedger": typeof lib_billingLedger;
  "lib/billingPlans": typeof lib_billingPlans;
  "lib/billingSettings": typeof lib_billingSettings;
  "lib/billingValidators": typeof lib_billingValidators;
  "lib/businessPrompt": typeof lib_businessPrompt;
  "lib/catalog": typeof lib_catalog;
  "lib/classifier": typeof lib_classifier;
  "lib/cloudinary": typeof lib_cloudinary;
  "lib/commerceIntelligence": typeof lib_commerceIntelligence;
  "lib/compliance": typeof lib_compliance;
  "lib/contactPrivacy": typeof lib_contactPrivacy;
  "lib/conversation": typeof lib_conversation;
  "lib/conversationAi": typeof lib_conversationAi;
  "lib/conversationRelevance": typeof lib_conversationRelevance;
  "lib/crypto": typeof lib_crypto;
  "lib/events": typeof lib_events;
  "lib/evolution": typeof lib_evolution;
  "lib/googleCalendar": typeof lib_googleCalendar;
  "lib/groq": typeof lib_groq;
  "lib/groupGovernance": typeof lib_groupGovernance;
  "lib/inboxAi": typeof lib_inboxAi;
  "lib/journey": typeof lib_journey;
  "lib/launch": typeof lib_launch;
  "lib/meta": typeof lib_meta;
  "lib/openaiTranscription": typeof lib_openaiTranscription;
  "lib/paystack": typeof lib_paystack;
  "lib/policy": typeof lib_policy;
  "lib/sellerActions": typeof lib_sellerActions;
  "lib/suggestions": typeof lib_suggestions;
  "lib/totp": typeof lib_totp;
  "lib/validators": typeof lib_validators;
  maintenance: typeof maintenance;
  measurement: typeof measurement;
  metaConnections: typeof metaConnections;
  metaHttp: typeof metaHttp;
  migrations: typeof migrations;
  productAnalytics: typeof productAnalytics;
  readOnly: typeof readOnly;
  sellerActions: typeof sellerActions;
  transcription: typeof transcription;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
};
