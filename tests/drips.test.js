// Drip campaign sending, unsubscribing and test sends against real Postgres, with
// Microsoft stood in for at the network edge
const { test, before, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createDatabase, loadHandler } = require("./helpers");

const AGENT_AUTH = "00000000-0000-0000-0000-00000000000a";
const HOUR = 3600000;
const DAY = 24 * HOUR;

let db, run, unsubscribe, testSend, realFetch, sent, failSend, campaignId, agentId;

const rows = async (sql, params) => (await db.query(sql, params)).rows;
const iso = (ms) => new Date(ms).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const mailbox = (call) => decodeURIComponent(call.url.split("/users/")[1].split("/")[0]);

// A lead in the campaign with its first email due now
async function enrolled(email, { assigned = true, enrolledAgo = 0, lead = {} } = {}) {
  const [row] = await rows(
    `INSERT INTO leads (email, first_name, assigned_agent_id, email_opt_out, status) VALUES ($1, $2, $3, $4, $5) RETURNING id, unsubscribe_token`,
    [email, lead.first_name ?? "Bea", assigned ? agentId : null, lead.email_opt_out ?? false, lead.status ?? "new"]
  );
  const [enrollment] = await rows(
    `INSERT INTO drip_enrollments (lead_id, campaign_id, enrolled_at, next_send_at) VALUES ($1, $2, $3, $4) RETURNING id`,
    [row.id, campaignId, iso(Date.now() - enrolledAgo), iso(Date.now() - 60000)]
  );
  return { leadId: row.id, token: row.unsubscribe_token, enrollmentId: enrollment.id };
}
const enrollment = async (id) => (await rows("SELECT * FROM drip_enrollments WHERE id = $1", [id]))[0];

before(async () => {
  db = await createDatabase();
  run = loadHandler(db, "crm-drip-send");
  unsubscribe = loadHandler(db, "unsubscribe");
  testSend = loadHandler(db, "crm-drip-test");
  await db.exec(`INSERT INTO auth.users (id) VALUES ('${AGENT_AUTH}')`);
  [{ id: agentId }] = await rows(
    `INSERT INTO agents (auth_id, first_name, last_name, email, phone, role) VALUES ($1, 'Ana', 'Agent', 'ana@chg.test', '480-555-0001', 'agent') RETURNING id`,
    [AGENT_AUTH]
  );
  await db.exec(`INSERT INTO agents (first_name, last_name, email, role) VALUES ('Ada', 'Admin', 'ada@chg.test', 'admin')`);
  [{ id: campaignId }] = await rows(`INSERT INTO drip_campaigns (name, trigger_type, trigger_value) VALUES ('Buyer welcome', 'lead_created', 'buyer') RETURNING id`);
  // step_order is the day plus one, as the campaign editor saves it
  for (const day of [0, 2, 5]) {
    await db.query(`INSERT INTO drip_steps (campaign_id, step_order, delay_days, subject, body) VALUES ($1, $2, $3, $4, $5)`, [
      campaignId,
      day + 1,
      day,
      `Day ${day} for {{first_name}}`,
      `Hi {{first_name}}, call {{agent_name}} at {{agent_phone}}. {{unknown}}`,
    ]);
  }
});

beforeEach(async () => {
  await db.exec("DELETE FROM drip_enrollments; DELETE FROM messages; DELETE FROM email_log; DELETE FROM activities; DELETE FROM leads;");
  await db.query("UPDATE drip_campaigns SET is_active = true");
  Object.assign(process.env, { MS_TENANT_ID: "tenant", MS_CLIENT_ID: "client", MS_CLIENT_SECRET: "secret", CHG_MAILING_ADDRESS: "1 Camelback Rd, Phoenix, AZ 85016", URL: "https://chg.test" });
  sent = [];
  failSend = false;
  realFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.includes("login.microsoftonline.com")) return json({ access_token: "token" });
    if (failSend) return json({ error: { message: "Access denied" } }, 403);
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status: 202 });
  };
});

afterEach(() => {
  global.fetch = realFetch;
});

test("a due email goes from the lead's agent, filled in, with the address and unsubscribe link", async () => {
  const { leadId, token, enrollmentId } = await enrolled("bea@test.com");
  assert.equal(JSON.parse((await run()).body).sent, 1);

  assert.equal(sent.length, 1);
  assert.equal(mailbox(sent[0]), "ana@chg.test");
  const message = sent[0].body.message;
  assert.equal(message.toRecipients[0].emailAddress.address, "bea@test.com");
  assert.equal(message.subject, "Day 0 for Bea");
  assert.match(message.body.content, /^Hi Bea, call Ana Agent at 480-555-0001\. \{\{unknown\}\}/);
  assert.match(message.body.content, /1 Camelback Rd, Phoenix, AZ 85016/);
  assert.ok(message.body.content.includes(`https://chg.test/.netlify/functions/unsubscribe?t=${token}`));

  const after = await enrollment(enrollmentId);
  assert.equal(after.current_step, 1);
  assert.equal(after.status, "active");
  assert.ok(after.last_sent_at);
  const [saved] = await rows("SELECT status, agent_id, subject FROM messages WHERE lead_id = $1", [leadId]);
  assert.deepEqual(saved, { status: "sent", agent_id: agentId, subject: "Day 0 for Bea" });
  assert.equal((await rows("SELECT campaign_id FROM email_log WHERE lead_id = $1", [leadId]))[0].campaign_id, campaignId);
  assert.deepEqual((await rows("SELECT type FROM activities WHERE lead_id = $1", [leadId])).map((r) => r.type), ["email_sent"]);
});

