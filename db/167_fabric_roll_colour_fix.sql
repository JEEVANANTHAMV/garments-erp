-- =====================================================================
-- 167 · Correct roll colour (client 22-Dec-2026, CP-IO-2026-007)
--
--   Two dye colours were swapped on the dyeing quotation, so the dyed rolls came into stock under each other's colour and
--   cutting could not find them. A correction changes only the colour (and the shade when it repeats the colour) of a roll
--   that is still whole in the store: reason + who asked + who approved are kept, the dyeing DC / receipt stay as entered.
-- Idempotent and additive (re-run on every deploy).
-- =====================================================================

CREATE TABLE IF NOT EXISTS trx_fabric_roll_colour_fix (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id        BIGINT UNSIGNED NOT NULL,
  fix_no            VARCHAR(40) NOT NULL,
  roll_id           BIGINT UNSIGNED NOT NULL,
  roll_no           VARCHAR(60) NOT NULL,
  qty_kg            DECIMAL(18,3) NOT NULL DEFAULT 0 COMMENT 'KG in store when requested',
  old_color_name    VARCHAR(80) NULL,
  new_color_name    VARCHAR(80) NOT NULL,
  old_shade         VARCHAR(50) NULL,
  new_shade         VARCHAR(50) NULL,
  reason            VARCHAR(255) NOT NULL,
  status            VARCHAR(20) NOT NULL DEFAULT 'POSTED' COMMENT 'PENDING_APPROVAL / POSTED / REJECTED',
  requested_by      BIGINT UNSIGNED NULL,
  requested_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by       BIGINT UNSIGNED NULL,
  approved_at       DATETIME NULL,
  approval_remarks  VARCHAR(255) NULL,
  UNIQUE KEY uq_frcf_no (company_id, fix_no),
  KEY ix_frcf_roll (roll_id),
  KEY ix_frcf_status (company_id, status)
) ENGINE=InnoDB COMMENT='Colour corrections of fabric rolls in store';

INSERT INTO cfg_number_series (company_id, branch_id, doc_type, fy_id, prefix, next_number, padding)
SELECT c.id, NULL, 'ROLL_COLOUR_FIX', NULL, 'RCC-', 1, 5 FROM mst_company c
 WHERE NOT EXISTS (SELECT 1 FROM cfg_number_series s WHERE s.company_id = c.id AND s.doc_type = 'ROLL_COLOUR_FIX');
