-- =====================================================================
-- 165 · Buyer & internal colour mapping — CAD fabric program to cut sheet
--       (client SRS "C_ONE_ERP_Buyer_Internal_Colour_Mapping_CAD_Cutting" + voice note 19-Dec-2026, CP-3156:
--        buyer colours PAGEANT BLUE / OVERLAND TREK-AMAZON STRIPE; the FRONT panel is white fabric printed AOP)
--
--   • The buyer colour stays the colour master record (mst_color: exact tech-pack name + code) — never overwritten.
--   • mst_internal_colour: the internal colour reference CAD plans fabric by (WHITE AOP, …) + its process (AOP / RFD …).
--   • mst_style_colour_map: Style + Placement + Buyer colour → Internal colour, revisioned, DRAFT / SUBMITTED /
--     APPROVED / INACTIVE. An approved row is never edited — a revision is a new row (supersedes_id).
--   • trx_style_colour_map_log: who created / changed / submitted / approved / revised, old → new, reason.
--   • Placements and colour processes are user-grown lists in mst_material_attr (PLACEMENT, COLOUR_PROCESS).
-- Idempotent and additive (re-run on every deploy).
-- =====================================================================

CREATE TABLE IF NOT EXISTS mst_internal_colour (
  id             BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id     BIGINT UNSIGNED NOT NULL,
  colour_code    VARCHAR(40)  NOT NULL,
  colour_name    VARCHAR(120) NOT NULL,
  colour_family  VARCHAR(60)  NULL,
  process_type   VARCHAR(40)  NULL COMMENT 'AOP / RFD / SOLID DYED / Y/D … (mst_material_attr COLOUR_PROCESS)',
  description    VARCHAR(255) NULL,
  is_active      TINYINT(1) NOT NULL DEFAULT 1,
  created_by     BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by     BIGINT UNSIGNED NULL,
  updated_at     DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_int_colour_code (company_id, colour_code),
  UNIQUE KEY uq_int_colour_name (company_id, colour_name),
  CONSTRAINT fk_int_colour__company FOREIGN KEY (company_id) REFERENCES mst_company(id)
) ENGINE=InnoDB COMMENT='Internal colour reference CAD plans fabric by (e.g. WHITE AOP) — separate from the buyer colour';

CREATE TABLE IF NOT EXISTS mst_style_colour_map (
  id                   BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id           BIGINT UNSIGNED NOT NULL,
  buyer_id             BIGINT UNSIGNED NULL,
  style_id             BIGINT UNSIGNED NOT NULL,
  placement            VARCHAR(80)  NOT NULL COMMENT 'FRONT / BACK / SLEEVE … (mst_material_attr PLACEMENT)',
  buyer_color_id       BIGINT UNSIGNED NOT NULL,
  buyer_colour_name    VARCHAR(120) NOT NULL COMMENT 'exact tech-pack spelling, snapshot',
  buyer_colour_code    VARCHAR(60)  NULL     COMMENT 'exact tech-pack code, snapshot',
  techpack_ref         VARCHAR(120) NULL,
  internal_colour_id   BIGINT UNSIGNED NOT NULL,
  revision_no          INT NOT NULL DEFAULT 1,
  status               VARCHAR(12) NOT NULL DEFAULT 'DRAFT' COMMENT 'DRAFT / SUBMITTED / APPROVED / INACTIVE',
  supersedes_id        BIGINT UNSIGNED NULL COMMENT 'the approved revision this one replaces',
  change_reason        VARCHAR(255) NULL,
  remarks              VARCHAR(255) NULL,
  submitted_by         BIGINT UNSIGNED NULL,
  submitted_at         DATETIME NULL,
  approved_by          BIGINT UNSIGNED NULL,
  approved_at          DATETIME NULL,
  created_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by           BIGINT UNSIGNED NULL,
  updated_at           DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_scm_style (company_id, style_id, status),
  KEY ix_scm_key (style_id, placement, buyer_color_id, status),
  KEY ix_scm_internal (internal_colour_id),
  CONSTRAINT fk_scm__company FOREIGN KEY (company_id) REFERENCES mst_company(id),
  CONSTRAINT fk_scm__style FOREIGN KEY (style_id) REFERENCES mst_style(id),
  CONSTRAINT fk_scm__color FOREIGN KEY (buyer_color_id) REFERENCES mst_color(id),
  CONSTRAINT fk_scm__internal FOREIGN KEY (internal_colour_id) REFERENCES mst_internal_colour(id)
) ENGINE=InnoDB COMMENT='Style + placement + buyer colour → internal colour (revisioned, approved before CAD release)';

