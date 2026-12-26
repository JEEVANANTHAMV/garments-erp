import { Router } from 'express';
import XLSX from 'xlsx';
import { query, queryOne, transaction, txQuery, txQueryOne, txExecute } from '../../config/db.js';
import { ah } from '../../core/asyncHandler.js';
import { NotFound, BadRequest } from '../../core/errors.js';
import { requirePermission } from '../../middleware/auth.js';
import { audit } from '../../core/audit.js';
import { nextDocNumber } from '../../core/numbering.js';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { cadBomPreview, applyCadToBom, bomCadYarn } from '../bom/cadBomSync.js';
import { readMarkerReport } from '../../core/markerReport.js';
import { resolveSoId } from '../stock/jobStock.routes.js';
import { isKgUom, partKg, partKgWithExcess, partQtyWithExcess, partExcessPct, partQtyPerKg, readPartFactor, factorUnitLabel, withPartWeight } from '../../core/partWeight.js';
import { sizeOrderSql } from '../../core/sizeOrder.js';
import { resolveCadColours, fabricProgramMismatches } from '../../core/colourMap.js';

export const cadRouter = Router();

/**
 * GET /cad-requirements/job-colours?io_no=&style_id= — the colours on the job's sales order (client 05-Oct-2026: a CAD
 * colourway is picked from the IO's colours, never typed, so CAD and order never mismatch).
 */
cadRouter.get('/cad-requirements/job-colours', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const q = z.object({ io_no: z.string().trim().min(1).max(60), style_id: z.coerce.number().int().positive().optional() }).parse(req.query);
  const soId = await resolveSoId(cid, null, q.io_no);
  if (!soId) { res.json({ data: [], meta: { so_id: null } }); return; }
  const rows = await query<any>(
    `SELECT DISTINCT c.id AS color_id, c.color_name, c.color_code
       FROM trx_sales_order_line sol
       LEFT JOIN trx_sales_order_sku sos ON sos.so_line_id = sol.id
       LEFT JOIN mst_style_sku sk ON sk.id = sos.sku_id
       JOIN mst_color c ON c.id = COALESCE(sk.color_id, sol.color_id)
      WHERE sol.so_id = ? ${q.style_id ? 'AND sol.style_id = ?' : ''} ORDER BY c.color_name`, q.style_id ? [soId, q.style_id] : [soId]);
  res.json({ data: rows, meta: { so_id: soId } });
}));

/**
 * GET /cad-requirements/job-breakdown?io_no=&style_id= — loads sizes and pure order quantities (without excess)
 * from sales order breakdown so CAD can inherit exact SO quantities.
 * SET orders (one SO line per part, e.g. TOP + BOTTOM of the same colour / size) are cut per set: a colour × size
 * cell is the set qty (largest part), not TOP + BOTTOM added up (client 28-Oct-2026, CP-IO-2026-005: 3,900 pcs =
 * 1,950 sets). total_order_qty stays in pieces — the CAD header / BOM per-piece consumption use pieces.
 */
cadRouter.get('/cad-requirements/job-breakdown', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const q = z.object({ io_no: z.string().trim().min(1).max(60), style_id: z.coerce.number().int().positive().optional() }).parse(req.query);
  const soId = await resolveSoId(cid, null, q.io_no);
  if (!soId) { res.json({ data: { colors: [], sizes: [], colorways: [], total_order_qty: 0 }, meta: { so_id: null } }); return; }

  const colorRows = await query<any>(
    `SELECT DISTINCT c.id AS color_id, c.color_name, c.color_code
       FROM trx_sales_order_line sol
       LEFT JOIN trx_sales_order_sku sos ON sos.so_line_id = sol.id
       LEFT JOIN mst_style_sku sk ON sk.id = sos.sku_id
       JOIN mst_color c ON c.id = COALESCE(sk.color_id, sol.color_id)
      WHERE sol.so_id = ? ${q.style_id ? 'AND sol.style_id = ?' : ''} ORDER BY c.color_name`, q.style_id ? [soId, q.style_id] : [soId]);

  // sizes in the style's own size order, as on the sales order (client 19-Dec-2026, core/sizeOrder.ts)
  const sizeOrd = await sizeOrderSql(cid, 'sk.style_id', 'sz', 'sk.size_id');
  const sizeRows = await query<any>(
    `SELECT sz.id AS size_id, sz.size_code, sz.size_label, MIN(${sizeOrd}) AS sort_order
       FROM trx_sales_order_line sol
       JOIN trx_sales_order_sku sos ON sos.so_line_id = sol.id
       JOIN mst_style_sku sk ON sk.id = sos.sku_id
       JOIN mst_size sz ON sz.id = sk.size_id
      WHERE sol.so_id = ? ${q.style_id ? 'AND sol.style_id = ?' : ''}
      GROUP BY sz.id, sz.size_code, sz.size_label
      ORDER BY MIN(${sizeOrd}), sz.id`, q.style_id ? [soId, q.style_id] : [soId]);

  const skuRows = await query<any>(
    `SELECT c.color_name, sz.size_code, COALESCE(NULLIF(TRIM(sol.part_name), ''), '') AS part_name, MAX(COALESCE(sol.qty_per_set, 1)) AS qps,
            SUM(COALESCE(sos.qty, 0)) AS qty, SUM(COALESCE(sos.plan_cut_qty, 0)) AS plan_cut_qty
       FROM trx_sales_order_line sol
       JOIN trx_sales_order_sku sos ON sos.so_line_id = sol.id
       JOIN mst_style_sku sk ON sk.id = sos.sku_id
       JOIN mst_color c ON c.id = COALESCE(sk.color_id, sol.color_id)
       JOIN mst_size sz ON sz.id = sk.size_id
      WHERE sol.so_id = ? ${q.style_id ? 'AND sol.style_id = ?' : ''}
      GROUP BY c.color_name, sz.size_code, COALESCE(NULLIF(TRIM(sol.part_name), ''), '')`, q.style_id ? [soId, q.style_id] : [soId]);

  // parts of the order (TOP / BOTTOM …); two or more named parts = a SET order
  const partQty: Record<string, number> = {};
  const partQps: Record<string, number> = {};
  for (const r of skuRows) {
    partQty[r.part_name] = (partQty[r.part_name] || 0) + (Number(r.qty) || 0);
    partQps[r.part_name] = Math.max(partQps[r.part_name] || 1, Number(r.qps) || 1);
  }
  const parts = Object.entries(partQty).map(([part_name, qty]) => ({ part_name: part_name || null, qty, qty_per_set: partQps[part_name] || 1 }));
  const namedParts = parts.filter((p) => p.part_name);
  const isSet = namedParts.length >= 2;

  const sizes = sizeRows.map(s => s.size_code || s.size_label);
  const colorways = colorRows.map(c => {
    const quantities = sizes.map(sz => {
      const cell = skuRows.filter(r => r.color_name === c.color_name && r.size_code === sz).map(r => Math.round((Number(r.qty) || 0) / (isSet ? Number(r.qps) || 1 : 1)));
      // per set: the largest part's sets (pieces ÷ pieces per set; TOP and BOTTOM normally match); a plain order has one part — its qty
      return isSet ? Math.max(0, ...cell) : cell.reduce((a, b) => a + b, 0);
    });
    return {
      color_name: c.color_name,
      quantities,
    };
  });

  const totalPcs = parts.reduce((sum, p) => sum + p.qty, 0);

  res.json({
    data: {
      colors: colorRows,
      sizes,
      colorways,
      total_order_qty: totalPcs,
      is_set: isSet,
      parts,
      pcs_per_set: isSet ? namedParts.reduce((a, p) => a + p.qty_per_set, 0) : 1,
      // sets of the order: a part's pieces ÷ its pieces per set (contrast colours put TOP and BOTTOM in different cells)
      total_set_qty: isSet ? Math.max(...namedParts.map((p) => Math.round(p.qty / p.qty_per_set))) : null,
    },
    meta: { so_id: soId }
  });
}));


/* ==============================================================================
   CAD REQUIREMENT & AUTO-CONSUMPTION ENGINE
   ============================================================================== */

/**
 * 1. GET /api/cad-requirements
 * List all CAD requirements with style and buyer joins
 */
cadRouter.get('/cad-requirements', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const { style_id, status, search } = req.query;

  let sql = `
    SELECT cr.*,
           st.style_code, st.style_name,
           b.party_name AS buyer_name,
           sg.group_name AS size_group_name,
           (SELECT COUNT(*) FROM trx_cad_piece cp WHERE cp.cad_req_id = cr.id) AS piece_count,
           (SELECT COUNT(*) FROM trx_cad_marker cm WHERE cm.cad_req_id = cr.id) AS marker_count,
           (SELECT COALESCE(SUM(total_req_qty), 0) FROM trx_cad_marker cm WHERE cm.cad_req_id = cr.id) AS total_fabric_kg
      FROM trx_cad_requirement cr
      LEFT JOIN mst_style st ON st.id = cr.style_id
      LEFT JOIN mst_party b ON b.id = cr.buyer_id
      LEFT JOIN mst_size_group sg ON sg.id = cr.size_group_id
     WHERE cr.company_id = ?
  `;
  const params: any[] = [companyId];

  if (style_id) {
    sql += ` AND cr.style_id = ?`;
    params.push(Number(style_id));
  }
  if (status) {
    sql += ` AND cr.status = ?`;
    params.push(String(status));
  }
  if (search) {
    sql += ` AND (cr.req_no LIKE ? OR cr.internal_ir_no LIKE ? OR st.style_code LIKE ? OR st.style_name LIKE ?)`;
    const term = `%${search}%`;
    params.push(term, term, term, term);
  }

  sql += ` ORDER BY cr.id DESC`;

  const rows = await query<any>(sql, params);
  // Total fabric = the sheet's grand total material (fabric + collar yarn + foldings + tapes) as saved —
  // the marker sum leaves out the buffer, samples and parts (client 28-Oct-2026: list showed 526.71, sheet 612)
  for (const r of rows) {
    let dj: any = r.data_json;
    try { while (typeof dj === 'string') dj = JSON.parse(dj); } catch { dj = null; }
    const grand = Number(dj?.summary_metrics?.grandTotalMaterial ?? dj?.total_fabric_kg);
    if (grand > 0) r.total_fabric_kg = grand;
    delete r.data_json;
  }
  res.json({ data: rows });
}));

