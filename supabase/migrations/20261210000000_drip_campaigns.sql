-- Drip campaigns written in the CRM and sent by crm-drip-send.js.
--   drip_steps.subject/body   each step carries its own plain-text email; template_id stays unused
--   leads.unsubscribe_token   the secret in every drip email's unsubscribe link. Not in the
--                             dashboard's column grants, so only server functions can read it.
--   drip_enrollments.current_step now holds the step_order last sent (0 = none), so editing
--                             a campaign's steps never resends or skips one

ALTER TABLE drip_steps ADD COLUMN subject TEXT;
ALTER TABLE drip_steps ADD COLUMN body TEXT;

ALTER TABLE leads ADD COLUMN unsubscribe_token UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX idx_leads_unsubscribe_token ON leads(unsubscribe_token);

ALTER TABLE drip_enrollments ADD COLUMN last_sent_at TIMESTAMPTZ;
-- A reply pauses the sequence; resuming it means replies before this no longer count
ALTER TABLE drip_enrollments ADD COLUMN resumed_at TIMESTAMPTZ;

-- Steps were created before the editor existed; they have no email to send
UPDATE drip_steps SET is_active = false WHERE subject IS NULL OR body IS NULL;

NOTIFY pgrst, 'reload schema';
