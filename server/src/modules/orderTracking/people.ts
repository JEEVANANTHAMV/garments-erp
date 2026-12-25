/**
 * Order Tracker — who is on an order and who changed what. Pure: reads the facts of one order and returns the change log
 * (field, old value, new value, person, time) and the list of people with the part each one played.
 */
import { asJson, type OrderFacts } from './facts.js';

export interface ChangeField { field: string; from: string | null; to: string | null }
export interface Change {
  at: string; by: string | null; stage: string; doc: string; link: string | null;
  action: string; reason: string | null; fields: ChangeField[];
}

/** Bookkeeping columns that mean nothing to a reader. */
const SKIP = /^(id|ids|company_id|so_id|created_at|created_by|updated_at|updated_by|row_version|is_deleted|status_id|lines|composition|data_json|signoff_json|source_bom_id|source_id|map_id)$|_(at|by|json)$/i;
/** Values only export / accounts users may read. */
const MONEY = /(amount|value|price|cost|fob|cif|freight|insurance|charge|tax|gst|tds|tcs|discount|commission|margin|credit|debit|payment|(^|_)rate$|_rate_|^lc_|exchange_rate)/i;
const SECRET = /(password|token|secret)/i;
const LABEL: Record<string, string> = {
  so_no: 'Order no', io_no: 'I/O no', so_date: 'Order date', buyer_po_no: 'Buyer PO no', buyer_po_date: 'Buyer PO date', order_qty: 'Order quantity',
  plan_cut_qty: 'Plan cut quantity', planned_cut_qty: 'Planned cut quantity', actual_cut_qty: 'Actual cut quantity', color_id: 'Colour',
  color_name: 'Colour', fabric_id: 'Fabric', buyer_id: 'Buyer', merchandiser_id: 'Merchandiser', supplier_id: 'Supplier', vendor_id: 'Vendor',
  style_id: 'Style', internal_colour_id: 'Internal colour', buyer_colour_name: 'Buyer colour', approval_state: 'Approval', ship_date: 'Ship date',
  cad_version: 'CAD version', cad_sync: 'Copied from CAD', fabric_kg: 'Fabric (kg)', yarn_kg: 'Yarn (kg)', plan_cut_pcs: 'Plan cut (pcs)',
};
const label = (k: string) => LABEL[k] ?? (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_id$/, '').replace(/_/g, ' ');
const CODE = /^[A-Z]+(_[A-Z]+)*$/;

function show(field: string, v: unknown, names: Map<string, string>): string | null {
  if (v == null || v === '') return null;
  if (Array.isArray(v)) {
    const parts = v.map((x) => (x && typeof x === 'object' ? [(x as any).part_name ?? (x as any).name ?? (x as any).size_code, (x as any).qty_per_set].filter(Boolean).join(' × ') : String(x)));
    return parts.filter(Boolean).join(', ') || null;
  }
  if (v && typeof v === 'object') return null;
  if (/_id$/.test(field)) return names.get(`${field}:${Number(v)}`) ?? null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/.test(s) || /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    return d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  }
  if (/^-?\d+\.\d+$/.test(s)) return String(Number(s));
  if (/^(is_|has_)/.test(field)) return Number(v) ? 'Yes' : 'No';
  return CODE.test(s) && /status|state|type|mode|action/i.test(field) ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : s;
}

const same = (a: unknown, b: unknown) => {
  if (a == null || a === '') return b == null || b === '';
  if (b == null || b === '') return false;
  if (typeof a !== 'object' && typeof b !== 'object' && !Number.isNaN(Number(a)) && !Number.isNaN(Number(b))) return Number(a) === Number(b);
  return JSON.stringify(a) === JSON.stringify(b);
};

