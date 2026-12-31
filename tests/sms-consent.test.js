// Consent to texts is legal evidence: recorded only when really given, with its proof
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { createDatabase, loadLeadHandler } = require("./helpers");

const WORDING = "I agree to receive text messages.";
let db, handler;

const rows = async (sql, params) => (await db.query(sql, params)).rows;
const leadByEmail = async (email) => (await rows("SELECT * FROM leads WHERE email = $1", [email]))[0];
const proof = async (leadId) => rows("SELECT * FROM activities WHERE lead_id = $1 AND type = 'sms_consent'", [leadId]);
const call = (body) =>
  handler({
    httpMethod: "POST",
    headers: { referer: "https://chg.test/valuation.html", "x-nf-client-connection-ip": "203.0.113.9", "user-agent": "Test Browser" },
    body: JSON.stringify(body),
  });

before(async () => {
  db = await createDatabase();
  handler = loadLeadHandler(db);
});

test("ticking the box records the number, wording, time and place", async () => {
  await call({ email: "yes@test.com", phone: " 480-555-0100 ", smsConsent: WORDING });
  const lead = await leadByEmail("yes@test.com");
  assert.ok(Date.now() - new Date(lead.sms_consent_at) < 60000);
  assert.equal(lead.sms_consent_phone, "480-555-0100");
  const [record] = await proof(lead.id);
  assert.equal(record.message, WORDING);
  assert.equal(record.page_url, "https://chg.test/valuation.html");
  assert.deepEqual(record.metadata, { phone: "480-555-0100", ip: "203.0.113.9", user_agent: "Test Browser" });
});

test("no tick, no phone, or a bare true is not consent", async () => {
  await call({ email: "no@test.com", phone: "480-555-0101", smsConsent: "" });
  await call({ email: "no@test.com", phone: "480-555-0101" });
  await call({ email: "no@test.com", phone: "", smsConsent: WORDING });
  await call({ email: "no@test.com", phone: "480-555-0101", smsConsent: true });
  const lead = await leadByEmail("no@test.com");
  assert.equal(lead.sms_consent_at, null);
  assert.equal((await proof(lead.id)).length, 0);
});

test("the sign-up popup records consent at its last step", async () => {
  await call({ email: "popup@test.com", source: "Website Popup (partial - name+email)" });
  await call({ action: "update", email: "popup@test.com", phone: "480-555-0102", completeSignup: true, smsConsent: WORDING });
  const lead = await leadByEmail("popup@test.com");
  assert.equal(lead.sms_consent_phone, "480-555-0102");
  assert.equal((await proof(lead.id)).length, 1);
});

test("a later form without the tick keeps consent tied to the number it was given with", async () => {
  await call({ email: "moved@test.com", phone: "480-555-0103", smsConsent: WORDING });
  await call({ email: "moved@test.com", phone: "480-555-0199" });
  const lead = await leadByEmail("moved@test.com");
  assert.equal(lead.phone, "480-555-0199");
  assert.equal(lead.sms_consent_phone, "480-555-0103");
});

test("agents can see consent but not grant it", async () => {
  const can = async (privilege) =>
    (await rows(`SELECT has_column_privilege('authenticated', 'leads', 'sms_consent_at', $1) AS ok`, [privilege]))[0].ok;
  assert.equal(await can("SELECT"), true);
  assert.equal(await can("UPDATE"), false);
  assert.equal(await can("INSERT"), false);
});
