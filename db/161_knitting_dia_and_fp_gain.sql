-- =====================================================================
-- 161 · Knitting Dia (separate from CAD Finishing Dia) & Fabric Process Weight Gain
-- Idempotent and additive: the runner re-applies files >= 10 on every deploy.
-- =====================================================================

-- 1) trx_knitting_program.knitting_dia
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_knitting_program' AND COLUMN_NAME = 'knitting_dia');
SET @s = IF(@x = 0, 'ALTER TABLE trx_knitting_program ADD COLUMN knitting_dia VARCHAR(40) NULL COMMENT ''Knitting machine dia (used for knitting / dyeing / compacting)'' AFTER dia', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 2) trx_fabric_process_roll_in.gain_kg
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_in' AND COLUMN_NAME = 'gain_kg');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_process_roll_in ADD COLUMN gain_kg DECIMAL(12,3) NOT NULL DEFAULT 0.000 AFTER loss_kg', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 3) trx_fabric_process_inward.gain_kg
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_inward' AND COLUMN_NAME = 'gain_kg');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_process_inward ADD COLUMN gain_kg DECIMAL(12,3) NOT NULL DEFAULT 0.000 AFTER loss_kg', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 4) trx_fabric_process_roll_out.gain_kg (if table exists)
SET @t = (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_out');
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_roll_out' AND COLUMN_NAME = 'gain_kg');
SET @s = IF(@t = 1 AND @x = 0, 'ALTER TABLE trx_fabric_process_roll_out ADD COLUMN gain_kg DECIMAL(12,3) NOT NULL DEFAULT 0.000 AFTER loss_kg', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 5) trx_fabric_process_order.gain_kg
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trx_fabric_process_order' AND COLUMN_NAME = 'gain_kg');
SET @s = IF(@x = 0, 'ALTER TABLE trx_fabric_process_order ADD COLUMN gain_kg DECIMAL(12,3) NOT NULL DEFAULT 0.000 AFTER process_loss_kg', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
