import { Router } from 'express';
import { z } from 'zod';
import { query, queryOne, transaction, txQuery, txQueryOne, txExecute, type Tx } from '../../config/db.js';
import { ah } from '../../core/asyncHandler.js';
import { BadRequest, Conflict, NotFound, Forbidden } from '../../core/errors.js';
import { requirePermission, requireAny } from '../../middleware/auth.js';
import { audit } from '../../core/audit.js';
import { approvedMaps, mappingInUse, MAPPING_MODES, normPlacement, resolveCadColours, type MappingMode } from '../../core/colourMap.js';

/**
 * Style colour mapping — Style + Placement + Buyer colour → mode + Internal colour (client SRS "Optional Buyer &
 * Internal Colour Mapping", 22-Dec-2026). See core/colourMap.ts for how the CAD uses it. A colour without a row is
 * DIRECT (planned by the buyer colour); rows are only made for the few special colours.
 *
 *   DRAFT ──submit──▶ SUBMITTED ──approve──▶ APPROVED ──revise (reason)──▶ new DRAFT revision (supersedes it)
 *     ▲                  │reject (reason)                 approving the revision makes the old one INACTIVE
 *     └──────────────────┘
 * An approved row is never edited. One APPROVED and at most one open (DRAFT / SUBMITTED) row per style + placement +
 * buyer colour. Every change is logged in trx_style_colour_map_log (old → new, reason, user, time).
 */
export const colourMapRouter = Router();

const OPEN = ['DRAFT', 'SUBMITTED'];
const reasonSchema = z.object({ reason: z.string().trim().min(3, 'Give the reason (at least 3 characters)').max(255) });

/** INTERNAL needs an internal colour, DIRECT has none, CONDITIONAL may have one. */
function checkedMode(mode: MappingMode, internalId: number | null | undefined, what = ''): { mode: MappingMode; internalId: number | null } {
  if (mode === 'DIRECT') return { mode, internalId: null };
  if (mode === 'INTERNAL' && !internalId) throw BadRequest(`${what ? `${what}: ` : ''}INTERNAL needs an internal colour — pick it, or use DIRECT / CONDITIONAL`);
  return { mode, internalId: internalId || null };
}

const MAP_SELECT = `
  SELECT m.*, st.style_code, st.style_name, b.party_name AS buyer_name,
         ic.colour_code AS internal_colour_code, ic.colour_name AS internal_colour_name, ic.process_type, ic.is_active AS internal_active,
         c.color_name AS buyer_master_name, c.color_code AS buyer_master_code,
         us.full_name AS submitted_by_name, ua.full_name AS approved_by_name, uc.full_name AS created_by_name
    FROM mst_style_colour_map m
    JOIN mst_style st ON st.id = m.style_id
    LEFT JOIN mst_party b ON b.id = m.buyer_id
    LEFT JOIN mst_internal_colour ic ON ic.id = m.internal_colour_id
    JOIN mst_color c ON c.id = m.buyer_color_id
    LEFT JOIN mst_user us ON us.id = m.submitted_by
    LEFT JOIN mst_user ua ON ua.id = m.approved_by
    LEFT JOIN mst_user uc ON uc.id = m.created_by`;

async function log(tx: Tx, cid: number, mapId: number, styleId: number, action: string, oldV: unknown, newV: unknown, reason: string | null, userId: number) {
  await txExecute(tx,
    `INSERT INTO trx_style_colour_map_log (company_id, map_id, style_id, action, old_value, new_value, reason, user_id) VALUES (?,?,?,?,?,?,?,?)`,
    [cid, mapId, styleId, action, oldV == null ? null : JSON.stringify(oldV), newV == null ? null : JSON.stringify(newV), reason, userId]);
}

async function lockRow(tx: Tx, cid: number, id: number) {
  const r = await txQueryOne<any>(tx, `SELECT * FROM mst_style_colour_map WHERE id = ? AND company_id = ? FOR UPDATE`, [id, cid]);
  if (!r) throw NotFound('Colour mapping not found');
  return r;
}

