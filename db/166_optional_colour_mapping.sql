-- =====================================================================
-- 166 · Colour mapping is OPTIONAL (client SRS "Optional Buyer & Internal Colour Mapping" + voice notes 22-Dec-2026)
--
--   Only a rare colour is planned by another colour (F3156: only the FRONT of PAGEANT BLUE is WHITE AOP). Every buyer
--   colour is DIRECT unless a row says otherwise, so nothing has to be mapped for a normal colour:
--     DIRECT       CAD plans by the buyer colour; no internal colour (also what a colour WITHOUT a row does)
--     INTERNAL     CAD plans by the internal colour; internal colour mandatory, approved before CAD release
--     CONDITIONAL  internal colour optional: mapped + approved → internal colour, blank → buyer colour
--   Rows made before this migration all have an internal colour → INTERNAL.
--   The company setting that forced a mapping on every style (CAD_COLOUR_MAPPING_REQUIRED) is removed.
-- Idempotent and additive (re-run on every deploy).
-- =====================================================================

SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_style_colour_map' AND COLUMN_NAME = 'mapping_mode');
SET @s = IF(@x = 0, 'ALTER TABLE mst_style_colour_map
  ADD COLUMN mapping_mode VARCHAR(12) NOT NULL DEFAULT ''INTERNAL'' COMMENT ''DIRECT / INTERNAL / CONDITIONAL'' AFTER techpack_ref,
  MODIFY internal_colour_id BIGINT UNSIGNED NULL COMMENT ''INTERNAL: mandatory; CONDITIONAL: optional; DIRECT: none''', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @x = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_style_colour_map' AND CONSTRAINT_NAME = 'ck_scm_mode');
SET @s = IF(@x = 0, 'ALTER TABLE mst_style_colour_map ADD CONSTRAINT ck_scm_mode CHECK (
  (mapping_mode = ''INTERNAL'' AND internal_colour_id IS NOT NULL) OR (mapping_mode = ''DIRECT'' AND internal_colour_id IS NULL) OR mapping_mode = ''CONDITIONAL'')', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

DELETE FROM cfg_system_setting WHERE setting_key = 'CAD_COLOUR_MAPPING_REQUIRED';
