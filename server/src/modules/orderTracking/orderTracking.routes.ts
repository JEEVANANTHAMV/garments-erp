/**
 * Order Tracker (MIS): the portfolio of orders and the full trace of one order. Read only.
 */
import { Router, type Request } from 'express';
import { ah } from '../../core/asyncHandler.js';
import { NotFound } from '../../core/errors.js';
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

orderTrackingRouter.get('/:soId', requirePermission('SALES_ORDER.VIEW'), ah(async (req, res) => {
  const id = Number(req.params.soId);
  const [facts] = id > 0 ? await loadFacts(req.user!.companyId, [id], true) : [];
  if (!facts) throw NotFound('Sales order not found');
  const today = todayIst();
  res.json({ data: computeOrder(facts, { today, money: canSeeMoney(req), detail: true }), meta: { today } });
}));
