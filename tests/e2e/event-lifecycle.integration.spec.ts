import { randomInt, randomUUID } from "node:crypto";
import Stripe from "stripe";
import { config as loadEnv } from "dotenv";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

loadEnv({ path: ".env.local" });

const enabled = process.env.RADES_E2E_INTEGRATION === "1";

type QaUser = { id: string; email: string; password: string; firstName: string; lastName: string; erp?: string };
type QaEvent = { id: string; title: string; type: "solo" | "team"; price: number; startsAt: Date; endsAt: Date; societyId: string; teamMin: number; teamMax: number };

const baseUrl = "http://127.0.0.1:4174";
const runId = randomUUID().replaceAll("-", "").slice(0, 10);
const facultyRunId = Array.from({ length: 10 }, () => String.fromCharCode(97 + randomInt(26))).join("");
const password = `Qa-Rades-${randomUUID()}!`;
let admin: SupabaseClient;
const users: Record<string, QaUser> = {};
const userIds: string[] = [];
const societyIds: string[] = [];
const eventIds: string[] = [];
let stripeWebhookEventId: string | null = null;
let stripeCheckoutSessionId: string | null = null;

function studentEmail(label: string) {
  return `qa.${label}.${randomInt(10_000, 99_999)}@khi.iba.edu.pk`;
}

async function createUser(key: string, email: string, firstName: string, lastName: string, erp?: string) {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { first_name: firstName, last_name: lastName },
  });
  if (error) throw new Error(`Could not create QA ${key} account: ${error.message}`);
  const user: QaUser = { id: data.user.id, email, password, firstName, lastName, erp };
  users[key] = user;
  userIds.push(user.id);
  return user;
}

async function createSociety(panelist: QaUser, patron: QaUser, office: QaUser, suffix: string) {
  const { data, error } = await admin.from("societies").insert({
    name: `RADES QA ${runId} ${suffix}`,
    slug: `rades-qa-${runId}-${suffix}`,
    description: "Temporary Playwright integration fixture.",
    created_by: office.id,
  }).select("id").single();
  if (error) throw new Error(`Could not create QA society: ${error.message}`);
  societyIds.push(data.id);
  const { error: memberError } = await admin.from("society_members").insert({ society_id: data.id, user_id: panelist.id, added_by: office.id, status: "active" });
  if (memberError) throw new Error(`Could not assign QA panelist: ${memberError.message}`);
  const { error: patronError } = await admin.from("society_patrons").insert({ society_id: data.id, user_id: patron.id, assigned_by: office.id });
  if (patronError) throw new Error(`Could not assign QA patron: ${patronError.message}`);
  return data.id as string;
}