/** the rows of one style + placement + buyer colour, locked */
async function keyRows(tx: Tx, cid: number, styleId: number, placement: string, colorId: number) {
  return txQuery<any>(tx,
    `SELECT id, status, revision_no FROM mst_style_colour_map
      WHERE company_id = ? AND style_id = ? AND placement = ? AND buyer_color_id = ? FOR UPDATE`, [cid, styleId, placement, colorId]);
}

async function internalColour(tx: Tx, cid: number, id: number | null) {
  if (!id) return null;
  const ic = await txQueryOne<any>(tx, `SELECT id, colour_code, colour_name, is_active FROM mst_internal_colour WHERE id = ? AND company_id = ?`, [id, cid]);
  if (!ic) throw BadRequest('Internal colour not found — pick it from the Internal Colour master');
  if (!Number(ic.is_active)) throw BadRequest(`Internal colour ${ic.colour_name} is inactive`);
  return ic;
}

const snapshot = (r: any) => r && ({
  placement: r.placement, buyer_color_id: r.buyer_color_id, buyer_colour_name: r.buyer_colour_name, buyer_colour_code: r.buyer_colour_code,
  mapping_mode: r.mapping_mode, internal_colour_id: r.internal_colour_id, techpack_ref: r.techpack_ref, remarks: r.remarks, revision_no: r.revision_no, status: r.status,
});

/** buyer (order) colours of a style: its SKU colours and the colours on its sales order lines */
async function styleColours(cid: number, styleId: number) {
  return query<any>(
    `SELECT c.id AS color_id, c.color_name, c.color_code FROM mst_color c
      WHERE c.company_id = ? AND c.id IN (
              SELECT k.color_id FROM mst_style_sku k WHERE k.style_id = ? AND k.is_active = 1
              UNION SELECT l.color_id FROM trx_sales_order_line l JOIN trx_sales_order so ON so.id = l.so_id
                     WHERE so.company_id = ? AND so.is_deleted = 0 AND l.style_id = ? AND l.color_id IS NOT NULL
              UNION SELECT k2.color_id FROM trx_sales_order_line l2 JOIN trx_sales_order so2 ON so2.id = l2.so_id
                     JOIN trx_sales_order_sku s2 ON s2.so_line_id = l2.id JOIN mst_style_sku k2 ON k2.id = s2.sku_id
                     WHERE so2.company_id = ? AND so2.is_deleted = 0 AND l2.style_id = ?)
      ORDER BY c.color_name`, [cid, styleId, cid, styleId, cid, styleId]);
}

/* ------------------------------------------------------------------ list / report (before the :id routes) */

/** GET /colour-maps?style_id=&buyer_id=&status=&search= — style-wise mapping list / buyer code → internal lookup */
colourMapRouter.get('/colour-maps', requirePermission('COLOUR_MAP.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const q = z.object({
    style_id: z.coerce.number().int().positive().optional(), buyer_id: z.coerce.number().int().positive().optional(),
    status: z.string().trim().max(12).optional(), mode: z.string().trim().max(12).optional(), search: z.string().trim().max(80).optional(),
  }).parse(req.query);
  const where = ['m.company_id = ?']; const p: any[] = [cid];
  if (q.style_id) { where.push('m.style_id = ?'); p.push(q.style_id); }
  if (q.buyer_id) { where.push('m.buyer_id = ?'); p.push(q.buyer_id); }
  if (q.status) { where.push('m.status = ?'); p.push(q.status.toUpperCase()); }
  if (q.mode) { where.push('m.mapping_mode = ?'); p.push(q.mode.toUpperCase()); }
  if (q.search) {
    where.push('(st.style_code LIKE ? OR m.buyer_colour_name LIKE ? OR m.buyer_colour_code LIKE ? OR ic.colour_name LIKE ? OR ic.colour_code LIKE ? OR m.placement LIKE ?)');
    const t = `%${q.search}%`; p.push(t, t, t, t, t, t);
  }
  res.json({ data: await query(`${MAP_SELECT} WHERE ${where.join(' AND ')} ORDER BY st.style_code, m.placement, m.buyer_colour_name, m.revision_no DESC LIMIT 2000`, p) });
}));