/**
 * 2. GET /api/cad-requirements/style-data/:styleId
 * Pre-populates style specs, buyer, size group and sizes, and materials
 */
cadRouter.get('/cad-requirements/style-data/:styleId', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const styleId = Number(req.params.styleId);

  const style = await queryOne<any>(`
    SELECT st.*, b.party_name AS buyer_name, sg.id AS sg_id, sg.group_name AS size_group_name
      FROM mst_style st
      LEFT JOIN mst_party b ON b.id = st.buyer_id
      LEFT JOIN mst_size_group sg ON sg.id = st.size_group_id
     WHERE st.id = ? AND st.company_id = ?
  `, [styleId, companyId]);

  if (!style) throw NotFound('Style not found');

  // Load Sizes
  const sizes = await query<any>(`
    SELECT s.id, s.size_code, s.size_label AS size_name, s.size_label, s.sort_order
      FROM mst_size s
     WHERE s.size_group_id = ?
     ORDER BY s.sort_order ASC
  `, [style.size_group_id || 1]);

  // Load BOM Items
  const bom = await queryOne<any>(`
    SELECT b.* FROM trx_bom b
     WHERE b.style_id = ? AND b.company_id = ? AND b.is_active = 1
     ORDER BY b.id DESC LIMIT 1
  `, [styleId, companyId]);

  let bomLines: any[] = [];
  if (bom) {
    bomLines = await query<any>(`
      SELECT bl.*,
             COALESCE(fb.fabric_name, y.yarn_name, tr.trim_name, bl.item_description) AS material_name,
             COALESCE(fb.fabric_code, y.yarn_code, tr.trim_code, '') AS material_code,
             COALESCE(gsm.gsm_value, fb.min_gsm, 180) AS fabric_gsm,
             COALESCE(fb.dia_inch, NULL) AS fabric_dia,
             u.code AS uom_code
        FROM trx_bom_line bl
        LEFT JOIN mst_fabric fb ON fb.id = bl.fabric_id
        LEFT JOIN mst_gsm gsm ON gsm.id = fb.gsm_id
        LEFT JOIN mst_yarn y ON y.id = bl.yarn_id
        LEFT JOIN mst_trim tr ON tr.id = bl.trim_id
        LEFT JOIN cfg_uom u ON u.id = bl.uom_id
       WHERE bl.bom_id = ?
    `, [bom.id]);
  }

  res.json({
    data: {
      style,
      sizes: sizes.length > 0 ? sizes : [
        { id: 1, size_code: 'S', size_name: 'Small', sort_order: 1 },
        { id: 2, size_code: 'M', size_name: 'Medium', sort_order: 2 },
        { id: 3, size_code: 'L', size_name: 'Large', sort_order: 3 },
        { id: 4, size_code: 'XL', size_name: 'X-Large', sort_order: 4 },
        { id: 5, size_code: 'XXL', size_name: '2X-Large', sort_order: 5 },
      ],
      bomLines,
    },
  });
}));

/**
 * 3. GET /api/cad-requirements/:id
 * Retrieve a CAD requirement by ID with markers and fabric program
 */
cadRouter.get('/cad-requirements/:id', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const id = Number(req.params.id);

  const reqRow = await queryOne<any>(`
    SELECT cr.*,
           st.style_code, st.style_name,
           b.party_name AS buyer_name,
           sg.group_name AS size_group_name
      FROM trx_cad_requirement cr
      LEFT JOIN mst_style st ON st.id = cr.style_id
      LEFT JOIN mst_party b ON b.id = cr.buyer_id
      LEFT JOIN mst_size_group sg ON sg.id = cr.size_group_id
     WHERE cr.id = ? AND cr.company_id = ?
  `, [id, companyId]);

  if (!reqRow) throw NotFound('CAD Requirement not found');

  // Load Markers
  const markerRows = await query<any>(`
    SELECT cm.*
      FROM trx_cad_marker cm
     WHERE cm.cad_req_id = ?
     ORDER BY cm.sort_order ASC, cm.id ASC
  `, [id]);

  const markers = markerRows.map((m) => {
    let mJson: any = {};
    try {
      if (m.data_json) {
        mJson = typeof m.data_json === 'string' ? JSON.parse(m.data_json) : m.data_json;
      }
    } catch {
      // ignore
    }
    return {
      ...m,
      sizes: mJson.sizes || [],
      ratios: mJson.ratios || [],
      colorways: mJson.colorways || [],
      // garment placement of the marker (FRONT / BACK …) — keys the buyer → internal colour mapping (client 19-Dec-2026)
      placement: mJson.placement ?? null,
    };
  });

  // Load Fabric Program & Cutting Lay
  const fabricPrograms = await query<any>(`
    SELECT fp.*
      FROM trx_cad_fabric_program fp
     WHERE fp.cad_req_id = ?
     ORDER BY fp.sort_order ASC, fp.id ASC
  `, [id]);

  const pieces = await query<any>(`
    SELECT cp.*
      FROM trx_cad_piece cp
     WHERE cp.cad_req_id = ?
     ORDER BY cp.id ASC
  `, [id]);

  let dataJson: any = {};
  try {
    if (reqRow.data_json) {
      dataJson = typeof reqRow.data_json === 'string' ? JSON.parse(reqRow.data_json) : reqRow.data_json;
      while (typeof dataJson === 'string') {
        dataJson = JSON.parse(dataJson);
      }
    }
  } catch {
    // ignore
  }

  const ratioPatti = await loadRatioPattiRefs(companyId, id);

  // colour identity of a program / cut-sheet row lives in the saved sheet (data_json), not in the table: the internal
  // colour the row is planned by + the buyer colours (name, code, placement) behind it — client SRS 19-Dec-2026
  const colourIdentity = (j: any) => (j ? {
    internal_colour_code: j.internal_colour_code ?? null, internal_colour_name: j.internal_colour_name ?? null,
    colour_process: j.colour_process ?? null, buyer_colours: Array.isArray(j.buyer_colours) ? j.buyer_colours : undefined,
  } : {});
  const rawFabricPrograms = fabricPrograms.filter((f) => f.sheet_type === 'FABRIC_PROGRAM');
  const jsonFp = Array.isArray(dataJson.fabric_program) ? dataJson.fabric_program : [];
  const jsonCut = Array.isArray(dataJson.cutting_lay) ? dataJson.cutting_lay : [];
  const sameRow = (j: any, fp: any) => j && j.fabric_type === fp.fabric_type && j.color_name === fp.color_name && (j.dia_val == null || fp.dia_val == null || j.dia_val === fp.dia_val);
  const mergedFabricProgram = rawFabricPrograms.map((fp, idx) => {
    const match = jsonFp.find((j: any) => j.id === fp.id || (j.fabric_type === fp.fabric_type && j.color_name === fp.color_name)) || jsonFp[idx];
    return {
      ...fp,
      ...colourIdentity(jsonFp.find((j: any) => sameRow(j, fp))),
      sample_qty: Number(fp.sample_qty != null && fp.sample_qty !== '' ? fp.sample_qty : (match?.sample_qty ?? 0)),
    };
  });

  res.json({
    data: {
      ...reqRow,
      ratio_patti_ref: ratioPatti,
      marker_files: await markerFiles(companyId, id),
      markers: markers.length > 0 ? markers : (dataJson.markers || []),
      fabric_program: mergedFabricProgram.length > 0 ? mergedFabricProgram : jsonFp,
      cutting_lay: fabricPrograms.filter((f) => f.sheet_type === 'CUTTING_LAY').map((cl) => ({ ...cl, ...colourIdentity(jsonCut.find((j: any) => sameRow(j, cl))) })),
      size_breakdown: dataJson.size_breakdown,
      stripes: dataJson.stripes,
      loss_rules: dataJson.loss_rules,
      pieces: (dataJson.pieces && dataJson.pieces.length > 0) ? dataJson.pieces : pieces,
      summary_metrics: dataJson.summary_metrics || {},
      flat_knit_spec: dataJson.flat_knit_spec || null,
      special_parts: dataJson.special_parts || [],
      trims: dataJson.trims || [],
      foam_khada_items: dataJson.foam_khada_items || [],
      purchase_requirement: buildPurchaseRequirement(dataJson.special_parts, dataJson.flat_knit_spec, dataJson.foam_khada_items),
      dataJson,
    },
  });
}));

/** Normalise saved specialized-part rows: factor + unit kept, total_kg / qty_per_kg derived. */
function normalizeSpecialParts(parts: any) {
  if (!Array.isArray(parts)) return parts;
  return parts.map((p) => (p && typeof p === 'object' ? withPartWeight(p) : p));
}

/**
 * Purchase requirement for the BOM & sourcing hand-off: every specialized part / tape /
 * cord and every flat-knit component, with the quantity to buy in KG. MTRS (or PCS) rows
 * convert through the row's weight factor — `m/pcs per kg` or `g per m/pc`, see
 * core/partWeight.ts (290 m / 50 m-per-kg = 290 m x 20 g/m = 5.8 KG); rows with no valid
 * factor stay in their own unit and are counted in `unconverted`. Flat-knit specs saved before components existed carry
 * fixed collar/cuff columns where yarn = collar pcs x set weight — handled the same way.
 */
