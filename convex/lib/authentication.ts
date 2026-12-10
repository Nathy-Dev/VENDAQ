import { ConvexError } from "convex/values";

// Normalize only the address casing; do not guess provider-specific aliases.
export function normalizeEmail(value: string): string {
  const email = value.trim().toLowerCase();
  const [local, domain, extra] = email.split("@");
  const atom = /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+$/;
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const labels = domain?.split(".") ?? [];
  if (email.length > 254 || extra !== undefined || local.length > 64 || !local.split(".").every((part) => atom.test(part)) || labels.length < 2 || !labels.every((part) => label.test(part))) {
    throw new ConvexError({ code: "INVALID_CREDENTIALS" });
  }
  return email;
}

export function validatePassword(value: string, registering: boolean): void {
  // bcrypt ignores bytes after 72. Reject them instead of silently truncating.
  const length = new TextEncoder().encode(value).byteLength;
  if (length > 72 || value.length < (registering ? 12 : 1)) {
    throw new ConvexError({ code: "INVALID_CREDENTIALS" });
  }
}