/**
 * GET /colour-maps/report/unmapped — what still needs a person:
 *  • cad_lines: markers (latest version of each CAD, not yet approved) whose special colour blocks the release;
 *  • conditional: CONDITIONAL rows without an internal colour (planned by the buyer colour — allowed);
 *  • styles: DIRECT / INTERNAL / CONDITIONAL count per style that has mapping rows.
 * Normal colours are never listed: they need no mapping.
 */
colourMapRouter.get('/colour-maps/report/unmapped', requirePermission('COLOUR_MAP.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const cads = await query<any>(
    `SELECT cr.id, cr.req_no, cr.cad_version, cr.status, cr.internal_ir_no, cr.style_id, st.style_code, cr.data_json
       FROM trx_cad_requirement cr JOIN mst_style st ON st.id = cr.style_id
      WHERE cr.company_id = ? AND cr.status NOT IN ('APPROVED', 'SUPERSEDED', 'CANCELLED')
        AND cr.id = (SELECT MAX(x.id) FROM trx_cad_requirement x WHERE x.company_id = cr.company_id AND x.req_no = cr.req_no)
        AND EXISTS (SELECT 1 FROM mst_style_colour_map m WHERE m.company_id = cr.company_id AND m.style_id = cr.style_id
                       AND m.status <> 'INACTIVE' AND m.internal_colour_id IS NOT NULL)
      ORDER BY cr.id DESC LIMIT 300`, [cid]);
  const cadLines: any[] = [];
  for (const c of cads) {
    let dj: any = c.data_json; try { while (typeof dj === 'string') dj = JSON.parse(dj); } catch { dj = {}; }
    const r = await resolveCadColours(cid, Number(c.style_id), dj?.markers ?? []);
    for (const l of r.lines.filter((x) => x.state === 'PENDING_APPROVAL' || x.state === 'NO_PLACEMENT')) {
      cadLines.push({ cad_id: c.id, req_no: c.req_no, cad_version: c.cad_version, io_no: c.internal_ir_no, style_id: c.style_id, style_code: c.style_code, ...l });
    }
  }
  const conditional = await query(
    `${MAP_SELECT} WHERE m.company_id = ? AND m.status <> 'INACTIVE' AND m.mapping_mode = 'CONDITIONAL' AND m.internal_colour_id IS NULL
      ORDER BY st.style_code, m.placement, m.buyer_colour_name LIMIT 2000`, [cid]);
  // a style + placement + colour with an open revision counts once
  const styles = await query(
    `SELECT m.style_id, st.style_code,
            COUNT(DISTINCT IF(m.mapping_mode = 'INTERNAL', CONCAT(m.placement, '|', m.buyer_color_id), NULL)) AS internal_count,
            COUNT(DISTINCT IF(m.mapping_mode = 'CONDITIONAL', CONCAT(m.placement, '|', m.buyer_color_id), NULL)) AS conditional_count,
            COUNT(DISTINCT IF(m.mapping_mode = 'DIRECT', CONCAT(m.placement, '|', m.buyer_color_id), NULL)) AS direct_count,
            SUM(m.status IN ('DRAFT', 'SUBMITTED')) AS open_count
       FROM mst_style_colour_map m JOIN mst_style st ON st.id = m.style_id
      WHERE m.company_id = ? AND m.status <> 'INACTIVE'
      GROUP BY m.style_id, st.style_code ORDER BY st.style_code LIMIT 2000`, [cid]);
  res.json({ data: { cad_lines: cadLines, conditional, styles } });
}));

/* ------------------------------------------------------------------ one style */

