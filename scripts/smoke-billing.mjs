import assert from "node:assert/strict";

const deployment = "local-audit.invalid";
const businessId = "synthetic-billing-workspace";
const plans = {
  starter: { benefits: { assistedConversationLimit: 300, enabledGroupLimit: 0, automation: false }, monthly: 990_000, annual: 9_900_000 },
  growth: { benefits: { assistedConversationLimit: 1500, enabledGroupLimit: 5, automation: true }, monthly: 2_490_000, annual: 24_900_000 },
  scale: { benefits: { assistedConversationLimit: 5000, enabledGroupLimit: 25, automation: true }, monthly: 5_990_000, annual: 59_900_000 },
};

const planContent = {
  starter: { description: "For sellers getting their inbox and follow-ups organized.", highlights: ["One connected WhatsApp number", "Lead capture, sales actions, and recorded orders", "AI-assisted reply drafts for one-to-one chats"] },
  growth: { description: "For sellers handling more conversations as their business grows.", highlights: ["One connected WhatsApp number", "Lead capture, sales actions, and recorded orders", "Optional replies for authorized chats on supported connections", "Up to 5 opted-in groups on supported connections"] },
  scale: { description: "For busy businesses that need room for more customer conversations.", highlights: ["One connected WhatsApp number", "Lead capture, sales actions, and recorded orders", "Optional replies for authorized chats on supported connections", "Up to 25 opted-in groups on supported connections"] },
};

function timestamp(sequence) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(sequence));
  return bytes.toString("base64");
}

