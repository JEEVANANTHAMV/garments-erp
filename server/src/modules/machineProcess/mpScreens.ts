import { Router } from 'express';
import { z } from 'zod';
import { query, queryOne, transaction, txQueryOne, txExecute } from '../../config/db.js';
import { ah } from '../../core/asyncHandler.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { requirePermission, requireAny } from '../../middleware/auth.js';
import { audit } from '../../core/audit.js';
import { nextDocNumber } from '../../core/numbering.js';
import { s } from '../resources/schemas.js';
import { r2, r4 } from './mpCalc.js';
import { n } from './mpShared.js';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/**
 * Printing Screen Making, Polyester Mesh Roll Tracking & Screen Costing
 * (C-ONE ERP Screen Making & Mesh Management Integrated SRS Addendum).
 */
export function mountScreens(router: Router) {
  const P = (v: string) => `PRINTING.${v}`;

  // ================================================================= polyester mesh rolls
  const meshSchema = z.object({
    trim_id: s.id(),
    mesh_count: s.strReq(40),
    width_mtr: z.coerce.number().positive().max(20).default(1),
    roll_no: s.nullableStr(60),
    lot_no: s.nullableStr(60),
    supplier_name: s.nullableStr(150),
    grn_no: s.nullableStr(40),
    received_mtr: z.coerce.number().positive().max(100000),
    rate_per_mtr: z.coerce.number().min(0).max(1e7).default(0),
    qc_status: z.enum(['PENDING', 'ACCEPTED', 'REJECTED', 'HOLD']).default('ACCEPTED'),
    location_bin: s.nullableStr(60),
  });

  router.get('/mesh-rolls', requirePermission(P('VIEW')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const where = ['r.company_id = ?'];
    const params: unknown[] = [cid];
    if (req.query.status) { where.push('r.status = ?'); params.push(String(req.query.status)); }
    if (req.query.mesh_count) { where.push('r.mesh_count = ?'); params.push(String(req.query.mesh_count)); }
    if (req.query.q) {
      where.push('(r.roll_no LIKE ? OR r.lot_no LIKE ? OR r.mesh_count LIKE ?)');
      params.push(`%${req.query.q}%`, `%${req.query.q}%`, `%${req.query.q}%`);
    }
    const rows = await query(
      `SELECT r.*, t.trim_code, t.trim_name, p.roll_no AS parent_roll_no
         FROM trx_prt_mesh_roll r
         LEFT JOIN mst_trim t ON t.id = r.trim_id
         LEFT JOIN trx_prt_mesh_roll p ON p.id = r.parent_roll_id
        WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 500`, params);
    res.json({ data: rows });
  }));

  router.post('/mesh-rolls', requirePermission(P('MASTER')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const b = meshSchema.parse(req.body);
    const id = await transaction(async (tx) => {
      const rollNo = b.roll_no || `MSH-${Date.now().toString().slice(-6)}`;
      const dup = await txQueryOne(tx, `SELECT id FROM trx_prt_mesh_roll WHERE company_id = ? AND roll_no = ?`, [cid, rollNo]);
      if (dup) throw BadRequest(`Mesh roll ${rollNo} already exists`);
      const r = await txExecute(tx,
        `INSERT INTO trx_prt_mesh_roll
           (company_id, trim_id, mesh_count, width_mtr, roll_no, lot_no, supplier_name, grn_no, received_mtr, balance_mtr, rate_per_mtr, qc_status, status, location_bin, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [cid, b.trim_id ?? null, b.mesh_count, b.width_mtr, rollNo, b.lot_no ?? null, b.supplier_name ?? null, b.grn_no ?? null,
         b.received_mtr, b.received_mtr, b.rate_per_mtr, b.qc_status, b.qc_status === 'REJECTED' ? 'REJECTED' : 'AVAILABLE', b.location_bin ?? null, req.user!.id]);
      await txExecute(tx,
        `INSERT INTO trx_prt_mesh_txn (company_id, mesh_roll_id, txn_type, cut_length_mtr, cut_width_mtr, cost_amount, remarks, created_by)
         VALUES (?,?,?,?,?,?,?,?)`,
        [cid, r.insertId, 'RECEIPT', b.received_mtr, b.width_mtr, r2(b.received_mtr * b.rate_per_mtr), b.grn_no ? `GRN ${b.grn_no}` : 'Opening / receipt', req.user!.id]);
      await audit(req, 'trx_prt_mesh_roll', r.insertId, 'INSERT', undefined, { ...b, roll_no: rollNo }, tx);
      return r.insertId;
    });
    res.status(201).json({ data: await queryOne(`SELECT * FROM trx_prt_mesh_roll WHERE id = ?`, [id]) });
  }));

  /** Cut mesh from a roll for Screen Making; optional remnant roll creation with parent-child genealogy. */
  router.post('/mesh-rolls/:id/cut', requirePermission(P('MATERIAL')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const rollId = Number(req.params.id);
    const b = z.object({
      cut_length_mtr: z.coerce.number().positive().max(10000),
      wastage_mtr: z.coerce.number().min(0).max(1000).default(0),
      create_remnant_roll: z.boolean().default(false),
      screen_id: s.id(),
      job_id: s.id(),
      remarks: s.nullableStr(255),
    }).parse(req.body);
    const result = await transaction(async (tx) => {
      const roll = await txQueryOne<any>(tx, `SELECT * FROM trx_prt_mesh_roll WHERE id = ? AND company_id = ? FOR UPDATE`, [rollId, cid]);
      if (!roll) throw NotFound('Mesh roll not found');
      if (roll.qc_status !== 'ACCEPTED') throw BadRequest(`Mesh roll ${roll.roll_no} QC is ${roll.qc_status}`);
      const totalUsed = r4(b.cut_length_mtr + b.wastage_mtr);
      if (totalUsed > n(roll.balance_mtr) + 0.0005) throw BadRequest(`Only ${roll.balance_mtr} MTR available on ${roll.roll_no}`);
      const newBal = r4(Math.max(0, n(roll.balance_mtr) - totalUsed));
      let remnantId: number | null = null;
      let parentBal = newBal;
      if (b.create_remnant_roll && newBal > 0.001) {
        const remNo = `${roll.roll_no}-R${Date.now().toString().slice(-3)}`;
        const rem = await txExecute(tx,
          `INSERT INTO trx_prt_mesh_roll
             (company_id, trim_id, mesh_count, width_mtr, roll_no, lot_no, supplier_name, grn_no, received_mtr, balance_mtr, rate_per_mtr, parent_roll_id, qc_status, status, location_bin, created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [cid, roll.trim_id, roll.mesh_count, roll.width_mtr, remNo, roll.lot_no, roll.supplier_name, roll.grn_no, newBal, newBal, roll.rate_per_mtr, roll.id, 'ACCEPTED', 'AVAILABLE', roll.location_bin, req.user!.id]);
        remnantId = rem.insertId;
        parentBal = 0; // balance moved to remnant child roll so stock is never double-counted
      }
      await txExecute(tx, `UPDATE trx_prt_mesh_roll SET balance_mtr = ?, status = ? WHERE id = ?`,
        [parentBal, parentBal <= 0.001 ? 'EXHAUSTED' : 'PARTIAL', roll.id]);
      const cost = r2(totalUsed * n(roll.rate_per_mtr));
      await txExecute(tx,
        `INSERT INTO trx_prt_mesh_txn (company_id, mesh_roll_id, txn_type, screen_id, job_id, cut_length_mtr, cut_width_mtr, wastage_mtr, cost_amount, remarks, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [cid, roll.id, 'CUT_ISSUE', b.screen_id ?? null, b.job_id ?? null, b.cut_length_mtr, roll.width_mtr, b.wastage_mtr, cost, b.remarks ?? null, req.user!.id]);
      return { roll_id: roll.id, consumed_mtr: totalUsed, cost, remnant_roll_id: remnantId };
    });
    res.json({ data: result });
  }));

  // ================================================================= screen register & making
  const screenSchema = z.object({
    screen_no: s.nullableStr(60),
    design_id: s.id(),
    color_name: s.nullableStr(80),
    special_effect: s.nullableStr(80),
    mesh_count: s.nullableStr(40),
    frame_id: s.nullableStr(60),
    frame_size: s.nullableStr(60),
    mesh_roll_id: s.id(),
    mesh_consumed_mtr: z.coerce.number().min(0).max(1000).default(0),
    mesh_wastage_mtr: z.coerce.number().min(0).max(1000).default(0),
    mesh_cost: z.coerce.number().min(0).max(1e7).optional(),
    chemical_cost: z.coerce.number().min(0).max(1e7).default(0),
    labour_cost: z.coerce.number().min(0).max(1e7).default(0),
    cost_policy: z.enum(['FULL_FIRST_JOB', 'AMORTIZED']).default('FULL_FIRST_JOB'),
    expected_uses: z.coerce.number().int().min(1).max(10000).default(1),
    qc_status: z.enum(['PENDING', 'PASS', 'REWORK', 'REJECT']).default('PASS'),
    remarks: s.nullableStr(500),
  });

  router.get('/screens', requirePermission(P('VIEW')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const where = ['s.company_id = ?'];
    const params: unknown[] = [cid];
    if (req.query.design_id) { where.push('s.design_id = ?'); params.push(Number(req.query.design_id)); }
    if (req.query.status) { where.push('s.status = ?'); params.push(String(req.query.status)); }
    if (req.query.q) {
      where.push('(s.screen_no LIKE ? OR s.color_name LIKE ? OR d.design_code LIKE ?)');
      params.push(`%${req.query.q}%`, `%${req.query.q}%`, `%${req.query.q}%`);
    }
    const rows = await query(
      `SELECT s.*, d.design_code, d.design_name, mr.roll_no AS mesh_roll_no, j.job_no AS last_job_no
         FROM mst_prt_screen s
         LEFT JOIN mst_mp_design d ON d.id = s.design_id
         LEFT JOIN trx_prt_mesh_roll mr ON mr.id = s.mesh_roll_id
         LEFT JOIN trx_mp_job j ON j.id = s.last_job_id
        WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 500`, params);
    res.json({ data: rows });
  }));

  router.post('/screens', requirePermission(P('MASTER')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const b = screenSchema.parse(req.body);
    const id = await transaction(async (tx) => {
      const no = b.screen_no || `SCR-${Date.now().toString().slice(-6)}`;
      const dup = await txQueryOne(tx, `SELECT id FROM mst_prt_screen WHERE company_id = ? AND screen_no = ?`, [cid, no]);
      if (dup) throw BadRequest(`Screen ${no} already exists`);
      let meshCost = b.mesh_cost ?? 0;
      let meshCount = b.mesh_count ?? null;
      if (b.mesh_roll_id && b.mesh_consumed_mtr > 0) {
        const mr = await txQueryOne<any>(tx, `SELECT * FROM trx_prt_mesh_roll WHERE id = ? AND company_id = ? FOR UPDATE`, [b.mesh_roll_id, cid]);
        if (!mr) throw NotFound('Mesh roll not found');
        const totalNeed = r4(b.mesh_consumed_mtr + b.mesh_wastage_mtr);
        if (totalNeed > n(mr.balance_mtr) + 0.0005) throw BadRequest(`Only ${mr.balance_mtr} MTR left on mesh roll ${mr.roll_no}`);
        const newBal = r4(Math.max(0, n(mr.balance_mtr) - totalNeed));
        await txExecute(tx, `UPDATE trx_prt_mesh_roll SET balance_mtr = ?, status = ? WHERE id = ?`, [newBal, newBal <= 0.001 ? 'EXHAUSTED' : 'PARTIAL', mr.id]);
        if (b.mesh_cost == null) meshCost = r2(totalNeed * n(mr.rate_per_mtr));
        if (!meshCount) meshCount = mr.mesh_count;
      }
      const totalMaking = r2(meshCost + b.chemical_cost + b.labour_cost);
      const r = await txExecute(tx,
        `INSERT INTO mst_prt_screen
           (company_id, screen_no, design_id, color_name, special_effect, mesh_count, frame_id, frame_size, mesh_roll_id,
            mesh_consumed_mtr, mesh_cost, chemical_cost, labour_cost, total_making_cost, cost_policy, expected_uses, qc_status, status, remarks, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [cid, no, b.design_id ?? null, b.color_name ?? null, b.special_effect ?? null, meshCount, b.frame_id ?? null, b.frame_size ?? null,
         b.mesh_roll_id ?? null, b.mesh_consumed_mtr, meshCost, b.chemical_cost, b.labour_cost, totalMaking,
         b.cost_policy, b.expected_uses, b.qc_status, b.qc_status === 'REJECT' ? 'SCRAPPED' : 'AVAILABLE', b.remarks ?? null, req.user!.id]);
      if (b.mesh_roll_id && b.mesh_consumed_mtr > 0) {
        await txExecute(tx,
          `INSERT INTO trx_prt_mesh_txn (company_id, mesh_roll_id, txn_type, screen_id, cut_length_mtr, wastage_mtr, cost_amount, remarks, created_by)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [cid, b.mesh_roll_id, 'CUT_ISSUE', r.insertId, b.mesh_consumed_mtr, b.mesh_wastage_mtr, meshCost, `Screen ${no}`, req.user!.id]);
      }
      await audit(req, 'mst_prt_screen', r.insertId, 'INSERT', undefined, { ...b, screen_no: no, total_making_cost: totalMaking }, tx);
      return r.insertId;
    });
    res.status(201).json({ data: await queryOne(`SELECT * FROM mst_prt_screen WHERE id = ?`, [id]) });
  }));

  router.post('/screens/:id/qc', requireAny(P('MASTER'), P('APPROVE')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const id = Number(req.params.id);
    const b = z.object({ qc_status: z.enum(['PASS', 'REWORK', 'REJECT']), remarks: s.nullableStr(500) }).parse(req.body);
    const scr = await queryOne<any>(`SELECT * FROM mst_prt_screen WHERE id = ? AND company_id = ?`, [id, cid]);
    if (!scr) throw NotFound('Screen not found');
    await queryOne(`UPDATE mst_prt_screen SET qc_status = ?, status = ?, remarks = COALESCE(?, remarks) WHERE id = ?`,
      [b.qc_status, b.qc_status === 'REJECT' ? 'SCRAPPED' : scr.status, b.remarks ?? null, id]);
    res.json({ data: await queryOne(`SELECT * FROM mst_prt_screen WHERE id = ?`, [id]) });
  }));

  // ================================================================= screen issue / return / cost allocation
  router.get('/screen-issues', requirePermission(P('VIEW')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const where = ['si.company_id = ?'];
    const params: unknown[] = [cid];
    if (req.query.job_id) { where.push('si.job_id = ?'); params.push(Number(req.query.job_id)); }
    const rows = await query(
      `SELECT si.*, s.screen_no, s.color_name, s.mesh_count, s.frame_size, s.total_making_cost, s.cost_policy, s.status AS screen_status,
              j.job_no, j.io_no
         FROM trx_prt_screen_issue si
         JOIN mst_prt_screen s ON s.id = si.screen_id
         JOIN trx_mp_job j ON j.id = si.job_id
        WHERE ${where.join(' AND ')} ORDER BY si.id DESC LIMIT 500`, params);
    res.json({ data: rows });
  }));

  router.post('/screen-issues', requirePermission(P('MATERIAL')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const b = z.object({ job_id: s.idReq(), screen_id: s.idReq(), issue_date: dateStr, remarks: s.nullableStr(255) }).parse(req.body);
    const id = await transaction(async (tx) => {
      const job = await txQueryOne<any>(tx, `SELECT * FROM trx_mp_job WHERE id = ? AND company_id = ? AND process_kind = 'PRINTING'`, [b.job_id, cid]);
      if (!job) throw NotFound('Printing job not found');
      const scr = await txQueryOne<any>(tx, `SELECT * FROM mst_prt_screen WHERE id = ? AND company_id = ? FOR UPDATE`, [b.screen_id, cid]);
      if (!scr) throw NotFound('Screen not found');
      if (scr.qc_status !== 'PASS') throw BadRequest(`Screen ${scr.screen_no} QC is ${scr.qc_status} — only PASS screens can be issued`);
      if (!['AVAILABLE', 'RETURNED'].includes(scr.status)) throw BadRequest(`Screen ${scr.screen_no} is currently ${scr.status}`);
      // Compute allocated cost: FULL_FIRST_JOB charges full cost on first issue (usage_count === 0), else 0; AMORTIZED divides by expected_uses
      const allocated = scr.cost_policy === 'AMORTIZED'
        ? r2(n(scr.total_making_cost) / Math.max(1, n(scr.expected_uses)))
        : (n(scr.usage_count) === 0 ? r2(n(scr.total_making_cost)) : 0);
      const issueNo = await nextDocNumber(tx, cid, 'PRT_MAT').catch(() => `SI-${Date.now().toString().slice(-6)}`);
      const r = await txExecute(tx,
        `INSERT INTO trx_prt_screen_issue (company_id, issue_no, job_id, screen_id, issue_date, issued_by, allocated_cost, remarks)
         VALUES (?,?,?,?,?,?,?,?)`,
        [cid, `${issueNo}-S${scr.id}`, b.job_id, b.screen_id, b.issue_date, req.user!.id, allocated, b.remarks ?? null]);
      await txExecute(tx, `UPDATE mst_prt_screen SET status = 'ISSUED', usage_count = usage_count + 1, last_job_id = ? WHERE id = ?`, [b.job_id, b.screen_id]);
      await audit(req, 'trx_prt_screen_issue', r.insertId, 'INSERT', undefined, { ...b, allocated_cost: allocated }, tx);
      return r.insertId;
    });
    res.status(201).json({ data: await queryOne(`SELECT * FROM trx_prt_screen_issue WHERE id = ?`, [id]) });
  }));

  router.post('/screen-issues/:id/return', requirePermission(P('MATERIAL')), ah(async (req, res) => {
    const cid = req.user!.companyId;
    const id = Number(req.params.id);
    const b = z.object({
      return_date: dateStr,
      return_outcome: z.enum(['REUSABLE_CLEAN', 'NEEDS_CLEANING', 'RECLAIM', 'REPAIR_REMESH', 'DAMAGED']),
      reclaim_cost: z.coerce.number().min(0).max(1e7).default(0),
      remarks: s.nullableStr(255),
    }).parse(req.body);
    await transaction(async (tx) => {
      const si = await txQueryOne<any>(tx, `SELECT * FROM trx_prt_screen_issue WHERE id = ? AND company_id = ? FOR UPDATE`, [id, cid]);
      if (!si) throw NotFound('Screen issue not found');
      if (si.return_date) throw BadRequest('Screen already returned');
      const nextStatus = b.return_outcome === 'REUSABLE_CLEAN' ? 'AVAILABLE'
        : b.return_outcome === 'DAMAGED' ? 'DAMAGED'
        : b.return_outcome === 'RECLAIM' || b.return_outcome === 'REPAIR_REMESH' ? 'RECLAIM' : 'RETURNED';
      await txExecute(tx,
        `UPDATE trx_prt_screen_issue SET return_date = ?, return_outcome = ?, reclaim_cost = ?, remarks = COALESCE(?, remarks) WHERE id = ?`,
        [b.return_date, b.return_outcome, b.reclaim_cost, b.remarks ?? null, id]);
      await txExecute(tx, `UPDATE mst_prt_screen SET status = ? WHERE id = ?`, [nextStatus, si.screen_id]);
    });
    res.json({ data: await queryOne(`SELECT * FROM trx_prt_screen_issue WHERE id = ?`, [id]) });
  }));
}