/** GET /colour-maps/style/:styleId — the style's colours, all mapping rows, the approved set and the CAD placements used */
colourMapRouter.get('/colour-maps/style/:styleId', requireAny('COLOUR_MAP.VIEW', 'PRODUCTION.VIEW', 'SALES_ORDER.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const styleId = z.coerce.number().int().positive().parse(req.params.styleId);
  const style = await queryOne<any>(
    `SELECT st.id, st.style_code, st.style_name, st.buyer_id, b.party_name AS buyer_name FROM mst_style st LEFT JOIN mst_party b ON b.id = st.buyer_id
      WHERE st.id = ? AND st.company_id = ?`, [styleId, cid]);
  if (!style) throw NotFound('Style not found');
  const rows = await query(`${MAP_SELECT} WHERE m.company_id = ? AND m.style_id = ? ORDER BY m.placement, m.buyer_colour_name, m.revision_no DESC`, [cid, styleId]);
  res.json({
    data: {
      style, colours: await styleColours(cid, styleId), rows,
      approved: await approvedMaps(cid, styleId),
      in_use: await mappingInUse(cid, styleId),
    },
  });
}));

const createSchema = z.object({
  rows: z.array(z.object({
    placement: z.string().trim().min(1).max(80),
    buyer_color_id: z.coerce.number().int().positive(),
    mapping_mode: z.enum(MAPPING_MODES).optional(), // left out: INTERNAL when an internal colour is given, else DIRECT
    internal_colour_id: z.coerce.number().int().positive().nullish(),
    techpack_ref: z.string().trim().max(120).nullish(),
    remarks: z.string().trim().max(255).nullish(),
  })).min(1).max(200),
});

/** POST /colour-maps/style/:styleId { rows } — new DRAFT rows (an approved mapping is changed with Revise) */
colourMapRouter.post('/colour-maps/style/:styleId', requirePermission('COLOUR_MAP.EDIT'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const styleId = z.coerce.number().int().positive().parse(req.params.styleId);
  const b = createSchema.parse(req.body ?? {});
  const ids = await transaction(async (tx) => {
    const st = await txQueryOne<any>(tx, `SELECT id, buyer_id, style_code FROM mst_style WHERE id = ? AND company_id = ? FOR UPDATE`, [styleId, cid]);
    if (!st) throw NotFound('Style not found');
    const seen = new Set<string>();
    const out: number[] = [];
    for (const r of b.rows) {
      const placement = normPlacement(r.placement);
      const key = `${placement}|${r.buyer_color_id}`;
      if (seen.has(key)) throw BadRequest(`${placement}: the same buyer colour is listed twice`);
      seen.add(key);
      const col = await txQueryOne<any>(tx, `SELECT id, color_name, color_code FROM mst_color WHERE id = ? AND company_id = ?`, [r.buyer_color_id, cid]);
      if (!col) throw BadRequest('Buyer colour not found in the colour master');
      const mm = checkedMode(r.mapping_mode ?? (r.internal_colour_id ? 'INTERNAL' : 'DIRECT'), r.internal_colour_id, `${placement} · ${col.color_name}`);
      await internalColour(tx, cid, mm.internalId);
      const existing = await keyRows(tx, cid, styleId, placement, r.buyer_color_id);
      if (existing.some((x) => OPEN.includes(x.status))) throw Conflict(`${placement} · ${col.color_name}: a draft mapping already exists — correct that one`);
      if (existing.some((x) => x.status === 'APPROVED')) throw Conflict(`${placement} · ${col.color_name}: already approved — use Revise to change it`);
      const rev = existing.reduce((a, x) => Math.max(a, Number(x.revision_no) || 0), 0) + 1;
      const ins: any = await txExecute(tx,
        `INSERT INTO mst_style_colour_map (company_id, buyer_id, style_id, placement, buyer_color_id, buyer_colour_name, buyer_colour_code,
                                          techpack_ref, mapping_mode, internal_colour_id, revision_no, status, remarks, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?, 'DRAFT', ?, ?)`,
        [cid, st.buyer_id ?? null, styleId, placement, col.id, col.color_name, col.color_code ?? null, r.techpack_ref ?? null, mm.mode, mm.internalId, rev, r.remarks ?? null, uid]);
      const id = Number(ins.insertId);
      await log(tx, cid, id, styleId, 'CREATE', null, { placement, buyer_colour_name: col.color_name, buyer_colour_code: col.color_code, mapping_mode: mm.mode, internal_colour_id: mm.internalId, revision_no: rev }, null, uid);
      out.push(id);
    }
    return out;
  });
  await audit(req, 'mst_style_colour_map', ids[0], 'INSERT', undefined, { style_id: styleId, ids });
  res.status(201).json({ data: { ids } });
}));