export function buildPurchaseRequirement(specialParts: any, flatKnitSpec: any, foamKhadaItems?: any) {
  const lines: {
    source: 'SPECIAL_PART' | 'FLAT_KNIT' | 'FOAM_KHADA'; item_name: string; spec: string | null; color: string | null;
    req_qty: number; req_uom: string; qty_per_kg: number | null;
    kg_factor?: number | null; kg_factor_unit?: string | null; purchase_qty: number; purchase_uom: string;
    actual_qty?: number; actual_kg?: number | null; excess_pct?: number;
  }[] = [];
  const r3 = (n: number) => Math.round(n * 1000) / 1000;

  if (flatKnitSpec && flatKnitSpec.enabled !== false && Array.isArray(flatKnitSpec.size_rows)) {
    const rows: any[] = flatKnitSpec.size_rows;
    let comps: any[] = Array.isArray(flatKnitSpec.components) ? flatKnitSpec.components : [];
    const legacy = comps.length === 0;
    if (legacy) {
      const w = Number(flatKnitSpec.weight_per_set_g) || 0;
      comps = [{ key: 'collar', label: 'Collar', weight_g: w > 1 ? w : w * 1000 }];
      if (rows.some((r) => Number(r.cuff_pcs) > 0)) comps.push({ key: 'cuff', label: 'Cuff', weight_g: 0 });
    }
    for (const c of comps) {
      const pcs = rows.reduce((s, r) => {
        const v = legacy ? (c.key === 'collar' ? r.collar_pcs : r.cuff_pcs) : r.values?.[c.key]?.pcs;
        return s + (Number(v) || 0);
      }, 0);
      const kg = r3((pcs * (Number(c.weight_g) || 0)) / 1000);
      lines.push({
        source: 'FLAT_KNIT', item_name: `Flat Knit ${c.label || c.key}`, spec: flatKnitSpec.item_type || null,
        color: flatKnitSpec.color || null, req_qty: pcs, req_uom: 'NOS', qty_per_kg: null,
        purchase_qty: kg, purchase_uom: 'KG',
      });
    }
  }

  for (const sp of Array.isArray(specialParts) ? specialParts : []) {
    if (!sp || typeof sp !== 'object') continue;
    const uom = String(sp.uom || 'KG').toUpperCase();
    const isKg = isKgUom(uom);
    // Always recomputed from qty + factor (+ unit) + excess % — a client-sent total_kg is ignored.
    // Purchase = actual requirement + the row's excess % (client 19-Dec-2026); the cutting sheet issues the actual.
    const qty = partQtyWithExcess(sp);
    const kg = partKgWithExcess(sp);
    const { factor, unit } = readPartFactor(sp);
    lines.push({
      source: 'SPECIAL_PART', item_name: sp.part_name || 'Specialized Part',
      spec: [sp.fabric_type, Number(sp.gsm) > 0 ? `${Number(sp.gsm)} GSM` : null, sp.dia_spec].filter(Boolean).join(' · ') || null, color: sp.color || null,
      req_qty: qty, req_uom: uom,
      qty_per_kg: isKg ? null : partQtyPerKg(sp),
      kg_factor: isKg || !(factor > 0) ? null : factor,
      kg_factor_unit: isKg ? null : factorUnitLabel(unit, uom),
      purchase_qty: kg ?? qty, purchase_uom: kg != null ? 'KG' : uom,
      actual_qty: Number(sp.total_qty) || 0, actual_kg: partKg(sp), excess_pct: partExcessPct(sp),
    });
  }

  for (const fk of Array.isArray(foamKhadaItems) ? foamKhadaItems : []) {
    if (!fk || typeof fk !== 'object') continue;
    const qty = Number(fk.total_mtrs) || 0;
    lines.push({
      source: 'FOAM_KHADA', item_name: fk.item_name || 'Foam / Khada Roll',
      spec: [fk.material_spec, fk.width_in ? `${fk.width_in}"` : null].filter(Boolean).join(' · ') || null, color: fk.color || null,
      req_qty: qty, req_uom: 'MTR',
      qty_per_kg: null,
      purchase_qty: qty, purchase_uom: 'MTR',
    });
  }

  const total_kg = r3(lines.filter((l) => l.purchase_uom === 'KG').reduce((s, l) => s + l.purchase_qty, 0));
  return { lines, total_kg, unconverted: lines.filter((l) => l.purchase_uom !== 'KG').length };
}

/**
 * Cutting-floor references for the Ratio Patti tab: the latest approved-or-draft
 * marker version per marker (for size-wise consumption) and the plies actually
 * planned on lay plans cut against those marker versions. Both tables arrive
 * with migration 52, so a schema without them simply returns empty lists.
 */
async function loadRatioPattiRefs(companyId: number, cadReqId: number) {
  const out: {
    marker_versions: { marker_no: string; version: number; size_consumption: Record<string, number> | null;
      cad_kg_per_pc: number | null; marker_kg_per_ply: number | null; uom: string; approved: boolean }[];
    lay_summary: { marker_no: string; lays: number; plies: number; expected_pieces: number; actual_cut_qty: number }[];
  } = { marker_versions: [], lay_summary: [] };
  try {
    const mv = await query<any>(`
      SELECT v.marker_no, v.version, v.size_consumption, v.cad_kg_per_pc, v.marker_kg_per_ply, v.uom, v.approved_at
        FROM trx_marker_version v
       WHERE v.company_id = ? AND v.cad_req_id = ?
         AND v.version = (SELECT MAX(v2.version) FROM trx_marker_version v2
                           WHERE v2.company_id = v.company_id AND v2.cad_req_id = v.cad_req_id
                             AND v2.marker_no = v.marker_no)
    `, [companyId, cadReqId]);
    out.marker_versions = mv.map((v) => {
      let sc: any = v.size_consumption;
      try { if (typeof sc === 'string') sc = JSON.parse(sc); } catch { sc = null; }
      const cleaned: Record<string, number> = {};
      if (sc && typeof sc === 'object') {
        for (const [k, val] of Object.entries(sc)) {
          const n = Number(val);
          if (Number.isFinite(n) && n > 0) cleaned[k] = n;
        }
      }
      return {
        marker_no: String(v.marker_no),
        version: Number(v.version),
        size_consumption: Object.keys(cleaned).length ? cleaned : null,
        cad_kg_per_pc: v.cad_kg_per_pc == null ? null : Number(v.cad_kg_per_pc),
        marker_kg_per_ply: v.marker_kg_per_ply == null ? null : Number(v.marker_kg_per_ply),
        uom: v.uom || 'KG',
        approved: !!v.approved_at,
      };
    });

    const lays = await query<any>(`
      SELECT v.marker_no,
             COUNT(*)                          AS lays,
             COALESCE(SUM(lp.ply_count), 0)      AS plies,
             COALESCE(SUM(lp.expected_pieces), 0) AS expected_pieces,
             COALESCE(SUM(lp.actual_cut_qty), 0) AS actual_cut_qty
        FROM trx_lay_plan lp
        JOIN trx_marker_version v ON v.id = lp.marker_version_id
       WHERE lp.company_id = ? AND v.company_id = ? AND v.cad_req_id = ?
         AND lp.status <> 'CANCELLED'
       GROUP BY v.marker_no
    `, [companyId, companyId, cadReqId]);
    out.lay_summary = lays.map((l) => ({
      marker_no: String(l.marker_no),
      lays: Number(l.lays) || 0,
      plies: Number(l.plies) || 0,
      expected_pieces: Number(l.expected_pieces) || 0,
      actual_cut_qty: Number(l.actual_cut_qty) || 0,
    }));
  } catch (err: any) {
    // ER_NO_SUCH_TABLE / ER_BAD_FIELD_ERROR on a schema without migration 52.
    if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(err?.code)) throw err;
  }
  return out;
}

/**
 * 4. POST/PUT/PATCH /api/cad-requirements
 * Create or save draft of CAD Requirement with markers and fabric programs
 */
