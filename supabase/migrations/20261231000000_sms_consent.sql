-- Consent to text messages, recorded before any texting is built.
--
-- Consent covers the number it was given with, so sms_consent_phone is kept: if the lead's
-- phone changes later, the new number has no consent. The full history, with the exact
-- wording shown, is in activities (type 'sms_consent').
--
-- Agents can see these but not set them: only the website form records consent.

ALTER TABLE leads ADD COLUMN sms_consent_at TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN sms_consent_phone TEXT;

GRANT SELECT (sms_consent_at, sms_consent_phone) ON leads TO authenticated;

NOTIFY pgrst, 'reload schema';
