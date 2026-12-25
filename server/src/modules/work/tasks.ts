/**
 * The company's open and recently finished work, read from the ERP itself: order steps (the same engine as the order
 * tracker), approvals waiting, daily plans, lab requests, failed inspections and trips.
 */
import { query } from '../../config/db.js';
import { loadFacts, jobNo, type OrderFacts } from '../orderTracking/facts.js';
import { computeOrder, STAGES, ymd, type StageKey } from '../orderTracking/compute.js';
import { loadCalendarConfig, scheduleBackward } from '../tna/tna.engine.js';
import type { Department } from './departments.js';

export type TaskStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'PENDING_APPROVAL' | 'ON_HOLD' | 'COMPLETED';
export type Priority = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Task {
  key: string; dept: Department; kind: 'STEP' | 'APPROVAL' | 'PLAN' | 'QUALITY' | 'TRIP';
  ref: string; order_id: number | null; order_no: string | null; style: string | null;
  title: string; action: string;
  assigned_on: string | null; start: string | null; due: string | null; estimated: boolean; completed_on: string | null;
  status: TaskStatus; priority: Priority; overdue: boolean; is_new: boolean;
  assignee_id: number | null; assignee: string | null; note: string | null; progress: string | null;
  /** screen where the work is done, and the right needed to open it */
  link: string | null; need: string | null;
  /** names of the people the ERP records as having done it */
  done_by: string[];
  /** an approval can only be acted on in its own screen, by someone with this right */
  approve_with: string | null;
}

