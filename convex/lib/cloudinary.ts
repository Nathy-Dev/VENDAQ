/**
 * Cloudinary signed-upload helpers.
 *
 * Owners upload catalogue images and videos straight from the browser to
 * Cloudinary using a short-lived signature minted by a Convex action. The API
 * secret never reaches the client. Metadata is validated again when the item is
 * saved, so a tampered upload cannot be attached to another workspace.
 */

export type CloudinaryConfig = {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
};

export function cloudinaryConfig(): CloudinaryConfig | null {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return null;
  return { cloudName, apiKey, apiSecret };
}

export function cloudinaryMediaFolder(businessId: string): string {
  return `businesses/${businessId}/catalog`;
}

export function cloudinaryUploadUrl(cloudName: string, resourceType: "image" | "video"): string {
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`;
}

export function cloudinaryDestroyUrl(cloudName: string, resourceType: "image" | "video"): string {
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/destroy`;
}

async function sha1Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Cloudinary expects alphabetically sorted `key=value` pairs followed by the secret. */
export async function signCloudinaryParams(params: Record<string, string | number>, apiSecret: string): Promise<string> {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return await sha1Hex(`${canonical}${apiSecret}`);
}
