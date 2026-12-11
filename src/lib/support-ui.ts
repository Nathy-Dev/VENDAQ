import type { Doc } from "../../convex/_generated/dataModel";

export type SupportCategory = Doc<"supportRequests">["category"];

export const supportCategoryLabels: Record<SupportCategory, string> = {
  billing: "Billing or plan changes",
  connection: "WhatsApp connection",
  duplicate_send: "Duplicate message",
  reply_quality: "AI reply quality",
  data_processing: "Missing or delayed data",
  other: "Something else",
};
