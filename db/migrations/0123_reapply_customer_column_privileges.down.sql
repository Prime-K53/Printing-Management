-- Rollback of 0123: restore the state left by migrations 0121/0122
-- (table-level UPDATE on customers for pms_app_role).

GRANT UPDATE ON customers TO pms_app_role;