test("the next email waits for its day, and never comes within a day of the last", async () => {
  const onTime = await enrolled("on-time@test.com");
  await run();
  const next = new Date((await enrollment(onTime.enrollmentId)).next_send_at).getTime();
  const enrolledAt = new Date((await enrollment(onTime.enrollmentId)).enrolled_at).getTime();
  assert.equal(next, enrolledAt + 2 * DAY);

  // Joined a week ago and only now got Day 0: Day 2 is overdue but must not follow right away
  const late = await enrolled("late@test.com", { enrolledAgo: 7 * DAY });
  await run();
  const gap = new Date((await enrollment(late.enrollmentId)).next_send_at).getTime() - Date.now();
  assert.ok(gap > 19 * HOUR && gap <= 20 * HOUR);
});

test("after the last email the lead's enrollment is finished", async () => {
  const { enrollmentId } = await enrolled("done@test.com");
  await db.query("UPDATE drip_enrollments SET current_step = 3 WHERE id = $1", [enrollmentId]);
  await run();
  assert.match(sent[0].body.message.subject, /^Day 5/);
  const after = await enrollment(enrollmentId);
  assert.equal(after.status, "completed");
  assert.equal(after.next_send_at, null);
});

test("opted-out, closed and replying leads get nothing more", async () => {
  const optedOut = await enrolled("out@test.com", { lead: { email_opt_out: true } });
  const closed = await enrolled("closed@test.com", { lead: { status: "closed_won" } });
  const replied = await enrolled("replied@test.com", { enrolledAgo: DAY });
  await db.query(
    `INSERT INTO messages (lead_id, direction, status, body, created_at) VALUES ($1, 'inbound', 'received', 'Call me', $2)`,
    [replied.leadId, iso(Date.now() - HOUR)]
  );

  assert.equal(JSON.parse((await run()).body).stopped, 3);
  assert.equal(sent.length, 0);
  assert.equal((await enrollment(optedOut.enrollmentId)).status, "cancelled");
  assert.equal((await enrollment(closed.enrollmentId)).status, "cancelled");
  assert.equal((await enrollment(replied.enrollmentId)).status, "paused");

  // Resumed by an agent: the reply before that no longer pauses it
  await db.query("UPDATE drip_enrollments SET status = 'active', resumed_at = now(), next_send_at = now() WHERE id = $1", [replied.enrollmentId]);
  await run();
  assert.equal(sent.length, 1);
});

test("unassigned leads are emailed from an admin's mailbox", async () => {
  await enrolled("nobody@test.com", { assigned: false });
  await run();
  assert.equal(mailbox(sent[0]), "ada@chg.test");
});

test("nothing sends without a mailing address, or from a campaign that is off", async () => {
  const { enrollmentId } = await enrolled("wait@test.com");
  delete process.env.CHG_MAILING_ADDRESS;
  await run();
  process.env.CHG_MAILING_ADDRESS = "1 Camelback Rd";
  await db.query("UPDATE drip_campaigns SET is_active = false");
  await run();
  assert.equal(sent.length, 0);
  assert.equal((await enrollment(enrollmentId)).current_step, 0);
});

test("a failed send is kept, and retried tomorrow rather than every hour", async () => {
  failSend = true;
  const { leadId, enrollmentId } = await enrolled("fail@test.com");
  assert.equal(JSON.parse((await run()).body).failed, 1);
  const after = await enrollment(enrollmentId);
  assert.equal(after.current_step, 0);
  assert.ok(new Date(after.next_send_at).getTime() > Date.now() + 23 * HOUR);
  const [saved] = await rows("SELECT status, error FROM messages WHERE lead_id = $1", [leadId]);
  assert.deepEqual(saved, { status: "failed", error: "Access denied" });
});

test("opening the unsubscribe link only asks; pressing the button opts out and stops campaigns", async () => {
  const { leadId, token, enrollmentId } = await enrolled("leave@test.com");
  const optOut = async () => (await rows("SELECT email_opt_out FROM leads WHERE id = $1", [leadId]))[0].email_opt_out;

  const shown = await unsubscribe({ httpMethod: "GET", queryStringParameters: { t: token } });
  assert.equal(shown.statusCode, 200);
  assert.match(shown.body, /<form method="post">/);
  assert.equal(await optOut(), false);

  // Netlify can hand a form post over base64-encoded
  const done = await unsubscribe({ httpMethod: "POST", isBase64Encoded: true, body: Buffer.from(`t=${token}`).toString("base64") });
  assert.equal(done.statusCode, 200);
  assert.match(done.body, /unsubscribed/);
  assert.equal(await optOut(), true);
  assert.equal((await enrollment(enrollmentId)).status, "cancelled");
  assert.deepEqual((await rows("SELECT type FROM activities WHERE lead_id = $1", [leadId])).map((r) => r.type), ["email_opt_out"]);

  assert.equal((await unsubscribe({ httpMethod: "GET", queryStringParameters: { t: "<script>" } })).statusCode, 400);
  assert.equal((await unsubscribe({ httpMethod: "POST", body: "t=00000000-0000-0000-0000-000000000000" })).statusCode, 404);
});

test("a test send goes only to the signed-in agent, with a sample lead", async () => {
  const call = (token, body) => testSend({ httpMethod: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  assert.equal((await call("expired", { subject: "Hi", body: "There" })).statusCode, 401);
  assert.equal((await call(AGENT_AUTH, { subject: " ", body: "There" })).statusCode, 400);

  const res = await call(AGENT_AUTH, { subject: "Welcome {{first_name}}", body: "Hello {{first_name}}" });
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(mailbox(sent[0]), "ana@chg.test");
  assert.equal(sent[0].body.message.toRecipients[0].emailAddress.address, "ana@chg.test");
  assert.equal(sent[0].body.message.subject, "[Test] Welcome Alex");
  assert.equal((await rows("SELECT id FROM messages")).length, 0);
});
