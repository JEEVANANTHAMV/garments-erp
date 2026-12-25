-- =============================================================================
-- Order Tracker — who an order is assigned to and who follows it.
-- Rows are never deleted: removing a person stamps removed_at, so the history of
-- who held an order stays.
-- =============================================================================
CREATE TABLE IF NOT EXISTS trx_order_follower (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id  BIGINT UNSIGNED NOT NULL,
  so_id       BIGINT UNSIGNED NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  role        ENUM('OWNER','FOLLOWER') NOT NULL DEFAULT 'FOLLOWER',
  added_by    BIGINT UNSIGNED NULL,
  added_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_by  BIGINT UNSIGNED NULL,
  removed_at  DATETIME NULL,
  KEY idx_order_follower_so (company_id, so_id, removed_at)
) ENGINE=InnoDB;