const saveCadRequirementHandler = ah(async (req, res) => {
  if (req.params.id && !req.body.id) {
    req.body.id = Number(req.params.id);
  }
  const companyId = req.user!.companyId;
  const userId = req.user!.id;
  const body = req.body;

  // the CAD is made for a job: IO no + style are compulsory (no demo IO default — client 03-Oct-2026)
  if (!String(body.internal_ir_no ?? '').trim()) throw BadRequest('IO no is required — pick the job (IO no) this CAD is for');
  if (!Number(body.style_id)) throw BadRequest('Style no is required');

  let finalReqNo = body.req_no;

  const savedId = await transaction(async (tx) => {
    let recId = body.id ? Number(body.id) : null;
    if (!finalReqNo) {
      finalReqNo = await nextDocNumber(tx, companyId, 'CAD_REQ');
    }

    let inputDataJson: any = body.data_json;
    if (typeof inputDataJson === 'string') {
      try { inputDataJson = JSON.parse(inputDataJson); } catch {}
    }
    const combinedDataJson = {
      ...(inputDataJson && typeof inputDataJson === 'object' ? inputDataJson : {}),
      size_breakdown: body.size_breakdown ?? inputDataJson?.size_breakdown,
      stripes: body.stripes ?? inputDataJson?.stripes,
      loss_rules: body.loss_rules ?? inputDataJson?.loss_rules,
      pieces: body.pieces ?? inputDataJson?.pieces,
      markers: body.markers ?? inputDataJson?.markers,
      fabric_program: body.fabric_program ?? inputDataJson?.fabric_program,
      cutting_lay: body.cutting_lay ?? inputDataJson?.cutting_lay,
      summary_metrics: body.summary_metrics ?? inputDataJson?.summary_metrics,
      flat_knit_spec: body.flat_knit_spec ?? inputDataJson?.flat_knit_spec,
      // Stored KG is recomputed from qty + factor + unit; the client's total_kg is not trusted
      special_parts: normalizeSpecialParts(body.special_parts ?? inputDataJson?.special_parts),
      foam_khada_items: body.foam_khada_items ?? inputDataJson?.foam_khada_items ?? [],
      trims: body.trims ?? inputDataJson?.trims,
      total_fabric_kg: body.total_fabric_kg ?? inputDataJson?.total_fabric_kg,
    };
    const dataJsonStr = JSON.stringify(combinedDataJson);

    if (recId) {
      await txExecute(tx, `
        UPDATE trx_cad_requirement
           SET req_date = ?,
               internal_ir_no = ?,
               style_id = ?,
               buyer_id = ?,
               order_qty = ?,
               size_group_id = ?,
               cad_version = ?,
               import_source = ?,
               consumption_source = ?,
               cad_type = ?,
               uom = ?,
               rejection_pct = ?,
               fabric_allowance_pct = ?,
               special_notes = ?,
               signoff_json = ?,
               marker_efficiency = ?,
               status = ?,
               remarks = ?,
               data_json = ?
         WHERE id = ? AND company_id = ?
      `, [
        body.req_date || new Date().toISOString().slice(0, 10),
        String(body.internal_ir_no).trim(),
        Number(body.style_id),
        body.buyer_id ? Number(body.buyer_id) : null,
        Number(body.order_qty) || 0,
        body.size_group_id ? Number(body.size_group_id) : null,
        body.cad_version || 'V01',
        body.import_source || 'MANUAL',
        body.consumption_source || 'PIECE_AREA',
        body.cad_type || 'KNIT_SJ',
        body.uom || 'KG',
        Number(body.rejection_pct ?? 0),
        Number(body.fabric_allowance_pct ?? 0),
        body.special_notes || null,
        body.signoff_json ? JSON.stringify(body.signoff_json) : null,
        Number(body.marker_efficiency) || 85.0,
        body.status || 'DRAFT',
        body.remarks || null,
        dataJsonStr,
        recId,
        companyId,
      ]);
    } else {
      const ins = await txExecute(tx, `
        INSERT INTO trx_cad_requirement (
          company_id, req_no, req_date, internal_ir_no, style_id, buyer_id,
          order_qty, size_group_id, cad_version, import_source,
          consumption_source, cad_type, uom, rejection_pct, fabric_allowance_pct,
          special_notes, signoff_json, marker_efficiency, status, remarks, data_json, created_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `, [
        companyId,
        finalReqNo,
        body.req_date || new Date().toISOString().slice(0, 10),
        String(body.internal_ir_no).trim(),
        Number(body.style_id),
        body.buyer_id ? Number(body.buyer_id) : null,
        Number(body.order_qty) || 0,
        body.size_group_id ? Number(body.size_group_id) : null,
        body.cad_version || 'V01',
        body.import_source || 'MANUAL',
        body.consumption_source || 'PIECE_AREA',
        body.cad_type || 'KNIT_SJ',
        body.uom || 'KG',
        Number(body.rejection_pct ?? 0),
        Number(body.fabric_allowance_pct ?? 0),
        body.special_notes || null,
        body.signoff_json ? JSON.stringify(body.signoff_json) : null,
        Number(body.marker_efficiency) || 85.0,
        body.status || 'DRAFT',
        body.remarks || null,
        dataJsonStr,
        userId,
      ]);
      recId = ins.insertId;
    }

    // Save Markers
    if (Array.isArray(body.markers)) {
      await txExecute(tx, `DELETE FROM trx_cad_marker WHERE cad_req_id = ?`, [recId]);
      for (let i = 0; i < body.markers.length; i++) {
        const m = body.markers[i];
        const mJsonStr = JSON.stringify({
          sizes: m.sizes || [],
          ratios: m.ratios || [],
          colorways: m.colorways || [],
          placement: m.placement ? String(m.placement).trim().toUpperCase().slice(0, 80) : null,
        });

        await txExecute(tx, `
          INSERT INTO trx_cad_marker (
            cad_req_id, marker_ref, marker_name, length_mm, width_mm,
            fabric_dia_type, dia_in, fabric_type, gsm, direction, parts_in_lay,
            lay_allowance_cm, width_allowance_in, rejection_pct, fabric_allowance_pct,
            lay_length_cm, table_width_in, fabric_wt_per_lay_g, no_of_pcs_lay,
            act_wt_per_pc_g, avg_wt_per_pc_g, req_length_per_pc_cm,
            total_req_qty, uom, sort_order, data_json
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
          recId,
          String(m.marker_ref ?? '').trim() || `M${i + 1}`,
          m.marker_name || `${finalReqNo} ${String(m.marker_ref ?? '').trim() || '1A'}`,
          Number(m.length_mm) || 0,
          Number(m.width_mm) || 0,
          m.fabric_dia_type || 'OPEN',
          m.dia_in ? Number(m.dia_in) : null,
          m.fabric_type || null,
          m.gsm ? Number(m.gsm) : null,
          m.direction || 'ONEWAY',
          m.parts_in_lay || null,
          Number(m.lay_allowance_cm ?? 10.0),
          Number(m.width_allowance_in ?? (m.fabric_dia_type === 'TUBE' ? 1.0 : 2.0)),
          Number(m.rejection_pct ?? body.rejection_pct ?? 0),
          Number(m.fabric_allowance_pct ?? body.fabric_allowance_pct ?? 0),
          Number(m.lay_length_cm) || 0,
          Number(m.table_width_in) || 0,
          Number(m.fabric_wt_per_lay_g) || 0,
          Number(m.no_of_pcs_lay) || 1,
          Number(m.act_wt_per_pc_g) || 0,
          Number(m.avg_wt_per_pc_g) || 0,
          Number(m.req_length_per_pc_cm) || 0,
          Number(m.total_req_qty) || 0,
          m.uom || body.uom || 'KG',
          i + 1,
          mJsonStr,
        ]);
      }
    }

    // Save Fabric Program & Cutting Lay Lines
    const allPrograms: any[] = [];
    if (Array.isArray(body.fabric_program)) {
      body.fabric_program.forEach((p: any) => allPrograms.push({ ...p, sheet_type: 'FABRIC_PROGRAM' }));
    }
    if (Array.isArray(body.cutting_lay)) {
      body.cutting_lay.forEach((p: any) => allPrograms.push({ ...p, sheet_type: 'CUTTING_LAY' }));
    }

    if (allPrograms.length > 0) {
      await txExecute(tx, `DELETE FROM trx_cad_fabric_program WHERE cad_req_id = ?`, [recId]);
      for (let i = 0; i < allPrograms.length; i++) {
        const fp = allPrograms[i];
        await txExecute(tx, `
          INSERT INTO trx_cad_fabric_program (
            cad_req_id, sheet_type, fabric_type, gsm, dia_spec, dia_val, color_name,
            order_qty_pcs, net_qty, buffer_qty, sample_qty, grand_total_qty, uom, remarks, sort_order
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
          recId,
          fp.sheet_type || 'FABRIC_PROGRAM',
          fp.fabric_type || 'Main Fabric',
          fp.gsm ? Number(fp.gsm) : null,
          fp.dia_spec || null,
          fp.dia_val || null,
          fp.color_name || 'Solid',
          Number(fp.order_qty_pcs) || 0,
          Number(fp.net_qty) || 0,
          Number(fp.buffer_qty) || 0,
          Number(fp.sample_qty) || 0,
          Number(fp.grand_total_qty) || 0,
          fp.uom || body.uom || 'KG',
          fp.remarks || null,
          i + 1,
        ]);
      }
    }

    // Preserve Pieces if provided
    if (Array.isArray(body.pieces)) {
      await txExecute(tx, `DELETE FROM trx_cad_piece WHERE cad_req_id = ?`, [recId]);
      for (const p of body.pieces) {
        if (!p.piece_name) continue;
        await txExecute(tx, `
          INSERT INTO trx_cad_piece (
            cad_req_id, piece_id, piece_name, component, size_name,
            length_mm, width_mm, area_sqm, piece_qty, marker_no,
            material_type, material_id, material_code, color_name, shade_code, status
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
          recId,
          p.piece_id || p.piece_name,
          p.piece_name,
          p.component || 'BODY',
          p.size_name || 'M',
          p.length_mm ? Number(p.length_mm) : null,
          p.width_mm ? Number(p.width_mm) : null,
          Number(p.area_sqm) || 0.0,
          Number(p.piece_qty) || 1,
          p.marker_no || null,
          p.material_type || 'FABRIC',
          p.material_id ? Number(p.material_id) : null,
          p.material_code || null,
          p.color_name || null,
          p.shade_code || null,
          p.status || 'MAPPED',
        ]);
      }
    }

    return recId;
  });

  await audit(req, 'trx_cad_requirement', savedId, body.id ? 'UPDATE' : 'INSERT', null, { req_no: finalReqNo, style_id: body.style_id });

  res.json({ data: { id: savedId, req_no: finalReqNo } });
});

cadRouter.post('/cad-requirements', requirePermission('PRODUCTION.CREATE'), saveCadRequirementHandler);
cadRouter.put('/cad-requirements/:id', requirePermission('PRODUCTION.CREATE'), saveCadRequirementHandler);
cadRouter.patch('/cad-requirements/:id', requirePermission('PRODUCTION.CREATE'), saveCadRequirementHandler);

/**
 * 5. POST /api/cad-requirements/:id/calculate
 * Executes calculation across all markers (Knit / Woven formulas) and generates F.PRGM & CUT sheets
 */
cadRouter.post('/cad-requirements/:id/calculate', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const id = Number(req.params.id);
  const body = req.body;

  const cr = await queryOne<any>(`
    SELECT cr.*, st.style_code
      FROM trx_cad_requirement cr
      LEFT JOIN mst_style st ON st.id = cr.style_id
     WHERE cr.id = ? AND cr.company_id = ?
  `, [id, companyId]);

  if (!cr) throw NotFound('CAD Requirement not found');

  const cadType = body.cad_type || cr.cad_type || 'KNIT_SJ';
  const isWoven = cadType === 'WOVEN';
  const uom = isWoven ? 'MTR' : 'KG';
  const rejectionPct = Number(body.rejection_pct ?? cr.rejection_pct ?? 3.0);
  const fabricAllowancePct = Number(body.fabric_allowance_pct ?? cr.fabric_allowance_pct ?? 10.0);
  const totalAllowancePct = rejectionPct + fabricAllowancePct;

  const markers = Array.isArray(body.markers) ? body.markers : [];

  // Calculate Marker Details
  const calculatedMarkers = markers.map((m: any, idx: number) => {
    const lengthMm = Number(m.length_mm) || 0;
    const widthMm = Number(m.width_mm) || 0;
    const diaType = m.fabric_dia_type === 'TUBE' ? 'TUBE' : 'OPEN';
    const gsm = Number(m.gsm) || 160;

    const layAllowanceCm = Number(m.lay_allowance_cm ?? 10.0);
    const widthAllowanceIn = Number(m.width_allowance_in ?? (diaType === 'TUBE' ? 1.0 : 2.0));

    const markerRejectionPct = Number(m.rejection_pct ?? body.rejection_pct ?? cr.rejection_pct ?? 3.0);
    const markerFabricAllowancePct = Number(m.fabric_allowance_pct ?? body.fabric_allowance_pct ?? cr.fabric_allowance_pct ?? (isWoven ? 0.0 : 10.0));

    // Lay Length in cm: (Length mm / 10) + allowance
    const layLengthCm = Math.round(((lengthMm / 10.0) + layAllowanceCm) * 10) / 10;

    // Table Width in inches: Dia in inches + allowance (e.g. 58" + 2" = 60")
    const actualDiaIn = Number(m.dia_in) > 0 ? Number(m.dia_in) : (widthMm > 0 ? Math.round(widthMm / 25.4) : 0);
    const tableWidthIn = Math.round((actualDiaIn + widthAllowanceIn) * 100) / 100;
    const diaIn = actualDiaIn;
    const diaVal = `${diaIn}"`;
    const diaSpec = `DIA-${diaIn} (${diaType})`;

    const ratios: number[] = Array.isArray(m.ratios) ? m.ratios.map((r: any) => Number(r) || 0) : [];
    const sumRatios = ratios.reduce((a, b) => a + b, 0);

    let fabricWtPerLayG = 0;
    let noOfPcsLay = 1;
    let actWtPerPc = 0;
    let avgWtPerPc = 0;
    let actLengthPerPcCm = 0;
    let reqLengthPerPcCm = 0;

    if (!isWoven) {
      // KNIT MODE (Weight in Grams)
      const layerMultiplier = diaType === 'TUBE' ? 2 : 1;
      // Formula: LayLength(cm) * TableWidth(cm) * GSM / 10000 * layers
      fabricWtPerLayG = Math.round(((layLengthCm * (tableWidthIn * 2.54) * gsm / 10000.0) * layerMultiplier) * 1000) / 1000;
      noOfPcsLay = Math.max(1, sumRatios * layerMultiplier);
      const netWtG = fabricWtPerLayG / noOfPcsLay;
      actWtPerPc = Math.round(netWtG * 10000) / 10000;
      avgWtPerPc = Math.round((netWtG * (1 + (markerFabricAllowancePct / 100.0))) * 10000) / 10000;
    } else {
      // WOVEN MODE (Length in CMS)
      noOfPcsLay = Math.max(1, sumRatios);
      const netLengthCm = layLengthCm / noOfPcsLay;
      actLengthPerPcCm = Math.round(netLengthCm * 10000) / 10000;
      reqLengthPerPcCm = Math.round((netLengthCm * (1 + (markerFabricAllowancePct / 100.0))) * 10000) / 10000;
    }

    // Colorway Totals
    const colorways = Array.isArray(m.colorways) ? m.colorways : [];
    let markerTotalReqQty = 0;

    const calculatedColorways = colorways.map((cw: any) => {
      const qtys: number[] = Array.isArray(cw.quantities) ? cw.quantities.map((q: any) => Number(q) || 0) : [];
      // Cut pcs with individual marker rejection ceiling: CEILING(qty * (1 + markerRejectionPct))
      const cutQtys = qtys.map((q) => Math.ceil(q * (1 + (markerRejectionPct / 100.0)) - 1e-9))   // − 1e-9: 100 × 1.1 = 110.00000000000001 must stay 110;
      const totalOrderPcs = qtys.reduce((a, b) => a + b, 0);
      const totalCutPcs = cutQtys.reduce((a, b) => a + b, 0);

      let requiredQty = 0;
      if (!isWoven) {
        // KG = (avgWtG * totalCutPcs) / 1000
        requiredQty = Math.round(((avgWtPerPc * totalCutPcs) / 1000.0) * 1000) / 1000;
      } else {
        // MTRS = (reqLengthCm * totalCutPcs) / 100
        requiredQty = Math.round(((reqLengthPerPcCm * totalCutPcs) / 100.0) * 1000) / 1000;
      }

      markerTotalReqQty += requiredQty;

      return {
        ...cw,
        quantities: qtys,
        cut_quantities: cutQtys,
        total_order_pcs: totalOrderPcs,
        total_cut_pcs: totalCutPcs,
        required_qty: requiredQty,
        uom,
      };
    });

    return {
      ...m,
      lay_allowance_cm: layAllowanceCm,
      width_allowance_in: widthAllowanceIn,
      rejection_pct: markerRejectionPct,
      fabric_allowance_pct: markerFabricAllowancePct,
      dia_in: diaIn,
      dia_val: diaVal,
      dia_spec: diaSpec,
      lay_length_cm: layLengthCm,
      table_width_in: tableWidthIn,
      fabric_wt_per_lay_g: fabricWtPerLayG,
      no_of_pcs_lay: noOfPcsLay,
      act_wt_per_pc_g: actWtPerPc,
      avg_wt_per_pc_g: avgWtPerPc,
      act_length_per_pc_cm: actLengthPerPcCm,
      req_length_per_pc_cm: reqLengthPerPcCm,
      total_req_qty: Math.round(markerTotalReqQty * 100) / 100,
      uom,
      colorways: calculatedColorways,
    };
  });

  // Generate Consolidated Fabric Program (F.PRGM) and Cutting Lay Sheet (CUT)
  const fabricMap: Record<string, any> = {};

  calculatedMarkers.forEach((m: any) => {
    // For fabric program, dia is the table width dia (+2 inch)
    const tableDiaIn = Math.round(m.table_width_in || ((m.dia_in || 0) + (m.width_allowance_in || 2)));
    const tableDiaVal = `${tableDiaIn}"`;
    const tableDiaSpec = `${tableDiaVal} (${m.fabric_dia_type || 'OPEN'})`;
    const fabKey = `${m.fabric_type || 'Main Fabric'}_${m.gsm || 0}_${tableDiaVal}_${m.fabric_dia_type || 'OPEN'}`;
    if (!fabricMap[fabKey]) {
      fabricMap[fabKey] = {
        fabric_type: m.fabric_type || 'Main Fabric',
        gsm: m.gsm || 160,
        dia_spec: tableDiaSpec,
        dia_val: tableDiaVal,
        dia_type: m.fabric_dia_type || 'OPEN',
        colorways: {},
      };
    }

    m.colorways.forEach((cw: any) => {
      const cName = cw.color_name || 'Solid';
      if (!fabricMap[fabKey].colorways[cName]) {
        fabricMap[fabKey].colorways[cName] = {
          order_pcs: 0,
          cut_pcs: 0,
          net_qty: 0,
        };
      }
      fabricMap[fabKey].colorways[cName].order_pcs += Number(cw.total_order_pcs) || 0;
      fabricMap[fabKey].colorways[cName].cut_pcs += Number(cw.total_cut_pcs) || 0;
      fabricMap[fabKey].colorways[cName].net_qty += Number(cw.required_qty) || 0;
    });
  });

  const fabricProgramLines: any[] = [];
  const cuttingLayLines: any[] = [];
  let grandTotalFabric = 0;
  // Garment order qty from the main fabric (first marker's fabric): per colour × size the largest
  // marker qty. Rib / collar markers are not added — they often carry their own colour name.
  const mainFabric = String(calculatedMarkers[0]?.fabric_type || '').trim().toUpperCase();
  const cellPcs: Record<string, number> = {};
  calculatedMarkers.filter((m: any) => String(m.fabric_type || '').trim().toUpperCase() === mainFabric).forEach((m: any) =>
    (m.colorways || []).forEach((cw: any) => (cw.quantities || []).forEach((q: any, i: number) => {
      const k = `${String(cw.color_name || 'Solid').trim().toUpperCase()}|${String(m.sizes?.[i] ?? i).trim().toUpperCase()}`;
      cellPcs[k] = Math.max(cellPcs[k] ?? 0, Number(q) || 0);
    })));

  Object.values(fabricMap).forEach((fab: any) => {
    Object.entries(fab.colorways).forEach(([colorName, data]: [string, any]) => {
      const net = Math.round(data.net_qty * 10) / 10;
      // Safety procurement buffer: 2% of the net rounded up to whole units, at least 1 (same as the CAD screen)
      const roundedNet = Math.ceil(net);
      const buffer = Math.max(1, Math.round(roundedNet * 0.02));
      const grand = roundedNet + buffer;

      grandTotalFabric += grand;

      fabricProgramLines.push({
        fabric_type: fab.fabric_type,
        gsm: fab.gsm,
        dia_spec: fab.dia_spec,
        dia_val: fab.dia_val,
        dia_type: fab.dia_type,
        color_name: colorName,
        order_qty_pcs: data.order_pcs,
        net_qty: net,
        buffer_qty: buffer,
        grand_total_qty: grand,
        uom,
      });

      const fabMarkers = calculatedMarkers.filter((m: any) =>
        String(m.fabric_type || '').trim().toUpperCase() === String(fab.fabric_type || '').trim().toUpperCase()
        && m.fabric_allowance_pct != null && !isNaN(Number(m.fabric_allowance_pct))
      );
      const markerLossSum = fabMarkers.reduce((s: number, m: any) => s + (Number(m.total_req_qty) || 0), 0);
      const markerLossPct = fabMarkers.length
        ? (markerLossSum > 0
          ? fabMarkers.reduce((s: number, m: any) => s + (Number(m.total_req_qty) || 0) * Number(m.fabric_allowance_pct), 0) / markerLossSum
          : fabMarkers.reduce((s: number, m: any) => s + Number(m.fabric_allowance_pct), 0) / fabMarkers.length)
        : (Number.isFinite(fabricAllowancePct) ? fabricAllowancePct : (isWoven ? 2.0 : 12.0));
      const cuttingLossPct = Math.round(markerLossPct * 100) / 100;
      const cuttingNet = Math.round(grand * (1 - (cuttingLossPct / 100.0)) * 100) / 100;

      cuttingLayLines.push({
        fabric_type: fab.fabric_type,
        gsm: fab.gsm,
        dia_spec: fab.dia_spec,
        dia_val: fab.dia_val,
        dia_type: fab.dia_type,
        color_name: colorName,
        order_qty_pcs: data.cut_pcs,
        net_qty: cuttingNet,
        buffer_qty: 0,
        grand_total_qty: cuttingNet,
        uom,
      });
    });
  });

  const totalOrderPcs = Object.values(cellPcs).reduce((a, b) => a + b, 0);
  const avgWtPerGarment = totalOrderPcs > 0 ? (grandTotalFabric / totalOrderPcs) : 0;
  // Actual piece weight = average less the document's fabric loss % (client call 29-Sep-2026).
  const actWtPerGarment = avgWtPerGarment * (1 - (fabricAllowancePct / 100.0));

  const calculationResult = {
    cad_type: cadType,
    uom,
    rejection_pct: rejectionPct,
    fabric_allowance_pct: fabricAllowancePct,
    total_allowance_pct: totalAllowancePct,
    markers: calculatedMarkers,
    fabric_program: fabricProgramLines,
    cutting_lay: cuttingLayLines,
    summary_metrics: {
      total_order_pcs: totalOrderPcs,
      grand_total_fabric: Math.round(grandTotalFabric * 100) / 100,
      avg_garment_consumption: Math.round(avgWtPerGarment * 10000) / 10000,
      act_garment_consumption: Math.round(actWtPerGarment * 10000) / 10000,
      uom,
    },
  };

  res.json({
    data: calculationResult,
  });
}));

/**
 * 6. POST /api/cad-requirements/import-excel
 * Parses any uploaded CAD Excel sheet (.xls / .xlsx) into structured CAD parameters
 */
cadRouter.post('/cad-requirements/import-excel', requirePermission('PRODUCTION.CREATE'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const { file_data, file_name } = req.body;

  if (!file_data) throw BadRequest('Missing file_data (base64 string required)');

  const buf = Buffer.from(file_data, 'base64');
  const wb = XLSX.read(buf, { type: 'buffer', cellFormula: true, cellNF: true });

  const summarySheetName = wb.SheetNames.find((s) => s === 'F.PRGM' || s === 'FABRIC');
  const cutSheetName = wb.SheetNames.find((s) => s === 'CUT');
  const markerSheetNames = wb.SheetNames.filter((s) => s !== 'F.PRGM' && s !== 'FABRIC' && s !== 'CUT');

  const result: any = {
    file_name: file_name || 'CAD_Sheet.xls',
    sheets: wb.SheetNames,
    header: {},
    markers: [],
    special_notes: '',
  };

  // 1. First Marker header check
  const firstMarker = markerSheetNames.length > 0 ? wb.Sheets[markerSheetNames[0]] : null;
  if (firstMarker) {
    const getV = (c: string) => firstMarker[c]?.v ?? '';
    result.header.style_code = String(getV('B1')).trim();
    result.header.buyer_name = String(getV('B3')).trim();
    result.header.req_date = String(getV('B4')).trim();
  }

  // 2. Summary Sheet check (F.PRGM or FABRIC)
  if (summarySheetName) {
    const s = wb.Sheets[summarySheetName];
    const getV = (c: string) => s[c]?.v ?? '';

    if (!result.header.style_code) result.header.style_code = String(getV('C4')).trim();
    if (!result.header.internal_ir_no) result.header.internal_ir_no = String(getV('C5')).trim();
    if (!result.header.req_date) result.header.req_date = String(getV('N4') || getV('P4')).trim();

    // Rejection & Fabric allowance
    for (let r = 12; r <= 22; r++) {
      const lbl = String(getV('A' + r) || '').toUpperCase();
      if (lbl.includes('REJECTION')) {
        const val = Number(getV('B' + r));
        result.header.rejection_pct = val < 1 ? Math.round(val * 100) : val;
      }
      if (lbl.includes('FABRIC')) {
        const val = Number(getV('B' + r));
        result.header.fabric_allowance_pct = val < 1 ? Math.round(val * 100) : val;
      }
      for (const col of ['F', 'G', 'H']) {
        const noteVal = String(getV(col + r) || '').trim();
        if (noteVal && (noteVal.includes('NOTE') || noteVal.includes('WASH') || noteVal.includes('GRM') || noteVal.includes('TAPE') || noteVal.includes('CORD') || noteVal.includes('ZIP') || noteVal.includes('COLLAR'))) {
          result.special_notes += (result.special_notes ? '\n' : '') + noteVal;
        }
      }
    }
  }

  // Detect CAD Mode (WOVEN vs KNIT)
  const fnUpper = (file_name || '').toUpperCase();
  const isWoven = fnUpper.includes('WOVEN') || markerSheetNames.some((sn) => {
    const ms = wb.Sheets[sn];
    const fab = String(ms['B36']?.v || ms['D9']?.v || ms['B35']?.v || '').toUpperCase();
    return fab.includes('WOVEN') || fab.includes('SEER SUCKER') || fab.includes('VOILE');
  });

  result.header.cad_type = isWoven ? 'WOVEN' : (fnUpper.includes('ACNT') ? 'KNIT_FLEECE' : 'KNIT_SJ');
  result.header.uom = isWoven ? 'MTR' : 'KG';
  result.header.rejection_pct = result.header.rejection_pct ?? (isWoven ? 3.0 : 3.0);
  result.header.fabric_allowance_pct = result.header.fabric_allowance_pct ?? (isWoven ? 0.0 : 10.0);

  // Match Style with DB if exists
  if (result.header.style_code) {
    const dbStyle = await queryOne<any>(`
      SELECT id, style_code, style_name, buyer_id FROM mst_style
       WHERE (style_code = ? OR style_code LIKE ?) AND company_id = ?
       LIMIT 1
    `, [result.header.style_code, `%${result.header.style_code}%`, companyId]);

    if (dbStyle) {
      result.header.style_id = dbStyle.id;
      result.header.buyer_id = dbStyle.buyer_id;
    }
  }

  // 3. Parse Markers
  markerSheetNames.forEach((sn, idx) => {
    const ms = wb.Sheets[sn];
    const getV = (c: string) => ms[c]?.v ?? '';

    const markerRef = String(getV('B2') || sn).trim();
    const lengthMm = Number(getV('B5')) || 0;
    const widthMm = Number(getV('B6')) || 0;
    const diaType = String(getV('B35') || getV('L4') || 'OPEN').toUpperCase().includes('TUBE') ? 'TUBE' : 'OPEN';
    const direction = String(getV('B34') || getV('D8') || 'ONEWAY').trim();
    const fabricType = String(getV('B36') || getV('D9') || getV('B35') || '').trim();
    const gsm = Number(getV('B37') || getV('K9') || getV('J26')) || (isWoven ? 100 : 160);
    const partsInLay = String(getV('B38') || getV('D10') || '').trim();

    // Sizes & Ratio
    const sizes: string[] = [];
    const ratios: number[] = [];
    ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].forEach((col) => {
      const sz = getV(col + '5');
      const rt = Number(getV(col + '6')) || 0;
      if (sz && sz !== '.' && sz !== '') {
        sizes.push(String(sz));
        ratios.push(rt);
      }
    });

    if (sizes.length === 0) {
      ['B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'B13', 'B14', 'B15'].forEach((c, i) => {
        const sz = getV(c);
        const rt = Number(getV('B' + (16 + i))) || 0;
        if (sz && sz !== '.' && sz !== '') {
          sizes.push(String(sz));
          ratios.push(rt);
        }
      });
    }

    // Colorway Order Rows (row 39 onwards)
    const colorways: any[] = [];
    for (let r = 39; r <= 120; r += 9) {
      const colorName = String(getV('A' + r) || '').trim();
      if (colorName && colorName !== '.' && colorName !== '-' && isNaN(Number(colorName))) {
        const sizeQtys: number[] = [];
        for (let sIdx = 0; sIdx < sizes.length; sIdx++) {
          const q = Number(getV('B' + (r + sIdx))) || 0;
          sizeQtys.push(q);
        }
        const totalPcs = sizeQtys.reduce((a, b) => a + b, 0);
        if (totalPcs > 0 || colorways.length === 0) {
          colorways.push({ color_name: colorName, quantities: sizeQtys, total_order_pcs: totalPcs });
        }
      }
    }

    const layLengthCm = Number(getV('J24') || getV('J23')) || (lengthMm / 10 + 10);
    const tableWidthIn = Number(getV('J25') || getV('J24')) || (widthMm / 25.4 + (diaType === 'TUBE' ? 1 : 2));
    const fabricWtPerLay = Number(getV('J27')) || 0;
    const noOfPcsLay = Number(getV('J28') || getV('J25')) || 1;
    const avgWtPerPc = Number(getV('J29')) || 0;
    const reqLengthPerPc = Number(getV('J26')) || 0;
    const totalReqQty = Number(getV('J30') || getV('J27')) || 0;

    // Marker-specific rejection & fabric allowance from sheet cells
    let markerRej = result.header.rejection_pct ?? 3.0;
    let markerFab = result.header.fabric_allowance_pct ?? (isWoven ? 0.0 : 10.0);
    const rejCell = Number(getV('D25') || getV('D24'));
    if (rejCell > 0) {
      markerRej = rejCell < 1 ? Math.round(rejCell * 100) : rejCell;
    }
    const fabCell = Number(getV('D26') || getV('D25'));
    if (fabCell !== 0 && !isNaN(fabCell)) {
      markerFab = fabCell < 1 ? Math.round(fabCell * 100) : fabCell;
    }

    // Lay addition from L24/L23 (e.g. '10CM ADD', '3CM ADD')
    let layAdd = 10.0;
    const layTxt = String(getV('L24') || getV('L23') || '').toUpperCase();
    if (layTxt.includes('3CM')) layAdd = 3.0;
    else if (layTxt.includes('5CM')) layAdd = 5.0;
    else if (layTxt.includes('10CM')) layAdd = 10.0;

    // Width addition from L25/L24 (e.g. '2"ADDED', '1"ADDED')
    let widthAdd = diaType === 'TUBE' ? 1.0 : 2.0;
    const widthTxt = String(getV('L25') || getV('L24') || '').toUpperCase();
    if (widthTxt.includes('1"')) widthAdd = 1.0;
    else if (widthTxt.includes('2"')) widthAdd = 2.0;

    // tableWidthIn is the sheet's table width (dia + allowance): actual dia = 60" − 2" = 58"
    const diaIn = Math.round(tableWidthIn - widthAdd);
    const actWt = noOfPcsLay > 0 ? (fabricWtPerLay / noOfPcsLay) : 0;

    result.markers.push({
      marker_ref: markerRef,
      marker_name: `${result.header.style_code} ${markerRef}`,
      length_mm: lengthMm,
      width_mm: widthMm,
      fabric_dia_type: diaType,
      dia_in: diaIn,
      dia_val: `${diaIn}"`,
      dia_spec: `DIA-${diaIn} (${diaType})`,
      fabric_type: fabricType,
      gsm: gsm,
      direction: direction,
      parts_in_lay: partsInLay,
      lay_allowance_cm: layAdd,
      width_allowance_in: widthAdd,
      rejection_pct: markerRej,
      fabric_allowance_pct: markerFab,
      lay_length_cm: layLengthCm,
      table_width_in: tableWidthIn,
      fabric_wt_per_lay_g: fabricWtPerLay,
      no_of_pcs_lay: noOfPcsLay,
      act_wt_per_pc_g: Math.round(actWt * 10000) / 10000,
      avg_wt_per_pc_g: avgWtPerPc,
      req_length_per_pc_cm: reqLengthPerPc,
      total_req_qty: totalReqQty,
      uom: isWoven ? 'MTR' : 'KG',
      sizes,
      ratios,
      colorways,
      sort_order: idx + 1,
    });
  });

  res.json({ data: result });
}));

