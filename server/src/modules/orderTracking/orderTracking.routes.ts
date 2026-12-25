/**
 * Order Tracker (MIS): the portfolio of orders and the full trace of one order. The only thing written from here is who
 * an order is assigned to and who follows it.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { execute, query, queryOne, transaction, txExecute, txQuery } from '../../config/db.js';
import { audit } from '../../core/audit.js';
import { ah } from '../../core/asyncHandler.js';
import { BadRequest, NotFound } from '../../core/errors.js';
import { requirePermission } from '../../middleware/auth.js';
import { loadFacts } from './facts.js';
import { computeOrder, ymd } from './compute.js';

export const orderTrackingRouter = Router();

/** Invoice values, payments and export benefits need an export or accounts right. */
const canSeeMoney = (req: Request) => ['EXPORT.VIEW', 'ACCOUNTS.VIEW'].some((p) => req.user!.permissions.has(p));
const todayIst = () => ymd(new Date())!;

orderTrackingRouter.get('/', requirePermission('SALES_ORDER.VIEW'), ah(async (req, res) => {
  const facts = await loadFacts(req.user!.companyId, null);
  const today = todayIst();
  const money = canSeeMoney(req);
  res.json({ data: facts.map((f) => computeOrder(f, { today, money }).summary), meta: { today } });
}));

/** People of this company who can be put on an order. */
const COMPANY_USER = `u.is_deleted = 0 AND u.is_active = 1 AND (u.company_id = ? OR EXISTS (SELECT 1 FROM map_user_company m WHERE m.user_id = u.id AND m.company_id = ?))`;

orderTrackingRouter.get('/users', requirePermission('SALES_ORDER.UPDATE'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  res.json({ data: await query(`SELECT u.id, u.full_name FROM mst_user u WHERE ${COMPANY_USER} ORDER BY u.full_name`, [cid, cid]) });
}));

const followerSchema = z.object({ user_id: z.coerce.number().int().positive(), role: z.enum(['OWNER', 'FOLLOWER']) });

/** Assign an order (one person at a time) or add a follower. */
orderTrackingRouter.post('/:soId/people', requirePermission('SALES_ORDER.UPDATE'), ah(async (req, res) => {
  const cid = req.user!.companyId;
  const soId = Number(req.params.soId);
  const body = followerSchema.parse(req.body);
  if (!(await queryOne(`SELECT id FROM trx_sales_order WHERE id = ? AND company_id = ? AND is_deleted = 0`, [soId, cid]))) throw NotFound('Sales order not found');
  if (!(await queryOne(`SELECT u.id FROM mst_user u WHERE u.id = ? AND ${COMPANY_USER}`, [body.user_id, cid, cid]))) throw BadRequest('That user is not part of this company');
  await transaction(async (tx) => {
    // the order row lock keeps two people from assigning it at the same moment
    await txQuery(tx, `SELECT id FROM trx_sales_order WHERE id = ? FOR UPDATE`, [soId]);
    const live = await txQuery<{ user_id: number; role: string }>(tx, `SELECT user_id, role FROM trx_order_follower WHERE company_id = ? AND so_id = ? AND removed_at IS NULL`, [cid, soId]);
    if (live.some((r) => Number(r.user_id) === body.user_id && r.role === body.role)) return;
    if (body.role === 'OWNER') {
      await txExecute(tx, `UPDATE trx_order_follower SET removed_at = NOW(), removed_by = ? WHERE company_id = ? AND so_id = ? AND role = 'OWNER' AND removed_at IS NULL`, [req.user!.id, cid, soId]);
    }
    await txExecute(tx, `INSERT INTO trx_order_follower (company_id, so_id, user_id, role, added_by) VALUES (?,?,?,?,?)`, [cid, soId, body.user_id, body.role, req.user!.id]);
  });
  res.status(201).json({ data: { ok: true } });
}));

orderTrackingRouter.delete('/:soId/people/:id', requirePermission('SALES_ORDER.UPDATE'), ah(async (req, res) => {
  const out = await execute(`UPDATE trx_order_follower SET removed_at = NOW(), removed_by = ? WHERE id = ? AND so_id = ? AND company_id = ? AND removed_at IS NULL`,
    [req.user!.id, Number(req.params.id), Number(req.params.soId), req.user!.companyId]);
  if (!(out as any).affectedRows) throw NotFound('That person is not on this order');
  await audit(req, 'trx_order_follower', Number(req.params.id), 'UPDATE', undefined, { removed: true });
  res.json({ data: { ok: true } });
}));

orderTrackingRouter.get('/:soId', requirePermission('SALES_ORDER.VIEW'), ah(async (req, res) => {
  const id = Number(req.params.soId);
  const [facts] = id > 0 ? await loadFacts(req.user!.companyId, [id], true) : [];
  if (!facts) throw NotFound('Sales order not found');
  const today = todayIst();
  res.json({ data: computeOrder(facts, { today, money: canSeeMoney(req), detail: true }), meta: { today } });
}));
