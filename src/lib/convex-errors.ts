import { ConvexError } from "convex/values";

export function convexErrorCode(error: unknown): string | undefined {
  if (error instanceof ConvexError && error.data && typeof error.data === "object" && "code" in error.data && typeof error.data.code === "string") return error.data.code;
}
