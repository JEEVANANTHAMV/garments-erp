import { query } from '../../config/db.js';
import { fabricProgramMismatches, normPlacement, resolveCadColours, type CadColourLine } from '../../core/colourMap.js';

/**
 * Colour reports over the CADs (client SRS 22-Dec-2026 §13): fabric consumption by resolved colour, cut sheet colour
 * identity, CAD vs cut sheet reconciliation. They read the SAVED fabric program / cut sheet (the released one for an
 * approved CAD), never recalculate it. The latest version of each CAD only — a superseded version is not counted again.
 */
export interface BuyerLine { placement: string | null; name: string; code: string | null; internal: string | null }
interface Row {
  fabric_type: string; gsm: number | null; dia: string | null; planning_colour: string; internal: string | null; process: string | null;
  buyers: BuyerLine[]; order_pcs: number; cut_pcs: number | null; qty: number; uom: string;
}
const up = (v: unknown) => String(v ?? '').trim().toUpperCase();
const LIMIT = 500;

function parse(j: any): any { let d = j; try { while (typeof d === 'string') d = JSON.parse(d); } catch { d = null; } return d && typeof d === 'object' ? d : {}; }

/** table rows (quantities) + the colour identity kept in the saved sheet; same merge as GET /cad-requirements/:id */
function sheetRows(table: any[], json: any[], markers: any[], codeOf: Map<string, string>): Row[] {
  const src = table.length ? table : json;
  return src.map((t) => {
    const j = json.find((x) => x && x.fabric_type === t.fabric_type && x.color_name === t.color_name && (x.dia_val == null || t.dia_val == null || x.dia_val === t.dia_val)) ?? {};
    const internal = j.internal_colour_name || null;
    let buyers: BuyerLine[] = (Array.isArray(j.buyer_colours) ? j.buyer_colours : [])
      .map((b: any) => ({ placement: b.placement ?? null, name: String(b.name ?? ''), code: b.code ?? null, internal: b.mode ? b.internal ?? null : internal }));
    if (!buyers.length) {
      const places = [...new Set(markers.filter((m) => (m?.fabric_type || 'Main Fabric') === t.fabric_type
        && (m?.colorways ?? []).some((c: any) => (c?.color_name || 'Solid') === t.color_name)).map((m) => normPlacement(m.placement)).filter(Boolean))];
      buyers = [{ placement: places.join(', ') || null, name: t.color_name, code: codeOf.get(up(t.color_name)) ?? null, internal }];
    }
    return {
      fabric_type: t.fabric_type, gsm: Number(t.gsm) || null, dia: t.dia_spec || t.dia_val || null, planning_colour: internal || t.color_name, internal,
      process: j.colour_process || null, buyers, order_pcs: Number(t.order_qty_pcs) || 0, cut_pcs: Number(j.cut_qty_pcs) || null, qty: Number(t.grand_total_qty) || 0, uom: t.uom || 'KG',
    };
  });
}

const rowKey = (r: Row) => `${up(r.fabric_type)}|${up(r.dia)}|${up(r.planning_colour)}`;
const identity = (r: Row) => r.buyers.map((b) => `${normPlacement(b.placement)}|${up(b.name)}|${up(b.code)}`).sort().join(';');
const internals = (r: Row) => [...new Set(r.buyers.map((b) => up(b.internal)))].sort().join(';');

/** one line per fabric + dia + planning colour of a CAD: does the cut sheet carry the same colour as the program? */
export function reconcile(fp: Row[], cut: Row[]) {
  const out: { fabric_type: string; dia: string | null; planning_colour: string; cad: Row | null; cut: Row | null; issues: string[] }[] = [];
  const left = new Map(cut.map((c) => [rowKey(c), c]));
  for (const f of fp) {
    const c = left.get(rowKey(f)) ?? null; left.delete(rowKey(f));
    const issues: string[] = [];
    if (!c) issues.push('Not on the cut sheet');
    else {
      if (identity(f) !== identity(c)) issues.push('Buyer colour / code / placement differs');
      if (internals(f) !== internals(c)) issues.push('Internal colour reference differs');
      if (f.cut_pcs != null && c.order_pcs !== f.cut_pcs) issues.push(`Cut pieces differ (${f.cut_pcs} / ${c.order_pcs})`);
    }
    out.push({ fabric_type: f.fabric_type, dia: f.dia, planning_colour: f.planning_colour, cad: f, cut: c, issues });
  }
  for (const c of left.values()) out.push({ fabric_type: c.fabric_type, dia: c.dia, planning_colour: c.planning_colour, cad: null, cut: c, issues: ['Not in the CAD fabric program'] });
  return out;
}