/**
 * 7. POST /api/cad-requirements/:id/approve
 * Approves requirement and generates Material Requirement & active BOM lines
 */
cadRouter.post('/cad-requirements/:id/approve', requirePermission('PRODUCTION.APPROVE'), ah(async (req, res) => {
  const companyId = req.user!.companyId;
  const userId = req.user!.id;
  const id = Number(req.params.id);
  const { data_json, total_fabric_kg, total_fabric_mtrs, total_yarn_kg } = req.body;
  const bodySpecialParts = req.body.special_parts;
  const bodyFlatKnit = req.body.flat_knit_spec;

  const cr = await queryOne<any>(`
    SELECT * FROM trx_cad_requirement WHERE id = ? AND company_id = ?
  `, [id, companyId]);

  if (!cr) throw NotFound('CAD Requirement not found');

  const isWoven = cr.cad_type === 'WOVEN' || cr.uom === 'MTR';

  let savedJson: any = {};
  try {
    savedJson = cr.data_json ?? {};
    while (typeof savedJson === 'string') savedJson = JSON.parse(savedJson);
  } catch { savedJson = {}; }
  // Purchase hand-off in KG: prefer what the screen sends (may be unsaved), else the saved sheet
  const purchaseRequirement = buildPurchaseRequirement(
    Array.isArray(bodySpecialParts) ? bodySpecialParts : savedJson.special_parts,
    bodyFlatKnit ?? savedJson.flat_knit_spec,
  );
  const finalFabricQty = Number(isWoven ? (total_fabric_mtrs || total_fabric_kg) : (total_fabric_kg || 0));

  // Buyer → internal colour mapping, optional (client SRS 22-Dec-2026): a colour without a mapping is planned by the
  // buyer colour. Only a colour that was given an internal colour must be approved, and the fabric program must be
  // planned by the resolved colours. The resolution used is frozen into the CAD (snapshot), so a later mapping revision
  // never changes this approved CAD or its cut sheet.
  const finalJson: any = data_json && typeof data_json === 'object' ? data_json : (savedJson || {});
  const colours = await resolveCadColours(companyId, Number(cr.style_id), finalJson.markers ?? savedJson.markers ?? []);
  if (colours.problems.length) {
    throw BadRequest(`Special colour not ready — CAD not released: ${colours.problems.slice(0, 8).join('; ')}${colours.problems.length > 8 ? ` … (+${colours.problems.length - 8} more)` : ''}`,
      { colour_problems: colours.problems });
  }
  const stale = fabricProgramMismatches(colours.lines, finalJson.fabric_program ?? savedJson.fabric_program ?? []);
  if (stale.length) {
    throw BadRequest(`The fabric program does not match the colour mapping — press "Calculate, Save & Approve" (${stale.slice(0, 5).join('; ')})`,
      { colour_problems: stale, needs_calculate: true });
  }
  finalJson.colour_map_snapshot = {
    frozen_at: new Date().toISOString(), cad_version: cr.cad_version || 'V01', in_use: colours.inUse,
    lines: colours.lines.map((l) => ({ ...l })),
  };

  await transaction(async (tx) => {
    await txExecute(tx, `
      UPDATE trx_cad_requirement
         SET status = 'APPROVED',
             data_json = ?
       WHERE id = ? AND company_id = ?
    `, [JSON.stringify(finalJson), id, companyId]);

    // Insert or update Material Requirement Output
    await txExecute(tx, `
      INSERT INTO trx_cad_material_requirement (
        company_id, cad_req_id, style_id, version_no, status,
        total_fabric_kg, total_yarn_kg, data_json, created_by
      ) VALUES (?,?,?,?,?,?,?,?,?)
    `, [
      companyId,
      id,
      cr.style_id,
      cr.cad_version || 'V01',
      'APPROVED',
      finalFabricQty,
      Number(total_yarn_kg || 0),
      JSON.stringify({
        ...(data_json && typeof data_json === 'object' ? data_json : {}),
        purchase_requirement: purchaseRequirement,
        summary_metrics: req.body.summary_metrics ?? savedJson.summary_metrics ?? null,
      }),
      userId,
    ]);

  });

  // Sync into the style's active BOM — one line per CAD fabric + yarn, so the job requirement equals the CAD's kg
  // (client 29-Oct-2026). A fabric missing from the master stops the sync, not the approval: the BOM screen says why.
  let bomSync: { bom_no: string; lines: number; problems: string[] } | null = null;
  const activeBom = await queryOne<any>(`SELECT id, bom_no FROM trx_bom WHERE company_id = ? AND style_id = ? AND is_active = 1 ORDER BY version DESC, id DESC LIMIT 1`, [companyId, cr.style_id]);
  if (activeBom) {
    const preview = await cadBomPreview({}, companyId, id, await bomCadYarn({}, Number(activeBom.id)));
    if (preview.problems.length) bomSync = { bom_no: activeBom.bom_no, lines: 0, problems: preview.problems };
    else {
      const fab = await queryOne<any>(`SELECT source_type FROM trx_bom_line WHERE bom_id = ? AND material_type = 'FABRIC' ORDER BY id LIMIT 1`, [activeBom.id]);
      const hasYarn = await queryOne<any>(`SELECT 1 x FROM trx_bom_line WHERE bom_id = ? AND material_type = 'YARN' LIMIT 1`, [activeBom.id]);
      const mode = isWoven || (fab && fab.source_type !== 'PRODUCTION' && !hasYarn) ? 'FABRIC_PURCHASE' : fab && fab.source_type !== 'PRODUCTION' ? 'BOTH' : 'YARN_PURCHASE';
      const n = await transaction((tx) => applyCadToBom(tx, Number(activeBom.id), preview, mode));
      bomSync = { bom_no: activeBom.bom_no, lines: n, problems: [] };
    }
  }

  await audit(req, 'trx_cad_requirement', id, 'UPDATE', null, { status: 'APPROVED', cad_version: cr.cad_version });

  res.json({ data: { status: 'APPROVED', cad_req_id: id, purchase_requirement: purchaseRequirement, bom_sync: bomSync } });
}));