async function signIn(context: BrowserContext, user: QaUser) {
  const page = await context.newPage();
  await page.goto("/sign-in");
  await page.getByLabel("IBA Email").fill(user.email);
  await page.locator('input[autocomplete="current-password"]').fill(user.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
  return page;
}

function localDateTime(value: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(value);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

async function createEventFromPanel(page: Page, societyId: string, title: string, type: "solo" | "team", price = 0): Promise<QaEvent> {
  const startMs = Math.ceil((Date.now() + 4 * 60_000) / 60_000) * 60_000;
  const startsAt = new Date(startMs);
  const endsAt = new Date(startMs + 5 * 60_000);
  await page.goto(`/admin/events/new?society=${societyId}`);
  await page.getByLabel("Event Title").fill(title);
  await page.locator("select").nth(0).selectOption("Technology");
  await page.locator("select").nth(1).selectOption("Tech Seminar");
  await page.getByLabel("Event Description").fill("Temporary end-to-end registration and ticket lifecycle test event.");
  await page.getByLabel("Start Date and Time (PKT)").fill(localDateTime(startsAt));
  await page.getByLabel("End Date and Time (PKT)").fill(localDateTime(endsAt));
  await page.getByLabel("Capacity Limit").fill("30");
  await page.getByLabel("Registration Price (PKR)").fill(String(price));
  if (type === "team") {
    await page.getByLabel("Team", { exact: true }).check();
    await page.getByLabel("Minimum team size").fill("2");
    await page.getByLabel("Maximum team size").fill("3");
  } else {
    await page.getByLabel("Solo", { exact: true }).check();
  }
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(page).toHaveURL(/\/admin\?society=/);
  const { data, error } = await admin.from("events").select("id").eq("title", title).eq("society_id", societyId).single();
  if (error) throw new Error(`Could not load the created QA event: ${error.message}`);
  eventIds.push(data.id);
  return { id: data.id, title, type, price, startsAt, endsAt, societyId, teamMin: type === "team" ? 2 : 0, teamMax: type === "team" ? 3 : 0 };
}

async function approveEvent(event: QaEvent, patronContext: BrowserContext, officeContext: BrowserContext) {
  const patronResponse = await patronContext.request.post(`${baseUrl}/api/events/${event.id}/review`, { data: { decision: "approved" } });
  expect(patronResponse.status()).toBe(200);
  expect((await patronResponse.json()).status).toBe("pending_ossie");
  const officeResponse = await officeContext.request.post(`${baseUrl}/api/events/${event.id}/review`, { data: { decision: "approved" } });
  expect(officeResponse.status()).toBe(200);
  expect((await officeResponse.json()).status).toBe("published");
}

async function loadTicketRows(registrationId: string) {
  const { data: members, error: memberError } = await admin.from("registration_members").select("id,user_id,email,display_name,is_leader").eq("registration_id", registrationId).order("is_leader", { ascending: false });
  if (memberError) throw memberError;
  const { data: tickets, error: ticketError } = await admin.from("event_tickets").select("id,registration_member_id,event_id,status").in("registration_member_id", (members ?? []).map(member => member.id));
  if (ticketError) throw ticketError;
  return (members ?? []).map(member => ({ ...member, ticket: (tickets ?? []).find(ticket => ticket.registration_member_id === member.id) }));
}

async function ticketQrSource(context: BrowserContext, ticketId: string) {
  const page = await context.newPage();
  await page.goto(`/tickets/${ticketId}`);
  const qr = page.locator('img[alt^="Check-in QR ticket"]');
  await expect(qr).toBeVisible();
  const source = await qr.getAttribute("src");
  expect(source).toMatch(/^data:image\/png;base64,/);
  return { page, source: source! };
}

async function expectBrandedAccessDenied(context: BrowserContext, path: string) {
  const page = await context.newPage();
  await page.goto(path);
  await expect(page).toHaveURL(/\/forbidden$/);
  await expect(page.getByRole("heading", { name: "You don’t have access" })).toBeVisible();
  await page.close();
}

async function scanTicketThroughPanel(panelContext: BrowserContext, eventId: string, qrDataUrl: string, attendee: string) {
  const page = await panelContext.newPage();
  await page.goto(`/admin/events/${eventId}/check-in`);
  await expect(page).toHaveURL(new RegExp(`/admin/events/${eventId}/check-in$`));
  await page.getByRole("button", { name: "Start camera scanner" }).click();
  await expect(page.locator("#rades-event-qr-reader video")).toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
  await page.evaluate(() => {
    const target = document.createElement("div");
    target.id = "rades-qa-qr-decoder";
    document.body.append(target);
  });
  await page.addScriptTag({ path: "node_modules/html5-qrcode/html5-qrcode.min.js" });
  const decoded = await page.evaluate(async ({ source, scriptElementId }) => {
    const blob = await (await fetch(source)).blob();
    const file = new File([blob], "rades-ticket.png", { type: "image/png" });
    const Html5Qrcode = (window as unknown as Window & { Html5Qrcode: new (elementId: string) => { scanFile: (file: File, showImage?: boolean) => Promise<string>; clear: () => void } }).Html5Qrcode;
    const decoder = new Html5Qrcode(scriptElementId);
    try { return await decoder.scanFile(file, false); }
    finally { decoder.clear(); document.getElementById(scriptElementId)?.remove(); }
  }, { source: qrDataUrl, scriptElementId: "rades-qa-qr-decoder" });
  expect(decoded).toMatch(/^RADES-TICKET:[0-9a-f-]{36}$/i);
  await page.getByLabel("Manual ticket code").fill(decoded);
  await page.getByRole("button", { name: "Validate" }).click();
  await expect(page.getByText("Valid ticket", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(attendee, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Confirm check-in" }).click();
  await expect(page.getByText(/Checked in at/)).toBeVisible();
  return page;
}

test.describe("complete event registration, ticket, check-in, and feedback lifecycle", () => {
  test.skip(!enabled, "Run with playwright.integration.config.ts against the dedicated test project.");

  test.beforeAll(async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key || !process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) throw new Error("Integration environment is missing test credentials.");
    admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const office = await createUser("office", `qaoffice${facultyRunId}@iba.edu.pk`, "RADES", "QA Office");
    for (let index = 0; index < 4; index += 1) await createUser(`patron${index}`, `qapatron${facultyRunId}${String.fromCharCode(97 + index)}@iba.edu.pk`, "RADES", `Patron${index}`);
    for (let index = 0; index < 4; index += 1) await createUser(`panelist${index}`, studentEmail(`panel${String.fromCharCode(97 + index)}`), "RADES", `Panel${index}`, "00000");
    const soloAttendee = await createUser("solo", studentEmail("solo"), "RADES", "Solo", "00000");
    const noShow = await createUser("noShow", studentEmail("noshow"), "RADES", "NoShow", "00000");
    const teamLeader = await createUser("teamLeader", studentEmail("lead"), "RADES", "Leader", "00000");
    const teammate = await createUser("teammate", studentEmail("member"), "RADES", "Member", "00000");
    const paidAttendee = await createUser("paid", studentEmail("paid"), "RADES", "Paid", "00000");
    const cancelAttendee = await createUser("cancel", studentEmail("cancel"), "RADES", "Cancel", "00000");
    const lateAttendee = await createUser("late", studentEmail("late"), "RADES", "Late", "00000");
    void soloAttendee; void noShow; void teamLeader; void teammate; void paidAttendee; void cancelAttendee; void lateAttendee;
    const { error: roleError } = await admin.from("profiles").update({ global_role: "office" }).eq("id", office.id);
    if (roleError) throw new Error(`Could not prepare the QA office account: ${roleError.message}`);
    for (let index = 0; index < 4; index += 1) await createSociety(users[`panelist${index}`], users[`patron${index}`], office, ["solo", "team", "paid", "cancel"][index]);
  });

  test.afterAll(async () => {
    if (!admin) return;
    if (stripeCheckoutSessionId && process.env.STRIPE_SECRET_KEY) {
      await new Stripe(process.env.STRIPE_SECRET_KEY).checkout.sessions.expire(stripeCheckoutSessionId).catch(() => undefined);
    }
    for (const eventId of eventIds) {
      const { data: members } = await admin.from("registration_members").select("id,registration_id").eq("event_id", eventId);
      const memberIds = (members ?? []).map(member => member.id);
      const registrationIds = [...new Set((members ?? []).map(member => member.registration_id))];
      const remove = async (result: { error: { message: string } | null }) => {
        if (result.error) throw new Error(`QA cleanup failed for event ${eventId}: ${result.error.message}`);
      };
      if (stripeWebhookEventId) await remove(await admin.from("stripe_webhook_events").delete().eq("event_id", stripeWebhookEventId));
      if (memberIds.length) await remove(await admin.from("registration_email_deliveries").delete().in("registration_member_id", memberIds));
      await remove(await admin.from("event_attendance").delete().eq("event_id", eventId));
      await remove(await admin.from("event_feedback").delete().eq("event_id", eventId));
      await remove(await admin.from("event_tickets").delete().eq("event_id", eventId));
      if (registrationIds.length) await remove(await admin.from("event_payments").delete().in("registration_id", registrationIds));
      await remove(await admin.from("event_refund_transactions").delete().eq("event_id", eventId));
      await remove(await admin.from("notifications_log").delete().eq("event_id", eventId));
      await remove(await admin.from("audit_log").delete().eq("entity_id", eventId));
      await remove(await admin.from("event_approvals").delete().eq("event_id", eventId));
      await remove(await admin.from("registration_members").delete().eq("event_id", eventId));
      await remove(await admin.from("registrations").delete().eq("event_id", eventId));
      await remove(await admin.from("events").delete().eq("id", eventId));
    }
    if (societyIds.length) {
      await admin.from("society_members").delete().in("society_id", societyIds);
      await admin.from("society_patrons").delete().in("society_id", societyIds);
      await admin.from("societies").delete().in("id", societyIds);
    }
    if (userIds.length) await admin.from("audit_log").delete().in("actor_id", userIds);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  test("creates real test events, registers solo and team/paid attendees, scans each member QR once, and checks analytics", async ({ browser }) => {
    test.setTimeout(900_000);
    const contexts: BrowserContext[] = [];
    const contextFor = async (key: string) => {
      const context = await browser.newContext();
      contexts.push(context);
      await signIn(context, users[key]);
      return context;
    };
    const panelContexts = await Promise.all([0, 1, 2, 3].map(index => contextFor(`panelist${index}`)));
    const panelPages = panelContexts.map(context => context.pages()[0]);
    const patronContexts = await Promise.all([0, 1, 2, 3].map(index => contextFor(`patron${index}`)));
    const officeContext = await contextFor("office");
    const soloContext = await contextFor("solo");
    const noShowContext = await contextFor("noShow");
    const teamLeaderContext = await contextFor("teamLeader");
    const teammateContext = await contextFor("teammate");
    const paidContext = await contextFor("paid");
    const cancelContext = await contextFor("cancel");
    const lateContext = await contextFor("late");

    const societyFor = (index: number) => societyIds[index];
    const events = [
      await createEventFromPanel(panelPages[0], societyFor(0), `QA Solo ${runId}`, "solo"),
      await createEventFromPanel(panelPages[1], societyFor(1), `QA Team ${runId}`, "team"),
      await createEventFromPanel(panelPages[2], societyFor(2), `QA Paid ${runId}`, "solo", 500),
      await createEventFromPanel(panelPages[3], societyFor(3), `QA Cancel ${runId}`, "solo"),
    ];
    for (let index = 0; index < events.length; index += 1) await approveEvent(events[index], patronContexts[index], officeContext);
    const [soloEvent, teamEvent, paidEvent, cancelEvent] = events;

    for (const path of ["/admin", "/admin/analytics", "/admin/events", "/admin/events/new", "/admin/members"]) {
      await expectBrandedAccessDenied(soloContext, path);
    }
    for (const suffix of ["analytics", "edit", "cancel", "check-in"]) {
      await expectBrandedAccessDenied(soloContext, `/admin/events/${soloEvent.id}/${suffix}`);
      await expectBrandedAccessDenied(panelContexts[0], `/admin/events/${teamEvent.id}/${suffix}`);
    }
    const facultyRegistrationPage = await patronContexts[0].newPage();
    await facultyRegistrationPage.goto(`/events/${soloEvent.id}/register-solo`);
    await expect(facultyRegistrationPage.getByRole("heading", { name: "Student registration required" })).toBeVisible();
    await facultyRegistrationPage.close();

    const attendanceBefore = await admin.from("event_attendance").select("ticket_id", { count: "exact", head: true });
    const checkInBaseline = attendanceBefore.count ?? 0;

    const soloPage = soloContext.pages()[0];
    await soloPage.goto(`/events/${soloEvent.id}/register-solo`);
    await soloPage.getByLabel("I checked my schedule and can attend this event.").check();
    await soloPage.getByRole("button", { name: "Confirm solo registration" }).click();
    await expect(soloPage.getByRole("heading", { name: "You’re in!" })).toBeVisible();
    await expect(soloPage.getByText(`Confirmation email sent to ${users.solo.email}.`)).toBeVisible();
    const soloRegistration = (await admin.from("registrations").select("id,status").eq("event_id", soloEvent.id).eq("leader_id", users.solo.id).single()).data!;
    expect(soloRegistration.status).toBe("confirmed");

    const noShowPage = noShowContext.pages()[0];
    await noShowPage.goto(`/events/${soloEvent.id}/register-solo`);
    await noShowPage.getByLabel("I checked my schedule and can attend this event.").check();
    await noShowPage.getByRole("button", { name: "Confirm solo registration" }).click();
    await expect(noShowPage.getByRole("heading", { name: "You’re in!" })).toBeVisible();
    const noShowRegistration = (await admin.from("registrations").select("id,status").eq("event_id", soloEvent.id).eq("leader_id", users.noShow.id).single()).data!;
    expect(noShowRegistration.status).toBe("confirmed");
    const duplicate = await soloContext.request.post(`${baseUrl}/api/events/${soloEvent.id}/register`, { data: { phone: "" } });
    expect(duplicate.status()).toBe(409);

    const teamPage = teamLeaderContext.pages()[0];
    await teamPage.goto(`/events/${teamEvent.id}/register-team`);
    await teamPage.getByLabel("Team Name").fill(`QA Team ${runId}`);
    await teamPage.getByLabel("Member 2 Institutional Email").fill(users.teammate.email);
    await expect(teamPage.getByText(/Email format accepted/)).toBeVisible();
    await teamPage.getByLabel(/I checked the team’s schedule/).check();
    await teamPage.getByRole("button", { name: "Submit Team Registration" }).click();
    await expect(teamPage.getByRole("heading", { name: "Team registration confirmed" })).toBeVisible();
    const teamRegistration = (await admin.from("registrations").select("id,status,member_count").eq("event_id", teamEvent.id).eq("leader_id", users.teamLeader.id).single()).data!;
    expect(teamRegistration).toMatchObject({ status: "confirmed", member_count: 2 });

    const paidPage = paidContext.pages()[0];
    await paidPage.goto(`/events/${paidEvent.id}/register-solo`);
    await paidPage.getByLabel("I checked my schedule and can attend this event.").check();
    await paidPage.getByRole("button", { name: "Continue to payment" }).click();
    await expect(paidPage).toHaveURL(/checkout\.stripe\.com/, { timeout: 30_000 });
    const paidRegistration = (await admin.from("registrations").select("id,status").eq("event_id", paidEvent.id).eq("leader_id", users.paid.id).single()).data!;
    expect(paidRegistration.status).toBe("pending_payment");
    const pendingPayment = (await admin.from("event_payments").select("checkout_session_id,status,amount_pkr").eq("registration_id", paidRegistration.id).single()).data!;
    expect(pendingPayment).toMatchObject({ status: "pending", amount_pkr: 500 });
    expect(pendingPayment.checkout_session_id).toMatch(/^cs_test_/);
    stripeCheckoutSessionId = pendingPayment.checkout_session_id;
    const paymentIntentId = `pi_${randomUUID().replaceAll("-", "")}`;
    const paidSession = {
      id: pendingPayment.checkout_session_id,
      object: "checkout.session",
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      amount_total: 50_000,
      currency: "pkr",
      payment_intent: paymentIntentId,
      client_reference_id: paidRegistration.id,
      metadata: { registration_id: paidRegistration.id, user_id: users.paid.id },
      livemode: false,
    };
    const webhookEventId = `evt_${randomUUID().replaceAll("-", "")}`;
    stripeWebhookEventId = webhookEventId;
    const webhookPayload = JSON.stringify({ id: webhookEventId, object: "event", api_version: "2025-06-30.basil", created: Math.floor(Date.now() / 1000), data: { object: paidSession }, livemode: false, pending_webhooks: 1, request: null, type: "checkout.session.completed" });
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
    const signature = stripe.webhooks.generateTestHeaderString({ payload: webhookPayload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
    const webhook = await paidContext.request.post(`${baseUrl}/api/stripe/webhook`, { data: webhookPayload, headers: { "content-type": "application/json", "stripe-signature": signature } });
    expect(webhook.status()).toBe(200);
    expect(await webhook.json()).toMatchObject({ received: true, outcome: "paid" });
    expect((await admin.from("event_payments").select("status,paid_at").eq("registration_id", paidRegistration.id).single()).data?.status).toBe("paid");
    expect((await admin.from("registrations").select("status").eq("id", paidRegistration.id).single()).data?.status).toBe("confirmed");

    const cancelPage = cancelContext.pages()[0];
    await cancelPage.goto(`/events/${cancelEvent.id}/register-solo`);
    await cancelPage.getByLabel("I checked my schedule and can attend this event.").check();
    await cancelPage.getByRole("button", { name: "Confirm solo registration" }).click();
    await expect(cancelPage.getByRole("heading", { name: "You’re in!" })).toBeVisible();
    const cancelRegistration = (await admin.from("registrations").select("id").eq("event_id", cancelEvent.id).eq("leader_id", users.cancel.id).single()).data!;
    const cancelResponse = await panelContexts[3].request.post(`${baseUrl}/api/events/${cancelEvent.id}/cancel`, { data: { reason: "Temporary QA cancellation." } });
    expect(cancelResponse.status()).toBe(200);
    expect((await cancelResponse.json()).participantNotifications.sent).toBe(1);
    expect((await admin.from("registrations").select("status").eq("id", cancelRegistration.id).single()).data?.status).toBe("cancelled");
    expect((await admin.from("event_tickets").select("status").eq("event_id", cancelEvent.id).single()).data?.status).toBe("void");

    const beforeUpdateMembers = await loadTicketRows(teamRegistration.id);
    expect(beforeUpdateMembers).toHaveLength(2);
    expect(beforeUpdateMembers.every(member => member.ticket?.status === "active" && member.ticket.event_id === teamEvent.id)).toBe(true);
    expect(new Set(beforeUpdateMembers.map(member => member.ticket?.id)).size).toBe(2);
    const editedStart = new Date(teamEvent.startsAt.getTime() + 60_000);
    const editedEnd = new Date(teamEvent.endsAt.getTime() + 60_000);
    const update = await panelContexts[1].request.patch(`${baseUrl}/api/events/${teamEvent.id}`, { data: {
      title: teamEvent.title,
      description: "Updated details for the RADES QA event lifecycle.",
      category: "Technology", subcategory: "Tech Seminar", venue: "OBS courtyard", venues: ["OBS courtyard"],
      startsAt: editedStart.toISOString(), endsAt: editedEnd.toISOString(), capacity: 30, pricePkr: 0,
      registrationType: "team", teamMin: 2, teamMax: 3, status: "pending_patron", image_url: "",
    } });
    expect(update.status()).toBe(200);
    expect((await update.json()).participantNotifications.sent).toBe(2);
    teamEvent.startsAt = editedStart;
    teamEvent.endsAt = editedEnd;
    await approveEvent(teamEvent, patronContexts[1], officeContext);
    const updateMailCount = await admin.from("registration_email_deliveries").select("id", { count: "exact", head: true }).in("registration_member_id", beforeUpdateMembers.map(member => member.id)).eq("email_type", "event_update").eq("status", "sent");
    expect(updateMailCount.count).toBe(2);

    const eventStart = Math.max(soloEvent.startsAt.getTime(), teamEvent.startsAt.getTime());
    await new Promise(resolve => setTimeout(resolve, Math.max(0, eventStart - Date.now() + 1_500)));

    for (const [event, registrationId, expectedCount] of [[soloEvent, soloRegistration.id, 1], [soloEvent, noShowRegistration.id, 1], [teamEvent, teamRegistration.id, 2], [paidEvent, paidRegistration.id, 1]] as const) {
      const rows = await loadTicketRows(registrationId);
      expect(rows).toHaveLength(expectedCount);
      expect(rows.every(row => row.ticket?.event_id === event.id && row.ticket.status === "active")).toBe(true);
      expect(new Set(rows.map(row => row.ticket?.id)).size).toBe(expectedCount);
      for (const row of rows) {
        const ticketContext = row.user_id === users.solo.id ? soloContext : row.user_id === users.noShow.id ? noShowContext : row.user_id === users.teamLeader.id ? teamLeaderContext : row.user_id === users.teammate.id ? teammateContext : paidContext;
        const ticketPageResult = await ticketQrSource(ticketContext, row.ticket!.id);
        await expect(ticketPageResult.page.getByRole("heading", { name: event.title })).toBeVisible();
        if (event.id === soloEvent.id) {
          await ticketPageResult.page.emulateMedia({ media: "print" });
          const printWrappers = ticketPageResult.page.locator('body > div[class~="print:hidden"]');
          await expect(printWrappers).toHaveCount(2);
          for (let index = 0; index < 2; index += 1) await expect(printWrappers.nth(index)).toBeHidden();
          await expect(ticketPageResult.page.locator('img[alt^="Check-in QR ticket"]')).toBeVisible();
        }
        if (event.id === teamEvent.id || (event.id === soloEvent.id && row.user_id === users.solo.id)) {
          const attendeeName = `${row.display_name}`;
          const panelIndex = event.id === soloEvent.id ? 0 : 1;
          const scanPage = await scanTicketThroughPanel(panelContexts[panelIndex], event.id, ticketPageResult.source, attendeeName);
          await scanPage.close();
        }
        await ticketPageResult.page.close();
      }
    }

    const teamTickets = await loadTicketRows(teamRegistration.id);
    const firstTeamTicket = teamTickets[0].ticket!.id;
    const replayPage = await panelContexts[1].newPage();
    await replayPage.goto(`/admin/events/${teamEvent.id}/check-in`);
    await replayPage.getByLabel("Manual ticket code").fill(`RADES-TICKET:${firstTeamTicket}`);
    await replayPage.getByRole("button", { name: "Validate" }).click();
    await expect(replayPage.getByText("Already checked in", { exact: true })).toBeVisible();
    await expect(replayPage.getByRole("button", { name: "Confirm check-in" })).toHaveCount(0);
    const crossEventPage = await panelContexts[0].newPage();
    await crossEventPage.goto(`/admin/events/${soloEvent.id}/check-in`);
    await crossEventPage.getByLabel("Manual ticket code").fill(`RADES-TICKET:${firstTeamTicket}`);
    await crossEventPage.getByRole("button", { name: "Validate" }).click();
    await expect(crossEventPage.locator('p[role="alert"]')).toContainText("does not belong to this event");
    await crossEventPage.close();
    await replayPage.close();

    const allTicketIds = [
      ...(await loadTicketRows(soloRegistration.id)).map(row => row.ticket?.id),
      ...(await loadTicketRows(noShowRegistration.id)).map(row => row.ticket?.id),
      ...(await loadTicketRows(teamRegistration.id)).map(row => row.ticket?.id),
      ...(await loadTicketRows(paidRegistration.id)).map(row => row.ticket?.id),
    ];
    expect(new Set(allTicketIds).size).toBe(allTicketIds.length);
    const soloTicket = (await loadTicketRows(soloRegistration.id))[0].ticket!;
    const unauthorizedTicketPage = await noShowContext.newPage();
    const unauthorizedTicketResponse = await unauthorizedTicketPage.goto(`/tickets/${soloTicket.id}`);
    expect(unauthorizedTicketResponse?.status()).toBe(404);
    await expect(unauthorizedTicketPage.getByRole("heading", { name: "We couldn’t find that page" })).toBeVisible();
    await unauthorizedTicketPage.close();
    const counts = await admin.from("event_attendance").select("ticket_id", { count: "exact", head: true }).in("event_id", [soloEvent.id, teamEvent.id, paidEvent.id]);
    expect(counts.count).toBe(3);
    for (const event of [soloEvent, teamEvent]) {
      const eventRows = await admin.from("event_attendance").select("ticket_id", { count: "exact", head: true }).eq("event_id", event.id);
      const eventTickets = event.id === soloEvent.id ? 1 : 2;
      expect(eventRows.count).toBe(eventTickets);
    }
    const lateResponse = await lateContext.request.post(`${baseUrl}/api/events/${soloEvent.id}/register`, { data: { phone: "" } });
    expect(lateResponse.status()).toBe(400);
    expect(await lateResponse.json()).toMatchObject({ error: "Registration for this event is closed." });
    await lateContext.pages()[0].goto(`/events/${soloEvent.id}/register-solo`);
    await expect(lateContext.pages()[0].getByText("Registration for this event is closed.")).toBeVisible();

    const endedAt = Math.max(soloEvent.endsAt.getTime(), teamEvent.endsAt.getTime());
    await new Promise(resolve => setTimeout(resolve, Math.max(0, endedAt - Date.now() + 1_500)));
    const noShowFeedbackPage = noShowContext.pages()[0];
    await noShowFeedbackPage.goto(`/events/${soloEvent.id}/feedback`);
    await expect(noShowFeedbackPage.getByText("Feedback is for registered student attendees who checked in to this event.")).toBeVisible();
    await soloPage.goto(`/events/${soloEvent.id}/feedback`);
    await expect(soloPage.getByRole("radiogroup", { name: "Overall event rating" })).toBeVisible();
    await soloPage.getByRole("radiogroup", { name: "Overall event rating" }).locator("label").nth(4).click();
    await expect(soloPage.getByText("5 / 5 stars")).toBeVisible();
    await soloPage.getByLabel("Detailed Written Feedback").fill("The QA event lifecycle and check-in flow worked well.");
    await soloPage.getByRole("button", { name: "Submit Feedback" }).click();
    await expect(soloPage.getByRole("heading", { name: "Feedback received" })).toBeVisible();
    const savedFeedback = await admin.from("event_feedback").select("rating,comments").eq("event_id", soloEvent.id).eq("user_id", users.solo.id).single();
    expect(savedFeedback.data).toMatchObject({ rating: 5, comments: "The QA event lifecycle and check-in flow worked well." });
    const duplicateFeedback = await soloContext.request.post(`${baseUrl}/api/events/${soloEvent.id}/feedback`, { data: { rating: 5, comments: "This second entry must be refused." } });
    expect(duplicateFeedback.status()).toBe(409);

    await panelPages[1].goto(`/admin/events/${teamEvent.id}/analytics`);
    const teamMetrics = panelPages[1].getByLabel("Event report metrics");
    await expect(teamMetrics.locator("article").filter({ hasText: "Total check-ins" })).toContainText("2");
    await expect(teamMetrics.locator("article").filter({ hasText: "Registered participants" })).toContainText("2");
    await panelPages[0].goto(`/admin/events/${soloEvent.id}/analytics`);
    const soloMetrics = panelPages[0].getByLabel("Event report metrics");
    await expect(soloMetrics.locator("article").filter({ hasText: "Total check-ins" })).toContainText("1");
    await expect(soloMetrics.locator("article").filter({ hasText: "Feedback" })).toContainText("5.0 / 5");
    const officePage = officeContext.pages()[0];
    await officePage.goto("/dashboard");
    const officeMetrics = officePage.getByLabel("OSSIE overview metrics");
    await expect(officeMetrics.locator("article").filter({ hasText: "Total check-ins" })).toContainText(String(checkInBaseline + 3));

    const sentRegistrationEmails = await admin.from("registration_email_deliveries").select("id,status,email_type").in("registration_member_id", [...(await loadTicketRows(soloRegistration.id)).map(row => row.id), ...(await loadTicketRows(noShowRegistration.id)).map(row => row.id), ...(await loadTicketRows(teamRegistration.id)).map(row => row.id), ...(await loadTicketRows(paidRegistration.id)).map(row => row.id)]).in("email_type", ["registration_confirmation", "ticket_information"]);
    expect(sentRegistrationEmails.error).toBeNull();
    expect((sentRegistrationEmails.data ?? []).filter(row => row.status === "sent").length).toBeGreaterThanOrEqual(10);
    const capturedMail = await fetch("http://127.0.0.1:2526/messages").then(response => response.json() as Promise<{ to: string; subject: string; logoInline: boolean; ticketQrInline: boolean }[]>);
    const qaMail = capturedMail.filter(message => message.subject.includes(runId));
    expect(qaMail.length).toBeGreaterThanOrEqual(10);
    expect(qaMail.every(message => message.to.toLowerCase() === process.env.EMAIL_TEST_RECIPIENT?.toLowerCase())).toBe(true);
    expect(qaMail.every(message => message.logoInline)).toBe(true);
    expect(qaMail.some(message => message.subject.startsWith("Registration confirmed:"))).toBe(true);
    const ticketMail = qaMail.filter(message => message.subject.startsWith("Your RADES ticket:"));
    expect(ticketMail.length).toBeGreaterThan(0);
    expect(ticketMail.every(message => message.ticketQrInline)).toBe(true);
    expect(qaMail.some(message => message.subject.startsWith("Event update:"))).toBe(true);
    expect(qaMail.some(message => message.subject.startsWith("Event cancelled:"))).toBe(true);

    for (const context of contexts) await context.close();
  });
});
