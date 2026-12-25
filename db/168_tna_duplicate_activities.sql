-- 168: Time & Action plans created before migration 128 copied every template line several times. Keep one copy of each
-- step per plan (a completed copy first, else the oldest), move its change history across, delete the rest.
-- Safe to re-run: with no duplicates left nothing matches.
DROP TEMPORARY TABLE IF EXISTS tmp_tna_dup;
CREATE TEMPORARY TABLE tmp_tna_dup (dup_id BIGINT UNSIGNED PRIMARY KEY, keep_id BIGINT UNSIGNED NOT NULL)
SELECT a.id AS dup_id,
       FIRST_VALUE(a.id) OVER (PARTITION BY a.tna_id, a.sequence_no, a.activity_code ORDER BY (a.status = 'COMPLETED') DESC, a.id) AS keep_id
  FROM trx_tna_activity a;
DELETE FROM tmp_tna_dup WHERE dup_id = keep_id;
UPDATE trx_tna_activity_history h JOIN tmp_tna_dup d ON d.dup_id = h.activity_id SET h.activity_id = d.keep_id;
DELETE a FROM trx_tna_activity a JOIN tmp_tna_dup d ON d.dup_id = a.id;
DROP TEMPORARY TABLE IF EXISTS tmp_tna_dup;
