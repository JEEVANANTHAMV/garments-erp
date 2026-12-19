import { settingFlag } from './inwardControls.js';

/**
 * Size column order on the sales order (client voice note 19-Dec-2026): the sizes come in the order they are listed
 * on the style (Style › Sizes, mst_style_size.sequence_no) — e.g. 10A, 12A, 14A, S, M, L — not by the size master's
 * own sort number, which mixed sizes of different size groups (S, M, 10A, L, 12A …).
 *
 * Backend-only switch SO_SIZE_ORDER_AUTO (cfg_system_setting, not shown on any screen): 1 = the size master's order.
 * A size not on the style's list (should not happen — an order size is added to the style) goes after the listed ones.
 *
 * Returns an SQL expression to select `AS sort_order` / order by. `styleExpr` and `sizeIdExpr` are trusted column
 * references of the calling query (never user input).
 */
export async function sizeOrderSql(cid: number, styleExpr: string, sizeAlias = 'sz', sizeIdExpr = `${sizeAlias}.id`): Promise<string> {
  if (await settingFlag(cid, 'SO_SIZE_ORDER_AUTO', false)) return `${sizeAlias}.sort_order`;
  return `COALESCE((SELECT MIN(sso.sequence_no) FROM mst_style_size sso
                     WHERE sso.style_id = ${styleExpr} AND sso.size_id = ${sizeIdExpr} AND sso.is_active = 1),
                   1000 + COALESCE(${sizeAlias}.sort_order, 0))`;
}