interface Step { dept: Department; title: string; action: string; link: string; need: string }
const STEP: Record<StageKey, Step> = {
  ORDER: { dept: 'Merchandising', title: 'Confirm the order', action: 'Check and approve the sales order', link: '/sales/orders/:id', need: 'SALES_ORDER.VIEW' },
  SAMPLES: { dept: 'Sampling', title: 'Samples', action: 'Send samples and get buyer approval', link: '/sales/samples', need: 'SAMPLE.VIEW' },
  COSTING: { dept: 'Merchandising', title: 'Costing', action: 'Prepare and approve the costing', link: '/sales/costings', need: 'COSTING.VIEW' },
  BOM: { dept: 'Merchandising', title: 'Bill of materials', action: 'Prepare and approve the BOM', link: '/masters/boms', need: 'BOM.VIEW' },
  MRP: { dept: 'Purchase', title: 'Material planning', action: 'Run material planning (MRP)', link: '/procurement/mrp', need: 'MRP.VIEW' },
  MATERIAL_PO: { dept: 'Purchase', title: 'Order yarn / fabric', action: 'Raise and approve the purchase orders', link: '/procurement/purchase-orders', need: 'PURCHASE.VIEW' },
  MATERIAL_GRN: { dept: 'Stores', title: 'Receive yarn / fabric', action: 'Receive the material and enter the GRN', link: '/procurement/grns', need: 'GRN.VIEW' },
  TRIM_PO: { dept: 'Purchase', title: 'Order trims', action: 'Raise the trim purchase orders', link: '/procurement/trim/orders', need: 'PURCHASE.VIEW' },
  TRIM_GRN: { dept: 'Stores', title: 'Receive trims', action: 'Receive the trims and enter the GRN', link: '/procurement/trim/grn', need: 'GRN.VIEW' },
  YARN_PROCESS: { dept: 'Knitting', title: 'Yarn processing', action: 'Follow up yarn processing and receive it back', link: '/production/yarn-process/outward', need: 'YARN_PROCESS.VIEW' },
  KNITTING: { dept: 'Knitting', title: 'Knitting', action: 'Issue yarn and receive the knitted fabric', link: '/production/knitting-programs', need: 'PRODUCTION.VIEW' },
  FABRIC_PROCESS: { dept: 'Fabric processing', title: 'Dyeing / fabric process', action: 'Send fabric and receive it back', link: '/production/fabric-process/outward', need: 'FABRIC_PROCESS.VIEW' },
  CUTTING: { dept: 'Cutting', title: 'Cutting', action: 'Cut and create the bundles', link: '/production/cutting-plans', need: 'PRODUCTION.VIEW' },
  PRINT_EMB: { dept: 'Printing & embroidery', title: 'Printing / embroidery', action: 'Complete the panels and receive them back', link: '/production/jobwork-challans', need: 'PRODUCTION.VIEW' },
  SEWING: { dept: 'Sewing', title: 'Sewing', action: 'Load the lines and record output', link: '/production/sewing-daily-output', need: 'PRODUCTION.VIEW' },
  CHECKING: { dept: 'Quality', title: 'Checking inspection', action: 'Inspect the sewn pieces and record the result', link: '/production/checking-qc-entry', need: 'PRODUCTION.VIEW' },
  FINISHING: { dept: 'Finishing', title: 'Ironing & finishing', action: 'Iron, finish and record output', link: '/production/ironing-daily-plan', need: 'PRODUCTION.VIEW' },
  FINAL_QC: { dept: 'Quality', title: 'Final inspection', action: 'Do the final inspection', link: '/production/sewing-finishing', need: 'PRODUCTION.VIEW' },
  FG_RECEIPT: { dept: 'Stores', title: 'Finished goods receipt', action: 'Receive finished pieces into the store', link: '/production/fg-receipts', need: 'PRODUCTION.VIEW' },
  PACKING: { dept: 'Packing', title: 'Packing', action: 'Pack the cartons and confirm the packing list', link: '/logistics/packing', need: 'PACKING.VIEW' },
  SHIPMENT: { dept: 'Shipping', title: 'Dispatch & shipment', action: 'Book and dispatch the goods', link: '/logistics/dispatches', need: 'DISPATCH.VIEW' },
  INVOICE: { dept: 'Shipping', title: 'Commercial invoice', action: 'Raise and finalise the invoice', link: '/export/invoices', need: 'EXPORT.VIEW' },
  SHIPPING_BILL: { dept: 'Shipping', title: 'Shipping bill', action: 'File the shipping bill', link: '/export/shipping-bills', need: 'EXPORT.VIEW' },
  PAYMENT: { dept: 'Accounts', title: 'Payment follow-up', action: 'Collect and record the buyer payment', link: '/accounts/realisations', need: 'ACCOUNTS.VIEW' },
  INCENTIVE: { dept: 'Accounts', title: 'Export benefits', action: 'Claim and follow up the export benefits', link: '/export/incentives', need: 'EXPORT.VIEW' },
};

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const n = (v: unknown) => Number(v ?? 0) || 0;

/** Planned window of each step, worked back from a ship date with the company's standard T&A template. */
async function estimator(cid: number) {
  const tpl = await query<any>(
    `SELECT a.* FROM mst_tna_template_activity a WHERE a.active = 1 AND a.template_id = (
       SELECT id FROM mst_tna_template_header WHERE active = 1 AND (company_id = ? OR company_id IS NULL) ORDER BY company_id IS NULL, id LIMIT 1)
     ORDER BY a.sequence_no`, [cid]);
  const calendar = await loadCalendarConfig(cid);
  const cache = new Map<string, Map<string, { start: string; end: string }>>();
  return async (ship: string) => {
    if (!tpl.length) return new Map<string, { start: string; end: string }>();
    if (!cache.has(ship)) {
      const planned = await scheduleBackward(ship, tpl, calendar);
      cache.set(ship, new Map(planned.map((p) => [String(p.activity_code), { start: p.planned_start_date, end: p.planned_end_date }])));
    }
    return cache.get(ship)!;
  };
}

type Draft = Partial<Task> & Pick<Task, 'key' | 'dept' | 'kind' | 'ref' | 'title' | 'action'>;
const task = (d: Draft): Task => ({
  order_id: null, order_no: null, style: null, assigned_on: null, start: null, due: null, estimated: false, completed_on: null,
  status: 'NOT_STARTED', priority: 'LOW', overdue: false, is_new: false, assignee_id: null, assignee: null, note: null, progress: null,
  link: null, need: null, done_by: [], approve_with: null, ...d,
});

