/**
 * Order Tracker — turns the records of one order into stages, health, alerts and history. Pure (no database), so the
 * portfolio, the order page and the T&A auto-update all read the same answer.
 */
import { bundleAvail } from '../production/bundleLedger.js';
import { jobNo, type OrderFacts } from './facts.js';
import { changeLog, people } from './people.js';

export type StageStatus = 'DONE' | 'IN_PROGRESS' | 'PENDING' | 'NOT_REQUIRED' | 'NOT_RECORDED';
export type Health = 'CANCELLED' | 'CLOSED' | 'SHIPPED' | 'LATE' | 'DELAYED' | 'AT_RISK' | 'DRAFT' | 'NO_DATE' | 'ON_TRACK';

export interface Doc {
  type: string; no: string; date: string | null; due?: string | null; status?: string | null; qty?: number | null;
  unit?: string; party?: string | null; link?: string | null; overdue?: boolean;
}
export interface Stage {
  key: StageKey; label: string; phase: Phase; status: StageStatus;
  done: number | null; target: number | null; unit: string; pct: number;
  planned_start: string | null; planned_end: string | null; due: string | null;
  actual_start: string | null; actual_end: string | null;
  overdue_days: number; late_days: number; note: string | null; docs: Doc[];
}
export type Phase = 'Planning' | 'Materials' | 'Production' | 'Dispatch' | 'Finance';

/** The life of an order, in order. `codes` are the T&A activities that plan the stage; optional stages may not apply. */
export const STAGES = [
  { key: 'ORDER', label: 'Order confirmed', phase: 'Planning', weight: 2, codes: ['ACT_PO_REC'] },
  { key: 'SAMPLES', label: 'Tech pack & samples', phase: 'Planning', weight: 3, optional: true, codes: ['ACT_TECH_PACK', 'ACT_PROTO_SMP', 'ACT_FIT_SMP', 'ACT_PP_SMP', 'ACT_PROTO_SAMPLE', 'ACT_FIT_SAMPLE', 'ACT_PP_SAMPLE', 'ACT_SIZE_SET', 'ACT_PPM'] },
  { key: 'COSTING', label: 'Costing', phase: 'Planning', weight: 1, optional: true, codes: [] },
  { key: 'BOM', label: 'Bill of materials', phase: 'Planning', weight: 3, codes: ['ACT_BOM_COST'] },
  { key: 'MRP', label: 'Material planning', phase: 'Planning', weight: 1, optional: true, codes: [] },
  { key: 'MATERIAL_PO', label: 'Yarn / fabric ordered', phase: 'Materials', weight: 3, codes: ['ACT_YARN_BOOK'] },
  { key: 'MATERIAL_GRN', label: 'Yarn / fabric received', phase: 'Materials', weight: 7, codes: ['ACT_FAB_INHOUSE', 'ACT_YARN_INWARD', 'ACT_FABRIC_INWARD', 'ACT_FABRIC_WOVEN', 'ACT_FABRIC_INSPECT'] },
  { key: 'TRIM_PO', label: 'Trims ordered', phase: 'Materials', weight: 2, optional: true, codes: ['ACT_TRIM_BOOK'] },
  { key: 'TRIM_GRN', label: 'Trims received', phase: 'Materials', weight: 3, optional: true, codes: ['ACT_TRIM_INHOUSE', 'ACT_TRIMS_INWARD', 'ACT_TRIMS_ZIPPER', 'ACT_FUSING_INWARD', 'ACT_RIB_DRAWCORD'] },
  { key: 'YARN_PROCESS', label: 'Yarn processing', phase: 'Materials', weight: 2, optional: true, codes: [] },
  { key: 'KNITTING', label: 'Knitting', phase: 'Materials', weight: 4, optional: true, codes: ['ACT_KNIT_FAB', 'ACT_KNITTING_FLEECE'] },
  { key: 'FABRIC_PROCESS', label: 'Dyeing & finishing of fabric', phase: 'Materials', weight: 4, optional: true, codes: ['ACT_DYE_FIN', 'ACT_DYEING_BRUSHING'] },
  { key: 'CUTTING', label: 'Cutting', phase: 'Production', weight: 10, codes: ['ACT_CUTTING'] },
  { key: 'PRINT_EMB', label: 'Printing / embroidery', phase: 'Production', weight: 4, optional: true, codes: ['ACT_PRINT_EMB'] },
  { key: 'SEWING', label: 'Sewing', phase: 'Production', weight: 18, codes: ['ACT_SEWING', 'ACT_COLLAR_FUSING', 'ACT_HOOD_ASSEMBLY'] },
  { key: 'CHECKING', label: 'Checking', phase: 'Production', weight: 3, optional: true, codes: [] },
  { key: 'FINISHING', label: 'Ironing & finishing', phase: 'Production', weight: 6, codes: ['ACT_FINISHING', 'ACT_WASHING', 'ACT_PRESSING', 'ACT_BUTTON_ATTACH', 'ACT_RIVET_BUTTON'] },
  { key: 'FINAL_QC', label: 'Final inspection', phase: 'Production', weight: 2, optional: true, codes: ['ACT_FINAL_QC'] },
  { key: 'FG_RECEIPT', label: 'Finished goods store', phase: 'Dispatch', weight: 3, codes: [] },
  { key: 'PACKING', label: 'Packing', phase: 'Dispatch', weight: 8, codes: ['ACT_PACKING'] },
  { key: 'SHIPMENT', label: 'Dispatch & shipment', phase: 'Dispatch', weight: 7, codes: ['ACT_SHIPMENT', 'ACT_DOC_BOOK'] },
  { key: 'INVOICE', label: 'Commercial invoice', phase: 'Finance', weight: 2, codes: [] },
  { key: 'SHIPPING_BILL', label: 'Shipping bill', phase: 'Finance', weight: 1, codes: [] },
  { key: 'PAYMENT', label: 'Payment received', phase: 'Finance', weight: 1, codes: [] },
  { key: 'INCENTIVE', label: 'Export benefits', phase: 'Finance', weight: 0, optional: true, codes: [] },
] as const;
export type StageKey = typeof STAGES[number]['key'];