/**
 * 8. POST /api/cad-requirements/:id/revision
 * Creates an editable revision (e.g. V02, V03...) from an approved CAD requirement, preserving historical approved version.
 */
cadRouter.post('/cad-requirements/:id/revision', requirePermission('PRODUCTION.CREATE'), ah(async (req, res) => {
  const id = Number(req.params.id);
  const companyId = req.user!.companyId;
  const userId = req.user!.id;

  const cr = await queryOne<any>(`
    SELECT * FROM trx_cad_requirement WHERE id = ? AND company_id = ?
  `, [id, companyId]);
  if (!cr) throw NotFound('CAD requirement not found');

  const allVers = await query<any>(`
    SELECT cad_version FROM trx_cad_requirement WHERE company_id = ? AND req_no = ?
  `, [companyId, cr.req_no]);

  let maxVerNum = 1;
  let verPrefix = 'V';
  let verPad = 2;
  for (const v of allVers) {
    const m = String(v.cad_version || '').match(/^([A-Za-z]*)(\d+)$/);
    if (m) {
      verPrefix = m[1] || 'V';
      verPad = Math.max(verPad, m[2].length);
      const n = parseInt(m[2], 10);
      if (n > maxVerNum) maxVerNum = n;
    }
  }
  const nextVer = `${verPrefix}${String(maxVerNum + 1).padStart(verPad, '0')}`;

  const newRevision = await transaction(async (tx) => {
    // Update previous approved record status to SUPERSEDED
    await txExecute(tx, `UPDATE trx_cad_requirement SET status = 'SUPERSEDED' WHERE id = ?`, [id]);

    const ins = await txExecute(tx, `
      INSERT INTO trx_cad_requirement (
        company_id, req_no, req_date, internal_ir_no, style_id, buyer_id,
        order_qty, size_group_id, cad_version, import_source,
        consumption_source, cad_type, uom, rejection_pct, fabric_allowance_pct,
        special_notes, signoff_json, marker_efficiency, status, remarks, data_json, created_by
      ) VALUES (?, ?, CURDATE(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)
    `, [
      companyId,
      cr.req_no,
      cr.internal_ir_no,
      cr.style_id,
      cr.buyer_id,
      cr.order_qty,
      cr.size_group_id,
      nextVer,
      cr.import_source,
      cr.consumption_source,
      cr.cad_type,
      cr.uom,
      cr.rejection_pct,
      cr.fabric_allowance_pct,
      cr.special_notes,
      cr.signoff_json,
      cr.marker_efficiency,
      `Revision ${nextVer} based on ${cr.cad_version || 'V01'}`,
      cr.data_json,
      userId,
    ]);

    const newId = ins.insertId;

    // Clone markers
    const markers = await txQuery<any>(tx, `SELECT * FROM trx_cad_marker WHERE cad_req_id = ?`, [id]);
    for (const m of markers) {
      await txExecute(tx, `
        INSERT INTO trx_cad_marker (
          cad_req_id, marker_ref, marker_name, length_mm, width_mm, fabric_dia_type,
          fabric_type, gsm, direction, parts_in_lay, lay_allowance_cm, width_allowance_in,
          lay_length_cm, table_width_in, fabric_wt_per_lay_g, no_of_pcs_lay, act_wt_per_pc_g,
          avg_wt_per_pc_g, req_length_per_pc_cm, total_req_qty, uom, sort_order, data_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        newId, m.marker_ref, m.marker_name, m.length_mm, m.width_mm, m.fabric_dia_type,
        m.fabric_type, m.gsm, m.direction, m.parts_in_lay, m.lay_allowance_cm, m.width_allowance_in,
        m.lay_length_cm, m.table_width_in, m.fabric_wt_per_lay_g, m.no_of_pcs_lay, m.act_wt_per_pc_g,
        m.avg_wt_per_pc_g, m.req_length_per_pc_cm, m.total_req_qty, m.uom, m.sort_order, m.data_json
      ]);
    }

    // Clone fabric program lines
    const fabricPrograms = await txQuery<any>(tx, `SELECT * FROM trx_cad_fabric_program WHERE cad_req_id = ?`, [id]);
    for (const fp of fabricPrograms) {
      await txExecute(tx, `
        INSERT INTO trx_cad_fabric_program (
          cad_req_id, sheet_type, fabric_type, gsm, dia_spec, dia_val, color_name,
          order_qty_pcs, net_qty, buffer_qty, sample_qty, grand_total_qty, uom, remarks, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        newId, fp.sheet_type, fp.fabric_type, fp.gsm, fp.dia_spec, fp.dia_val ?? null, fp.color_name,
        fp.order_qty_pcs, fp.net_qty, fp.buffer_qty, fp.sample_qty ?? 0, fp.grand_total_qty, fp.uom, fp.remarks, fp.sort_order
      ]);
    }

    return txQueryOne<any>(tx, `SELECT * FROM trx_cad_requirement WHERE id = ?`, [newId]);
  });

  await audit(req, 'trx_cad_requirement', (newRevision as any).id, 'INSERT', { source_id: id }, newRevision);
  res.status(201).json({
    success: true,
    message: `Created revision ${nextVer}`,
    data: newRevision,
  });
}));