async function orderTasks(cid: number, today: string, orderIds: number[] | null): Promise<Task[]> {
  const facts = await loadFacts(cid, orderIds, false);
  const estimate = await estimator(cid);
  const out: Task[] = [];
  for (const f of facts) {
    const so = f.so;
    if (so.approval_state === 'CANCELLED') continue;
    // an order closed long ago has no work left and no news
    if (so.approval_state === 'CLOSED' && (ymd(so.closed_at ?? so.updated_at) ?? today) < addDays(today, -30)) continue;
    const d = computeOrder(f, { today, money: false, detail: true }) as any;
    out.push(...await tasksOfOrder(f, d, today, estimate));
  }
  return out;
}

async function tasksOfOrder(f: OrderFacts, d: any, today: string, estimate: Awaited<ReturnType<typeof estimator>>): Promise<Task[]> {
  const so = f.so;
  const summary = d.summary;
  const stages: any[] = d.stages;
  const by = (k: StageKey) => stages.find((s) => s.key === k)!;
  const approved = ['APPROVED', 'CLOSED'].includes(so.approval_state);
  const closed = so.approval_state === 'CLOSED';
  const created = ymd(so.created_at)!;
  const isNew = days(created, today) <= 7;
  const approvedOn = ymd((f.changes.find((c) => c.table_name === 'trx_sales_order' && c.action === 'UPDATE') ?? {}).changed_at) ?? created;
  const owner = f.followers.find((r) => r.role === 'OWNER' && !r.removed_at);
  const ship: string | null = summary.ship_date;
  // a schedule made for an older ship date moves with the order
  const shift = f.tna && ship && ymd(f.tna.shipment_date) ? days(ymd(f.tna.shipment_date)!, ship) : 0;
  const estimated = ship ? await estimate(ship) : null;
  const workStarted = stages.some((s) => ['Materials', 'Production', 'Dispatch'].includes(s.phase) && (s.status === 'DONE' || s.status === 'IN_PROGRESS'));

  const base = {
    order_id: Number(so.id), order_no: jobNo(so), style: summary.styles.map((x: any) => x.code).join(', '),
    assigned_on: approved ? approvedOn : created, is_new: isNew,
  };
  const merch = (dept: Department) => (owner && (dept === 'Merchandising' || dept === 'Sampling') ? { assignee_id: Number(owner.user_id), assignee: owner.name } : {});
  const window = (key: StageKey, s: any) => {
    if (s.planned_end) return { start: s.planned_start ? addDays(s.planned_start, shift) : null, due: addDays(s.planned_end, shift), estimated: false };
    if (s.due) return { start: s.actual_start, due: s.due, estimated: false };
    const codes = STAGES.find((x) => x.key === key)!.codes as readonly string[];
    const plan = codes.map((c) => estimated?.get(c)).filter(Boolean) as { start: string; end: string }[];
    if (!plan.length) return { start: null, due: null, estimated: false };
    return { start: plan.map((p) => p.start).sort()[0], due: plan.map((p) => p.end).sort().at(-1)!, estimated: true };
  };

  const out: Task[] = [];
  const add = (key: StageKey | string, step: Step, s: any | null, extra: Partial<Task> = {}) => {
    const events = s ? d.events.filter((e: any) => e.stage === s.key && e.by) : [];
    out.push(task({
      ...base, key: `so:${so.id}:${key}`, dept: step.dept, kind: 'STEP', ref: jobNo(so), title: step.title, action: step.action,
      link: step.link.replace(':id', String(so.id)), need: step.need, done_by: [...new Set<string>(events.map((e: any) => e.by))],
      ...merch(step.dept), ...extra,
    }));
  };

  // the step after the last one with work on it is "next", even without dates
  const applies = stages.filter((s) => s.status !== 'NOT_REQUIRED' && s.status !== 'NOT_RECORDED' && s.phase !== 'Finance' && !['ORDER', 'SAMPLES', 'COSTING'].includes(s.key));
  const lastBusy = applies.map((s) => s.status !== 'PENDING').lastIndexOf(true);
  const next = applies[lastBusy + 1]?.key;
  const cut = by('CUTTING').status === 'DONE';
  const packed = by('PACKING').status === 'DONE';
  const shipped = by('SHIPMENT').status === 'DONE';

  for (const s of stages) {
    const key = s.key as StageKey;
    if (s.status === 'NOT_REQUIRED' || s.status === 'NOT_RECORDED') continue;
    const done = s.status === 'DONE';
    if (!done) {
      // an order not yet confirmed, with nothing started, only asks to be confirmed
      if (!approved && !workStarted && key !== 'ORDER') continue;
      if (closed) continue;
      if (cut && (s.phase === 'Planning' || s.phase === 'Materials') && key !== 'ORDER') continue;
      if (packed && s.phase === 'Production') continue;
      if (s.phase === 'Finance' && !shipped) continue;
    }
    const w = window(key, s);
    // a future step nobody can date and nobody has reached is not work yet
    if (s.status === 'PENDING' && !w.due && key !== next && key !== 'ORDER' && !(s.phase === 'Finance' && shipped)) continue;
    const completed_on = done ? s.actual_end ?? summary.last_activity : null;
    if (done && (!completed_on || completed_on < addDays(today, -30))) continue;
    add(key, STEP[key], s, {
      ...w, completed_on, status: done ? 'COMPLETED' : s.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'NOT_STARTED',
      progress: s.target && s.done != null ? `${Number(s.done).toLocaleString('en-IN')} of ${Number(s.target).toLocaleString('en-IN')} ${s.unit}` : null,
    });
  }

  if (!closed) {
    // pieces waiting to be checked are inspection work even when no checking step was planned
    const waiting = d.position.find((p: any) => p.key === 'sewn')?.qty ?? 0;
    if (waiting > 0 && !packed && !out.some((t) => t.key === `so:${so.id}:CHECKING`)) {
      add('CHECKING', STEP.CHECKING, by('CHECKING'), { status: 'NOT_STARTED', progress: `${waiting.toLocaleString('en-IN')} pcs waiting`, ...window('FINISHING', by('FINISHING')), start: null });
    }
    if (approved && !ship && !shipped) {
      add('SHIPDATE', { dept: 'Merchandising', title: 'Set the ship date', action: 'Enter the ship date so the work can be scheduled', link: '/sales/orders/:id', need: 'SALES_ORDER.VIEW' }, null);
    }
    if (approved && !cut && !f.cads.length) {
      add('CAD', { dept: 'CAD', title: 'Prepare the CAD', action: 'Make the CAD and marker for this order', link: '/production/cad-requirements', need: 'PRODUCTION.VIEW' }, null, window('CUTTING', by('CUTTING')));
    }
    for (const c of f.cads.filter((x) => x.status === 'CALCULATED')) {
      out.push(task({ ...base, key: `approve:cad:${c.id}`, dept: 'CAD', kind: 'APPROVAL', ref: c.req_no, title: 'Approve CAD', action: `Approve CAD ${c.req_no} ${c.cad_version ?? ''}`, assigned_on: ymd(c.updated_at), status: 'PENDING_APPROVAL', link: `/production/cad-requirements/${c.id}`, need: 'PRODUCTION.VIEW', approve_with: 'PRODUCTION.APPROVE' }));
    }
    if (so.approval_state === 'SUBMITTED') {
      out.push(task({ ...base, key: `approve:so:${so.id}`, dept: 'Merchandising', kind: 'APPROVAL', ref: jobNo(so), title: 'Approve sales order', action: 'Approve or reject the order', status: 'PENDING_APPROVAL', link: `/sales/orders/${so.id}`, need: 'SALES_ORDER.VIEW', approve_with: 'SALES_ORDER.APPROVE' }));
    }
    for (const b of f.boms.filter((x) => x.approval_state === 'SUBMITTED')) {
      const own = b.bom_so_id ? base : { ...base, order_id: null, order_no: null, is_new: false };
      out.push(task({ ...own, key: `approve:bom:${b.id}`, dept: 'Merchandising', kind: 'APPROVAL', ref: b.bom_no, title: 'Approve BOM', action: `Approve BOM ${b.bom_no}`, assigned_on: ymd(b.created_at), status: 'PENDING_APPROVAL', link: `/masters/boms/${b.id}`, need: 'BOM.VIEW', approve_with: 'BOM.APPROVE' }));
    }
    for (const p of f.pos.filter((x) => x.approval_state === 'SUBMITTED')) {
      out.push(task({ ...base, key: `approve:po:${p.id}`, dept: 'Purchase', kind: 'APPROVAL', ref: p.po_no, title: 'Approve purchase order', action: `Approve ${p.po_no} (${p.party_name ?? 'supplier'})`, assigned_on: ymd(p.created_at), status: 'PENDING_APPROVAL', link: '/procurement/purchase-orders', need: 'PURCHASE.VIEW', approve_with: 'PURCHASE.APPROVE' }));
    }
    for (const m of f.colourMaps.filter((x) => x.status === 'SUBMITTED')) {
      out.push(task({ ...base, order_id: null, order_no: null, is_new: false, key: `approve:colourmap:${m.id}`, dept: 'Merchandising', kind: 'APPROVAL', ref: summary.styles[0]?.code ?? jobNo(so), title: 'Approve colour mapping', action: `Approve ${m.buyer_colour_name} → ${m.internal_colour ?? 'internal colour'}`, assigned_on: ymd(m.submitted_at), status: 'PENDING_APPROVAL', link: '/masters/style-colour-maps', need: 'COLOUR_MAP.VIEW', approve_with: 'COLOUR_MAP.APPROVE' }));
    }
    for (const x of f.colourFixes.filter((c) => c.status === 'PENDING')) {
      out.push(task({ ...base, key: `approve:colourfix:${x.id}`, dept: 'Stores', kind: 'APPROVAL', ref: x.fix_no, title: 'Approve roll colour correction', action: `Roll ${x.roll_no}: ${x.old_color_name} → ${x.new_color_name}`, assigned_on: ymd(x.requested_at), status: 'PENDING_APPROVAL', link: '/inventory/stock', need: 'INVENTORY.VIEW', approve_with: 'INVENTORY.ADJUST' }));
    }
  }
  return out;
}

