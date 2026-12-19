-- Down Migration 0143: Customer Contract Management & Secure Digital Signing
DROP TABLE IF EXISTS customer_agreement_overrides;
DROP TABLE IF EXISTS customer_agreement_audit_events;
DROP TABLE IF EXISTS customer_agreement_signatories;
DROP TABLE IF EXISTS customer_agreement_otps;
DROP TABLE IF EXISTS customer_agreement_signing_links;
DROP TABLE IF EXISTS customer_agreement_versions;
DROP TABLE IF EXISTS customer_agreements;
DROP TABLE IF EXISTS customer_agreement_policies;
DROP TABLE IF EXISTS customer_agreement_template_versions;
DROP TABLE IF EXISTS customer_agreement_templates;
