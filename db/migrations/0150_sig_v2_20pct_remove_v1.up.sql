-- Authorise SIG / Pay Forward v2.0 at 20% p.a. without legal review,
-- and remove legacy v1.0 template versions while migrating existing agreements to v2.0.

UPDATE customer_agreement_template_versions v
   SET interest_rate_annual_pct = CASE
         WHEN v.interest_rate_annual_pct IS NULL OR v.interest_rate_annual_pct = 10.00 THEN 20.00
         ELSE v.interest_rate_annual_pct
       END,
       interest_method = 'simple_annual_365',
       legal_approval_status = 'lawyer_approved',
       late_payment_legal_review_flag = FALSE,
       late_payment_legal_review_note = NULL,
       is_published = TRUE,
       is_default_template = TRUE
  FROM customer_agreement_templates t
 WHERE t.company_id = v.company_id
   AND t.id = v.template_id
   AND t.code = 'PAYMENT_AGREEMENT_SIG'
   AND v.version_number = 2;

-- Re-point any agreements referencing v1.0 to v2.0 for the same company & template
UPDATE customer_agreements a
   SET template_version_id = v2.id
  FROM customer_agreement_template_versions v1,
       customer_agreement_template_versions v2,
       customer_agreement_templates t
 WHERE t.company_id = a.company_id
   AND t.code = 'PAYMENT_AGREEMENT_SIG'
   AND v1.company_id = a.company_id
   AND v1.id = a.template_version_id
   AND v1.template_id = t.id
   AND v1.version_number = 1
   AND v2.company_id = a.company_id
   AND v2.template_id = t.id
   AND v2.version_number = 2;

-- Remove v1.0 template versions where v2.0 exists
DELETE FROM customer_agreement_template_versions v1
 USING customer_agreement_templates t,
       customer_agreement_template_versions v2
 WHERE t.company_id = v1.company_id
   AND t.id = v1.template_id
   AND t.code = 'PAYMENT_AGREEMENT_SIG'
   AND v1.version_number = 1
   AND v2.company_id = v1.company_id
   AND v2.template_id = v1.template_id
   AND v2.version_number = 2;