/* ------------------------------------------------------------------ one mapping row */

const updateSchema = z.object({
  mapping_mode: z.enum(MAPPING_MODES).optional(),
  internal_colour_id: z.coerce.number().int().positive().nullish(),
  techpack_ref: z.string().trim().max(120).nullish(),
  remarks: z.string().trim().max(255).nullish(),
});

/** PUT /colour-maps/:id — correct a DRAFT (a submitted row goes back to draft first; approved rows are revised) */
colourMapRouter.put('/colour-maps/:id', requirePermission('COLOUR_MAP.EDIT'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const b = updateSchema.parse(req.body ?? {});
  const after = await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (r.status !== 'DRAFT') throw Conflict(r.status === 'APPROVED' ? 'An approved mapping is not edited — use Revise' : `Only a draft can be corrected (this one is ${r.status})`);
    const mm = checkedMode(b.mapping_mode ?? r.mapping_mode, b.internal_colour_id !== undefined ? b.internal_colour_id : r.internal_colour_id);
    await internalColour(tx, cid, mm.internalId);
    const next = {
      mapping_mode: mm.mode, internal_colour_id: mm.internalId,
      techpack_ref: b.techpack_ref !== undefined ? b.techpack_ref : r.techpack_ref,
      remarks: b.remarks !== undefined ? b.remarks : r.remarks,
    };
    await txExecute(tx, `UPDATE mst_style_colour_map SET mapping_mode = ?, internal_colour_id = ?, techpack_ref = ?, remarks = ?, updated_by = ? WHERE id = ?`,
      [next.mapping_mode, next.internal_colour_id, next.techpack_ref ?? null, next.remarks ?? null, uid, id]);
    await log(tx, cid, id, Number(r.style_id), 'UPDATE', snapshot(r), { ...snapshot(r), ...next }, null, uid);
    return next;
  });
  res.json({ data: { id, ...after } });
}));

/** POST /colour-maps/:id/submit — DRAFT → SUBMITTED */
colourMapRouter.post('/colour-maps/:id/submit', requirePermission('COLOUR_MAP.EDIT'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (r.status !== 'DRAFT') throw Conflict(`Only a draft can be submitted (this one is ${r.status})`);
    await internalColour(tx, cid, checkedMode(r.mapping_mode, r.internal_colour_id).internalId);
    await txExecute(tx, `UPDATE mst_style_colour_map SET status = 'SUBMITTED', submitted_by = ?, submitted_at = NOW(), updated_by = ? WHERE id = ?`, [uid, uid, id]);
    await log(tx, cid, id, Number(r.style_id), 'SUBMIT', { status: 'DRAFT' }, { status: 'SUBMITTED' }, null, uid);
  });
  res.json({ data: { id, status: 'SUBMITTED' } });
}));