/** Field differences between two audit snapshots. `hidden` counts money fields a non-finance user may not read. */
export function diffValues(before: any, after: any, names: Map<string, string>, money: boolean) {
  const fields: ChangeField[] = [];
  let hidden = 0;
  if (!after || typeof after !== 'object') return { fields, hidden };
  const full = !!before && typeof before === 'object';
  // a full earlier snapshot: only what differs; otherwise the new values are a note of what was done
  for (const k of Object.keys(after)) {
    if (k === 'qty_by') continue;
    if (SKIP.test(k) || SECRET.test(k)) continue;
    if (full && k in before && same(before[k], after[k])) continue;
    if (full && !(k in before) && Object.keys(before).length > 5) continue;
    const from = full ? show(k, before[k], names) : null;
    const to = show(k, after[k], names);
    if (from == null && to == null) continue;
    if (from === to) continue;
    if (MONEY.test(k)) { if (!money) { hidden += 1; continue; } }
    fields.push({ field: label(k), from, to });
  }
  // order quantities by part, colour and size
  const q0 = before?.qty_by, q1 = after?.qty_by;
  if (q0 && q1) {
    for (const k of [...new Set([...Object.keys(q0), ...Object.keys(q1)])].sort()) {
      if (!same(q0[k], q1[k])) fields.push({ field: `Quantity ${k}`, from: q0[k] == null ? null : String(q0[k]), to: q1[k] == null ? 'removed' : String(q1[k]) });
    }
  }
  return { fields, hidden };
}

const iso = (v: unknown) => new Date(v as string).toISOString();
const verb = (a: any) => {
  if (a.action === 'INSERT') return 'Created';
  if (a.action === 'DELETE') return 'Deleted';
  const state = a.new_values?.approval_state ?? a.new_values?.status;
  const was = a.old_values?.approval_state ?? a.old_values?.status;
  return state && state !== was ? String(state).charAt(0) + String(state).slice(1).toLowerCase().replace(/_/g, ' ') : 'Changed';
};

export function changeLog(f: OrderFacts, money: boolean): Change[] {
  const list: Change[] = [];
  const logged = new Set(f.colourMapLog.map((l) => Number(l.map_id)));
  for (const a of f.changes) {
    // colour mappings have a richer log of their own
    if (a.table_name === 'mst_style_colour_map' && logged.has(Number(a.record_id))) continue;
    const costing = a.table_name === 'trx_costing';
    const { fields, hidden } = a.action === 'UPDATE' && !(costing && !money) ? diffValues(a.old_values, a.new_values, f.names, money) : { fields: [], hidden: 0 };
    // saved again with nothing different is not a change
    if (a.action === 'UPDATE' && !fields.length && !hidden && !costing && a.old_values && a.new_values) continue;
    const v = a.new_values ?? {};
    // a note such as {action: 'POST'} or {status: 'APPROVED'} is the headline, not a field
    const action = typeof v.action === 'string' ? String(v.action).charAt(0) + String(v.action).slice(1).toLowerCase().replace(/_/g, ' ') : verb(a);
    list.push({
      at: iso(a.changed_at), by: a.by_name, stage: a.stage, doc: a.doc, link: a.link, action,
      reason: v.reason ?? v.remarks ?? v.size_tolerance_override ?? (hidden ? 'Amounts were also changed' : null),
      fields: fields.filter((x) => !['Reason', 'Action', 'Remarks'].includes(x.field) || x.from != null).filter((x) => !(x.from == null && x.to?.toLowerCase() === action.toLowerCase())),
    });
  }
  const mapName = (id: unknown) => f.colourMaps.find((m) => Number(m.id) === Number(id));
  for (const l of f.colourMapLog) {
    const m = mapName(l.map_id);
    const before = asJson(l.old_value), after = asJson(l.new_value);
    const fields = after && typeof after === 'object' ? diffValues(before, after, f.names, money).fields
      : before != null || after != null ? [{ field: 'Value', from: before == null ? null : String(before), to: after == null ? null : String(after) }] : [];
    list.push({
      at: iso(l.created_at), by: l.by_name, stage: 'SAMPLES', link: null, reason: l.reason ?? null, fields,
      doc: `Colour mapping ${m?.buyer_colour_name ?? ''}${m?.internal_colour ? ` → ${m.internal_colour}` : ''}`.trim(),
      action: String(l.action ?? 'Changed').charAt(0) + String(l.action ?? 'Changed').slice(1).toLowerCase().replace(/_/g, ' '),
    });
  }
  for (const x of f.colourFixes) {
    const fields: ChangeField[] = [{ field: 'Colour', from: x.old_color_name, to: x.new_color_name }];
    if ((x.old_shade ?? '') !== (x.new_shade ?? '')) fields.push({ field: 'Shade', from: x.old_shade, to: x.new_shade });
    const doc = `Roll ${x.roll_no} (${Number(x.qty_kg)} kg) · ${x.fix_no}`;
    list.push({ at: iso(x.requested_at), by: x.by_name, stage: 'CUTTING', doc, link: null, action: 'Colour correction asked', reason: x.reason, fields });
    if (x.approved_at) list.push({ at: iso(x.approved_at), by: x.approved_by_name, stage: 'CUTTING', doc, link: null, action: x.status === 'REJECTED' ? 'Colour correction rejected' : 'Colour correction approved', reason: x.approval_remarks, fields });
  }
  for (const h of f.tnaHistory) {
    const act = f.tnaActivities.find((a) => Number(a.id) === Number(h.activity_id));
    const fields: ChangeField[] = [];
    for (const [name, a, b] of [['Planned start', h.old_planned_start, h.new_planned_start], ['Planned end', h.old_planned_end, h.new_planned_end], ['Status', h.old_status, h.new_status]] as const) {
      if (b != null && !same(a, b)) fields.push({ field: name, from: show(name === 'Status' ? 'status' : 'date', a, f.names), to: show(name === 'Status' ? 'status' : 'date', b, f.names) });
    }
    if (fields.length) list.push({ at: iso(h.changed_at), by: h.by_name, stage: 'ORDER', doc: `Schedule: ${act?.activity_name ?? 'activity'}`, link: null, action: 'Changed', reason: h.reason ?? null, fields });
  }
  for (const r of f.followers) {
    const role = r.role === 'OWNER' ? 'Assigned to' : 'Follower';
    list.push({ at: iso(r.added_at), by: r.added_by_name, stage: 'ORDER', doc: 'People', link: null, action: 'Changed', reason: null, fields: [{ field: role, from: null, to: r.name }] });
    if (r.removed_at) list.push({ at: iso(r.removed_at), by: r.removed_by_name, stage: 'ORDER', doc: 'People', link: null, action: 'Changed', reason: null, fields: [{ field: role, from: r.name, to: 'removed' }] });
  }
  return list.sort((a, b) => b.at.localeCompare(a.at));
}