function fixture() {
  const state = { starterMonthly: plans.starter.monthly, priceRevision: 0, coupons: [], calls: [], content: structuredClone(planContent), contentRevisions: { starter: 0, growth: 0, scale: 0 } };
  const watchers = new Set();
  const policy = { checkoutEnabled: true, trialDays: 14, trialChatLimit: 100, graceDays: 7, contactEmail: "billing@example.test" };
  const now = Date.now();
  const deadline = now + 86_400_000;
  const emptyPage = { page: [], isDone: true, continueCursor: "" };
  function catalog() {
    return { policy, plans: Object.fromEntries(Object.entries(plans).map(([key, plan]) => {
      const enabled = key !== "scale";
      return [key, { benefits: plan.benefits, content: state.content[key], prices: {
        monthly: { amountKobo: key === "starter" ? state.starterMonthly : plan.monthly, enabled, available: enabled },
        annual: { amountKobo: plan.annual, enabled, available: enabled },
      } }];
    })) };
  }

  function query(path, args) {
    switch (path) {
      case "compliance:legalStatus": return { ready: true };
      case "admin:access": return { configured: true, isAdmin: true };
      case "admin:billing": return {
        dataComplete: true, summary: { mrrKobo: 0, netKobo: 840_040, grossKobo: 840_040, active: 1, pastDue: 0, cancelling: 0 },
        planMix: [], attention: [], recentPayments: [{ id: "synthetic-payment", businessId, businessName: "Amara’s Shop", amountKobo: 840_040, status: "success", channel: "card", paidAt: now }],
      };
      case "billingAdmin:settings": {
        const current = catalog();
        return { catalog: current, policyRevision: 0, paymentConnectionReady: true, paymentMode: "test", plans: Object.entries(current.plans).map(([plan, { content, prices }]) => ({ plan, revision: 0, content: { ...content, revision: state.contentRevisions[plan] }, prices: Object.entries(prices).map(([billingInterval, price]) => ({ ...price, billingInterval, revision: plan === "starter" && billingInterval === "monthly" ? state.priceRevision : 0, connected: price.available })) })) };
      }
      case "billingAdmin:coupons": return { ...emptyPage, page: args.code ? state.coupons.filter(({ code }) => args.code === code) : state.coupons };
      case "billingAdmin:history": case "billingMoney:payments": case "billingMoney:disputes": case "billingMoney:needsAttention": return emptyPage;
      case "billingAccounts:find": return [{ id: businessId, name: "Amara’s Shop" }];
      case "billingAccounts:details": return { id: businessId, name: "Amara’s Shop", plan: "trial", status: "trialing", readOnly: false, aiAvailable: true, aiAllowanceExhausted: false, trialPendingActivation: false, scheduledChange: null, assistedConversationLimit: 100, assistedConversationsUsed: 1, trialEndsAt: deadline, currentPeriodEnd: deadline, renews: false, canExtendTrial: true, updatedAt: 0 };
      case "foundation:workspace": return { businessId, name: "Amara’s Shop", timezone: "Africa/Lagos", readOnly: false };
      case "billing:overview": return { catalog: catalog(), plan: "trial", status: "trialing", billingInterval: null, amountKobo: 0, readOnly: false, canUsePaidFeatures: true, aiAvailable: true, aiAllowanceExhausted: false, trialPendingActivation: false, automation: true, trialEndsAt: deadline, currentPeriodEnd: deadline, graceEndsAt: null, usagePeriodEnd: deadline, cancelAtPeriodEnd: false, scheduledChange: null, canSchedulePlanChange: false, canCancel: false, renewalSyncPending: false, requiresPlanChangeSupport: false, prepaid: false, assistedConversationLimit: 100, assistedConversationsUsed: 1, checkoutOptions: [{ plan: "starter", billingInterval: "monthly" }], checkout: null };
      case "billing:previewCheckout": {
        const coupon = state.coupons.find(({ code, enabled, listAmountKobo }) => code === args.couponCode && enabled && listAmountKobo === state.starterMonthly);
        return coupon ? { pricing: { listAmountKobo: coupon.listAmountKobo, amountKobo: coupon.amountKobo, renewalAmountKobo: coupon.mode === "prepaid" ? null : coupon.amountKobo } } : { code: "COUPON_NOT_AVAILABLE" };
      }
      default: throw new Error(`Missing billing smoke query fixture: ${path}`);
    }
  }

  function setPrice(amount) {
    state.starterMonthly = amount;
    state.priceRevision++;
    for (const notify of watchers) notify();
  }

  function write(path, args) {
    state.calls.push({ path, args });
    switch (path) {
      case "billingAdmin:publishPrice": setPrice(args.amountKobo); break;
      case "billingAdmin:savePlanContent": state.content[args.plan] = args.content; state.contentRevisions[args.plan]++; break;
      case "billingAdmin:createCoupon": state.coupons.unshift({ ...args, _id: `synthetic-${args.code}`, enabled: true, redeemed: 0, reserved: 0, amountKobo: args.listAmountKobo - Math.floor(args.listAmountKobo * args.discount / 100) }); break;
      case "billingAdmin:saveCouponRules": state.coupons.find(({ _id }) => _id === args.id).enabled = args.enabled; break;
      case "productAnalytics:touchWorkspace": break;
      default: throw new Error(`Unexpected write in billing smoke: ${path}`);
    }
    return null;
  }

  function connect(socket, errors) {
    const subscriptions = new Map();
    let version = { querySet: 0, identity: 0, ts: timestamp(0) };
    let sequence = 0;
    const send = (message) => socket.send(JSON.stringify(message));
    function notify(changes = {}) {
      const endVersion = { ...version, ...changes, ts: timestamp(++sequence) };
      send({ type: "Transition", startVersion: version, endVersion, modifications: [...subscriptions.entries()].map(([queryId, { udfPath, args }]) => ({ type: "QueryUpdated", queryId, value: query(udfPath, args[0]), logLines: [], journal: null })) });
      version = endVersion;
    }
    watchers.add(notify);
    socket.onClose(() => watchers.delete(notify));
    socket.onMessage((raw) => {
      try {
        const message = JSON.parse(String(raw));
        if (message.type === "Authenticate") notify({ identity: message.baseVersion + 1 });
        if (message.type === "ModifyQuerySet") {
          for (const item of message.modifications) {
            if (item.type === "Add") subscriptions.set(item.queryId, item);
            else subscriptions.delete(item.queryId);
          }
          notify({ querySet: message.newVersion });
        }
        if (message.type === "Action" || message.type === "Mutation") {
          const result = write(message.udfPath, message.args[0]);
          const response = { requestId: message.requestId, success: true, result, logLines: [] };
          if (message.type === "Mutation") send({ ...response, type: "MutationResponse", ts: timestamp(sequence + 1) });
          notify();
          if (message.type === "Action") send({ ...response, type: "ActionResponse" });
        }
      } catch (error) { errors.push(error.message); socket.close(); }
    });
  }
  return { connect, setPrice, calls: state.calls };
}

