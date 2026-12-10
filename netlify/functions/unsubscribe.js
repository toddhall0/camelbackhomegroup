// The unsubscribe link in every drip email. Opening the link only shows a button:
// mail scanners open links on their own, and that must not opt anyone out.
// Pressing the button marks the lead opted out and stops their campaigns.
//
// Env vars required:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

const { createClient } = require("@supabase/supabase-js");
const { unwrap, logActivity } = require("../lib/crm");

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function page(statusCode, heading, text, token) {
  const form = token
    ? `<form method="post"><input type="hidden" name="t" value="${token}"><button type="submit">Unsubscribe</button></form>`
    : "";
  return {
    statusCode,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Email preferences — Camelback Home Group</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f3ee;color:#2b2b2b;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
main{background:#fff;border-radius:12px;padding:32px;max-width:420px;width:100%;box-shadow:0 2px 12px rgba(0,0,0,.08)}h1{font-size:22px;margin:0 0 12px}
p{line-height:1.5}button{background:#2b2b2b;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:16px;cursor:pointer}a{color:#2b2b2b}</style></head>
<body><main><h1>${heading}</h1><p>${text}</p>${form}<p><a href="/">camelbackhomegroup.com</a></p></main></body></html>`,
  };
}

exports.handler = async (event) => {
  const posted = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString() : event.body || "";
  const params = event.httpMethod === "POST" ? new URLSearchParams(posted) : new URLSearchParams(event.queryStringParameters || {});
  const token = params.get("t") || "";
  if (!TOKEN.test(token)) return page(400, "This link isn't complete", "Please use the unsubscribe link exactly as it appears in the email.");

  if (event.httpMethod === "GET") {
    return page(200, "Unsubscribe from our emails?", "You'll stop getting our automated emails. Your agent can still reply to you personally.", token);
  }
  if (event.httpMethod !== "POST") return page(405, "Not available", "Please use the link in the email.");

  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const lead = unwrap(await db.from("leads").select("id, email_opt_out").eq("unsubscribe_token", token).maybeSingle());
    if (!lead) return page(404, "We couldn't find that link", "Please use the unsubscribe link exactly as it appears in the email.");

    if (!lead.email_opt_out) {
      unwrap(await db.from("leads").update({ email_opt_out: true }).eq("id", lead.id));
      await logActivity(db, lead.id, "email_opt_out", { message: "Unsubscribed from automated emails" });
    }
    unwrap(await db.from("drip_enrollments").update({ status: "cancelled", next_send_at: null }).eq("lead_id", lead.id).in("status", ["active", "paused"]));
    return page(200, "You're unsubscribed", "You won't get any more automated emails from us.");
  } catch (err) {
    console.error("unsubscribe failed:", err.message);
    return page(500, "Something went wrong", "Please try again in a moment, or reply to the email and ask to be removed.");
  }
};