/** Work that is not an order step: daily production plans, lab requests, failed inspections and vehicle trips. */
async function otherTasks(cid: number, today: string): Promise<(Task & { driver_user_id?: number })[]> {
  const from = addDays(today, -14);
  const until = addDays(today, 10);
  const plans: [string, Department, string, string][] = [
    ['trx_sewing_daily_plan', 'Sewing', 'Sewing plan', '/production/sewing-daily-plan'],
    ['trx_checking_daily_plan', 'Quality', 'Inspection plan', '/production/checking-daily-plan'],
    ['trx_ironing_daily_plan', 'Finishing', 'Ironing plan', '/production/ironing-daily-plan'],
    ['trx_packing_daily_plan', 'Packing', 'Packing plan', '/production/packing-daily-plan'],
  ];
  const planRows = await Promise.all(plans.map(([table]) => query<any>(
    `SELECT p.id, p.plan_no, p.plan_date, p.floor_name, p.total_qty, p.status, p.created_at, u.full_name by_name
       FROM ${table} p LEFT JOIN mst_user u ON u.id = p.confirmed_by
      WHERE p.company_id = ? AND p.status <> 'CANCELLED' AND p.plan_date BETWEEN ? AND ?`, [cid, from, until])));
  const out: (Task & { driver_user_id?: number })[] = [];
  planRows.forEach((rows, i) => {
    const [table, dept, title, link] = plans[i];
    for (const p of rows) {
      const date = ymd(p.plan_date)!;
      const done = p.status === 'COMPLETED' || p.status === 'CLOSED';
      out.push(task({
        key: `plan:${table}:${p.id}`, dept, kind: 'PLAN', ref: p.plan_no, title, action: `${Number(p.total_qty).toLocaleString('en-IN')} pcs${p.floor_name ? ` on ${p.floor_name}` : ''}`,
        assigned_on: ymd(p.created_at), start: date, due: date, completed_on: done ? date : null,
        status: done ? 'COMPLETED' : p.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : p.status === 'DRAFT' ? 'PENDING_APPROVAL' : 'NOT_STARTED',
        link, need: 'PRODUCTION.VIEW', done_by: done && p.by_name ? [p.by_name] : [],
      }));
    }
  });

  const [labs, finalQc, inspections, trips] = await Promise.all([
    query<any>(`SELECT r.id, r.request_no, r.request_date, r.required_date, r.status, r.priority, r.so_id, r.updated_at, r.item_description, so.io_no, so.so_no, u.full_name by_name
        FROM trx_lab_request r LEFT JOIN trx_sales_order so ON so.id = r.so_id LEFT JOIN mst_user u ON u.id = r.updated_by
       WHERE r.company_id = ? AND r.status NOT IN ('CANCELLED','DRAFT')`, [cid]),
    query<any>(`SELECT q.id, q.qc_no, q.qc_date, q.io_no, q.rework_qty, q.hold_qty FROM trx_final_qc q
       WHERE q.company_id = ? AND q.qc_date >= ? AND (q.rework_qty > 0 OR q.hold_qty > 0)`, [cid, from]),
    query<any>(`SELECT q.id, q.qc_no, q.qc_date, q.major_defects, q.critical_defects FROM trx_qc_inspection q
       WHERE q.company_id = ? AND q.qc_date >= ? AND q.result IN ('FAIL','FAILED','REJECTED','REWORK')`, [cid, from]),
    query<any>(`SELECT t.id, t.trip_no, t.status, t.planned_start_at, t.planned_end_at, t.origin, t.destination, t.completed_at, t.created_at, d.user_id driver_user_id, u.full_name driver
        FROM trx_transport_trip t LEFT JOIN mst_transport_driver d ON d.id = t.driver_id LEFT JOIN mst_user u ON u.id = d.user_id
       WHERE t.company_id = ? AND t.status <> 'CANCELLED' AND t.planned_start_at >= ?`, [cid, addDays(today, -30)]),
  ]);
  for (const r of labs) {
    const done = /COMPLETED|CLOSED|APPROVED|REJECTED/.test(r.status);
    const completed_on = done ? ymd(r.updated_at) : null;
    if (done && (!completed_on || completed_on < addDays(today, -30))) continue;
    out.push(task({
      key: `lab:${r.id}`, dept: 'Quality', kind: 'QUALITY', ref: r.request_no, order_id: r.so_id ? Number(r.so_id) : null, order_no: r.io_no ?? r.so_no,
      title: 'Lab test', action: r.item_description || 'Test the sample and report the result', assigned_on: ymd(r.request_date), due: ymd(r.required_date), completed_on,
      status: done ? 'COMPLETED' : /REVIEW|APPROVAL/.test(r.status) ? 'PENDING_APPROVAL' : /TESTING|PROGRESS|ACCEPTED|RECEIVED/.test(r.status) ? 'IN_PROGRESS' : 'NOT_STARTED',
      link: `/lab/requests/${r.id}`, need: 'LAB.VIEW', done_by: done && r.by_name ? [r.by_name] : [],
    }));
  }
  for (const q of finalQc) {
    out.push(task({ key: `rework:final:${q.id}`, dept: 'Quality', kind: 'QUALITY', ref: q.qc_no, order_no: q.io_no, title: 'Rework after final inspection',
      action: `${n(q.rework_qty)} pcs to rework${n(q.hold_qty) ? `, ${n(q.hold_qty)} on hold` : ''}`, assigned_on: ymd(q.qc_date), due: addDays(ymd(q.qc_date)!, 2), link: '/production/sewing-finishing', need: 'PRODUCTION.VIEW' }));
  }
  for (const q of inspections) {
    out.push(task({ key: `rework:qc:${q.id}`, dept: 'Quality', kind: 'QUALITY', ref: q.qc_no, title: 'Failed inspection',
      action: `Re-inspect after rework (${n(q.critical_defects)} critical, ${n(q.major_defects)} major defects)`, assigned_on: ymd(q.qc_date), due: addDays(ymd(q.qc_date)!, 2), link: '/quality/inspections', need: 'QC.VIEW' }));
  }
  for (const t of trips) {
    const done = t.status === 'COMPLETED' || t.status === 'CLOSED';
    out.push({
      ...task({
        key: `trip:${t.id}`, dept: 'Transport', kind: 'TRIP', ref: t.trip_no, title: 'Vehicle trip', action: `${t.origin ?? ''} → ${t.destination ?? ''}`,
        assigned_on: ymd(t.created_at), start: ymd(t.planned_start_at), due: ymd(t.planned_end_at ?? t.planned_start_at), completed_on: done ? ymd(t.completed_at) : null,
        status: done ? 'COMPLETED' : /START|PROGRESS|TRANSIT/.test(t.status) ? 'IN_PROGRESS' : 'NOT_STARTED',
        assignee_id: t.driver_user_id ? Number(t.driver_user_id) : null, assignee: t.driver ?? null, link: `/transport/trips/${t.id}`, need: 'TRANSPORT.VIEW', done_by: done && t.driver ? [t.driver] : [],
      }),
    });
  }
  return out;
}

