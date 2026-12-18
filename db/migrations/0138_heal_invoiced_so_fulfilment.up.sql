-- Migration 0138: Heal Sales Orders left in confirmed/partially_fulfilled after Convert to Invoice
-- Prior to completeAndInvoiceSalesOrder completing fulfilment unconditionally while keeping
-- generated Delivery Notes in 'prepared' status, orders converted via Convert to Invoice with
-- completeDelivery=false remained in status='confirmed' ('Fulfilment: In Progress') even though
-- the entire order was invoiced and linked to a Prepared DN.
--
-- Scope is strictly limited to orders with a SALES_ORDER_COMPLETED_AND_INVOICED audit entry or a
-- non-cancelled Delivery Note linked to an invoice (dn.invoice_id IS NOT NULL) whose active
-- lines are 100% invoiced, so pre-delivery override / split-fulfilment orders are untouched.

DO $$
DECLARE
  v_target_so_ids BIGINT[];
BEGIN
  SET LOCAL app.bypass_rls = 'on';

  SELECT ARRAY_AGG(so.id)
    INTO v_target_so_ids
    FROM sales_orders so
   WHERE so.status IN ('confirmed', 'partially_fulfilled')
     AND EXISTS (
       SELECT 1
         FROM sales_order_lines sol
        WHERE sol.company_id = so.company_id
          AND sol.sales_order_id = so.id
          AND sol.status <> 'cancelled'
          AND (sol.quantity - sol.qty_cancelled) > 0
          AND (
            sol.qty_delivered < (sol.quantity - sol.qty_cancelled)
            OR sol.qty_in_production > 0
            OR sol.qty_reserved > 0
          )
     )
     AND NOT EXISTS (
       SELECT 1
         FROM sales_order_lines sol
        WHERE sol.company_id = so.company_id
          AND sol.sales_order_id = so.id
          AND sol.status <> 'cancelled'
          AND (sol.quantity - sol.qty_cancelled) > sol.qty_invoiced
     )
     AND (
       EXISTS (
         SELECT 1
           FROM audit_log al
          WHERE al.company_id = so.company_id
            AND al.table_name = 'sales_orders'
            AND al.record_id = so.id
            AND al.action = 'SALES_ORDER_COMPLETED_AND_INVOICED'
       )
       OR EXISTS (
         SELECT 1
           FROM delivery_notes dn
          WHERE dn.company_id = so.company_id
            AND dn.status <> 'cancelled'
            AND dn.invoice_id IS NOT NULL
            AND (
              dn.sales_order_id = so.id
              OR EXISTS (
                SELECT 1
                  FROM delivery_note_lines dnl
                  JOIN sales_order_lines sol2
                    ON sol2.company_id = dnl.company_id
                   AND sol2.id = dnl.sales_order_line_id
                 WHERE dnl.company_id = dn.company_id
                   AND dnl.delivery_note_id = dn.id
                   AND sol2.sales_order_id = so.id
              )
            )
       )
     );

  IF v_target_so_ids IS NULL OR array_length(v_target_so_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  -- 1. Release any residual active stock reservations back off reserved_qty (on_hand was already
  --    deducted when the linked invoice was posted).
  WITH res_release AS (
    SELECT sr.company_id,
           sr.item_id,
           SUM(GREATEST(0, sr.quantity_reserved - sr.quantity_released - sr.quantity_consumed)) AS qty_to_release
      FROM stock_reservations sr
     WHERE sr.sales_order_id = ANY(v_target_so_ids)
       AND sr.status IN ('active', 'partially_consumed')
     GROUP BY sr.company_id, sr.item_id
  )
  UPDATE inventory_items ii
     SET reserved_qty = GREATEST(0, COALESCE(ii.reserved_qty, 0) - rr.qty_to_release)
    FROM res_release rr
   WHERE ii.company_id = rr.company_id
     AND ii.id = rr.item_id
     AND rr.qty_to_release > 0;

  WITH var_release AS (
    SELECT sr.company_id,
           sr.item_id,
           sr.variant_id,
           SUM(GREATEST(0, sr.quantity_reserved - sr.quantity_released - sr.quantity_consumed)) AS qty_to_release
      FROM stock_reservations sr
     WHERE sr.sales_order_id = ANY(v_target_so_ids)
       AND sr.variant_id IS NOT NULL
       AND sr.status IN ('active', 'partially_consumed')
     GROUP BY sr.company_id, sr.item_id, sr.variant_id
  )
  UPDATE item_variants iv
     SET reserved_qty = GREATEST(0, COALESCE(iv.reserved_qty, 0) - vr.qty_to_release)
    FROM var_release vr
   WHERE iv.company_id = vr.company_id
     AND iv.item_id = vr.item_id
     AND iv.id = vr.variant_id
     AND vr.qty_to_release > 0;

  UPDATE stock_reservations sr
     SET quantity_consumed = GREATEST(sr.quantity_consumed, sr.quantity_reserved - sr.quantity_released),
         status = 'consumed',
         consumed_at = COALESCE(sr.consumed_at, NOW()),
         updated_at = NOW()
   WHERE sr.sales_order_id = ANY(v_target_so_ids)
     AND sr.status IN ('active', 'partially_consumed');

  -- 2. Mark active sales order lines delivered & clear reserved/in-production quantities
  UPDATE sales_order_lines sol
     SET qty_delivered = GREATEST(sol.qty_delivered, GREATEST(0, sol.quantity - sol.qty_cancelled)),
         qty_reserved = 0,
         qty_in_production = 0,
         status = 'delivered',
         pre_delivery_invoice_allowed = TRUE,
         updated_at = NOW()
   WHERE sol.sales_order_id = ANY(v_target_so_ids)
     AND sol.status <> 'cancelled'
     AND (sol.quantity - sol.qty_cancelled) > 0;

  -- 3. Mark linked work orders delivered
  UPDATE work_orders wo
     SET quantity_completed = GREATEST(wo.quantity_completed, wo.quantity_ordered),
         quantity_delivered = GREATEST(wo.quantity_delivered, wo.quantity_ordered),
         status = 'delivered',
         updated_at = NOW()
   WHERE wo.sales_order_id = ANY(v_target_so_ids)
     AND wo.status <> 'cancelled';

  -- 4. Sync linked printing jobs while preserving ck_pjobs_qty_pipeline invariants
  UPDATE printing_jobs pj
     SET status = 'completed',
         produced_good_qty = GREATEST(pj.ordered_qty, pj.produced_good_qty, COALESCE(pj.qc_approved_qty, 0), pj.delivered_qty, pj.invoiced_qty),
         qc_approved_qty = GREATEST(pj.ordered_qty, pj.produced_good_qty, COALESCE(pj.qc_approved_qty, 0), pj.delivered_qty, pj.invoiced_qty),
         delivered_qty = GREATEST(pj.ordered_qty, pj.produced_good_qty, COALESCE(pj.qc_approved_qty, 0), pj.delivered_qty, pj.invoiced_qty),
         invoiced_qty = GREATEST(pj.invoiced_qty, pj.ordered_qty)
    FROM work_orders wo
   WHERE wo.company_id = pj.company_id
     AND wo.printing_job_id = pj.id
     AND wo.sales_order_id = ANY(v_target_so_ids)
     AND pj.status <> 'cancelled';

  -- 5. Mark the Sales Order fulfilled (linked Prepared Delivery Notes stay Prepared for POD)
  UPDATE sales_orders so
     SET status = 'fulfilled',
         updated_at = NOW()
   WHERE so.id = ANY(v_target_so_ids)
     AND so.status IN ('confirmed', 'partially_fulfilled');
END $$;
