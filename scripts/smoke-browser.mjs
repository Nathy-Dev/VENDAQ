import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import axe from "axe-core";
import { chromium } from "playwright";
import { checkAuthenticatedBilling } from "./smoke-billing.mjs";

const address = "127.0.0.1";
const port = Number(process.env.PIPELIXR_AUDIT_PORT || 3201);
const origin = `http://${address}:${port}`;
const publicRoutes = ["/", "/login", "/signup", "/reset-password", "/verify-email", "/legal/terms", "/legal/privacy", "/legal/billing"];
const privateRoutes = ["/billing", "/settings", "/admin/billing"];
const unknownRoutes = ["/no-such-route", "/admin/not-a-section"];
const routes = [...publicRoutes, ...privateRoutes, ...unknownRoutes];
const axeTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

async function waitForServer(server) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (server.exitCode !== null) break;
    const response = await fetch(origin, { signal: AbortSignal.timeout(2_000) }).catch(() => null);
    if (response?.ok) return;
    await delay(500);
  }
  throw new Error("Could not start the loopback server. Run npm run build first and check the Next.js output.");
}

async function checkRoute(page, pathname, requests) {
  requests.clear();
  const response = await page.goto(origin + pathname, { waitUntil: "networkidle" });
  const isUnknown = unknownRoutes.includes(pathname);
  assert.equal(response.status(), isUnknown ? 404 : 200, `${pathname}: HTTP status`);
  const headers = response.headers();
  assert.ok(headers["content-security-policy"]?.includes("frame-ancestors 'none'"), `${pathname}: CSP`);
  if (["/login", "/reset-password", "/billing", "/verify-email"].includes(pathname)) assert.equal(headers["referrer-policy"], "no-referrer");
  if (isUnknown) await page.getByRole("heading", { name: "Page not found" }).waitFor();
  if (privateRoutes.includes(pathname)) await page.getByRole("heading", { name: "Sign in to your workspace" }).waitFor();
  else assert.ok(!requests.has("/api/auth/session"), `${pathname}: public pages must not fetch a session`);
  assert.ok(![...requests].some((path) => /\.(mp4|webm)$/i.test(path)), `${pathname}: unexpectedly downloaded a video`);
  await checkAccessibility(page, pathname);
}

async function checkAccessibility(page, pathname) {
  const layout = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, autoplay: document.querySelectorAll("video[autoplay], audio[autoplay]").length }));
  assert.ok(layout.scroll <= layout.width + 1, `${pathname}: horizontal overflow (${layout.scroll}px at ${layout.width}px)`);
  assert.equal(layout.autoplay, 0, `${pathname}: unexpected autoplay`);

  await page.evaluate((source) => {
    if (window.axe) return;
    const nonce = document.querySelector("script[nonce]")?.nonce;
    if (!nonce) throw new Error("No CSP nonce available for local axe instrumentation");
    const script = document.createElement("script");
    script.nonce = nonce;
    script.text = source;
    document.head.append(script);
  }, axe.source);
  const violations = await page.evaluate(async (tags) => (await window.axe.run(document, { runOnly: { type: "tag", values: tags } })).violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(({ target }) => target) })), axeTags);
  assert.deepEqual(violations, [], `${pathname}: axe reported violations`);
}

async function checkKeyboardAndReturns(page) {
  await page.goto(origin, { waitUntil: "networkidle" });
  const demo = page.getByRole("group", { name: "Sample WhatsApp conversations" });
  const examples = ["Amara", "Tobi", "Chidinma", "Seyi", "Amara"];
  const next = demo.getByRole("button", { name: /Next example/ });
  for (const [index, example] of examples.entries()) {
    await demo.getByText(example, { exact: true }).waitFor();
    assert.match(await next.innerText(), new RegExp(`${index % 4 + 1}/4`));
    if (index < examples.length - 1) await next.press(index % 2 === 0 ? "Enter" : "Space");
  }

  await page.goto(`${origin}/login`, { waitUntil: "networkidle" });
  const password = page.getByLabel("Password", { exact: true });
  await page.getByRole("button", { name: "Show password" }).press("Space");
  assert.equal(await password.getAttribute("type"), "text");
  await page.getByRole("button", { name: "Hide password" }).press("Enter");
  assert.equal(await password.getAttribute("type"), "password");

  for (const destination of ["/billing?reference=px-browser-return", "/settings?section=support&topic=billing"]) {
    await page.goto(origin + destination);
    const signIn = page.getByRole("link", { name: "Sign in", exact: true });
    await signIn.waitFor();
    const target = new URL(await signIn.getAttribute("href"), origin);
    assert.equal(target.pathname, "/login");
    assert.equal(target.searchParams.get("next"), destination);
    await signIn.press("Enter");
    await page.waitForURL((url) => url.pathname === "/login");
    assert.equal(new URL(page.url()).searchParams.get("next"), destination);
  }
}

async function checkBrowser(browser, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  try {
    await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.routeWebSocket("**/*", (socket) => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const requests = new Set();
    const errors = [];
    page.on("request", (request) => requests.add(new URL(request.url()).pathname));
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && /hydration|content security policy|refused to execute/i.test(message.text())) errors.push(message.text());
    });
    for (const pathname of routes) await checkRoute(page, pathname, requests);
    await checkKeyboardAndReturns(page);
    assert.deepEqual(errors, [], `${width}px: unexpected page errors`);
    process.stdout.write(`${width}px: ${routes.length} routes pass axe, layout, access gates, keyboard and return-link checks.\n`);
  } finally { await context.close(); }
}

if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new Error("PIPELIXR_AUDIT_PORT must be between 1024 and 65535.");
const probe = createServer().listen(port, address);
await once(probe, "listening");
await new Promise((resolve) => probe.close(resolve));
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", address, "-p", String(port)], {
  env: {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_CONVEX_URL: "https://local-audit.invalid",
    AUTH_URL: origin,
    AUTH_JWT_ISSUER: origin,
    AUTH_SECRET: "synthetic-loopback-only-browser-check",
    AUTH_GOOGLE_ID: "audit-local.apps.googleusercontent.com",
    AUTH_GOOGLE_SECRET: "synthetic-browser-check",
  },
  stdio: "inherit",
  windowsHide: true,
});
let browser;
try {
  await waitForServer(server);
  const channel = process.env.PIPELIXR_BROWSER_CHANNEL;
  browser = await chromium.launch(channel ? { channel } : {});
  for (const width of [360, 1440]) {
    await checkBrowser(browser, width);
    await checkAuthenticatedBilling(browser, width, origin, checkAccessibility);
  }
} finally {
  try { await browser?.close(); } finally { server.kill(); }
}
