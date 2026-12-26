-- Marker names typed with a space at the end ('2A1x1 ') were not found on import (client 26-Dec-2026). Idempotent.
UPDATE trx_cad_marker      SET marker_ref = TRIM(marker_ref) WHERE CHAR_LENGTH(marker_ref) <> CHAR_LENGTH(TRIM(marker_ref));
UPDATE trx_cad_marker_file SET marker_ref = TRIM(marker_ref) WHERE CHAR_LENGTH(marker_ref) <> CHAR_LENGTH(TRIM(marker_ref));
UPDATE trx_cad_piece       SET marker_no  = TRIM(marker_no)  WHERE CHAR_LENGTH(marker_no)  <> CHAR_LENGTH(TRIM(marker_no));