CREATE TABLE IF NOT EXISTS trx_style_colour_map_log (
  id          BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id  BIGINT UNSIGNED NOT NULL,
  map_id      BIGINT UNSIGNED NOT NULL,
  style_id    BIGINT UNSIGNED NOT NULL,
  action      VARCHAR(20) NOT NULL COMMENT 'CREATE / UPDATE / SUBMIT / APPROVE / REJECT / REVISE / INACTIVATE / DELETE',
  old_value   JSON NULL,
  new_value   JSON NULL,
  reason      VARCHAR(255) NULL,
  user_id     BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_scml_map (map_id),
  KEY ix_scml_style (company_id, style_id)
) ENGINE=InnoDB COMMENT='Audit / approval trail of style colour mappings';

-- placements and colour processes: lists the users grow from the screens ("+ Add new…")
INSERT IGNORE INTO mst_material_attr (company_id, attr_type, attr_value, sort_order)
SELECT c.id, t.ty, t.val, t.so FROM mst_company c JOIN (
            SELECT 'PLACEMENT' ty, 'FRONT' val, 1 so UNION ALL SELECT 'PLACEMENT', 'BACK', 2
  UNION ALL SELECT 'PLACEMENT', 'SLEEVE', 3 UNION ALL SELECT 'PLACEMENT', 'BODY (ALL PANELS)', 4
  UNION ALL SELECT 'PLACEMENT', 'COLLAR', 5 UNION ALL SELECT 'PLACEMENT', 'RIB / CUFF', 6
  UNION ALL SELECT 'PLACEMENT', 'POCKET', 7 UNION ALL SELECT 'PLACEMENT', 'PANEL', 8
  UNION ALL SELECT 'PLACEMENT', 'HOOD', 9 UNION ALL SELECT 'PLACEMENT', 'OTHER', 10
  UNION ALL SELECT 'COLOUR_PROCESS', 'SOLID DYED', 1 UNION ALL SELECT 'COLOUR_PROCESS', 'AOP', 2
  UNION ALL SELECT 'COLOUR_PROCESS', 'RFD', 3 UNION ALL SELECT 'COLOUR_PROCESS', 'Y/D', 4
  UNION ALL SELECT 'COLOUR_PROCESS', 'MELANGE', 5 UNION ALL SELECT 'COLOUR_PROCESS', 'GREIGE', 6
  UNION ALL SELECT 'COLOUR_PROCESS', 'PRINT', 7 UNION ALL SELECT 'COLOUR_PROCESS', 'OTHER', 8) t;

-- 0 = the mapping is checked for styles that have one (others plan by the buyer colour, as before);
-- 1 = every CAD needs an approved mapping for each marker placement × colour before approval
INSERT IGNORE INTO cfg_system_setting (company_id, setting_key, setting_value, description)
SELECT id, 'CAD_COLOUR_MAPPING_REQUIRED', '0',
       'CAD approval: 1 = every style needs an approved buyer → internal colour mapping per marker placement; 0 = only styles that have a mapping are checked'
  FROM mst_company;

