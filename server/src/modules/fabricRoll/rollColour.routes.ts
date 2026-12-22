import { Router, type Request } from 'express';
import { z } from 'zod';
import { query, queryOne, transaction, txQuery, txQueryOne, txExecute, type Tx } from '../../config/db.js';
import { ah } from '../../core/asyncHandler.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { requireAny } from '../../middleware/auth.js';
import { audit } from '../../core/audit.js';
import { nextDocNumber } from '../../core/numbering.js';
import { fabricPlanColours } from '../production/layEngine.routes.js';
import { assertRollLive, isDeadRoll, LIVE_ROLL_SQL, n, r3, rollHistory, rollHolds } from './rollEngine.js';

/**
 * Correct roll colour (client 22-Dec-2026): a dyed roll that is in stock under the wrong colour name.
 *   GET  /inventory/fabric-rolls/:id/colour-info       the roll, colours to pick, other rolls of the same dyeing, history, what blocks it
 *   POST /inventory/fabric-rolls/colour-fixes          { roll_ids, new_colour, reason, checked } → posted, or waits for a supervisor
 *   GET  /inventory/fabric-rolls/colour-fixes          register (?status=PENDING_APPROVAL)
 *   POST /inventory/fabric-rolls/colour-fixes/:id/approve | /reject
 * Only the roll changes; the dyeing quotation, DC and receipt stay as they were entered.
 */
export const rollColourRouter = Router();
const VIEW = requireAny('INVENTORY.VIEW', 'PRODUCTION.VIEW', 'FABRIC_PROCESS.VIEW', 'PURCHASE.VIEW');
const EDIT = requireAny('INVENTORY.CREATE', 'PRODUCTION.CREATE', 'FABRIC_PROCESS.CREATE');
const APPROVE = requireAny('INVENTORY.ADJUST');
const BASE = '/inventory/fabric-rolls';
const EPS = 0.0005;
const canApprove = (req: Request) => !!req.user!.isSuperAdmin || req.user!.permissions.has('INVENTORY.ADJUST');
const idParam = (req: Request) => z.coerce.number().int().positive().parse(req.params.id);
const norm = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/** Why the colour of this roll cannot be changed now (empty = it can). Locks the roll's reservations. */
async function blockers(tx: Tx, roll: any, ignoreFix = 0): Promise<string[]> {
  if (isDeadRoll(roll.stock_status)) {
    try { await assertRollLive(tx, roll, 'corrected'); } catch (e) { return [(e as Error).message]; }
  }
  const out: string[] = [];
  const left = r3(n(roll.weight_kg) - n(roll.issued_kg));
  if (left <= EPS) out.push(`${roll.roll_no} has no KG in store`);
  else if (n(roll.issued_kg) > EPS) out.push(`${r3(roll.issued_kg)} KG of ${roll.roll_no} is already issued under the present colour — cut the ${left} KG left as its own piece, then correct that piece`);
  if (!roll.color_name && roll.process_state === 'GREY') out.push(`${roll.roll_no} is not dyed yet — its colour comes from the dyeing DC`);
  const h = await rollHolds(tx, Number(roll.id));
  if (h.lays.length) out.push(`${roll.roll_no} is reserved for lay ${h.lays.map((l) => l.lay_no).join(', ')} — release it from the lay first`);
  if (h.quotes.length) out.push(`${roll.roll_no} is held on process quotation ${h.quotes.map((x) => x.quotation_no).join(', ')} — remove it there first`);
  if (h.drafts.length) out.push(`${roll.roll_no} is on draft DC ${h.drafts.map((d) => d.fpo_no).join(', ')} — remove it there first`);
  const split = await txQueryOne<any>(tx, `SELECT split_no FROM trx_fabric_roll_split WHERE parent_roll_id = ? AND status = 'PENDING_APPROVAL' LIMIT 1`, [roll.id]);
  if (split) out.push(`${roll.roll_no} has cut ${split.split_no} waiting for approval`);
  const fix = await txQueryOne<any>(tx, `SELECT fix_no, new_color_name FROM trx_fabric_roll_colour_fix WHERE roll_id = ? AND status = 'PENDING_APPROVAL' AND id <> ? LIMIT 1`, [roll.id, ignoreFix]);
  if (fix) out.push(`${roll.roll_no} already has correction ${fix.fix_no} (${fix.new_color_name}) waiting for approval`);
  return out;
}