const n = (v: unknown) => Number(v ?? 0) || 0;
const sum = <T,>(a: T[], f: (x: T) => unknown) => a.reduce((t, x) => t + n(f(x)), 0);
const round = (v: number, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;
/** YYYY-MM-DD in Indian time: DATE columns arrive as strings, DATETIME columns as Date objects. */
export const ymd = (v: unknown): string | null => {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
};
const dayDiff = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const minOf = (a: (string | null)[]) => a.filter(Boolean).sort()[0] ?? null;
const maxOf = (a: (string | null)[]) => a.filter(Boolean).sort().at(-1) ?? null;
const FINISHED = /^(COMPLETED|CLOSED|RECEIVED|FULLY_RECEIVED|STOCK_POSTED|QC_COMPLETED|POSTED|SHORT_CLOSED|DELIVERED)$/i;
const text = (s: unknown) => String(s ?? '').replace(/_/g, ' ').toLowerCase();
const fmt = (v: number) => round(v).toLocaleString('en-IN');

/**
 * Counting rule: an order whose lines name two or more parts is counted in complete sets (the smallest part decides);
 * any other order is counted in pieces, adding everything recorded against the job.
 */
export function unitRule(lines: any[]) {
  const parts = [...new Set(lines.map((l) => String(l.part_name ?? '')).filter(Boolean))];
  const multi = parts.length >= 2;
  const qps = new Map(parts.map((p) => [p, n(lines.find((l) => l.part_name === p)?.qty_per_set) || 1]));
  const perSet = [...qps.values()].reduce((a, b) => a + b, 0) || 1;
  const units = (rows: any[], qty: (r: any) => unknown): number => {
    if (!multi) return sum(rows, qty);
    const named = rows.filter((r) => qps.has(String(r.part_name ?? '')));
    if (!named.length) return Math.floor(sum(rows, qty) / perSet);
    return Math.min(...parts.map((p) => Math.floor(sum(named.filter((r) => r.part_name === p), qty) / qps.get(p)!)));
  };
  return { parts, multi, unit: multi ? 'sets' : 'pcs', units };
}

const dcKind = (d: any): StageKey | null => {
  const s = `${d.stage_code ?? ''} ${d.stage_name ?? ''}`.toUpperCase();
  if (/PRINT|EMB/.test(s)) return 'PRINT_EMB';
  if (/CHECK/.test(s)) return 'CHECKING';
  if (/IRON|FINISH|WASH|PRESS/.test(s)) return 'FINISHING';
  if (/PACK/.test(s)) return 'PACKING';
  if (/STITCH|SEW/.test(s)) return 'SEWING';
  return null;
};
/** PCS a contractor still holds on a DC. */
const dcPending = (d: any) => (FINISHED.test(d.status) ? 0 : Math.max(n(d.qty) - n(d.received) - n(d.rejected) - n(d.lost) - n(d.returned), 0));

interface Acc { done: number | null; target: number | null; unit: string; started: boolean; complete: boolean; note?: string | null; docs: Doc[]; starts: (string | null)[]; ends: (string | null)[]; dues: (string | null)[] }
const acc = (p: Partial<Acc> = {}): Acc => ({ done: null, target: null, unit: '', started: false, complete: false, note: null, docs: [], starts: [], ends: [], dues: [], ...p });

export function computeOrder(f: OrderFacts, opts: { today: string; money: boolean; detail?: boolean }) {
  const { today, money } = opts;
  const so = f.so;
  const io = jobNo(so);
  const rule = unitRule(f.lines);
  const linePcs = sum(f.lines, (l) => l.order_qty);
  const orderPcs = n(so.order_qty) || linePcs;
  const orderUnits = rule.multi ? rule.units(f.lines, (l) => l.order_qty) : orderPcs;
  const planCut = (rule.multi ? rule.units(f.lines, (l) => n(l.plan_cut_qty) || n(l.order_qty)) : n(so.plan_cut_qty)) || orderUnits;
  const U = rule.unit;
  const enough = (q: number, t = orderUnits) => t > 0 && q >= t * 0.999;
  const A: Partial<Record<StageKey, Acc>> = {};

  // ── Planning ──
  const approved = ['APPROVED', 'CLOSED'].includes(so.approval_state);
  A.ORDER = acc({
    started: true, complete: approved, starts: [so.so_date], ends: [so.so_date],
    done: approved ? orderUnits : null, target: approved ? orderUnits : null, unit: U, note: approved ? null : `Order is ${text(so.approval_state) || 'a draft'}`,
    docs: [{ type: 'Sales order', no: so.so_no, date: so.so_date, status: so.approval_state, qty: orderPcs, unit: 'pcs', party: so.buyer_name, link: `/sales/orders/${so.id}` },
      ...f.amendments.map((a) => ({ type: 'Amendment', no: a.amendment_no, date: ymd(a.amendment_date), status: a.status, qty: n(a.total_qty), unit: 'pcs', party: a.reason }))],
  });
  const sampleDone = (s: any) => /APPROV|COMPLET|CLOSE/i.test(`${s.approval_status ?? ''} ${s.status ?? ''}`) && !/PENDING|REJECT/i.test(String(s.approval_status ?? ''));
  const samples = f.samples.filter((x) => Number(x.linked));
  const otherNote = 'Same style, not linked to this order';
  A.SAMPLES = acc({
    started: samples.length > 0, complete: samples.length > 0 && samples.every(sampleDone), unit: 'samples',
    done: samples.filter(sampleDone).length, target: samples.length || null,
    starts: samples.map((s) => ymd(s.request_date)), ends: samples.map((s) => ymd(s.completed_date ?? s.submit_date)),
    dues: samples.filter((s) => !sampleDone(s)).map((s) => ymd(s.target_date)),
    note: f.samples.length && !samples.length ? 'Samples exist for this style, but none is linked to this order' : null,
    docs: f.samples.map((s) => ({ type: text(s.sample_type) || 'Sample', no: s.sample_no, date: ymd(s.request_date), due: ymd(s.target_date), status: s.approval_status || s.status, party: Number(s.linked) ? null : otherNote, link: `/sales/samples/${s.id}` })),
  });
  const costings = f.costings.filter((c) => Number(c.linked));
  const costApproved = costings.filter((c) => c.approved_at);
  A.COSTING = acc({
    started: costings.length > 0, complete: costApproved.length > 0, starts: costings.map((c) => ymd(c.costing_date ?? c.created_at)), ends: costApproved.map((c) => ymd(c.approved_at)),
    note: costings.length && !costApproved.length ? 'Costing is not approved yet' : f.costings.length && !costings.length ? 'Costing is kept by style; this style has other orders too' : null,
    docs: f.costings.map((c) => ({ type: 'Costing', no: `${c.costing_no} v${c.version}`, date: ymd(c.costing_date ?? c.created_at), status: c.approved_at ? 'APPROVED' : 'NOT APPROVED', party: Number(c.linked) ? null : otherNote })),
  });
  const own = f.boms.filter((b) => b.bom_so_id);
  const boms = own.length ? own : f.boms;
  const bomOk = boms.filter((b) => b.approval_state === 'APPROVED');
  A.BOM = acc({
    started: boms.length > 0, complete: bomOk.length > 0, starts: boms.map((b) => ymd(b.created_at)), ends: bomOk.map((b) => ymd(b.approved_at ?? b.created_at)),
    note: boms.length && !bomOk.length ? `BOM is ${text(boms[0].approval_state) || 'not approved'}` : null,
    docs: boms.map((b) => ({ type: 'BOM', no: b.bom_no, date: ymd(b.created_at), status: b.approval_state, link: `/masters/boms/${b.id}` })),
  });
  A.MRP = acc({
    started: f.mrp.length > 0, complete: f.mrp.length > 0, starts: f.mrp.map((m) => ymd(m.run_date)), ends: f.mrp.map((m) => ymd(m.run_date)),
    docs: f.mrp.map((m) => ({ type: 'MRP run', no: m.mrp_no, date: ymd(m.run_date), link: '/procurement/mrp' })),
  });

  // ── Materials ──
  const ordered = sum(f.pos, (p) => p.qty);
  const received = sum(f.grns, (g) => g.qty);
  const poShort = (p: any) => n(p.received_qty) < n(p.qty) * 0.98 && !n(p.short_closed);
  A.MATERIAL_PO = acc({
    started: f.pos.length > 0, complete: f.pos.length > 0 && f.pos.every((p) => p.approval_state === 'APPROVED' || p.approval_state === 'CLOSED'),
    done: f.pos.length ? round(ordered) : null, unit: 'kg', starts: f.pos.map((p) => ymd(p.po_date)), ends: f.pos.map((p) => ymd(p.po_date)),
    note: f.pos.some((p) => !p.delivery_date) ? 'A purchase order has no delivery date' : null,
    docs: f.pos.map((p) => ({ type: 'Purchase order', no: p.po_no, date: ymd(p.po_date), due: ymd(p.delivery_date), status: p.approval_state, qty: round(n(p.qty)), unit: 'kg', party: p.party_name, link: '/procurement/purchase-orders' })),
  });
  A.MATERIAL_GRN = acc({
    started: f.grns.length > 0, complete: f.grns.length > 0 && (ordered <= 0 || received >= ordered * 0.98 || f.pos.every((p) => !poShort(p))),
    done: f.pos.length || f.grns.length ? round(received) : null, target: ordered ? round(ordered) : null, unit: 'kg',
    starts: f.grns.map((g) => ymd(g.grn_date)), ends: f.grns.map((g) => ymd(g.grn_date)), dues: f.pos.filter(poShort).map((p) => ymd(p.delivery_date)),
    docs: f.grns.map((g) => ({ type: 'Goods receipt', no: g.grn_no, date: ymd(g.grn_date), qty: round(n(g.qty)), unit: 'kg', party: g.party_name })),
  });
  const trimItems = sum(f.trimPos, (p) => p.items);
  A.TRIM_PO = acc({
    started: f.trimPos.length > 0, complete: f.trimPos.length > 0 && f.trimPos.every((p) => p.status !== 'DRAFT'),
    done: f.trimPos.length ? trimItems : null, unit: 'items', starts: f.trimPos.map((p) => ymd(p.po_date)), ends: f.trimPos.map((p) => ymd(p.po_date)),
    docs: f.trimPos.map((p) => ({ type: 'Trim PO', no: p.po_no, date: ymd(p.po_date), due: ymd(p.delivery_date), status: p.status, qty: n(p.items), unit: 'items', party: p.party_name })),
  });
  const trimDone = sum(f.trimPos, (p) => p.items_done);
  A.TRIM_GRN = acc({
    started: f.trimGrns.length > 0, complete: f.trimGrns.length > 0 && (!trimItems || trimDone >= trimItems),
    done: trimItems ? trimDone : f.trimGrns.length || null, target: trimItems || null, unit: trimItems ? 'items' : 'receipts',
    starts: f.trimGrns.map((g) => ymd(g.grn_date)), ends: f.trimGrns.map((g) => ymd(g.grn_date)),
    dues: f.trimPos.filter((p) => n(p.items_done) < n(p.items)).map((p) => ymd(p.delivery_date)),
    docs: f.trimGrns.map((g) => ({ type: 'Trim receipt', no: g.grn_no, date: ymd(g.grn_date), status: g.status, qty: n(g.items), unit: 'items', party: g.party_name })),
  });
  const process = (all: any[], map: (r: any) => Doc, doneKg: (rows: any[]) => number, targetKg: (r: any) => unknown, open = (r: any) => !FINISHED.test(r.status)): Acc => {
    const rows = all.filter((r) => r.status !== 'DRAFT');
    return acc({
      started: rows.length > 0, complete: rows.length > 0 && rows.every((r) => !open(r)),
      done: rows.length ? round(doneKg(rows)) : null, target: rows.length ? round(sum(rows, targetKg)) || null : null, unit: 'kg',
      note: all.length && !rows.length ? 'Still a draft' : null,
      docs: all.map(map), starts: rows.map((r) => map(r).date), ends: rows.filter((r) => !open(r)).map((r) => map(r).date), dues: rows.filter(open).map((r) => map(r).due ?? null),
    });
  };
  A.YARN_PROCESS = process(f.yarnProc,
    (r) => ({ type: `Yarn ${text(r.process_code)}`, no: r.ypo_no, date: ymd(r.ypo_date), due: ymd(r.expected_return_date), status: r.status, qty: round(n(r.sent_kg)), unit: 'kg', party: r.party_name }),
    (rows) => sum(rows, (r) => r.good_kg), (r) => r.sent_kg);
  // knitted fabric received against a program: inward receipts, or rolls on the older screen
  const knitReceipts = (k: any) => f.knitReceipts.filter((r) => Number(r.program_id) === Number(k.id));
  const knitKg = (k: any) => {
    const kg = Math.max(sum(knitReceipts(k), (r) => r.kg), sum(f.knitRolls.filter((r) => Number(r.program_id) === Number(k.id)), (r) => r.kg));
    // a program posted to stock with no receipt on record (older data) counts in full
    return kg || (FINISHED.test(k.status) ? n(k.required_qty_kg) : 0);
  };
  // a part receipt also posts stock, so the status alone does not say a program is finished
  const knitOpen = (k: any) => !(/^(COMPLETED|CLOSED|SHORT_CLOSED)$/i.test(k.status) || knitReceipts(k).some((r) => r.receipt_type === 'FINAL') || knitKg(k) >= n(k.required_qty_kg) * 0.98);
  A.KNITTING = process(f.knitting,
    (r) => ({ type: 'Knitting program', no: r.program_no, date: ymd(r.program_date), due: ymd(r.required_date), status: r.status, qty: round(n(r.required_qty_kg)), unit: 'kg', party: r.party_name }),
    (rows) => sum(rows, knitKg), (r) => r.required_qty_kg, knitOpen);
  A.FABRIC_PROCESS = process(f.fabricProc,
    (r) => ({ type: text(r.sub_process) || 'Fabric process', no: r.fpo_no, date: ymd(r.fpo_date), due: ymd(r.expected_return_date), status: r.status, qty: round(n(r.input_weight_kg)), unit: 'kg', party: r.party_name }),
    (rows) => sum(rows, (r) => r.output_weight_kg), (r) => r.input_weight_kg);

  // ── Production ──
  const dcs = f.dcs.map((d) => ({ ...d, kind: dcKind(d), pending: dcPending(d) }));
  const dcDoc = (d: any): Doc => ({ type: `${d.stage_name ?? 'Process'} DC`, no: d.challan_no, date: ymd(d.challan_date), due: ymd(d.expected_return), status: d.status, qty: n(d.qty), unit: 'pcs',
    party: d.party_name ?? (d.unit_id ? 'In-house unit' : null), link: `/production/jobwork-challans?dc=${d.id}`, overdue: d.pending > 0 && !!d.expected_return && ymd(d.expected_return)! < today });
  const dcsOf = (k: StageKey) => dcs.filter((d) => d.kind === k);
  const floor = (k: StageKey, qtyField: string, o: { target?: number; extraStarted?: boolean; fallback?: number; startTypes?: string[] } = {}): Acc => {
    const list = dcsOf(k);
    const q = rule.units(f.bundles, (b) => b[qtyField]) || o.fallback || 0;
    const moves = f.movements.filter((m) => (o.startTypes ?? []).includes(m.txn_type));
    const target = o.target ?? orderUnits;
    return acc({
      done: q, target, unit: U, started: q > 0 || list.length > 0 || !!o.extraStarted || moves.length > 0, complete: enough(q),
      docs: list.map(dcDoc), starts: [...list.map((d) => ymd(d.challan_date)), ...moves.map((m) => ymd(m.day))],
      ends: moves.map((m) => ymd(m.day)), dues: list.filter((d) => d.pending > 0).map((d) => ymd(d.expected_return)),
    });
  };
  const bundleCut = rule.units(f.bundles, (b) => b.qty);
  const cutQty = bundleCut || (f.bundles.length ? 0 : sum(f.cuttings, (c) => c.total_pieces));
  A.CUTTING = acc({
    done: cutQty, target: planCut, unit: U, started: cutQty > 0 || f.cuttingPlans.length > 0 || f.cuttings.length > 0 || f.bundles.length > 0, complete: enough(cutQty),
    starts: [...f.cuttings.map((c) => ymd(c.cut_date)), ...f.lays.map((l) => ymd(l.lay_date))], ends: f.cuttings.map((c) => ymd(c.cut_date)),
    dues: f.cuttingPlans.filter((p) => !FINISHED.test(p.status)).map((p) => ymd(p.required_date)),
    docs: [...f.cuttingPlans.map((p) => ({ type: 'Cutting plan', no: p.plan_no, date: ymd(p.plan_date), due: ymd(p.required_date), status: p.status, qty: n(p.planned_cut_qty), unit: 'pcs', party: p.part_name, link: `/production/cutting-plans/${p.id}` })),
      ...f.cuttings.map((c) => ({ type: 'Cut', no: c.cut_no, date: ymd(c.cut_date), qty: n(c.total_pieces), unit: 'pcs' }))],
  });
  const printDcs = dcsOf('PRINT_EMB');
  const mpOpen = f.mpJobs.filter((m) => !FINISHED.test(m.status));
  A.PRINT_EMB = acc({
    started: printDcs.length + f.mpJobs.length > 0, complete: printDcs.length + f.mpJobs.length > 0 && !mpOpen.length && printDcs.every((d) => d.pending <= 0),
    done: printDcs.length ? sum(printDcs, (d) => d.received) : null, target: printDcs.length ? sum(printDcs, (d) => d.qty) : null, unit: 'panels / pcs',
    docs: [...printDcs.map(dcDoc), ...f.mpJobs.map((m) => ({ type: `${text(m.process_kind)} job`, no: m.job_no, date: ymd(m.job_date), due: ymd(m.planned_end), status: m.status, qty: n(m.planned_qty), unit: 'pcs' }))],
    starts: [...printDcs.map((d) => ymd(d.challan_date)), ...f.mpJobs.map((m) => ymd(m.job_date))], ends: f.mpJobs.map((m) => ymd(m.completed_at)),
    dues: [...printDcs.filter((d) => d.pending > 0).map((d) => ymd(d.expected_return)), ...mpOpen.map((m) => ymd(m.planned_end))],
  });
  A.SEWING = floor('SEWING', 'sew_good_qty', { fallback: f.bundles.length ? 0 : sum(f.sewingOut, (s) => s.qty), extraStarted: f.sewingOut.length > 0 || sum(f.bundles, (b) => b.sew_in_qty) > 0, startTypes: ['SEWING_IN', 'SEWING_OUT'] });
  if (!f.bundles.length) { A.SEWING.starts.push(...f.sewingOut.map((s) => ymd(s.first_date))); A.SEWING.ends.push(...f.sewingOut.map((s) => ymd(s.last_date))); }
  A.CHECKING = floor('CHECKING', 'chk_pass_qty', { extraStarted: sum(f.bundles, (b) => n(b.chk_pass_qty) + n(b.chk_reject_qty)) > 0, startTypes: ['CHECKING_QC'] });
  A.FINISHING = floor('FINISHING', 'fin_good_qty', { extraStarted: sum(f.bundles, (b) => b.fin_in_qty) > 0, startTypes: ['FINISHING_IN', 'FINISHING_OUT'] });
  const qcPassed = rule.units(f.bundles, (b) => b.qc_pass_qty) || sum(f.finalQc, (q) => q.passed);
  A.FINAL_QC = acc({
    started: qcPassed > 0, complete: enough(qcPassed), done: qcPassed || null, target: orderUnits, unit: U,
    starts: f.finalQc.map((q) => ymd(q.first_date)), ends: f.finalQc.map((q) => ymd(q.last_date)),
  });

  // ── Dispatch ──
  const fgRows = f.fgReceipts.map((r) => ({ ...r, q: n(r.line_qty) }));
  const fgHeads = [...new Map(f.fgReceipts.map((r) => [r.id, r])).values()];
  const fgQty = rule.units(fgRows, (r) => r.q) || (sum(fgRows, (r) => r.q) ? 0 : sum(fgHeads, (r) => r.total_qty));
  A.FG_RECEIPT = acc({
    started: fgHeads.length > 0, complete: enough(fgQty), done: fgQty, target: orderUnits, unit: U,
    starts: fgHeads.map((r) => ymd(r.receipt_date)), ends: fgHeads.map((r) => ymd(r.receipt_date)),
    docs: fgHeads.map((r) => ({ type: 'FG receipt', no: r.receipt_no, date: ymd(r.receipt_date), status: r.source_type, qty: n(r.total_qty), unit: 'pcs', link: '/production/fg-receipts' })),
  });
  const bundlePacked = rule.units(f.bundles, (b) => b.packed_qty);
  const packDocQty = rule.units(f.packings, (p) => p.total_qty);
  const packedQty = Math.max(bundlePacked, packDocQty);
  const openPack = f.packings.filter((p) => !FINISHED.test(p.order_status ?? ''));
  A.PACKING = acc({
    started: packedQty > 0 || f.packings.length > 0 || f.packingLists.length > 0, complete: enough(packedQty), done: packedQty, target: orderUnits, unit: U,
    starts: f.packings.map((p) => ymd(p.pack_date)), ends: [...f.packings.map((p) => ymd(p.completed_at ?? p.pack_date))], dues: openPack.map((p) => ymd(p.target_date)),
    docs: [...f.packings.map((p) => ({ type: 'Packing order', no: p.pack_no, date: ymd(p.pack_date), due: ymd(p.target_date), status: p.order_status, qty: n(p.total_qty), unit: `of ${fmt(n(p.planned_qty))} pcs`, party: p.part_name, link: '/logistics/packing' })),
      ...f.packingLists.map((p) => ({ type: 'Packing list', no: p.pl_no, date: ymd(p.pl_date), status: p.status, qty: n(p.total_qty), unit: 'pcs', link: `/logistics/packing-lists/${p.id}` })),
      ...dcsOf('PACKING').map(dcDoc)],
  });
  const sailed = f.shipments.filter((s) => s.atd || /SAILED|TRANSIT|ARRIVED|DELIVERED/i.test(s.tracking_status ?? ''));
  const shipped = sum(f.dispatches, (d) => d.total_qty) || sum(sailed, (s) => s.total_qty);
  const shipFloor = orderPcs * (1 - n(so.tolerance_minus_pct) / 100);
  A.SHIPMENT = acc({
    started: f.dispatches.length + f.shipments.length > 0, complete: shipped > 0 && shipped >= shipFloor * 0.999,
    done: shipped, target: orderPcs, unit: 'pcs', starts: f.dispatches.map((d) => ymd(d.dispatch_date)),
    ends: [...f.dispatches.map((d) => ymd(d.dispatch_date)), ...sailed.map((s) => ymd(s.atd))],
    docs: [...f.dispatches.map((d) => ({ type: 'Dispatch', no: d.dispatch_no, date: ymd(d.dispatch_date), status: d.delivered_date ? 'DELIVERED' : 'DISPATCHED', qty: n(d.total_qty), unit: 'pcs', party: d.vehicle_no, link: `/logistics/dispatches/${d.id}` })),
      ...f.shipments.map((s) => ({ type: 'Shipment', no: s.shipment_no, date: ymd(s.atd ?? s.etd ?? s.created_at), due: ymd(s.etd), status: s.tracking_status, qty: n(s.total_qty), unit: 'pcs', party: s.vessel_name, link: `/logistics/shipments/${s.id}` }))],
  });

  // ── Finance ──
  const finals = f.invoices.filter((i) => i.doc_status === 'FINAL');
  const currency = f.invoices[0]?.currency_code ?? so.currency_code ?? '';
  const invUnit = f.invoices[0]?.uqc === 'SET' ? 'sets' : 'pcs';
  // the invoice may count sets while dispatch counts pieces
  const perInvUnit = invUnit === 'sets' && orderUnits > 0 ? orderPcs / orderUnits : 1;
  const invTarget = shipped ? Math.round(shipped / perInvUnit) : invUnit === 'sets' ? orderUnits : orderPcs;
  const invQty = sum(finals, (i) => i.qty);
  A.INVOICE = acc({
    started: f.invoices.length > 0, complete: finals.length > 0 && invQty >= invTarget * 0.999,
    done: f.invoices.length ? invQty : null, target: f.invoices.length ? invTarget : null, unit: invUnit,
    note: f.invoices.length && !finals.length ? 'Invoice is still a draft' : null,
    starts: f.invoices.map((i) => ymd(i.invoice_date)), ends: finals.map((i) => ymd(i.finalized_at ?? i.invoice_date)),
    docs: f.invoices.map((i) => ({ type: 'Commercial invoice', no: i.invoice_no, date: ymd(i.invoice_date), status: i.doc_status, qty: money ? round(n(i.amount)) : null, unit: money ? i.currency_code : '', link: `/export/invoices/${i.id}` })),
  });
  const billed = new Set(f.shippingBills.map((s) => Number(s.invoice_id)));
  A.SHIPPING_BILL = acc({
    started: f.shippingBills.length > 0, complete: finals.length > 0 && finals.every((i) => billed.has(Number(i.id))),
    starts: f.shippingBills.map((s) => ymd(s.sb_date)), ends: f.shippingBills.map((s) => ymd(s.leo_date ?? s.sb_date)),
    docs: f.shippingBills.map((s) => ({ type: 'Shipping bill', no: s.sb_no, date: ymd(s.sb_date), status: s.leo_date ? 'LEO GIVEN' : 'FILED', link: `/export/shipping-bills/${s.id}` })),
  });
  const invoiced = sum(finals, (i) => i.amount);
  const realised = sum(f.receipts, (r) => n(r.allocated_fc) * n(r.share));
  A.PAYMENT = acc({
    started: f.receipts.length > 0, complete: invoiced > 0 && realised >= invoiced * 0.995,
    done: money && invoiced ? round(realised) : null, target: money && invoiced ? round(invoiced) : null, unit: money ? currency : '',
    starts: f.receipts.map((r) => ymd(r.receipt_date)), ends: f.receipts.map((r) => ymd(r.receipt_date)),
    dues: f.shippingBills.map((s) => ymd(s.brc_due_date)),
    docs: money ? f.receipts.map((r) => ({ type: 'Bank receipt', no: r.receipt_no, date: ymd(r.receipt_date), qty: round(n(r.allocated_fc) * n(r.share)), unit: currency })) : [],
  });
  const claimed = sum(f.incentives, (i) => n(i.claim_amount) * n(i.share));
  const got = sum(f.incentives, (i) => n(i.received_amount) * n(i.share));
  A.INCENTIVE = acc({
    started: f.incentives.length > 0, complete: claimed > 0 && got >= claimed * 0.995,
    done: money && claimed ? round(got) : null, target: money && claimed ? round(claimed) : null, unit: money ? 'INR' : '',
    starts: f.incentives.map((i) => ymd(i.claim_date)), ends: f.incentives.map((i) => ymd(i.credit_date)),
    docs: money ? f.incentives.map((i) => ({ type: 'Export benefit', no: i.incentive_type, date: ymd(i.claim_date ?? i.created_at), status: i.status, qty: round(n(i.claim_amount) * n(i.share)), unit: 'INR', link: '/export/incentives' })) : [],
  });

  // ── Planned dates (T&A): one row per activity code, a completed copy wins over an open duplicate ──
  const acts = new Map<string, any>();
  for (const a of f.tnaActivities) { const cur = acts.get(a.activity_code); if (!cur || (cur.status !== 'COMPLETED' && a.status === 'COMPLETED')) acts.set(a.activity_code, a); }

  const shipDate = ymd(so.ship_date) ?? ymd(so.delivery_date) ?? ymd(f.tna?.shipment_date);
  const shipmentDone = A.SHIPMENT.complete;
  const closed = so.approval_state === 'CLOSED' || so.approval_state === 'CANCELLED';
  /** Has any later step of the floor / dispatch / finance chain got records? Then an empty step before it was skipped. */
  const laterStarted = STAGES.map((_, i) => STAGES.slice(i + 1).some((s) => !['SAMPLES', 'COSTING', 'BOM', 'MRP'].includes(s.key) && A[s.key]!.started));

  const stages: Stage[] = STAGES.map((def, i) => {
    const a = A[def.key]!;
    const plan = (def.codes as readonly string[]).map((c) => acts.get(c)).filter(Boolean);
    const planned_start = minOf(plan.map((p) => ymd(p.planned_start_date)));
    const planned_end = maxOf(plan.map((p) => ymd(p.planned_end_date)));
    let status: StageStatus = a.complete ? 'DONE' : a.started ? 'IN_PROGRESS' : 'PENDING';
    let note = a.note ?? null;
    let actual_end = a.complete ? maxOf(a.ends) : null;
    // a step ticked off by a person in T&A, with no document of its own (tech pack, samples …)
    if (status === 'PENDING' && plan.length && plan.every((p) => p.status === 'COMPLETED' && p.completed_by)) {
      status = 'DONE'; note = 'Marked complete in Time & Action'; actual_end = maxOf(plan.map((p) => ymd(p.actual_end_date)));
    }
    if (status === 'PENDING' && laterStarted[i]) status = plan.length || !('optional' in def) ? 'NOT_RECORDED' : 'NOT_REQUIRED';
    else if (status === 'PENDING' && 'optional' in def && !plan.length) status = 'NOT_REQUIRED';
    const due = planned_end ?? minOf(a.dues);
    // a step the order has already moved past is no longer what delays it: planning and materials once everything is cut,
    // the floor once everything is packed
    const passed = ((def.phase === 'Planning' || def.phase === 'Materials') && A.CUTTING!.complete) || (def.phase === 'Production' && A.PACKING!.complete);
    const open = (status === 'PENDING' || status === 'IN_PROGRESS') && !closed && !shipmentDone && !passed && def.phase !== 'Finance';
    const overdue_days = open && due && due < today ? dayDiff(due, today) : 0;
    const late_days = status === 'DONE' && planned_end && actual_end && actual_end > planned_end ? dayDiff(planned_end, actual_end) : 0;
    const pct = status === 'DONE' ? 100 : a.target && a.done != null ? Math.min(Math.round((a.done / a.target) * 100), 99) : status === 'IN_PROGRESS' ? 50 : 0;
    return {
      key: def.key, label: def.label, phase: def.phase, status, done: a.done, target: a.target, unit: a.unit, pct,
      planned_start, planned_end, due, actual_start: minOf(a.starts), actual_end, overdue_days, late_days, note,
      docs: a.docs.sort((x, y) => String(x.date ?? '').localeCompare(String(y.date ?? ''))),
    };
  });
  const by = (k: StageKey) => stages.find((s) => s.key === k)!;

  // Weighted progress over the stages that apply to this order
  const applies = stages.filter((s) => s.status !== 'NOT_REQUIRED' && s.status !== 'NOT_RECORDED');
  const weight = (k: StageKey) => STAGES.find((d) => d.key === k)!.weight;
  const total = sum(applies, (s) => weight(s.key)) || 1;
  const progress = Math.round(sum(applies, (s) => weight(s.key) * s.pct) / total);

  // Where the order is now follows the goods: the furthest step being worked on, otherwise the next one not yet started.
  // Money steps only take over once the goods have left (an advance receipt does not move an order to "Payment").
  const goods = stages.filter((s) => !['SAMPLES', 'COSTING', 'INCENTIVE'].includes(s.key) && (shipmentDone || s.phase !== 'Finance'));
  const working = goods.filter((s) => s.status === 'IN_PROGRESS' && !['ORDER', 'BOM'].includes(s.key));
  const lastDone = goods.map((s) => s.status === 'DONE').lastIndexOf(true);
  const current = !approved && !working.length ? by('ORDER') : working.at(-1) ?? goods.slice(lastDone + 1).find((s) => s.status === 'PENDING') ?? null;

  // Last thing that happened
  const dates = [
    ...stages.flatMap((s) => s.docs.map((d) => d.date)), ...f.movements.map((m) => ymd(m.day)), ymd(so.created_at), ymd(so.updated_at),
  ].filter((d): d is string => !!d && d <= today);
  const last_activity = maxOf(dates);
  const idle_days = last_activity ? Math.max(dayDiff(last_activity, today), 0) : null;

  // ── Alerts ──
  const alerts: { severity: 'HIGH' | 'MEDIUM' | 'INFO'; stage: StageKey; text: string }[] = [];
  const alert = (severity: 'HIGH' | 'MEDIUM' | 'INFO', stage: StageKey, t: string) => alerts.push({ severity, stage, text: t });
  const workStarted = stages.some((s) => ['Materials', 'Production', 'Dispatch'].includes(s.phase) && (s.status === 'DONE' || s.status === 'IN_PROGRESS'));
  const daysLeft = shipDate ? dayDiff(today, shipDate) : null;
  if (!closed) {
    if (!shipDate) alert('HIGH', 'ORDER', 'No ship date on the order, so delay cannot be judged');
    else if (daysLeft! < 0 && !shipmentDone) alert('HIGH', 'SHIPMENT', `Ship date passed ${-daysLeft!} day(s) ago; ${fmt(Math.max(orderPcs - shipped, 0))} pcs not dispatched`);
    for (const s of stages) if (s.overdue_days > 0) alert(s.overdue_days > 3 ? 'HIGH' : 'MEDIUM', s.key, `${s.label} is ${s.overdue_days} day(s) past its date`);
    // one line per contractor and step, however many DCs they are late on
    const lateDcs = new Map<string, any[]>();
    for (const d of dcs) if (d.pending > 0 && d.expected_return && ymd(d.expected_return)! < today) {
      const key = `${d.kind ?? 'SEWING'}|${d.party_name ?? 'In-house unit'}`;
      lateDcs.set(key, [...(lateDcs.get(key) ?? []), d]);
    }
    for (const [key, list] of lateDcs) {
      const [kind, party] = key.split('|');
      const oldest = Math.max(...list.map((d) => dayDiff(ymd(d.expected_return)!, today)));
      alert('HIGH', kind as StageKey, `${party} still holds ${fmt(sum(list, (d) => d.pending))} pcs past the return date on ${list.length === 1 ? list[0].challan_no : `${list.length} DCs`} (${oldest} day(s) over)`);
    }
    if (!approved && workStarted) alert('MEDIUM', 'ORDER', `Work has started but the order is still ${text(so.approval_state) || 'a draft'}`);
    if (boms.length && !bomOk.length && by('CUTTING').status !== 'PENDING') alert('MEDIUM', 'BOM', 'Production has started on a BOM that is not approved');
    if (f.cuttingPlans.length && f.cuttingPlans.every((p) => FINISHED.test(p.status)) && cutQty < orderUnits) alert('HIGH', 'CUTTING', `Cutting is closed ${fmt(orderUnits - cutQty)} ${U} short of the order`);
    if (shipped > 0 && !finals.length) alert('HIGH', 'INVOICE', 'Goods are dispatched but there is no final invoice');
    if (finals.length && finals.some((i) => !billed.has(Number(i.id)))) alert('MEDIUM', 'SHIPPING_BILL', 'A final invoice has no shipping bill');
    if (idle_days != null && idle_days > 7 && workStarted && !shipmentDone) alert('MEDIUM', current?.key ?? 'ORDER', `Nothing has been recorded for ${idle_days} days`);
  }
  const lost = sum(f.bundles, (b) => bundleAvail(b).rejected);
  if (lost > 0) alert('MEDIUM', 'SEWING', `${fmt(lost)} pcs rejected or lost on the floor`);
  const stray = rule.parts.length ? [...new Set(f.bundles.map((b) => String(b.part_name ?? '')).filter((p) => p && !rule.parts.includes(p)))] : [];
  if (stray.length) alert('MEDIUM', 'CUTTING', `Bundles carry part ${stray.join(', ')}, but the order lines only have ${rule.parts.join(', ')}. Check the part names: quantities may be counted twice`);
  if (!f.tna && !closed) alert('INFO', 'ORDER', 'No Time & Action schedule: planned dates per step are missing');
  const rank = { HIGH: 0, MEDIUM: 1, INFO: 2 };
  alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);

  const overdue = stages.some((s) => s.overdue_days > 0);
  const soon = stages.some((s) => (s.status === 'PENDING' || s.status === 'IN_PROGRESS') && !(A.CUTTING!.complete && (s.phase === 'Planning' || s.phase === 'Materials')) && s.planned_end && s.planned_end >= today && dayDiff(today, s.planned_end) <= 3);
  const health: Health = so.approval_state === 'CANCELLED' ? 'CANCELLED' : so.approval_state === 'CLOSED' ? 'CLOSED' : shipmentDone ? 'SHIPPED'
    : daysLeft != null && daysLeft < 0 ? 'LATE' : overdue ? 'DELAYED' : (daysLeft != null && daysLeft <= 14 && packedQty < orderUnits * 0.75) || soon ? 'AT_RISK'
      : !approved && !workStarted ? 'DRAFT' : !shipDate ? 'NO_DATE' : 'ON_TRACK';

  const head = {
    id: Number(so.id), so_no: so.so_no, io_no: so.io_no, job_no: io, buyer: so.buyer_name, buyer_po_no: so.buyer_po_no, season: so.season,
    merchandiser: so.merchandiser_name, so_date: so.so_date, ship_date: shipDate, days_left: daysLeft, approval_state: so.approval_state,
    qty: orderUnits, unit: U, pcs: orderPcs,
    value: money ? n(so.total_amount) : null, currency: so.currency_code,
    styles: [...new Map(f.lines.map((l) => [l.style_id, { code: l.style_code, name: l.style_name, image: l.image_url }])).values()],
  };
  const summary = {
    ...head, health, progress,
    current: current ? { key: current.key, label: current.label, pct: current.pct, status: current.status } : null,
    strip: stages.filter((s) => s.status !== 'NOT_REQUIRED').map((s) => ({ key: s.key, label: s.label, status: s.status, pct: s.pct, overdue: s.overdue_days > 0 })),
    cut: cutQty, sewn: A.SEWING.done ?? 0, packed: packedQty, shipped,
    last_activity, idle_days, alert_count: alerts.filter((a) => a.severity !== 'INFO').length, top_alert: alerts[0]?.text ?? null,
    scheduled: !!f.tna,
  };

  // ── History: everything that happened, newest first ──
  const events: { date: string; at: string; stage: StageKey; title: string; detail: string | null; by: string | null }[] = [];
  const ev = (date: unknown, stage: StageKey, title: string, detail: string | null = null, byName: string | null = null) => {
    const d = ymd(date);
    if (d) events.push({ date: d, at: typeof date === 'string' ? d : new Date(date as Date).toISOString(), stage, title, detail, by: byName });
  };
  const qtyText = (q: unknown, unit: string) => `${fmt(n(q))} ${unit}`;
  ev(so.created_at, 'ORDER', `Order ${so.so_no} entered`, `${so.buyer_name ?? ''} · ${qtyText(orderPcs, 'pcs')}`, so.created_by_name);
  const approvals = f.changes.filter((a) => a.table_name === 'trx_sales_order' && a.new_values?.approval_state && a.new_values.approval_state !== a.old_values?.approval_state);
  for (const a of approvals) ev(a.changed_at, 'ORDER', `Order ${text(a.new_values.approval_state)}`, null, a.by_name);
  for (const c of f.cads) ev(c.created_at, 'CUTTING', `CAD ${c.req_no} ${c.cad_version ?? ''} written`, `now ${text(c.status)}`, c.by_name);
  for (const m of f.markers) ev(m.uploaded_at, 'CUTTING', `Marker ${m.marker_ref ?? ''} uploaded`, m.file_name, m.by_name);
  for (const m of f.colourMaps) {
    const what = `${m.buyer_colour_name}${m.internal_colour ? ` → ${m.internal_colour}` : ''}`;
    ev(m.created_at, 'SAMPLES', `Colour mapping made: ${what}`, m.placement, m.by_name);
    if (m.approved_at) ev(m.approved_at, 'SAMPLES', `Colour mapping approved: ${what}`, m.placement, m.approved_by_name);
  }
  for (const x of f.colourFixes) ev(x.requested_at, 'CUTTING', `Roll ${x.roll_no} colour: ${x.old_color_name} → ${x.new_color_name}`, x.reason, x.by_name);
  for (const a of f.amendments) ev(a.created_at, 'ORDER', `Amendment ${a.amendment_no} (${text(a.amendment_type)})`, a.reason, a.by_name);
  for (const x of samples) ev(x.created_at, 'SAMPLES', `Sample ${x.sample_no} requested`, text(x.sample_type), x.by_name);
  for (const c of costings) ev(c.created_at, 'COSTING', `Costing ${c.costing_no} v${c.version} prepared`, null, c.by_name);
  for (const b of boms) { ev(b.created_at, 'BOM', `BOM ${b.bom_no} created`, null, b.by_name); if (b.approved_at) ev(b.approved_at, 'BOM', `BOM ${b.bom_no} approved`, null, b.approved_by_name); }
  for (const m of f.mrp) ev(m.created_at, 'MRP', `Material planning run ${m.mrp_no}`, null, m.by_name);
  for (const p of f.pos) ev(p.created_at, 'MATERIAL_PO', `Purchase order ${p.po_no} raised`, `${p.party_name ?? ''} · ${qtyText(p.qty, 'kg')}`, p.by_name);
  for (const g of f.grns) ev(g.created_at, 'MATERIAL_GRN', `Goods receipt ${g.grn_no}`, `${g.party_name ?? ''} · ${qtyText(g.qty, 'kg')}${n(g.rejected) ? `, ${qtyText(g.rejected, 'kg')} rejected` : ''}`, g.by_name);
  for (const p of f.trimPos) ev(p.created_at, 'TRIM_PO', `Trim PO ${p.po_no} raised`, `${p.party_name ?? ''} · ${p.items} item(s)`, p.by_name);
  for (const g of f.trimGrns) ev(g.created_at, 'TRIM_GRN', `Trim receipt ${g.grn_no}`, g.party_name, g.by_name);
  for (const r of f.yarnProc.filter((x) => x.status !== 'DRAFT')) ev(r.created_at, 'YARN_PROCESS', `${r.ypo_no}: yarn sent for ${text(r.process_code)}`, `${r.party_name ?? ''} · ${qtyText(r.sent_kg, 'kg')}`, r.by_name);
  for (const r of f.knitting) ev(r.created_at, 'KNITTING', `Knitting program ${r.program_no}`, `${qtyText(r.required_qty_kg, 'kg')} · now ${text(r.status)}`, r.by_name);
  for (const r of f.fabricProc.filter((x) => x.status !== 'DRAFT')) ev(r.created_at, 'FABRIC_PROCESS', `${r.fpo_no}: fabric sent for ${text(r.sub_process)}`, `${r.party_name ?? ''} · ${qtyText(r.input_weight_kg, 'kg')}`, r.by_name);
  for (const p of f.cuttingPlans) ev(p.created_at, 'CUTTING', `Cutting plan ${p.plan_no}`, `${p.part_name ?? ''} · ${qtyText(p.planned_cut_qty, 'pcs planned')}`, p.by_name);
  for (const c of f.cuttings) ev(c.created_at, 'CUTTING', `Cut ${c.cut_no}`, qtyText(c.total_pieces, 'pcs'), c.by_name);
  for (const d of dcs) ev(d.issued_at ?? d.created_at, d.kind ?? 'SEWING', `${d.challan_no}: sent for ${String(d.stage_name ?? 'process').toLowerCase()}`, `${d.party_name ?? 'In-house unit'} · ${qtyText(d.qty, 'pcs')}`, d.by_name);
  const MOVE: Record<string, [StageKey, string]> = {
    BUNDLE_CREATE: ['CUTTING', 'Bundles created'], SEWING_IN: ['SEWING', 'Loaded on sewing line'], SEWING_OUT: ['SEWING', 'Sewn'],
    CHECKING_QC: ['CHECKING', 'Checked'], FINISHING_IN: ['FINISHING', 'Sent to finishing'], FINISHING_OUT: ['FINISHING', 'Finished'],
    FINAL_QC: ['FINAL_QC', 'Final inspection'], FG_RECEIPT: ['FG_RECEIPT', 'Received in finished goods store'], PACK: ['PACKING', 'Packed'],
    UNPACK: ['PACKING', 'Unpacked'], DC_RECEIPT: ['SEWING', 'Received back on a process DC'], DC_RETURN: ['SEWING', 'Returned unprocessed'],
  };
  for (const m of f.movements) if (MOVE[m.txn_type]) ev(m.at, MOVE[m.txn_type][0], MOVE[m.txn_type][1], `${qtyText(m.qty, 'pcs')} · ${m.bundles} bundle(s)`, m.by_name);
  for (const r of fgHeads) if (!f.bundles.length) ev(r.created_at, 'FG_RECEIPT', `FG receipt ${r.receipt_no}`, qtyText(r.total_qty, 'pcs'), r.by_name);
  for (const p of f.packings) ev(p.created_at, 'PACKING', `Packing order ${p.pack_no} opened`, qtyText(p.planned_qty, 'pcs planned'), p.by_name);
  for (const p of f.packingLists) ev(p.confirmed_at ?? p.created_at, 'PACKING', `Packing list ${p.pl_no} ${p.confirmed_at ? 'confirmed' : 'drafted'}`, qtyText(p.total_qty, 'pcs'), p.by_name);
  for (const d of f.dispatches) ev(d.created_at, 'SHIPMENT', `Dispatch ${d.dispatch_no}`, `${qtyText(d.total_qty, 'pcs')}${d.vehicle_no ? ` · ${d.vehicle_no}` : ''}`, d.by_name);
  for (const x of f.shipments) { ev(x.created_at, 'SHIPMENT', `Shipment ${x.shipment_no} booked`, x.vessel_name); if (x.atd) ev(x.atd, 'SHIPMENT', `Shipment ${x.shipment_no} departed`, x.bl_no ? `BL ${x.bl_no}` : null); }
  for (const i of f.invoices) ev(i.finalized_at ?? i.created_at, 'INVOICE', `Invoice ${i.invoice_no} ${i.doc_status === 'FINAL' ? 'finalised' : 'drafted'}`, money ? `${i.currency_code ?? ''} ${fmt(n(i.amount))}` : null, i.by_name);
  for (const x of f.shippingBills) ev(x.sb_date ?? x.created_at, 'SHIPPING_BILL', `Shipping bill ${x.sb_no}`);
  if (money) for (const r of f.receipts) ev(r.receipt_date, 'PAYMENT', `Payment ${r.receipt_no} received`, `${currency} ${fmt(n(r.allocated_fc) * n(r.share))}`, r.by_name);
  for (const a of acts.values()) if (a.completed_by) ev(a.completed_at ?? a.actual_end_date, 'ORDER', `T&A: ${a.activity_name} marked complete`, a.remarks, a.completed_by_name);
  events.sort((a, b) => b.at.localeCompare(a.at));

  // ── Who is on it, and the last thing anyone did ──
  const areaOf = (k: string) => STAGES.find((d) => d.key === k)?.label ?? k;
  const touches = [
    ...events.map((e) => ({ by: e.by, at: e.at, date: e.date, area: areaOf(e.stage) })),
    ...f.changes.map((c) => ({ by: c.by_name as string | null, at: new Date(c.changed_at).toISOString(), date: ymd(c.changed_at)!, area: areaOf(c.stage) })),
  ];
  const latest = touches.filter((t) => t.by).sort((a, b) => b.at.localeCompare(a.at))[0];
  const who = people(f, touches, approvals.find((a) => a.new_values.approval_state === 'APPROVED')?.by_name ?? null);
  Object.assign(summary, {
    assigned_to: who.assigned_to, involved: who.team.map((p) => p.name),
    last_by: latest?.by ?? null, last_by_date: latest?.date ?? null,
  });
  if (!opts.detail) return { summary, stages };

  // ── Where every piece is right now (counted from the bundles) ──
  const at = f.bundles.map((b) => bundleAvail(b));
  const s = (k: keyof ReturnType<typeof bundleAvail>) => sum(at, (x) => x[k]);
  const packedPcs = s('packed');
  const position = f.bundles.length ? [
    { key: 'cut', label: 'Cut, waiting to be sewn', qty: s('cut') },
    { key: 'out_cut', label: 'Panels out for print / embroidery', qty: s('out_cut') },
    { key: 'sewing', label: 'On the sewing line', qty: s('sewing_wip') + s('out_wip') },
    { key: 'sewn', label: 'Sewn, waiting for checking / ironing', qty: s('sewn') },
    { key: 'out_sewn', label: 'Out for washing / process', qty: s('out_sewn') },
    { key: 'finishing', label: 'In ironing / finishing', qty: s('finishing_wip') },
    { key: 'ready', label: 'Finished, not yet in store', qty: s('pack') + s('out_pack') },
    { key: 'fg', label: 'In finished goods store', qty: s('fg') },
    { key: 'packed', label: 'Packed, not dispatched', qty: Math.max(packedPcs - shipped, 0) },
    { key: 'shipped', label: 'Dispatched', qty: Math.min(packedPcs, shipped) },
    { key: 'lost', label: 'Rejected / lost', qty: lost },
  ] : [];

  const contractors = dcs.filter((d) => d.pending > 0).map((d) => ({
    challan_no: d.challan_no, process: d.stage_name, party: d.party_name ?? 'In-house unit', sent: n(d.qty), received: n(d.received), pending: d.pending,
    date: ymd(d.challan_date), due: ymd(d.expected_return), overdue_days: d.expected_return && ymd(d.expected_return)! < today ? dayDiff(ymd(d.expected_return)!, today) : 0,
  }));

  // ── Colour × size (× part) ──
  const cells = new Map<string, any>();
  const cell = (r: any) => {
    const part = String(r.part_name ?? '');
    const key = `${part}|${r.color_id}|${r.size_id}`;
    if (!cells.has(key)) cells.set(key, { part, color: r.color_name ?? '', size: r.size_code ?? '', sort: n(r.sort_order), ordered: 0, cut: 0, sewn: 0, finished: 0, fg: 0, packed: 0 });
    return cells.get(key);
  };
  for (const r of f.orderSkus) cell(r).ordered += n(r.qty);
  for (const b of f.bundles) { const c = cell(b); c.cut += n(b.qty); c.sewn += n(b.sew_good_qty); c.finished += n(b.fin_good_qty); c.packed += n(b.packed_qty); }
  for (const r of fgRows) if (r.color_id != null) { const key = `${r.part_name}|${r.color_id}|${r.size_id}`; if (cells.has(key)) cells.get(key).fg += r.q; }
  const matrix = [...cells.values()].sort((a, b) => a.part.localeCompare(b.part) || a.color.localeCompare(b.color) || a.sort - b.sort || a.size.localeCompare(b.size, 'en', { numeric: true }));

  const milestones = [...acts.values()].sort((a, b) => n(a.sequence_no) - n(b.sequence_no)).map((a) => ({
    code: a.activity_code, name: a.activity_name, planned_start: ymd(a.planned_start_date), planned_end: ymd(a.planned_end_date),
    actual_end: ymd(a.actual_end_date), status: a.status, completed_by: a.completed_by_name ?? null,
  }));

  return {
    summary, stages, alerts, position, contractors, matrix, events,
    people: who, changes: changeLog(f, money),
    schedule: f.tna ? { id: Number(f.tna.id), tna_no: f.tna.tna_no, status: f.tna.status, shipment_date: ymd(f.tna.shipment_date), milestones } : null,
  };
}
