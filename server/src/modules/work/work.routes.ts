/**
 * Work planner: a user's own and department work, status updates, assignment and department setup.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { query, transaction, txExecute, txQueryOne } from '../../config/db.js';
import { ah } from '../../core/asyncHandler.js';
import { BadRequest, Forbidden, NotFound } from '../../core/errors.js';
import { ymd } from '../orderTracking/compute.js';
import { DEPARTMENTS, loadMembers, viewer, type Viewer } from './departments.js';
import { loadTasks, type Task } from './tasks.js';

export const workRouter = Router();
const today = () => ymd(new Date())!;

/**
 * Own assignments; unassigned work of my departments; everything in departments I manage. Approvals only for those who
 * may approve. Finished work is personal unless I manage the department.
 */
function visible(t: Task, me: Viewer): boolean {
  if (me.all) return true;
  const mine = t.assignee_id === me.id;
  if (t.approve_with && !me.can(t.approve_with)) return false;
  if (me.manages.includes(t.dept)) return true;
  if (t.status === 'COMPLETED') return mine || t.done_by.includes(me.name);
  if (mine) return true;
  return me.departments.includes(t.dept) && !t.assignee_id;
}

/** What the signed-in user may do with a task. */
function rights(t: Task, me: Viewer) {
  const lead = me.manages.includes(t.dept);
  const own = lead || t.assignee_id === me.id || (me.departments.includes(t.dept) && !t.assignee_id);
  return {
    update: t.kind !== 'APPROVAL' && t.status !== 'COMPLETED' && own,
    confirm: t.kind !== 'APPROVAL' && t.status === 'PENDING_APPROVAL' && t.kind !== 'PLAN' && t.kind !== 'QUALITY' && lead,
    assign: t.kind !== 'APPROVAL' && lead,
  };
}

/** A link is given only to someone who can open the screen. */
const present = (t: Task, me: Viewer) => ({
  ...t, done_by: undefined, approve_with: undefined, need: undefined,
  link: t.link && (!t.need || me.can(t.need)) ? t.link : null,
  order_link: t.order_id && me.can('SALES_ORDER.VIEW') ? `/order-tracker/${t.order_id}` : null,
  can: rights(t, me),
});

async function context(req: Request) {
  const members = await loadMembers(req.user!.companyId);
  return { members, me: viewer(req.user!, members) };
}

workRouter.get('/', ah(async (req, res) => {
  const [{ members, me }, tasks] = await Promise.all([context(req), loadTasks(req.user!.companyId, today())]);
  const mine = tasks.filter((t) => visible(t, me));
  // workload of the departments I manage, person by person
  const team = me.manages.length ? me.manages.flatMap((dept) => {
    const rows = tasks.filter((t) => t.dept === dept);
    const people = members.filter((m) => m.departments.includes(dept));
    if (!rows.length && !people.length) return [];
    const count = (list: Task[]) => ({
      open: list.filter((t) => t.status !== 'COMPLETED').length, in_progress: list.filter((t) => t.status === 'IN_PROGRESS').length,
      overdue: list.filter((t) => t.overdue).length, completed: list.filter((t) => t.status === 'COMPLETED').length,
    });
    return [{
      department: dept, ...count(rows), unassigned: rows.filter((t) => t.status !== 'COMPLETED' && !t.assignee_id).length,
      people: people.map((p) => ({ user_id: p.user_id, name: p.name, ...count(rows.filter((t) => t.assignee_id === p.user_id || (t.status === 'COMPLETED' && t.done_by.includes(p.name)))) })),
    }];
  }) : [];
  res.json({
    data: {
      me: { id: me.id, name: me.name, all: me.all, departments: me.departments, manages: me.manages },
      tasks: mine.map((t) => present(t, me)), team,
    },
    meta: { today: today() },
  });
}));

/** The task as it stands now, only if this user may see it. */
async function find(req: Request, key: string) {
  const { members, me } = await context(req);
  const order = key.match(/^so:(\d+):/);
  const tasks = await loadTasks(req.user!.companyId, today(), order ? [Number(order[1])] : null);
  const t = tasks.find((x) => x.key === key);
  if (!t || !visible(t, me)) throw NotFound('That task is not on your list any more');
  return { t, me, members };
}

const keySchema = z.string().max(80);
const statusSchema = z.object({ key: keySchema, status: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'ON_HOLD', 'DONE']), note: z.string().trim().max(500).optional() });

workRouter.post('/status', ah(async (req, res) => {
  const body = statusSchema.parse(req.body);
  const cid = req.user!.companyId;
  const { t, me } = await find(req, body.key);
  const may = rights(t, me);
  if (!may.update) throw Forbidden('You cannot update this task');
  if (body.status === 'ON_HOLD' && !body.note) throw BadRequest('Say why the task is on hold');
  // done by a department head is final; by anyone else it waits for the head to confirm
  const stored = body.status === 'NOT_STARTED' ? null : body.status === 'DONE' && me.manages.includes(t.dept) && t.kind !== 'APPROVAL' ? 'CONFIRMED' : body.status;
  await transaction(async (tx) => {
    const old = await txQueryOne<any>(tx, `SELECT status, done_by_user FROM trx_work_status WHERE company_id = ? AND task_key = ? FOR UPDATE`, [cid, t.key]);
    // the head confirming keeps the name of who did the work
    const doneBy = stored === 'DONE' ? me.id : stored === 'CONFIRMED' ? old?.done_by_user ?? me.id : null;
    await txExecute(tx, `INSERT INTO trx_work_status (company_id, task_key, status, note, status_by, status_at, done_by_user) VALUES (?,?,?,?,?,NOW(),?)
      ON DUPLICATE KEY UPDATE status = VALUES(status), note = VALUES(note), status_by = VALUES(status_by), status_at = NOW(), done_by_user = VALUES(done_by_user)`,
      [cid, t.key, stored, body.note ?? null, me.id, doneBy]);
    await txExecute(tx, `INSERT INTO trx_work_history (company_id, task_key, change_type, old_value, new_value, note, changed_by) VALUES (?,?,'STATUS',?,?,?,?)`,
      [cid, t.key, old?.status ?? null, stored, body.note ?? null, me.id]);
  });
  res.json({ data: { ok: true } });
}));

