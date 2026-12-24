-- Rollback Migration 0161: Phase 2 CRM, Public Catalogue, Enquiries & Customer Portal
DROP TABLE IF EXISTS customer_payment_notifications;
DROP TABLE IF EXISTS customer_portal_sessions;
DROP TABLE IF EXISTS customer_portal_users;
DROP TABLE IF EXISTS public_enquiries;
DROP TRIGGER IF EXISTS trg_public_catalog_no_raw_material ON public_catalog_items;
DROP FUNCTION IF EXISTS trg_public_catalog_no_raw_material();
DROP TABLE IF EXISTS public_catalog_items;
DROP TABLE IF EXISTS customer_interactions;