/** The colour as spelled in the colour master or the internal colour master. */
async function masterColour(tx: Tx, cid: number, name: string): Promise<string> {
  const rows = await txQuery<any>(tx, `SELECT color_name nm FROM mst_color WHERE company_id = ? AND is_active = 1 AND UPPER(TRIM(color_name)) = UPPER(?)
      UNION ALL SELECT colour_name FROM mst_internal_colour WHERE company_id = ? AND is_active = 1 AND UPPER(TRIM(colour_name)) = UPPER(?) LIMIT 1`, [cid, name.trim(), cid, name.trim()]);
  if (!rows[0]) throw BadRequest(`Colour "${name}" is not in the colour master`);
  if (String(rows[0].nm).length > 80) throw BadRequest('This colour name is too long for a roll (80 letters)');
  return rows[0].nm;
}

async function postFix(tx: Tx, req: Request, fix: any, roll: any) {
  await txExecute(tx, 'UPDATE trx_fabric_roll SET color_name = ?, shade = ? WHERE id = ?', [fix.new_color_name, fix.new_shade, roll.id]);
  // a label printed under the old colour is no longer valid
  await txExecute(tx, `UPDATE trx_fabric_roll_label SET status = 'VOID' WHERE roll_id = ? AND status = 'ACTIVE'`, [roll.id]);
  await rollHistory(tx, req.user!.companyId, req.user!.id, { roll_id: Number(roll.id), roll_no: roll.roll_no, event: 'COLOUR_FIX', ref_type: 'ROLL_COLOUR_FIX', ref_id: fix.id, ref_no: fix.fix_no,
    from: roll.color_name ?? '(no colour)', to: fix.new_color_name, qty: r3(n(roll.weight_kg) - n(roll.issued_kg)), so_id: roll.so_id, remarks: fix.reason });
}

rollColourRouter.get(`${BASE}/:id/colour-info`, VIEW, ah(async (req, res) => {
  const cid = req.user!.companyId; const id = idParam(req);
  const roll = await queryOne<any>(`SELECT fr.id, fr.roll_no, fr.fabric_id, fr.so_id, fr.color_name, fr.shade, fr.lot_no, fr.process_state, fr.stock_status, fr.qc_status, fr.weight_kg, fr.issued_kg,
        fr.source_fpo_id, fr.grn_id, ROUND(fr.weight_kg - fr.issued_kg, 3) balance_kg, fb.fabric_name, COALESCE(NULLIF(so.io_no, ''), so.so_no) job_no, so.io_no, so.so_no, o.fpo_no, g.grn_no
       FROM trx_fabric_roll fr LEFT JOIN mst_fabric fb ON fb.id = fr.fabric_id LEFT JOIN trx_sales_order so ON so.id = fr.so_id
       LEFT JOIN trx_fabric_process_order o ON o.id = fr.source_fpo_id LEFT JOIN trx_grn g ON g.id = fr.grn_id WHERE fr.id = ? AND fr.company_id = ?`, [id, cid]);
  if (!roll) throw NotFound('Roll not found');
  const [siblings, orderColours, master, history] = [
    await query<any>(`SELECT fr.id, fr.roll_no, fr.color_name, ROUND(fr.weight_kg - fr.issued_kg, 3) balance_kg FROM trx_fabric_roll fr
        WHERE fr.company_id = ? AND fr.id <> ? AND fr.fabric_id = ? AND fr.so_id <=> ? AND fr.color_name <=> ? AND ${roll.source_fpo_id ? 'fr.source_fpo_id = ?' : 'fr.source_fpo_id IS NULL AND fr.grn_id = ?'}
          AND ${LIVE_ROLL_SQL()} AND fr.weight_kg - fr.issued_kg > 0.0005 ORDER BY fr.id LIMIT 100`,
    [cid, id, roll.fabric_id, roll.so_id, roll.color_name, roll.source_fpo_id ?? roll.grn_id]),
    roll.so_id ? await query<any>(`SELECT DISTINCT c.color_name FROM trx_sales_order_line l LEFT JOIN trx_sales_order_sku q ON q.so_line_id = l.id LEFT JOIN mst_style_sku k ON k.id = q.sku_id
        JOIN mst_color c ON c.id = COALESCE(k.color_id, l.color_id) WHERE l.so_id = ? ORDER BY c.color_name`, [roll.so_id]) : [],
    await query<any>(`SELECT color_name FROM mst_color WHERE company_id = ? AND is_active = 1 UNION SELECT colour_name FROM mst_internal_colour WHERE company_id = ? AND is_active = 1 AND CHAR_LENGTH(colour_name) <= 80 ORDER BY 1`, [cid, cid]),
    await query<any>(`SELECT f.*, ur.full_name requested_by_name, ua.full_name approved_by_name FROM trx_fabric_roll_colour_fix f LEFT JOIN mst_user ur ON ur.id = f.requested_by
        LEFT JOIN mst_user ua ON ua.id = f.approved_by WHERE f.roll_id = ? AND f.company_id = ? ORDER BY f.id DESC`, [id, cid]),
  ];
  const problems = await transaction((tx) => blockers(tx, roll));
  const cad = roll.so_id ? await fabricPlanColours(cid, [roll.io_no, roll.so_no], Number(roll.so_id), Number(roll.fabric_id), roll.fabric_name) : null;
  res.json({ data: { roll, siblings, problems, history, cad, order_colours: orderColours.map((c) => c.color_name), colours: master.map((c) => c.color_name), needs_approval: !canApprove(req) } });
}));

