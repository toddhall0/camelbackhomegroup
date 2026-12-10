// Sends one drip email, as written in the campaign editor, to the signed-in agent's own
// mailbox, so it can be checked before any lead gets it. Saved nowhere.
//
// Env vars required:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET  (see netlify/lib/microsoft.js)

const { createClient } = require("@supabase/supabase-js");
const { signedInAgent } = require("../lib/crm");
const { isConfigured, getToken, sendMail } = require("../lib/microsoft");
const { renderDripEmail } = require("../lib/drips");

const headers = { "Content-Type": "application/json" };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
// Stands in for a lead; its unsubscribe link deliberately leads nowhere
const SAMPLE_LEAD = { first_name: "Alex", unsubscribe_token: "00000000-0000-0000-0000-000000000000" };

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });

  let input;
  try {
    input = JSON.parse(event.body);
  } catch {
    return reply(400, { error: "Invalid request" });
  }

  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const agent = await signedInAgent(db, event.headers.authorization);
    if (!agent) return reply(401, { error: "Please sign in again." });
    if (!agent.email) return reply(400, { error: "Your agent record has no email address." });

    const step = { subject: String(input.subject || "").slice(0, 200), body: String(input.body || "").slice(0, 20000) };
    if (!step.subject.trim() || !step.body.trim()) return reply(400, { error: "Write a subject and message first." });
    if (!isConfigured()) return reply(503, { error: "Email isn't connected yet." });

    const { subject, body } = renderDripEmail(step, SAMPLE_LEAD, agent);
    await sendMail(await getToken(), { mailbox: agent.email, to: agent.email, subject: `[Test] ${subject}`, body, saveToSentItems: false });
    return reply(200, { success: true, to: agent.email });
  } catch (err) {
    console.error("drip test failed:", err.message);
    return reply(502, { error: `The test did not send: ${err.message}` });
  }
};