export async function colourReport(cid: number, f: { search?: string; status?: string; styleId?: number }) {
  const where = [`cr.company_id = ?`, `cr.status NOT IN ('SUPERSEDED', 'OBSOLETE')`,
    `cr.id = (SELECT MAX(x.id) FROM trx_cad_requirement x WHERE x.company_id = cr.company_id AND x.req_no = cr.req_no)`];
  const p: any[] = [cid];
  if (f.status === 'APPROVED') where.push(`cr.status = 'APPROVED'`);
  if (f.status === 'OPEN') where.push(`cr.status <> 'APPROVED'`);
  if (f.styleId) { where.push('cr.style_id = ?'); p.push(f.styleId); }
  if (f.search) { where.push('(cr.req_no LIKE ? OR cr.internal_ir_no LIKE ? OR st.style_code LIKE ? OR b.party_name LIKE ?)'); const t = `%${f.search}%`; p.push(t, t, t, t); }
  const found = await query<any>(
    `SELECT cr.id, cr.req_no, cr.cad_version, cr.status, cr.internal_ir_no AS io_no, cr.style_id, st.style_code, b.party_name AS buyer_name, cr.data_json
       FROM trx_cad_requirement cr JOIN mst_style st ON st.id = cr.style_id LEFT JOIN mst_party b ON b.id = COALESCE(cr.buyer_id, st.buyer_id)
      WHERE ${where.join(' AND ')} ORDER BY cr.id DESC LIMIT ${LIMIT + 1}`, p);
  const truncated = found.length > LIMIT; const cads = found.slice(0, LIMIT);
  const table = cads.length ? await query<any>(
    `SELECT * FROM trx_cad_fabric_program WHERE cad_req_id IN (?) ORDER BY cad_req_id, sort_order, id`, [cads.map((c) => c.id)]) : [];
  const byCad = new Map<number, any[]>();
  for (const t of table) { const k = Number(t.cad_req_id); if (!byCad.has(k)) byCad.set(k, []); byCad.get(k)!.push(t); }
  const codes = await query<any>(`SELECT color_name, color_code FROM mst_color WHERE company_id = ?`, [cid]);
  const codeOf = new Map<string, string>(codes.map((c) => [up(c.color_name), c.color_code]));
  const mappedStyles = new Set((await query<any>(
    `SELECT DISTINCT style_id FROM mst_style_colour_map WHERE company_id = ? AND status <> 'INACTIVE' AND internal_colour_id IS NOT NULL`, [cid])).map((r) => Number(r.style_id)));

  const consumption: any[] = []; const cutSheet: any[] = []; const reconciliation: any[] = [];
  for (const c of cads) {
    const dj = parse(c.data_json); const markers = Array.isArray(dj.markers) ? dj.markers : [];
    const rows = byCad.get(Number(c.id)) ?? [];
    const arr = (v: any) => (Array.isArray(v) ? v : []);
    const fp = sheetRows(rows.filter((r) => r.sheet_type === 'FABRIC_PROGRAM'), arr(dj.fabric_program), markers, codeOf);
    const cut = sheetRows(rows.filter((r) => r.sheet_type === 'CUTTING_LAY'), arr(dj.cutting_lay), markers, codeOf);
    if (!fp.length && !cut.length) continue; // not calculated yet
    const head = { cad_id: c.id, req_no: c.req_no, cad_version: c.cad_version, status: c.status, io_no: c.io_no, style_id: c.style_id, style_code: c.style_code, buyer_name: c.buyer_name };
    for (const r of fp) consumption.push({ ...head, ...r });
    for (const r of cut) cutSheet.push({ ...head, ...r });
    for (const r of reconcile(fp, cut)) reconciliation.push({ ...head, ...r });
    // the program against the colours the markers resolve to: the frozen ones once approved, today's before that
    let lines: CadColourLine[] = [];
    if (c.status === 'APPROVED') lines = arr(dj.colour_map_snapshot?.lines).map((l: any) => ({ ...l, planning_colour: l.planning_colour ?? l.internal_colour_name ?? l.buyer_colour_name }));
    else if (mappedStyles.has(Number(c.style_id)) || fp.some((r) => r.internal)) lines = (await resolveCadColours(cid, Number(c.style_id), markers)).lines;
    if (lines.length) {
      const asSaved = fp.map((r) => ({ fabric_type: r.fabric_type, color_name: r.planning_colour, internal_colour_name: r.internal, order_qty_pcs: r.order_pcs }));
      for (const m of fabricProgramMismatches(lines, asSaved)) {
        reconciliation.push({ ...head, fabric_type: null, dia: null, planning_colour: m, cad: null, cut: null, issues: ['Fabric program not on this colour — run the calculation again'] });
      }
    }
  }
  const totals = new Map<string, any>();
  for (const r of consumption) {
    const k = `${r.internal ? 'I' : 'B'}|${up(r.planning_colour)}|${r.uom}`;
    const t = totals.get(k) ?? { planning_colour: r.planning_colour, source: r.internal ? 'INTERNAL' : 'BUYER', process: r.process, uom: r.uom, qty: 0, cads: new Set(), buyers: new Set() };
    t.qty += r.qty; t.cads.add(r.cad_id); r.buyers.forEach((b: BuyerLine) => t.buyers.add(b.code ? `${b.name} (${b.code})` : b.name)); totals.set(k, t);
  }
  return {
    truncated, limit: LIMIT, cad_count: cads.length, consumption, cut_sheet: cutSheet, reconciliation,
    totals: [...totals.values()].map((t) => ({ ...t, qty: Math.round(t.qty * 1000) / 1000, cads: t.cads.size, buyers: [...t.buyers] }))
      .sort((a, b) => a.planning_colour.localeCompare(b.planning_colour)),
  };
}
