-- =====================================================================
-- 164 · Client voice notes 19-Dec-2026
--   (1) CAD Trims › Specialized Parts: the part name is picked from a master
--       (mst_material_attr, attr_type CAD_PART — grown from the CAD screen with "+ Add new…").
--   (2) Sales order sizes follow the style's own size list (mst_style_size.sequence_no),
--       not the size master's sort number. Backend-only switch SO_SIZE_ORDER_AUTO:
--       0 (default) = style order · 1 = size master order. Not shown on any screen.
-- Idempotent and additive (re-run on every deploy).
-- =====================================================================

INSERT IGNORE INTO mst_material_attr (company_id, attr_type, attr_value, sort_order)
SELECT c.id, 'CAD_PART', t.val, t.so FROM mst_company c JOIN (
            SELECT 'ZIP FOLDING' val, 1 so UNION ALL SELECT 'NECK FOLDING', 2 UNION ALL SELECT 'PLACKET FOLDING', 3
  UNION ALL SELECT 'SLEEVE FOLDING', 4 UNION ALL SELECT 'BOTTOM FOLDING', 5 UNION ALL SELECT 'POCKET FOLDING', 6
  UNION ALL SELECT 'BACK NECK TAPE (BNT)', 7 UNION ALL SELECT 'TWILL TAPE', 8 UNION ALL SELECT 'HERRING BONE TAPE', 9
  UNION ALL SELECT 'TUBE ROPE', 10 UNION ALL SELECT 'DRAW CORD', 11 UNION ALL SELECT 'PIPING', 12) t;

INSERT IGNORE INTO cfg_system_setting (company_id, setting_key, setting_value, description)
SELECT id, 'SO_SIZE_ORDER_AUTO', '0',
       'Sales order size columns: 0 = the order the sizes are listed on the style (default); 1 = the size master''s own sort order'
  FROM mst_company;