/* ------------------------------------------------------------------ marker files (client voice note 05-Oct-2026)
 * The marker report PDF (Gemini / Lectra prints one per marker) or the CAD file, uploaded on each marker. A PDF gives
 * the marker layout picture — stored as a small JPEG and shown beside the marker — and its figures (width, length,
 * efficiency, size ratio) for the "Apply" button. Kept by CAD + marker no, so a CAD save (which rewrites the markers)
 * does not lose them. */

export async function markerFiles(cid: number, cadReqId: number) {
  const rows = await query<any>(
    `SELECT f.id, f.marker_ref, f.kind, f.file_name, f.file_url, f.file_size, f.image_url, f.image_w, f.image_h, f.parsed_json, f.uploaded_at, u.full_name AS uploaded_by_name
       FROM trx_cad_marker_file f LEFT JOIN mst_user u ON u.id = f.uploaded_by
      WHERE f.company_id = ? AND f.cad_req_id = ? AND f.is_active = 1 ORDER BY f.marker_ref, f.id DESC`, [cid, cadReqId]).catch(() => []);
  return rows.map((r) => { let parsed: any = null; try { parsed = r.parsed_json ? JSON.parse(r.parsed_json) : null; } catch { parsed = null; } return { ...r, parsed_json: undefined, parsed }; });
}