-- permissions: view / edit (merchandiser, CAD) / approve
INSERT INTO mst_permission (module_id, permission_code, permission_name)
SELECT m.id, t.code, t.name FROM mst_module m
  JOIN (SELECT 'COLOUR_MAP.VIEW' code, 'View style colour mappings (buyer colour → internal colour) and their history' name UNION ALL
        SELECT 'COLOUR_MAP.EDIT', 'Create / correct / submit style colour mappings, request a revision' UNION ALL
        SELECT 'COLOUR_MAP.APPROVE', 'Approve / reject style colour mappings (used by CAD release)') t
 WHERE m.module_code = 'STYLE' AND NOT EXISTS (SELECT 1 FROM mst_permission x WHERE x.permission_code = t.code);

-- granted once (an admin may take them away later): all three to the admin roles; view + edit to roles that edit
-- styles or CADs; view to roles that see styles / production; approve to roles that approve production (CAD)
INSERT INTO map_role_permission (role_id, permission_id)
SELECT r.id, p.id FROM mst_role r JOIN mst_permission p ON p.permission_code LIKE 'COLOUR\_MAP.%'
 WHERE r.role_code IN ('SUPER_ADMIN', 'ADMIN', 'ALL_RIGHTS')
   AND NOT EXISTS (SELECT 1 FROM cfg_system_setting g WHERE g.company_id = r.company_id AND g.setting_key = 'COLOUR_MAP_PERMS_GRANTED')
   AND NOT EXISTS (SELECT 1 FROM map_role_permission m WHERE m.role_id = r.id AND m.permission_id = p.id);
INSERT INTO map_role_permission (role_id, permission_id)
SELECT DISTINCT r.id, p.id FROM mst_role r
  JOIN map_role_permission rp ON rp.role_id = r.id
  JOIN mst_permission h ON h.id = rp.permission_id AND h.permission_code IN ('STYLE.UPDATE', 'PRODUCTION.CREATE')
  JOIN mst_permission p ON p.permission_code IN ('COLOUR_MAP.VIEW', 'COLOUR_MAP.EDIT')
 WHERE NOT EXISTS (SELECT 1 FROM cfg_system_setting g WHERE g.company_id = r.company_id AND g.setting_key = 'COLOUR_MAP_PERMS_GRANTED')
   AND NOT EXISTS (SELECT 1 FROM map_role_permission m WHERE m.role_id = r.id AND m.permission_id = p.id);
INSERT INTO map_role_permission (role_id, permission_id)
SELECT DISTINCT r.id, p.id FROM mst_role r
  JOIN map_role_permission rp ON rp.role_id = r.id
  JOIN mst_permission h ON h.id = rp.permission_id AND h.permission_code IN ('STYLE.VIEW', 'PRODUCTION.VIEW', 'SALES_ORDER.VIEW')
  JOIN mst_permission p ON p.permission_code = 'COLOUR_MAP.VIEW'
 WHERE NOT EXISTS (SELECT 1 FROM cfg_system_setting g WHERE g.company_id = r.company_id AND g.setting_key = 'COLOUR_MAP_PERMS_GRANTED')
   AND NOT EXISTS (SELECT 1 FROM map_role_permission m WHERE m.role_id = r.id AND m.permission_id = p.id);
INSERT INTO map_role_permission (role_id, permission_id)
SELECT DISTINCT r.id, p.id FROM mst_role r
  JOIN map_role_permission rp ON rp.role_id = r.id
  JOIN mst_permission h ON h.id = rp.permission_id AND h.permission_code = 'PRODUCTION.APPROVE'
  JOIN mst_permission p ON p.permission_code = 'COLOUR_MAP.APPROVE'
 WHERE NOT EXISTS (SELECT 1 FROM cfg_system_setting g WHERE g.company_id = r.company_id AND g.setting_key = 'COLOUR_MAP_PERMS_GRANTED')
   AND NOT EXISTS (SELECT 1 FROM map_role_permission m WHERE m.role_id = r.id AND m.permission_id = p.id);
INSERT IGNORE INTO cfg_system_setting (company_id, setting_key, setting_value, description)
SELECT id, 'COLOUR_MAP_PERMS_GRANTED', '1', 'Colour mapping permissions granted to the standard roles (one time, migration 165)' FROM mst_company;