/** Every task of the company (or of the given orders), with what people have put on it, priority and overdue. */
export async function loadTasks(cid: number, today: string, orderIds: number[] | null = null): Promise<Task[]> {
  const [fromOrders, others, saved] = await Promise.all([
    orderTasks(cid, today, orderIds),
    orderIds ? Promise.resolve([]) : otherTasks(cid, today),
    query<any>(`SELECT s.*, a.full_name assignee, b.full_name status_name, c.full_name done_name FROM trx_work_status s
        LEFT JOIN mst_user a ON a.id = s.assigned_user_id LEFT JOIN mst_user b ON b.id = s.status_by LEFT JOIN mst_user c ON c.id = s.done_by_user
       WHERE s.company_id = ?`, [cid]),
  ]);
  const overlay = new Map<string, any>(saved.map((r) => [r.task_key, r]));
  // a BOM or colour mapping kept by style is reached from several orders: one approval, listed once
  const unique = [...new Map([...fromOrders, ...others].map((t) => [t.key, t])).values()];
  return unique.map((t) => {
    const o = overlay.get(t.key);
    if (o) {
      if (o.assigned_user_id) { t.assignee_id = Number(o.assigned_user_id); t.assignee = o.assignee; t.assigned_on = ymd(o.assigned_at) ?? t.assigned_on; }
      // what the records say wins once they show the work finished
      if (o.status && t.status !== 'COMPLETED' && t.kind !== 'APPROVAL') {
        t.note = o.note;
        if (o.status === 'CONFIRMED') { t.status = 'COMPLETED'; t.completed_on = ymd(o.status_at); }
        else t.status = o.status === 'DONE' ? 'PENDING_APPROVAL' : o.status;
        if (o.status === 'DONE' || o.status === 'CONFIRMED') t.done_by = [...new Set([...t.done_by, o.done_name, o.status_name].filter(Boolean))];
      }
    }
    const open = t.status !== 'COMPLETED';
    t.overdue = open && !!t.due && t.due < today;
    t.priority = (o?.priority as Priority) ?? (!open ? 'LOW' : t.overdue || (t.due && days(today, t.due) <= 2) ? 'HIGH' : t.due && days(today, t.due) > 7 ? 'LOW' : 'MEDIUM');
    return t;
  }).filter((t) => t.status !== 'COMPLETED' || (t.completed_on ?? today) >= addDays(today, -30));
}