const assignSchema = z.object({ key: keySchema, user_id: z.coerce.number().int().positive().nullable(), priority: z.enum(['HIGH', 'MEDIUM', 'LOW']).nullable().optional() });

workRouter.post('/assign', ah(async (req, res) => {
  const body = assignSchema.parse(req.body);
  const cid = req.user!.companyId;
  const { t, me, members } = await find(req, body.key);
  if (!rights(t, me).assign) throw Forbidden('Only the department head can assign this task');
  if (body.user_id && !members.find((m) => m.user_id === body.user_id)?.departments.includes(t.dept)) throw BadRequest(`That person is not in ${t.dept}`);
  await transaction(async (tx) => {
    const old = await txQueryOne<any>(tx, `SELECT assigned_user_id, priority FROM trx_work_status WHERE company_id = ? AND task_key = ? FOR UPDATE`, [cid, t.key]);
    const priority = body.priority === undefined ? old?.priority ?? null : body.priority;
    await txExecute(tx, `INSERT INTO trx_work_status (company_id, task_key, assigned_user_id, assigned_at, priority) VALUES (?,?,?,NOW(),?)
      ON DUPLICATE KEY UPDATE assigned_at = IF(assigned_user_id <=> VALUES(assigned_user_id), assigned_at, NOW()), assigned_user_id = VALUES(assigned_user_id), priority = VALUES(priority)`,
      [cid, t.key, body.user_id, priority]);
    await txExecute(tx, `INSERT INTO trx_work_history (company_id, task_key, change_type, old_value, new_value, changed_by) VALUES (?,?,'ASSIGN',?,?,?)`,
      [cid, t.key, old?.assigned_user_id ?? null, `${body.user_id ?? 'nobody'}${priority ? ` · ${priority}` : ''}`, me.id]);
  });
  // tell the person who was given the work
  if (body.user_id && body.user_id !== me.id && body.user_id !== t.assignee_id) {
    await query(`INSERT INTO trx_notification (company_id, user_id, title, body, ref_type, ref_id, channel, action_url) VALUES (?,?,?,?, 'WORK_TASK', ?, 'INAPP', '/')`,
      [cid, body.user_id, `New task: ${t.title} — ${t.ref}`, `${me.name} gave you this task${t.due ? `, due ${t.due}` : ''}.`, t.order_id ?? 0]);
  }
  res.json({ data: { ok: true } });
}));

workRouter.get('/history', ah(async (req, res) => {
  const { t } = await find(req, keySchema.parse(req.query.key));
  res.json({ data: await query(`SELECT h.change_type, h.old_value, h.new_value, h.note, h.changed_at, u.full_name by_name
      FROM trx_work_history h LEFT JOIN mst_user u ON u.id = h.changed_by WHERE h.company_id = ? AND h.task_key = ? ORDER BY h.id DESC LIMIT 50`,
    [req.user!.companyId, t.key]) });
}));

// ---------------------------------------------------------------- department setup
const administrator = (req: Request) => req.user!.isSuperAdmin || req.user!.roles.includes('ADMIN');

workRouter.get('/setup', ah(async (req, res) => {
  if (!administrator(req)) throw Forbidden('Only an administrator can set departments');
  res.json({ data: { departments: DEPARTMENTS, users: await loadMembers(req.user!.companyId) } });
}));

const setupSchema = z.object({ departments: z.array(z.enum(DEPARTMENTS)).max(DEPARTMENTS.length), manages: z.array(z.enum(DEPARTMENTS)).max(DEPARTMENTS.length) });

/** An empty list goes back to the departments of the user's role. */
workRouter.put('/setup/:userId', ah(async (req, res) => {
  if (!administrator(req)) throw Forbidden('Only an administrator can set departments');
  const cid = req.user!.companyId;
  const userId = Number(req.params.userId);
  const body = setupSchema.parse(req.body);
  if (!(await loadMembers(cid)).some((m) => m.user_id === userId)) throw NotFound('User not found in this company');
  await transaction(async (tx) => {
    await txExecute(tx, `DELETE FROM trx_work_user WHERE company_id = ? AND user_id = ?`, [cid, userId]);
    for (const d of new Set([...body.departments, ...body.manages])) {
      await txExecute(tx, `INSERT INTO trx_work_user (company_id, user_id, department, is_manager, updated_by) VALUES (?,?,?,?,?)`,
        [cid, userId, d, body.manages.includes(d) ? 1 : 0, req.user!.id]);
    }
  });
  res.json({ data: { ok: true } });
}));
