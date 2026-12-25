-- =============================================================================
-- Role-based work planner. Tasks themselves are NOT stored: they are read from the
-- order workflow, approvals, daily plans, lab requests and trips. Only what a
-- person adds on top of a task is kept here.
-- =============================================================================
-- Departments of a user. Rows here replace the default taken from the login role.
CREATE TABLE IF NOT EXISTS trx_work_user (
  company_id  BIGINT UNSIGNED NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  department  VARCHAR(40) NOT NULL,
  is_manager  TINYINT(1) NOT NULL DEFAULT 0,
  updated_by  BIGINT UNSIGNED NULL,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, user_id, department)
) ENGINE=InnoDB;

-- Status, person and priority put on a task.  task_key e.g. so:12:CUTTING
CREATE TABLE IF NOT EXISTS trx_work_status (
  company_id       BIGINT UNSIGNED NOT NULL,
  task_key         VARCHAR(80) NOT NULL,
  status           ENUM('IN_PROGRESS','ON_HOLD','DONE','CONFIRMED') NULL,
  assigned_user_id BIGINT UNSIGNED NULL,
  assigned_at      DATETIME NULL,
  priority         ENUM('HIGH','MEDIUM','LOW') NULL,
  note             VARCHAR(500) NULL,
  done_by_user     BIGINT UNSIGNED NULL,          -- who said it was done (kept when the head confirms)
  status_by        BIGINT UNSIGNED NULL,
  status_at        DATETIME NULL,
  PRIMARY KEY (company_id, task_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS trx_work_history (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id  BIGINT UNSIGNED NOT NULL,
  task_key    VARCHAR(80) NOT NULL,
  change_type VARCHAR(20) NOT NULL,
  old_value   VARCHAR(100) NULL,
  new_value   VARCHAR(100) NULL,
  note        VARCHAR(500) NULL,
  changed_by  BIGINT UNSIGNED NULL,
  changed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_work_history (company_id, task_key)
) ENGINE=InnoDB;
