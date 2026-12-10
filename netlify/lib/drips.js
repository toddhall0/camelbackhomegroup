// Builds a drip campaign email, shared by the hourly sender and the editor's test send

const COMPANY_PHONE = "(480) 203-3039";

function siteUrl() {
  return process.env.URL || "https://camelbackhomegroup.netlify.app";
}

// {{name}} fields an editor can use; anything else is left as typed
function fillIn(text, values) {
  return String(text || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => (key in values ? values[key] : match));
}

function renderDripEmail(step, lead, sender) {
  const agentName = `${sender.first_name} ${sender.last_name}`;
  const values = {
    first_name: lead.first_name || "there",
    agent_name: agentName,
    agent_phone: sender.phone || COMPANY_PHONE,
    agent_email: sender.email,
    company_phone: COMPANY_PHONE,
    search_url: `${siteUrl()}/search.html`,
  };
  const signature = [agentName, "Camelback Home Group", sender.phone].filter(Boolean).join("\n");
  return {
    subject: fillIn(step.subject, values).replace(/[\r\n]+/g, " ").trim(),
    body: [
      fillIn(step.body, values).trim(),
      "",
      "--",
      signature,
      "",
      `Camelback Home Group · ${process.env.CHG_MAILING_ADDRESS || "[mailing address not set: drips won't send until it is]"}`,
      `You're getting this because you signed up at camelbackhomegroup.com. To stop these emails: ${siteUrl()}/.netlify/functions/unsubscribe?t=${lead.unsubscribe_token}`,
    ].join("\n"),
  };
}

module.exports = { renderDripEmail };