const CAD_DIR = () => { const d = path.resolve(process.cwd(), 'uploads', 'cad'); if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); return d; };
const safeBase = (name: string) => path.basename(name, path.extname(name)).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'marker';

cadRouter.get('/cad-requirements/:id/marker-files', requirePermission('PRODUCTION.VIEW'), ah(async (req, res) => {
  res.json({ data: await markerFiles(req.user!.companyId, Number(req.params.id)) });
}));

/** POST /cad-requirements/:id/marker-files { marker_ref, file_name, data (base64 / data URI) } */
cadRouter.post('/cad-requirements/:id/marker-files', requirePermission('PRODUCTION.CREATE'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const cadReqId = Number(req.params.id);
  const b = z.object({ marker_ref: z.string().trim().min(1).max(50), file_name: z.string().trim().min(1).max(200), data: z.string().min(10) }).parse(req.body ?? {});
  const cr = await queryOne<any>(`SELECT id, req_no FROM trx_cad_requirement WHERE id = ? AND company_id = ?`, [cadReqId, cid]);
  if (!cr) throw NotFound('CAD requirement not found');
  const buf = Buffer.from(b.data.replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (!buf.length) throw BadRequest('The file is empty');
  if (buf.length > 15 * 1024 * 1024) throw BadRequest('The file is over 15 MB');
  const ext = path.extname(b.file_name).toLowerCase();
  const isPdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
  const isImg = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext);
  const allowed = ['.pdf', '.ord', '.gemx', '.dxf', '.plx', '.hpgl', '.plt', '.mrk', '.jpg', '.jpeg', '.png', '.webp'];
  if (!allowed.includes(ext) && !isPdf) throw BadRequest(`File type ${ext || '?'} is not accepted — upload the marker report PDF, the CAD file (.ord, .dxf, .plx …) or a picture`);
  const stamp = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const base = `${safeBase(b.file_name)}_${stamp}`;
  const fileName = `${base}${isPdf ? '.pdf' : ext}`;
  fs.writeFileSync(path.join(CAD_DIR(), fileName), buf);
  const fileUrl = `/uploads/cad/${fileName}`;
  let kind = isPdf ? 'REPORT' : isImg ? 'IMAGE' : 'CAD';
  let imageUrl: string | null = isImg ? fileUrl : null;
  let imageW: number | null = null; let imageH: number | null = null;
  let parsed: any = null;
  if (isPdf) {
    try {
      const { report, images } = readMarkerReport(buf);
      const { rows, ...figures } = report;
      parsed = { ...figures, text_rows: rows.slice(0, 40) };
      const pic = images.find((im) => im.width * im.height >= 40_000) ?? images[0];
      if (pic) {
        const imgName = `${base}_layout.jpg`;
        fs.writeFileSync(path.join(CAD_DIR(), imgName), pic.jpeg);
        imageUrl = `/uploads/cad/${imgName}`; imageW = pic.width; imageH = pic.height;
      }
    } catch (e) {
      kind = 'CAD';
      parsed = { error: `Could not read the PDF: ${(e as Error).message}` };
    }
  }
  const ins: any = await query(
    `INSERT INTO trx_cad_marker_file (company_id, cad_req_id, marker_ref, kind, file_name, file_url, file_size, image_url, image_w, image_h, parsed_json, uploaded_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [cid, cadReqId, b.marker_ref, kind, b.file_name, fileUrl, buf.length, imageUrl, imageW, imageH, parsed ? JSON.stringify(parsed) : null, req.user!.id]);
  const id = Number(ins?.insertId ?? 0);
  await audit(req, 'trx_cad_marker_file', id, 'INSERT', undefined, { cad: cr.req_no, marker_ref: b.marker_ref, file: b.file_name, kind, image: !!imageUrl });
  const files = await markerFiles(cid, cadReqId);
  res.status(201).json({ data: files.find((f) => Number(f.id) === id) ?? null, files });
}));

cadRouter.delete('/cad-requirements/:id/marker-files/:fileId', requirePermission('PRODUCTION.CREATE'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const r: any = await query(`UPDATE trx_cad_marker_file SET is_active = 0 WHERE id = ? AND cad_req_id = ? AND company_id = ?`, [Number(req.params.fileId), Number(req.params.id), cid]);
  if (!r?.affectedRows) throw NotFound('Marker file not found');
  await audit(req, 'trx_cad_marker_file', Number(req.params.fileId), 'UPDATE', undefined, { is_active: 0 });
  res.json({ data: { id: Number(req.params.fileId), removed: true } });
}));

