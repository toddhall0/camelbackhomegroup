// Shared Supabase CRM helpers for lead.js and chat.js

const microsoft = require("./microsoft");

const LEAD_COLUMNS = "id, first_name, last_name, phone, lead_type";

function unwrap({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase() || null;
}

function leadSource(source) {
  if (/inquiry/i.test(source || "")) return "property_inquiry";
  if (/chat|kathy/i.test(source || "")) return "chat";
  return "website";
}

// Returns the lead for this email, creating it if needed. Tracking actions use
// this too: registered visitors from the Sierra era have no Supabase row yet.
async function ensureLead(db, email, fields = {}) {
  const inserted = unwrap(
    await db.from("leads").upsert({ email, ...fields }, { onConflict: "email", ignoreDuplicates: true }).select(LEAD_COLUMNS)
  );
  if (inserted.length) return { lead: inserted[0], created: true };

  const lead = unwrap(await db.from("leads").select(LEAD_COLUMNS).eq("email", email).single());
  return { lead, created: false };
}

// Leads without an email are matched on phone
async function ensureLeadByPhone(db, phone, fields) {
  const matches = unwrap(await db.from("leads").select(LEAD_COLUMNS).eq("phone", phone).limit(1));
  if (matches.length) return { lead: matches[0], created: false };

  const lead = unwrap(await db.from("leads").insert({ phone, ...fields }).select(LEAD_COLUMNS).single());
  return { lead, created: true };
}

async function logActivity(db, leadId, type, fields = {}) {
  unwrap(await db.from("activities").insert({ lead_id: leadId, type, ...fields }));
}

async function enrollInDrips(db, lead) {
  const campaigns = unwrap(
    await db.from("drip_campaigns").select("id, trigger_value").eq("is_active", true).eq("trigger_type", "lead_created")
  );

  for (const campaign of campaigns) {
    if (campaign.trigger_value && campaign.trigger_value !== lead.lead_type) continue;

    const steps = unwrap(
      await db.from("drip_steps").select("delay_days, delay_hours").eq("campaign_id", campaign.id).eq("is_active", true).order("step_order").limit(1)
    );
    if (!steps.length) continue;

    const delayHours = steps[0].delay_days * 24 + (steps[0].delay_hours || 0);
    unwrap(
      await db.from("drip_enrollments").upsert(
        {
          lead_id: lead.id,
          campaign_id: campaign.id,
          next_send_at: new Date(Date.now() + delayHours * 3600000).toISOString(),
        },
        { onConflict: "lead_id,campaign_id", ignoreDuplicates: true }
      )
    );
  }
}

// Lead-supplied text goes into a subject line, so no line breaks or runaway length
const oneLine = (value) => String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);

// Emails the assigned agent, and every admin, about a new lead. Each alert is sent from the
// recipient's own mailbox to itself: the mailbox policy only allows agent mailboxes.
// An alert is a courtesy, so a failure is only logged and never stops the lead being saved.
async function alertNewLead(db, leadId) {
  try {
    if (!microsoft.isConfigured()) return;
    const lead = unwrap(
      await db.from("leads").select("id, first_name, last_name, email, phone, source_detail, assigned_agent_id").eq("id", leadId).single()
    );
    const agents = unwrap(await db.from("agents").select("id, email, role").eq("is_active", true));
    const recipients = agents.filter((a) => a.email && (a.id === lead.assigned_agent_id || a.role === "admin"));
    if (!recipients.length) return;

    const name = oneLine([lead.first_name, lead.last_name].filter(Boolean).join(" ")) || lead.email || lead.phone || "Unknown";
    const assigned = agents.find((a) => a.id === lead.assigned_agent_id);
    const site = process.env.URL || "https://camelbackhomegroup.netlify.app";
    const body = [
      "Someone new signed up on the website.",
      "",
      `Name: ${name}`,
      `Email: ${lead.email || "—"}`,
      `Phone: ${lead.phone || "—"}`,
      `Source: ${oneLine(lead.source_detail) || "Website"}`,
      `Assigned to: ${assigned ? assigned.email : "Nobody yet"}`,
      "",
      `Open in the CRM: ${site}/crm/lead.html?id=${lead.id}`,
    ].join("\n");

    const token = await microsoft.getToken();
    for (const agent of recipients) {
      try {
        await microsoft.sendMail(token, { mailbox: agent.email, to: agent.email, subject: `New lead: ${name}`, body, saveToSentItems: false });
      } catch (err) {
        console.error("new lead alert failed for agent", agent.id, err.message);
      }
    }
  } catch (err) {
    console.error("new lead alert failed:", err.message);
  }
}

// Saving the lead matters more than these follow-ups, so a failure here is only logged.
// Partial sign-ups are announced when they finish, so each person brings one alert.
async function onLeadCreated(db, lead, { sendDrips, partial }) {
  try {
    unwrap(await db.rpc("assign_lead_round_robin", { p_lead_id: lead.id }));
    if (sendDrips) await enrollInDrips(db, lead);
  } catch (err) {
    console.error("lead follow-up failed:", err.message);
  }
  if (!partial) await alertNewLead(db, lead.id);
}

// Finds or creates a lead from contact details. A repeat contact only fills in
// what arrived, so a partial form never wipes existing fields.
async function saveContact(db, { email, phone, firstName, lastName, source, leadType, createdMessage }) {
  const leadData = {
    first_name: firstName || null,
    last_name: lastName || null,
    phone: phone || null,
    source: leadSource(source),
    source_detail: source || "Camelback Home Group Website",
  };
  if (leadType) leadData.lead_type = leadType;

  const { lead, created } = email ? await ensureLead(db, email, leadData) : await ensureLeadByPhone(db, phone, leadData);

  if (created) {
    await logActivity(db, lead.id, "lead_created", { message: createdMessage });
    // Partial sign-ups haven't seen the consent line yet; finishing enrolls them
    const partial = /partial/i.test(source || "");
    await onLeadCreated(db, lead, { sendDrips: !!email && !partial, partial });
  } else {
    const updateData = {};
    if (firstName) updateData.first_name = firstName;
    if (lastName) updateData.last_name = lastName;
    if (phone) updateData.phone = phone;
    if (Object.keys(updateData).length) {
      unwrap(await db.from("leads").update(updateData).eq("id", lead.id));
    }
  }

  return { lead, created, source: leadData.source };
}

// The active agent behind a dashboard request's "Authorization: Bearer <session token>"
async function signedInAgent(db, authorization) {
  const token = (authorization || "").replace(/^Bearer /, "");
  if (!token) return null;
  const { data } = await db.auth.getUser(token);
  if (!data || !data.user) return null;
  return unwrap(
    await db.from("agents").select("id, first_name, last_name, email, phone, role").eq("auth_id", data.user.id).eq("is_active", true).maybeSingle()
  );
}

module.exports = { unwrap, normalizeEmail, ensureLead, logActivity, saveContact, enrollInDrips, alertNewLead, signedInAgent };
