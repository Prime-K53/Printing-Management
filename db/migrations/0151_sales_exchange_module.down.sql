-- Rollback Migration 0151: Sales Exchange Module
DROP TABLE IF EXISTS sales_exchange_audit_log;
DROP TABLE IF EXISTS sales_exchange_transport_costs;
DROP TABLE IF EXISTS sales_exchange_deliveries;
DROP TABLE IF EXISTS sales_exchange_stock_issues;
DROP TABLE IF EXISTS sales_exchange_production_runs;
DROP TABLE IF EXISTS sales_exchange_destructions;
DROP TABLE IF EXISTS sales_exchange_inspections;
DROP TABLE IF EXISTS sales_exchange_returns;
DROP TABLE IF EXISTS sales_exchange_attachments;
DROP TABLE IF EXISTS sales_exchanges;
DROP TABLE IF EXISTS sales_exchange_reasons;