rollColourRouter.post(`${BASE}/colour-fixes`, EDIT, ah(async (req, res) => {
  const cid = req.user!.companyId;
  const b = z.object({
    roll_ids: z.array(z.coerce.number().int().positive()).min(1, 'Pick the roll').max(100),
    new_colour: z.string().trim().min(1, 'Pick the right colour').max(120),
    reason: z.string().trim().min(3, 'Give the reason').max(255),
    checked: z.literal(true, { message: 'Check the cloth first and tick the box' }),
  }).parse(req.body ?? {});
  const post = canApprove(req);
  const out = await transaction(async (tx) => {
    const colour = await masterColour(tx, cid, b.new_colour);
    const ids = [...new Set(b.roll_ids)].sort((a, z2) => a - z2);
    const rolls = await txQuery<any>(tx, 'SELECT * FROM trx_fabric_roll WHERE company_id = ? AND id IN (?) ORDER BY id FOR UPDATE', [cid, ids]);
    if (rolls.length !== ids.length) throw NotFound('A roll was not found');
    const problems: string[] = [];
    for (const r of rolls) {
      if (norm(r.color_name) === norm(colour)) problems.push(`${r.roll_no} is already ${r.color_name}`);
      problems.push(...await blockers(tx, r));
    }
    if (problems.length) throw BadRequest(problems.join('; '));
    const made: { id: number; fix_no: string; roll_id: number; roll_no: string; from: string | null; to: string }[] = [];
    for (const r of rolls) {
      // the shade repeats the colour on rolls that came from dyeing; a real shade / lot remark stays
      const shade = !norm(r.shade) || norm(r.shade) === norm(r.color_name) || norm(r.shade) === norm(r.color_name).slice(0, 50).trim() ? colour.slice(0, 50) : r.shade;
      const fixNo = await nextDocNumber(tx, cid, 'ROLL_COLOUR_FIX');
      const ins = await txExecute(tx, `INSERT INTO trx_fabric_roll_colour_fix (company_id, fix_no, roll_id, roll_no, qty_kg, old_color_name, new_color_name, old_shade, new_shade, reason, status, requested_by, approved_by, approved_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,${post ? 'NOW()' : 'NULL'})`,
      [cid, fixNo, r.id, r.roll_no, r3(n(r.weight_kg) - n(r.issued_kg)), r.color_name, colour, r.shade, shade, b.reason, post ? 'POSTED' : 'PENDING_APPROVAL', req.user!.id, post ? req.user!.id : null]);
      const fix = { id: Number(ins.insertId), fix_no: fixNo, new_color_name: colour, new_shade: shade, reason: b.reason };
      if (post) await postFix(tx, req, fix, r);
      else await rollHistory(tx, cid, req.user!.id, { roll_id: Number(r.id), roll_no: r.roll_no, event: 'COLOUR_FIX_REQUEST', ref_type: 'ROLL_COLOUR_FIX', ref_id: fix.id, ref_no: fixNo,
        from: r.color_name ?? '(no colour)', to: colour, qty: r3(n(r.weight_kg) - n(r.issued_kg)), so_id: r.so_id, remarks: `Waiting for approval — ${b.reason}` });
      await audit(req, 'trx_fabric_roll_colour_fix', fix.id, 'INSERT', { color_name: r.color_name, shade: r.shade }, { roll_no: r.roll_no, color_name: colour, shade, reason: b.reason, status: post ? 'POSTED' : 'PENDING_APPROVAL' }, tx);
      made.push({ id: fix.id, fix_no: fixNo, roll_id: Number(r.id), roll_no: r.roll_no, from: r.color_name, to: colour });
    }
    return made;
  });
  const names = out.map((o) => o.roll_no).join(', ');
  res.status(201).json({ data: { status: post ? 'POSTED' : 'PENDING_APPROVAL', fixes: out },
    message: post ? `${names}: colour is now ${out[0].to}. Print a new label.` : `${names}: change to ${out[0].to} waits for the store supervisor's approval` });
}));

