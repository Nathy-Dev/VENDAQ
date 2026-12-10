export async function sendBrandedEmail({ email, purpose, token, deliveryId }: { email: string; purpose: "signup" | "reset"; token: string; deliveryId: string }) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const origin = new URL(process.env.AUTH_JWT_ISSUER ?? "");
  if (!apiKey || origin.protocol !== "https:" || origin.origin !== process.env.AUTH_JWT_ISSUER || !/^[\w-]{43}$/.test(token)) throw new Error("ACCOUNT_EMAIL_NOT_CONFIGURED");
  const signup = purpose === "signup";
  const link = new URL(signup ? "/verify-email" : "/reset-password", origin);
  link.hash = `token=${token}`;
  const title = signup ? "Verify your email address" : "Reset your password";
  const subject = signup ? "Verify your email for Pipelixr" : "Reset your Pipelixr password";
  const action = signup ? "Verify email and set password" : "Choose a new password";
  const message = signup
    ? "Thanks for choosing Pipelixr. Confirm this email address and set a password to finish creating your workspace account."
    : "We received a request to reset the password for your Pipelixr account. Use the link below to choose a new password.";
  const expiry = "For your security, this link is valid for up to 30 minutes and can only be used once.";
  const disclaimer = "If you didn't request this, you can ignore this email. No changes will be made to your account.";
  const text = `PIPELIXR\n\n${title}\n\n${message}\n\n${action}: ${link.href}\n\n${expiry}\n${disclaimer}\n\nThe Pipelixr Team`;
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f3f8f6;color:#171717;font-family:Arial,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #e1ebe7;border-radius:16px"><tr><td style="padding:36px"><div style="font-size:24px;font-weight:700;color:#087a57;letter-spacing:-0.5px">Pipelixr</div><div style="margin-top:20px;color:#4b635a;font-size:12px;font-weight:700;letter-spacing:1.5px">ACCOUNT SECURITY</div><h1 style="font-size:26px;line-height:1.25;margin:10px 0 16px">${title}</h1><p style="font-size:16px;line-height:1.6;margin:0 0 24px">${message}</p><a href="${link.href}" style="display:inline-block;padding:13px 20px;background:#087a57;color:#fff;border-radius:8px;text-decoration:none;font-size:15px;font-weight:700">${action}</a><p style="color:#4b635a;font-size:14px;line-height:1.6;margin:24px 0 12px">${expiry}</p><p style="color:#4b635a;font-size:14px;line-height:1.6;margin:0">${disclaimer}</p><p style="margin:28px 0 0;padding-top:20px;border-top:1px solid #e1ebe7;font-size:14px">The Pipelixr Team</p></td></tr></table></td></tr></table></body></html>`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `account-email/${deliveryId}` },
    body: JSON.stringify({ from: "Pipelixr <verify@pipelixr.com>", to: [email], subject, text, html }),
  });
  if (!response.ok) throw new Error("ACCOUNT_EMAIL_SEND_FAILED");
}
