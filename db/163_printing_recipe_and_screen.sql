-- =====================================================================
-- 163 · Printing Colour Recipe (Buyer+Style+Fabric+Colour+Method, 1 KG Paste, Lab Trial)
--       & Printing Screen Making, Polyester Mesh Roll Tracking & Screen Costing
-- Idempotent and additive.
-- =====================================================================

-- 1) Extend mst_mp_recipe for Buyer + Style + Fabric + Colour + Print Method & Workflow
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_mp_recipe' AND COLUMN_NAME = 'buyer_id');
SET @s = IF(@x = 0, 'ALTER TABLE mst_mp_recipe
  ADD COLUMN buyer_id BIGINT UNSIGNED NULL AFTER design_id,
  ADD COLUMN style_id BIGINT UNSIGNED NULL AFTER buyer_id,
  ADD COLUMN fabric_id BIGINT UNSIGNED NULL AFTER style_id,
  ADD COLUMN color_id BIGINT UNSIGNED NULL AFTER fabric_id,
  ADD COLUMN print_method VARCHAR(40) NULL AFTER color_id,
  ADD COLUMN workflow_type ENUM(''LAB_TRIAL'',''DIRECT_APPROVAL'') NOT NULL DEFAULT ''DIRECT_APPROVAL'' AFTER print_method,
  ADD COLUMN approval_reason VARCHAR(255) NULL AFTER workflow_type,
  ADD COLUMN change_reason VARCHAR(255) NULL AFTER approval_reason,
  ADD COLUMN trial_status ENUM(''NONE'',''PENDING'',''PASS'',''FAIL'') NOT NULL DEFAULT ''NONE'' AFTER change_reason', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 2) Extend mst_mp_recipe_item material_role + addition_seq + mixing_instruction
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_mp_recipe_item' AND COLUMN_NAME = 'addition_seq');
SET @s = IF(@x = 0, 'ALTER TABLE mst_mp_recipe_item
  MODIFY COLUMN material_role ENUM(''THREAD'',''BOBBIN'',''BACKING'',''TOPPING'',''ADHESIVE'',''DYE'',''PIGMENT'',''CHEMICAL'',''BINDER'',''INK'',''THICKENER'',''FIXER'',''CATALYST'',''AUXILIARY'',''BASE'',''OTHER'') NOT NULL,
  ADD COLUMN addition_seq INT UNSIGNED NOT NULL DEFAULT 10 AFTER seq_no,
  ADD COLUMN mixing_instruction VARCHAR(255) NULL AFTER remarks', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 3) Extend mst_mp_design_color for Colour Separation & Screen Mapping
SET @x = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_mp_design_color' AND COLUMN_NAME = 'screen_required_qty');
SET @s = IF(@x = 0, 'ALTER TABLE mst_mp_design_color
  ADD COLUMN screen_required_qty INT UNSIGNED NOT NULL DEFAULT 1 AFTER stitches,
  ADD COLUMN mesh_count VARCHAR(40) NULL AFTER screen_required_qty,
  ADD COLUMN frame_size VARCHAR(60) NULL AFTER mesh_count,
  ADD COLUMN special_effect VARCHAR(80) NULL AFTER frame_size,
  ADD COLUMN linked_recipe_id BIGINT UNSIGNED NULL AFTER special_effect', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 4) Printing Lab Trials
CREATE TABLE IF NOT EXISTS trx_prt_lab_trial (
  id             BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id     BIGINT UNSIGNED NOT NULL,
  recipe_id      BIGINT UNSIGNED NOT NULL,
  trial_no       VARCHAR(40) NOT NULL,
  trial_date     DATE NOT NULL,
  trial_qty      DECIMAL(18,4) NOT NULL DEFAULT 1.0000,
  operator_name  VARCHAR(120) NULL,
  actuals_json   JSON NULL,
  shade_match    VARCHAR(40) NULL,
  result         ENUM('PENDING','PASS','FAIL') NOT NULL DEFAULT 'PENDING',
  remarks        VARCHAR(500) NULL,
  created_by     BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prt_trial (company_id, trial_no),
  KEY ix_prt_trial_recipe (recipe_id),
  CONSTRAINT fk_prt_trial__company FOREIGN KEY (company_id) REFERENCES mst_company(id),
  CONSTRAINT fk_prt_trial__recipe  FOREIGN KEY (recipe_id) REFERENCES mst_mp_recipe(id) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='Printing colour recipe lab trials';

-- 5) Polyester Mesh Roll Stock
CREATE TABLE IF NOT EXISTS trx_prt_mesh_roll (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id      BIGINT UNSIGNED NOT NULL,
  trim_id         BIGINT UNSIGNED NULL,
  mesh_count      VARCHAR(40) NOT NULL,
  width_mtr       DECIMAL(10,3) NOT NULL DEFAULT 1.000,
  roll_no         VARCHAR(60) NOT NULL,
  lot_no          VARCHAR(60) NULL,
  supplier_name   VARCHAR(150) NULL,
  grn_no          VARCHAR(40) NULL,
  received_mtr    DECIMAL(12,3) NOT NULL,
  balance_mtr     DECIMAL(12,3) NOT NULL,
  rate_per_mtr    DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  parent_roll_id  BIGINT UNSIGNED NULL,
  qc_status       ENUM('PENDING','ACCEPTED','REJECTED','HOLD') NOT NULL DEFAULT 'ACCEPTED',
  status          ENUM('AVAILABLE','PARTIAL','EXHAUSTED','REJECTED') NOT NULL DEFAULT 'AVAILABLE',
  location_bin    VARCHAR(60) NULL,
  created_by      BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prt_mesh_roll (company_id, roll_no),
  KEY ix_prt_mesh_parent (parent_roll_id),
  CONSTRAINT fk_prt_mesh_roll__company FOREIGN KEY (company_id) REFERENCES mst_company(id)
) ENGINE=InnoDB COMMENT='Polyester screen mesh roll stock with parent-child remnant genealogy';

-- 6) Screen Making & Screen Register
CREATE TABLE IF NOT EXISTS mst_prt_screen (
  id                BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id        BIGINT UNSIGNED NOT NULL,
  screen_no         VARCHAR(60) NOT NULL,
  design_id         BIGINT UNSIGNED NULL,
  color_name        VARCHAR(80) NULL,
  special_effect    VARCHAR(80) NULL,
  mesh_count        VARCHAR(40) NULL,
  frame_id          VARCHAR(60) NULL,
  frame_size        VARCHAR(60) NULL,
  mesh_roll_id      BIGINT UNSIGNED NULL,
  mesh_consumed_mtr DECIMAL(12,3) NOT NULL DEFAULT 0.000,
  mesh_cost         DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  chemical_cost     DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  labour_cost       DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_making_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  cost_policy       ENUM('FULL_FIRST_JOB','AMORTIZED') NOT NULL DEFAULT 'FULL_FIRST_JOB',
  expected_uses     INT UNSIGNED NOT NULL DEFAULT 1,
  usage_count       INT UNSIGNED NOT NULL DEFAULT 0,
  qc_status         ENUM('PENDING','PASS','REWORK','REJECT') NOT NULL DEFAULT 'PENDING',
  status            ENUM('AVAILABLE','ISSUED','IN_USE','RETURNED','RECLAIM','DAMAGED','SCRAPPED') NOT NULL DEFAULT 'AVAILABLE',
  last_job_id       BIGINT UNSIGNED NULL,
  remarks           VARCHAR(500) NULL,
  created_by        BIGINT UNSIGNED NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prt_screen (company_id, screen_no),
  KEY ix_prt_screen_design (design_id),
  CONSTRAINT fk_prt_screen__company FOREIGN KEY (company_id) REFERENCES mst_company(id)
) ENGINE=InnoDB COMMENT='Printing screen register with making cost and reuse tracking';

-- 7) Mesh Transactions (issue, cut, remnant, wastage)
CREATE TABLE IF NOT EXISTS trx_prt_mesh_txn (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id      BIGINT UNSIGNED NOT NULL,
  mesh_roll_id    BIGINT UNSIGNED NOT NULL,
  txn_type        ENUM('RECEIPT','CUT_ISSUE','REMNANT','RETURN','WASTAGE') NOT NULL,
  screen_id       BIGINT UNSIGNED NULL,
  job_id          BIGINT UNSIGNED NULL,
  cut_length_mtr  DECIMAL(12,3) NOT NULL,
  cut_width_mtr   DECIMAL(12,3) NULL,
  wastage_mtr     DECIMAL(12,3) NOT NULL DEFAULT 0.000,
  cost_amount     DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  remarks         VARCHAR(255) NULL,
  created_by      BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_prt_mesh_txn_roll (mesh_roll_id),
  CONSTRAINT fk_prt_mesh_txn__roll FOREIGN KEY (mesh_roll_id) REFERENCES trx_prt_mesh_roll(id)
) ENGINE=InnoDB COMMENT='Polyester mesh consumption & remnant ledger';

-- 8) Screen Issue / Return / Reclaim & Job Cost Allocation
CREATE TABLE IF NOT EXISTS trx_prt_screen_issue (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  company_id      BIGINT UNSIGNED NOT NULL,
  issue_no        VARCHAR(40) NOT NULL,
  job_id          BIGINT UNSIGNED NOT NULL,
  screen_id       BIGINT UNSIGNED NOT NULL,
  issue_date      DATE NOT NULL,
  issued_by       BIGINT UNSIGNED NULL,
  return_date     DATE NULL,
  return_outcome  ENUM('REUSABLE_CLEAN','NEEDS_CLEANING','RECLAIM','REPAIR_REMESH','DAMAGED') NULL,
  reclaim_cost    DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  allocated_cost  DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  remarks         VARCHAR(255) NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prt_screen_issue (company_id, issue_no),
  KEY ix_prt_si_job (job_id),
  KEY ix_prt_si_screen (screen_id),
  CONSTRAINT fk_prt_si__job    FOREIGN KEY (job_id) REFERENCES trx_mp_job(id),
  CONSTRAINT fk_prt_si__screen FOREIGN KEY (screen_id) REFERENCES mst_prt_screen(id)
) ENGINE=InnoDB COMMENT='Screen issue, return, reclaim and job cost allocation';