export async function checkAuthenticatedBilling(browser, width, origin, checkAccessibility) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const billing = fixture();
  const errors = [];
  try {
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/auth/session") return route.fulfill({ json: { user: { id: "synthetic-browser-user", name: "Billing operator" }, expires: new Date(Date.now() + 86_400_000).toISOString() } });
      if (url.pathname === "/api/auth/convex-token") {
        const now = Math.floor(Date.now() / 1000);
        return route.fulfill({ json: { token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ iat: now, exp: now + 3600 })).toString("base64url")}.fixture` } });
      }
      return route.continue();
    });
    await context.routeWebSocket("**/*", (socket) => new URL(socket.url()).hostname === deployment ? billing.connect(socket, errors) : socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(`${origin}/admin/billing`);
    const tools = page.getByRole("navigation", { name: "Billing tools" });
    const skip = page.getByRole("link", { name: "Skip to content" });
    await skip.waitFor({ state: "attached" });
    await page.keyboard.press("Tab");
    assert.equal(await skip.evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    assert.equal(await page.getByRole("main").evaluate((node) => node === document.activeElement), true);
    await page.getByText("Estimated recurring revenue").waitFor();
    await page.getByRole("region", { name: "Recent payment results" }).getByText("₦8,400.40", { exact: true }).waitFor();
    await checkAccessibility(page, "Admin billing overview");
    await tools.getByRole("link", { name: "Plans & prices" }).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "plans");
    const starter = page.locator("section").filter({ has: page.getByRole("heading", { name: "Starter", exact: true }) });
    const monthly = starter.locator("section").filter({ has: page.getByRole("heading", { name: "Monthly price" }) });
    await monthly.getByRole("textbox", { name: "Price in naira" }).fill("10500.50");
    await monthly.getByRole("button", { name: "Review price change" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish price" }).click();
    await monthly.getByText("Price published for new purchases.").waitFor();
    assert.equal(await monthly.getByLabel("Price in naira").inputValue(), "10500.5");
    assert.equal(billing.calls.find(({ path }) => path === "billingAdmin:publishPrice").args.amountKobo, 1_050_050);
    const presentation = starter.locator("details").filter({ hasText: "What this plan sells" });
    await presentation.locator("summary").click();
    await presentation.getByLabel("Plan description").fill("Updated wording for sellers getting organized.");
    await presentation.getByLabel("Highlights (one per line)").fill("One connected WhatsApp number\nClear follow-ups and recorded orders");
    await presentation.getByRole("button", { name: "Review presentation" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save plan presentation" }).click();
    await presentation.getByText("Plan presentation saved. It’s live on the website and seller Billing.").waitFor();
    assert.deepEqual(billing.calls.find(({ path }) => path === "billingAdmin:savePlanContent").args.content, { description: "Updated wording for sellers getting organized.", highlights: ["One connected WhatsApp number", "Clear follow-ups and recorded orders"] });
    await checkAccessibility(page, "Admin billing prices");

    await tools.getByRole("link", { name: "Coupons" }).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "coupons");
    await page.getByRole("textbox", { name: /Coupon code/ }).fill("WELCOME-20");
    await page.getByRole("spinbutton", { name: "Discount (%)" }).fill("20");
    await page.getByText(/8,400\.40 due now.*no renewal/).waitFor();
    await page.getByRole("button", { name: "Review coupon" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Create coupon" }).click();
    await page.getByText("WELCOME-20 is ready to share.").waitFor();
    await page.getByRole("button", { name: "Pause WELCOME-20" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Pause coupon" }).click();
    await page.getByText("Coupon paused.").waitFor();
    await page.getByRole("button", { name: "Enable WELCOME-20" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Enable coupon" }).click();
    await page.getByText("Coupon enabled.").waitFor();
    const search = page.getByRole("searchbox", { name: "Find by coupon code" });
    await search.fill("missing");
    await search.press("Enter");
    await page.getByText(/No coupon matches MISSING/).waitFor();
    await search.fill("welcome-20");
    await search.press("Enter");
    await page.getByRole("button", { name: "Copy code WELCOME-20" }).waitFor();
    await checkAccessibility(page, "Admin coupons");

    await tools.getByRole("link", { name: "Customer billing" }).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "businesses");
    await page.getByRole("button", { name: "Manage billing for Amara’s Shop" }).click();
    await page.waitForURL((url) => url.searchParams.get("business") === businessId);
    await page.getByRole("button", { name: "Extend free trial" }).waitFor();
    await tools.getByRole("link", { name: "Payments & refunds" }).click();
    await page.getByText("No payments have been recorded here yet.").waitFor();
    await tools.getByRole("link", { name: "Billing rules" }).click();
    await page.getByRole("checkbox", { name: "Accept new payments online" }).waitFor();
    await tools.getByRole("link", { name: "Change history" }).click();
    await page.getByText("No billing changes have been made from this dashboard yet.").waitFor();
    await page.getByRole("navigation", { name: "Billing tools" }).getByRole("link", { name: "Billing overview" }).click();
    await page.getByText("Estimated recurring revenue").waitFor();

    await page.goto(`${origin}/billing`);
    const review = page.getByRole("button", { name: "Review Starter" });
    await review.press("Enter");
    const heading = page.getByRole("heading", { name: "Review Starter · Monthly" });
    await heading.waitFor();
    assert.equal(await heading.evaluate((node) => node === document.activeElement), true);
    const accept = page.getByRole("checkbox", { name: /I accept the Billing and Refund Terms/ });
    const pay = page.getByRole("button", { name: "Continue to Paystack" });
    await accept.check();
    assert.equal(await pay.isEnabled(), true);
    const code = page.getByRole("textbox", { name: "Coupon code (optional)" });
    await code.fill("welcome-20");
    assert.equal(await pay.isDisabled(), true);
    await code.press("Enter");
    await page.getByText("No · one prepaid month").waitFor();
    await page.getByText(/8,400\.40/).waitFor();
    await accept.check();
    assert.equal(await pay.isEnabled(), true);
    await checkAccessibility(page, "Seller checkout review");
    await page.getByRole("button", { name: "Remove coupon" }).click();
    await accept.check();
    billing.setPrice(1_150_000);
    await page.getByText("₦11,500", { exact: true }).last().waitFor();
    assert.equal(await accept.isChecked(), false);
    assert.equal(await pay.isDisabled(), true);
    await page.getByRole("button", { name: "Back to plans" }).click();
    assert.equal(await review.evaluate((node) => node === document.activeElement), true);
    assert.deepEqual(errors, [], `${width}px: signed-in billing errors`);
    process.stdout.write(`${width}px: signed-in billing passes price publishing, coupon controls, seller review, keyboard focus and axe with mocked data.\n`);
  } catch (error) {
    if (errors.length) throw new Error(errors.join("\n"), { cause: error });
    throw error;
  } finally { await context.close(); }
}