export interface Person { name: string; roles: string[]; areas: string[]; days: number; last: string | null }

/** Everyone connected to the order. `touches` are the dated things each person did. */
export function people(f: OrderFacts, touches: { by: string | null; date: string; area: string }[], approvedBy: string | null) {
  const current = f.followers.filter((r) => !r.removed_at);
  const owner = current.find((r) => r.role === 'OWNER');
  const followers = current.filter((r) => r.role === 'FOLLOWER');
  const map = new Map<string, { roles: Set<string>; areas: Set<string>; days: Set<string>; last: string | null }>();
  const get = (name: string) => map.get(name) ?? map.set(name, { roles: new Set(), areas: new Set(), days: new Set(), last: null }).get(name)!;
  const role = (name: unknown, r: string) => { if (name) get(String(name)).roles.add(r); };

  role(owner?.name, 'Assigned to');
  role(f.so.merchandiser_name, 'Merchandiser');
  for (const r of followers) role(r.name, 'Follower');
  role(f.so.created_by_name, 'Entered the order');
  role(approvedBy, 'Approved the order');
  for (const b of f.boms) { role(b.by_name, 'Made the BOM'); role(b.approved_by_name, 'Approved the BOM'); }
  for (const c of f.cads) role(c.by_name, 'Wrote the CAD');
  for (const m of f.markers) role(m.by_name, 'Uploaded the marker');
  for (const m of f.colourMaps) { role(m.by_name, 'Set the colour mapping'); role(m.approved_by_name, 'Approved the colour mapping'); }
  for (const x of f.colourFixes) { role(x.by_name, 'Corrected roll colour'); }
  for (const p of f.cuttingPlans) role(p.by_name, 'Planned the cutting');
  for (const t of touches) {
    if (!t.by) continue;
    const p = get(t.by);
    p.areas.add(t.area);
    p.days.add(t.date);
    if (!p.last || t.date > p.last) p.last = t.date;
  }
  const list: Person[] = [...map].map(([name, p]) => ({ name, roles: [...p.roles], areas: [...p.areas], days: p.days.size, last: p.last }))
    .sort((a, b) => (b.last ?? '').localeCompare(a.last ?? '') || a.name.localeCompare(b.name));
  return {
    assigned_to: owner?.name ?? f.so.merchandiser_name ?? null,
    owner: owner ? { user_id: Number(owner.user_id), name: owner.name } : null,
    followers: followers.map((r) => ({ id: Number(r.id), user_id: Number(r.user_id), name: r.name, added_by: r.added_by_name })),
    team: list,
  };
}
