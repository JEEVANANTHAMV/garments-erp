-- =====================================================================
-- 162 · Carry Knitting Dia & Finishing Dia on Fabric Rolls & Process DCs
-- Idempotent and additive: the runner re-applies files >= 10 on every deploy.
-- =====================================================================

-- 1) trx_fabric_roll.knitting_dia
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_roll' AND COLUMN_NAME = 'knitting_dia');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_roll ADD COLUMN knitting_dia VARCHAR(40) NULL COMMENT ''Knitting machine dia carried through grey & fabric processes'' AFTER dia', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 2) trx_fabric_roll.finishing_dia
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_roll' AND COLUMN_NAME = 'finishing_dia');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_roll ADD COLUMN finishing_dia VARCHAR(40) NULL COMMENT ''Target finishing dia (CAD) used at Garments Cutting'' AFTER knitting_dia', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 3) trx_fabric_process_roll_in.knitting_dia
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_in' AND COLUMN_NAME = 'knitting_dia');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_process_roll_in ADD COLUMN knitting_dia VARCHAR(40) NULL AFTER dia', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 4) trx_fabric_process_roll_out.knitting_dia
SET @t = (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_out');
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_out' AND COLUMN_NAME = 'knitting_dia');
SET @s = IF(@t = 1 AND @x = 0, 'ALTER TABLE trx_fabric_process_roll_out ADD COLUMN knitting_dia VARCHAR(40) NULL AFTER dia', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