/** POST /colour-maps/:id/approve — DRAFT / SUBMITTED → APPROVED; the revision it supersedes becomes INACTIVE */
colourMapRouter.post('/colour-maps/:id/approve', requirePermission('COLOUR_MAP.APPROVE'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const remarks = z.object({ remarks: z.string().trim().max(255).nullish() }).parse(req.body ?? {}).remarks ?? null;
  const out = await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (!OPEN.includes(r.status)) throw Conflict(`Only a draft or submitted mapping can be approved (this one is ${r.status})`);
    await internalColour(tx, cid, checkedMode(r.mapping_mode, r.internal_colour_id).internalId);
    const others = (await keyRows(tx, cid, Number(r.style_id), r.placement, Number(r.buyer_color_id))).filter((x) => Number(x.id) !== id && x.status === 'APPROVED');
    for (const o of others) {
      await txExecute(tx, `UPDATE mst_style_colour_map SET status = 'INACTIVE', updated_by = ? WHERE id = ?`, [uid, o.id]);
      await log(tx, cid, Number(o.id), Number(r.style_id), 'INACTIVATE', { status: 'APPROVED' }, { status: 'INACTIVE', superseded_by: id }, `Superseded by revision ${r.revision_no}`, uid);
    }
    await txExecute(tx, `UPDATE mst_style_colour_map SET status = 'APPROVED', approved_by = ?, approved_at = NOW(), updated_by = ? WHERE id = ?`, [uid, uid, id]);
    await log(tx, cid, id, Number(r.style_id), 'APPROVE', { status: r.status }, { status: 'APPROVED' }, remarks, uid);
    return { superseded: others.map((o) => Number(o.id)) };
  });
  await audit(req, 'mst_style_colour_map', id, 'UPDATE', undefined, { status: 'APPROVED', ...out });
  res.json({ data: { id, status: 'APPROVED', ...out } });
}));

/** POST /colour-maps/:id/reject { reason } — SUBMITTED → DRAFT */
colourMapRouter.post('/colour-maps/:id/reject', requirePermission('COLOUR_MAP.APPROVE'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { reason } = reasonSchema.parse(req.body ?? {});
  await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (r.status !== 'SUBMITTED') throw Conflict(`Only a submitted mapping can be rejected (this one is ${r.status})`);
    await txExecute(tx, `UPDATE mst_style_colour_map SET status = 'DRAFT', updated_by = ? WHERE id = ?`, [uid, id]);
    await log(tx, cid, id, Number(r.style_id), 'REJECT', { status: 'SUBMITTED' }, { status: 'DRAFT' }, reason, uid);
  });
  res.json({ data: { id, status: 'DRAFT' } });
}));

/** POST /colour-maps/:id/revise { reason, mapping_mode?, internal_colour_id? } — a new DRAFT revision of an APPROVED mapping */
colourMapRouter.post('/colour-maps/:id/revise', requirePermission('COLOUR_MAP.EDIT'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const b = reasonSchema.extend({ mapping_mode: z.enum(MAPPING_MODES).optional(), internal_colour_id: z.coerce.number().int().positive().nullish() }).parse(req.body ?? {});
  const newId = await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (r.status !== 'APPROVED') throw Conflict(`Only an approved mapping is revised (this one is ${r.status})`);
    const rows = await keyRows(tx, cid, Number(r.style_id), r.placement, Number(r.buyer_color_id));
    if (rows.some((x) => OPEN.includes(x.status))) throw Conflict('A revision of this mapping is already open — finish that one');
    const mm = checkedMode(b.mapping_mode ?? r.mapping_mode, b.internal_colour_id !== undefined ? b.internal_colour_id : r.internal_colour_id);
    await internalColour(tx, cid, mm.internalId);
    const rev = rows.reduce((a, x) => Math.max(a, Number(x.revision_no) || 0), 0) + 1;
    const ins: any = await txExecute(tx,
      `INSERT INTO mst_style_colour_map (company_id, buyer_id, style_id, placement, buyer_color_id, buyer_colour_name, buyer_colour_code,
                                        techpack_ref, mapping_mode, internal_colour_id, revision_no, status, supersedes_id, change_reason, remarks, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, 'DRAFT', ?, ?, ?, ?)`,
      [cid, r.buyer_id, r.style_id, r.placement, r.buyer_color_id, r.buyer_colour_name, r.buyer_colour_code, r.techpack_ref, mm.mode, mm.internalId, rev, id, b.reason, r.remarks, uid]);
    const nid = Number(ins.insertId);
    await log(tx, cid, nid, Number(r.style_id), 'REVISE', snapshot(r), { ...snapshot(r), mapping_mode: mm.mode, internal_colour_id: mm.internalId, revision_no: rev, status: 'DRAFT', supersedes_id: id }, b.reason, uid);
    return nid;
  });
  res.status(201).json({ data: { id: newId, supersedes_id: id } });
}));

