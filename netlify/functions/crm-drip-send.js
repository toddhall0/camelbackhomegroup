// Scheduled in netlify.toml. Sends the drip campaign emails that are due, each from the
// lead's assigned agent's mailbox, with an unsubscribe link and the mailing address.
//
// Env vars required:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET  (see netlify/lib/microsoft.js)
//   CHG_MAILING_ADDRESS  the postal address US law requires in marketing email

const { createClient } = require("@supabase/supabase-js");
const { unwrap, logActivity } = require("../lib/crm");
const { isConfigured, getToken, sendMail } = require("../lib/microsoft");
const { renderDripEmail } = require("../lib/drips");

// A run must finish well inside Netlify's time limit; the rest wait for the next run
const MAX_PER_RUN = 40;
// However the steps are spaced, a lead never gets two emails from one campaign within this
const MIN_GAP_MS = 20 * 3600000;
const STOP_STATUSES = ["under_contract", "closed_won", "closed_lost"];

const stepOffsetMs = (step) => ((step.delay_days || 0) * 24 + (step.delay_hours || 0)) * 3600000;

async function finish(db, enrollment, status) {
  unwrap(await db.from("drip_enrollments").update({ status, next_send_at: null }).eq("id", enrollment.id));
}

async function sendOne(db, token, enrollment, campaign, steps, lead, sender) {
  const step = steps.find((s) => s.step_order > (enrollment.current_step || 0));
  if (!step) return finish(db, enrollment, "completed");

  const { subject, body } = renderDripEmail(step, lead, sender);
  const message = { lead_id: lead.id, agent_id: sender.id, channel: "email", direction: "outbound", from_address: sender.email, to_address: lead.email, subject, body };
  try {
    await sendMail(token, { mailbox: sender.email, to: lead.email, subject, body });
  } catch (err) {
    console.error("drip send failed for enrollment", enrollment.id, err.message);
    unwrap(await db.from("messages").insert({ ...message, status: "failed", error: err.message }));
    // Try again tomorrow rather than every hour
    unwrap(await db.from("drip_enrollments").update({ next_send_at: new Date(Date.now() + 24 * 3600000).toISOString() }).eq("id", enrollment.id));
    return "failed";
  }

  const now = Date.now();
  const following = steps.find((s) => s.step_order > step.step_order);
  const planned = following && new Date(enrollment.enrolled_at).getTime() + stepOffsetMs(following);
  unwrap(
    await db
      .from("drip_enrollments")
      .update({
        current_step: step.step_order,
        last_sent_at: new Date(now).toISOString(),
        status: following ? "active" : "completed",
        next_send_at: following ? new Date(Math.max(planned, now + MIN_GAP_MS)).toISOString() : null,
      })
      .eq("id", enrollment.id)
  );

  // The email has gone out, so a failure from here on must not read as a failed send
  try {
    unwrap(await db.from("messages").insert({ ...message, status: "sent" }));
    unwrap(await db.from("email_log").insert({ lead_id: lead.id, campaign_id: campaign.id, subject, status: "sent" }));
    await logActivity(db, lead.id, "email_sent", { message: subject, metadata: { campaign: campaign.name } });
  } catch (err) {
    console.error("drip sent but not recorded:", enrollment.id, err.message);
  }
  return "sent";
}

exports.handler = async () => {
  if (!isConfigured()) return { statusCode: 200, body: "Email isn't connected yet" };
  if (!process.env.CHG_MAILING_ADDRESS) {
    console.error("drips paused: set CHG_MAILING_ADDRESS in Netlify, since marketing email must show a postal address");
    return { statusCode: 200, body: "Mailing address not set" };
  }

  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const now = new Date().toISOString();

  const campaigns = unwrap(await db.from("drip_campaigns").select("id, name").eq("is_active", true));
  if (!campaigns.length) return { statusCode: 200, body: JSON.stringify({ sent: 0 }) };
  const campaignById = new Map(campaigns.map((c) => [c.id, c]));

  // Enrollments in paused campaigns stay where they are until the campaign is turned back on
  const due = unwrap(
    await db
      .from("drip_enrollments")
      .select("id, lead_id, campaign_id, current_step, enrolled_at, resumed_at")
      .eq("status", "active")
      .lte("next_send_at", now)
      .in("campaign_id", [...campaignById.keys()])
      .order("next_send_at")
      .limit(MAX_PER_RUN)
  );
  if (!due.length) return { statusCode: 200, body: JSON.stringify({ sent: 0 }) };

  const steps = unwrap(
    await db.from("drip_steps").select("campaign_id, step_order, delay_days, delay_hours, subject, body").in("campaign_id", [...new Set(due.map((e) => e.campaign_id))]).eq("is_active", true).order("step_order")
  );
  const leads = unwrap(
    await db.from("leads").select("id, first_name, email, email_opt_out, status, assigned_agent_id, unsubscribe_token").in("id", [...new Set(due.map((e) => e.lead_id))])
  );
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const agents = unwrap(await db.from("agents").select("id, first_name, last_name, email, phone, role").eq("is_active", true));
  const fallback = agents.find((a) => a.role === "admin" && a.email);

  // A lead who has written back is talking to an agent, and shouldn't keep getting the sequence
  const replies = unwrap(
    await db.from("messages").select("lead_id, created_at").eq("direction", "inbound").in("lead_id", [...leadById.keys()])
  );

  const token = await getToken();
  const counts = { sent: 0, failed: 0, stopped: 0 };
  for (const enrollment of due) {
    try {
      const lead = leadById.get(enrollment.lead_id);
      if (!lead || !lead.email || lead.email_opt_out || STOP_STATUSES.includes(lead.status)) {
        await finish(db, enrollment, "cancelled");
        counts.stopped++;
        continue;
      }
      const since = new Date(enrollment.resumed_at || enrollment.enrolled_at);
      if (replies.some((r) => r.lead_id === lead.id && new Date(r.created_at) > since)) {
        await finish(db, enrollment, "paused");
        counts.stopped++;
        continue;
      }
      const sender = agents.find((a) => a.id === lead.assigned_agent_id && a.email) || fallback;
      if (!sender) {
        console.error("drip skipped, no agent mailbox to send from:", enrollment.id);
        continue;
      }
      const result = await sendOne(db, token, enrollment, campaignById.get(enrollment.campaign_id), steps.filter((s) => s.campaign_id === enrollment.campaign_id), lead, sender);
      if (result === "sent") counts.sent++;
      else if (result === "failed") counts.failed++;
    } catch (err) {
      console.error("drip failed for enrollment", enrollment.id, err.message);
      counts.failed++;
    }
  }
  console.log(`drips: ${counts.sent} sent, ${counts.failed} failed, ${counts.stopped} stopped`);
  return { statusCode: 200, body: JSON.stringify(counts) };
};