rollColourRouter.get(`${BASE}/colour-fixes`, VIEW, ah(async (req, res) => {
  const f = z.object({ status: z.enum(['PENDING_APPROVAL', 'POSTED', 'REJECTED']).optional() }).parse(req.query);
  res.json({ data: await query<any>(`SELECT f.*, fb.fabric_name, COALESCE(NULLIF(so.io_no, ''), so.so_no) job_no, ur.full_name requested_by_name, ua.full_name approved_by_name
      FROM trx_fabric_roll_colour_fix f JOIN trx_fabric_roll fr ON fr.id = f.roll_id LEFT JOIN mst_fabric fb ON fb.id = fr.fabric_id LEFT JOIN trx_sales_order so ON so.id = fr.so_id
      LEFT JOIN mst_user ur ON ur.id = f.requested_by LEFT JOIN mst_user ua ON ua.id = f.approved_by
     WHERE f.company_id = ? ${f.status ? 'AND f.status = ?' : ''} ORDER BY f.id DESC LIMIT 1000`, [req.user!.companyId, ...(f.status ? [f.status] : [])]) });
}));

async function pendingFix(tx: Tx, cid: number, id: number) {
  const fix = await txQueryOne<any>(tx, 'SELECT * FROM trx_fabric_roll_colour_fix WHERE id = ? AND company_id = ? FOR UPDATE', [id, cid]);
  if (!fix) throw NotFound('Colour correction not found');
  if (fix.status !== 'PENDING_APPROVAL') throw BadRequest(`${fix.fix_no} is already ${fix.status === 'POSTED' ? 'approved' : 'rejected'}`);
  const roll = await txQueryOne<any>(tx, 'SELECT * FROM trx_fabric_roll WHERE id = ? FOR UPDATE', [fix.roll_id]);
  return { fix, roll };
}

rollColourRouter.post(`${BASE}/colour-fixes/:id/approve`, APPROVE, ah(async (req, res) => {
  const fix = await transaction(async (tx) => {
    const { fix, roll } = await pendingFix(tx, req.user!.companyId, idParam(req));
    // the roll may have been cut, reserved or issued since the request
    const problems = await blockers(tx, roll, Number(fix.id));
    if (norm(roll.color_name) !== norm(fix.old_color_name)) problems.push(`${roll.roll_no} is now ${roll.color_name} — reject this request`);
    if (problems.length) throw BadRequest(problems.join('; '));
    await txExecute(tx, `UPDATE trx_fabric_roll_colour_fix SET status = 'POSTED', approved_by = ?, approved_at = NOW() WHERE id = ?`, [req.user!.id, fix.id]);
    await postFix(tx, req, fix, roll);
    await audit(req, 'trx_fabric_roll_colour_fix', Number(fix.id), 'UPDATE', { color_name: roll.color_name, shade: roll.shade }, { action: 'APPROVE', color_name: fix.new_color_name, shade: fix.new_shade }, tx);
    return fix;
  });
  res.json({ message: `${fix.fix_no} approved: ${fix.roll_no} is now ${fix.new_color_name}. Print a new label.` });
}));

rollColourRouter.post(`${BASE}/colour-fixes/:id/reject`, APPROVE, ah(async (req, res) => {
  const remarks = z.string().trim().min(3, 'Give the reason').max(255).parse(req.body?.remarks);
  const fix = await transaction(async (tx) => {
    const { fix, roll } = await pendingFix(tx, req.user!.companyId, idParam(req));
    await txExecute(tx, `UPDATE trx_fabric_roll_colour_fix SET status = 'REJECTED', approved_by = ?, approved_at = NOW(), approval_remarks = ? WHERE id = ?`, [req.user!.id, remarks, fix.id]);
    await rollHistory(tx, req.user!.companyId, req.user!.id, { roll_id: Number(roll.id), roll_no: roll.roll_no, event: 'COLOUR_FIX_REJECTED', ref_type: 'ROLL_COLOUR_FIX', ref_id: Number(fix.id), ref_no: fix.fix_no,
      qty: r3(n(roll.weight_kg) - n(roll.issued_kg)), so_id: roll.so_id, remarks });
    await audit(req, 'trx_fabric_roll_colour_fix', Number(fix.id), 'UPDATE', undefined, { action: 'REJECT', remarks }, tx);
    return fix;
  });
  res.json({ message: `${fix.fix_no} rejected — ${fix.roll_no} stays ${fix.old_color_name ?? 'without a colour'}` });
}));