/** POST /colour-maps/:id/inactivate { reason } — stop using a mapping (approved rows need the approver) */
colourMapRouter.post('/colour-maps/:id/inactivate', requireAny('COLOUR_MAP.EDIT', 'COLOUR_MAP.APPROVE'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { reason } = reasonSchema.parse(req.body ?? {});
  await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (r.status === 'INACTIVE') throw Conflict('Already inactive');
    if (r.status === 'APPROVED' && !req.user!.isSuperAdmin && !req.user!.permissions.has('COLOUR_MAP.APPROVE')) {
      throw Forbidden('Inactivating an approved mapping needs COLOUR_MAP.APPROVE');
    }
    await txExecute(tx, `UPDATE mst_style_colour_map SET status = 'INACTIVE', change_reason = COALESCE(change_reason, ?), updated_by = ? WHERE id = ?`, [reason, uid, id]);
    await log(tx, cid, id, Number(r.style_id), 'INACTIVATE', { status: r.status }, { status: 'INACTIVE' }, reason, uid);
  });
  res.json({ data: { id, status: 'INACTIVE' } });
}));

/** DELETE /colour-maps/:id — a draft that was never approved (an approved row is inactivated, never deleted) */
colourMapRouter.delete('/colour-maps/:id', requirePermission('COLOUR_MAP.EDIT'), ah(async (req, res) => {
  const cid = req.user!.companyId; const uid = req.user!.id;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  await transaction(async (tx) => {
    const r = await lockRow(tx, cid, id);
    if (!OPEN.includes(r.status) || r.approved_at) throw Conflict('Only a draft that was never approved can be deleted — inactivate it instead');
    await log(tx, cid, id, Number(r.style_id), 'DELETE', snapshot(r), null, null, uid);
    await txExecute(tx, `DELETE FROM mst_style_colour_map WHERE id = ?`, [id]);
  });
  res.json({ data: { id, deleted: true } });
}));

/** GET /colour-maps/:id/history — every revision of the same style + placement + buyer colour, with its log */
colourMapRouter.get('/colour-maps/:id/history', requirePermission('COLOUR_MAP.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const r = await queryOne<any>(`SELECT * FROM mst_style_colour_map WHERE id = ? AND company_id = ?`, [id, cid]);
  if (!r) throw NotFound('Colour mapping not found');
  const revisions = await query<any>(`${MAP_SELECT} WHERE m.company_id = ? AND m.style_id = ? AND m.placement = ? AND m.buyer_color_id = ? ORDER BY m.revision_no DESC, m.id DESC`,
    [cid, r.style_id, r.placement, r.buyer_color_id]);
  const logs = revisions.length ? await query<any>(
    `SELECT l.*, u.full_name AS user_name FROM trx_style_colour_map_log l LEFT JOIN mst_user u ON u.id = l.user_id
      WHERE l.company_id = ? AND l.map_id IN (?) ORDER BY l.id DESC`, [cid, revisions.map((x) => x.id)]) : [];
  res.json({ data: { revisions, logs } });
}));

/** GET /colour-maps/cad/:cadId/validate — the CAD's marker colours against the approved mapping (what approval checks) */
colourMapRouter.get('/colour-maps/cad/:cadId/validate', requireAny('COLOUR_MAP.VIEW', 'PRODUCTION.VIEW'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const cadId = z.coerce.number().int().positive().parse(req.params.cadId);
  const cr = await queryOne<any>(`SELECT id, style_id, status, data_json FROM trx_cad_requirement WHERE id = ? AND company_id = ?`, [cadId, cid]);
  if (!cr) throw NotFound('CAD requirement not found');
  let dj: any = cr.data_json; try { while (typeof dj === 'string') dj = JSON.parse(dj); } catch { dj = {}; }
  const r = await resolveCadColours(cid, Number(cr.style_id), dj?.markers ?? []);
  res.json({ data: { ...r, ok: r.problems.length === 0, snapshot: dj?.colour_map_snapshot ?? null } });
}));
