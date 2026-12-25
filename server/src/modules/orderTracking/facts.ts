/**
 * Order Tracker — data loading. Every query takes the whole set of orders at once, so the portfolio and the single
 * order page run the same code (and therefore always show the same numbers).
 */
import { query } from '../../config/db.js';

export interface OrderFacts {
  so: any;
  lines: any[];
  orderSkus: any[];
  amendments: any[];
  audit: any[];
  samples: any[];
  costings: any[];
  boms: any[];
  mrp: any[];
  pos: any[];
  grns: any[];
  trimPos: any[];
  trimGrns: any[];
  yarnProc: any[];
  knitting: any[];
  knitRolls: any[];
  fabricProc: any[];
  cuttingPlans: any[];
  cuttings: any[];
  lays: any[];
  bundles: any[];
  movements: any[];
  dcs: any[];
  mpJobs: any[];
  sewingOut: any[];
  finalQc: any[];
  fgReceipts: any[];
  packings: any[];
  packingLists: any[];
  dispatches: any[];
  shipments: any[];
  invoices: any[];
  shippingBills: any[];
  receipts: any[];
  incentives: any[];
  tna: any | null;
  tnaActivities: any[];
}

const empty = (so: any): OrderFacts => ({
  so, lines: [], orderSkus: [], amendments: [], audit: [], samples: [], costings: [], boms: [], mrp: [], pos: [], grns: [],
  trimPos: [], trimGrns: [], yarnProc: [], knitting: [], knitRolls: [], fabricProc: [], cuttingPlans: [], cuttings: [],
  lays: [], bundles: [], movements: [], dcs: [], mpJobs: [], sewingOut: [], finalQc: [], fgReceipts: [], packings: [],
  packingLists: [], dispatches: [], shipments: [], invoices: [], shippingBills: [], receipts: [], incentives: [],
  tna: null, tnaActivities: [],
});

export const jobNo = (so: any): string => String(so.io_no || so.so_no);

/**
 * Load everything about the given orders (all non-deleted orders of the company when soIds is null).
 * `detail` adds the rows only the single-order page needs (approvals trail, size matrix).
 */
export async function loadFacts(cid: number, soIds: number[] | null, detail = false): Promise<OrderFacts[]> {
  const sos = await query<any>(
    `SELECT so.*, b.party_name AS buyer_name, cur.code AS currency_code, u.full_name AS merchandiser_name, cu.full_name AS created_by_name
       FROM trx_sales_order so
       LEFT JOIN mst_party b ON b.id = so.buyer_id
       LEFT JOIN cfg_currency cur ON cur.id = so.currency_id
       LEFT JOIN mst_user u ON u.id = so.merchandiser_id
       LEFT JOIN mst_user cu ON cu.id = so.created_by
      WHERE so.company_id = ? AND so.is_deleted = 0 ${soIds ? 'AND so.id IN (?)' : ''}
      ORDER BY so.so_date DESC, so.id DESC`, soIds ? [cid, soIds] : [cid]);
  if (!sos.length) return [];

  const out = new Map<number, OrderFacts>(sos.map((s) => [Number(s.id), empty(s)]));
  const ids = [...out.keys()];
  // documents keyed by job number: the I/O number, or the order number where no I/O was given
  const byJob = new Map<string, number>();
  for (const s of sos) { byJob.set(String(s.so_no), Number(s.id)); if (s.io_no) byJob.set(String(s.io_no), Number(s.id)); }
  const jobs = [...byJob.keys()];

  /** Attach rows to their order by so_id, falling back to the job number. */
  const put = (key: keyof OrderFacts, rows: any[]) => {
    for (const r of rows) {
      const id = r.so_id != null && out.has(Number(r.so_id)) ? Number(r.so_id) : byJob.get(String(r.io_no ?? ''));
      if (id != null) (out.get(id)![key] as any[]).push(r);
    }
  };
  const load = async (key: keyof OrderFacts, sql: string, params: unknown[]) => put(key, await query<any>(sql, params));

  await Promise.all([
    load('lines', `SELECT l.so_id, l.id, l.style_id, st.style_code, st.style_name, st.image_url, UPPER(TRIM(l.part_name)) part_name,
        l.qty_per_set, l.set_group, l.order_qty, l.plan_cut_qty
      FROM trx_sales_order_line l LEFT JOIN mst_style st ON st.id = l.style_id WHERE l.so_id IN (?)`, [ids]),
    load('amendments', `SELECT a.so_id, a.amendment_no, a.amendment_date, a.amendment_type, a.reason, a.total_qty, a.status, a.created_at, u.full_name by_name
      FROM trx_sales_order_amendment a LEFT JOIN mst_user u ON u.id = a.created_by WHERE a.so_id IN (?) AND a.company_id = ?`, [ids, cid]),
    load('boms', `SELECT so.id AS so_id, b.so_id AS bom_so_id, b.id, b.style_id, b.bom_no, b.version, b.approval_state, b.created_at, b.approved_at,
        cu.full_name by_name, au.full_name approved_by_name
      FROM trx_sales_order so
      JOIN trx_bom b ON b.company_id = so.company_id AND (b.so_id = so.id OR (b.so_id IS NULL AND b.style_id IN (SELECT style_id FROM trx_sales_order_line WHERE so_id = so.id)))
      LEFT JOIN mst_user cu ON cu.id = b.created_by LEFT JOIN mst_user au ON au.id = b.approved_by
      WHERE so.id IN (?) AND b.is_active = 1`, [ids]),
    load('mrp', `SELECT m.so_id, m.id, m.mrp_no, m.run_date, m.created_at, u.full_name by_name
      FROM trx_mrp_run m LEFT JOIN mst_user u ON u.id = m.created_by WHERE m.company_id = ? AND m.so_id IN (?)`, [cid, ids]),
    load('pos', `SELECT COALESCE(l.so_id, p.so_id) so_id, p.id, p.po_no, p.po_date, p.delivery_date, p.approval_state, p.created_at,
        v.party_name, u.full_name by_name, SUM(l.qty) qty, SUM(COALESCE(l.received_qty,0)) received_qty, SUM(COALESCE(l.short_closed,0)) short_closed,
        GROUP_CONCAT(DISTINCT l.material_type) materials
      FROM trx_purchase_order p JOIN trx_purchase_order_line l ON l.po_id = p.id
      LEFT JOIN mst_party v ON v.id = p.supplier_id LEFT JOIN mst_user u ON u.id = p.created_by
      WHERE p.company_id = ? AND p.is_deleted = 0 AND COALESCE(p.approval_state,'') NOT IN ('CANCELLED','REJECTED')
        AND COALESCE(l.so_id, p.so_id) IN (?) AND COALESCE(l.material_type,'') <> 'TRIM'
      GROUP BY COALESCE(l.so_id, p.so_id), p.id, v.party_name, u.full_name`, [cid, ids]),
    load('grns', `SELECT l.so_id, g.id, g.grn_no, g.grn_date, g.created_at, v.party_name, u.full_name by_name,
        SUM(l.received_qty - COALESCE(l.rejected_qty,0)) qty, SUM(COALESCE(l.rejected_qty,0)) rejected, GROUP_CONCAT(DISTINCT l.material_type) materials
      FROM trx_grn g JOIN trx_grn_line l ON l.grn_id = g.id LEFT JOIN mst_party v ON v.id = g.supplier_id LEFT JOIN mst_user u ON u.id = g.created_by
      WHERE g.company_id = ? AND l.so_id IN (?) AND COALESCE(l.material_type,'') <> 'TRIM' GROUP BY l.so_id, g.id, v.party_name, u.full_name`, [cid, ids]),
    load('trimPos', `SELECT l.so_id, p.io_no, p.id, p.po_no, p.po_date, p.delivery_date, p.status, p.created_at, v.party_name, u.full_name by_name,
        COUNT(*) items, SUM(LEAST(COALESCE(l.received_qty,0) / NULLIF(l.order_qty,0), 1)) received_ratio,
        SUM(CASE WHEN COALESCE(l.received_qty,0) >= l.order_qty * 0.999 OR COALESCE(l.short_closed,0) > 0 THEN 1 ELSE 0 END) items_done
      FROM trx_trim_po p JOIN trx_trim_po_line l ON l.po_id = p.id LEFT JOIN mst_party v ON v.id = p.supplier_id LEFT JOIN mst_user u ON u.id = p.created_by
      WHERE p.company_id = ? AND p.status <> 'CANCELLED' AND (l.so_id IN (?) OR p.io_no IN (?))
      GROUP BY l.so_id, p.id, v.party_name, u.full_name`, [cid, ids, jobs]),
    load('trimGrns', `SELECT g.io_no, l.so_id, g.id, g.grn_no, g.grn_date, g.status, g.created_at, v.party_name, u.full_name by_name,
        COUNT(*) items, SUM(l.received_qty) qty
      FROM trx_trim_grn g JOIN trx_trim_grn_line l ON l.grn_id = g.id LEFT JOIN mst_party v ON v.id = g.supplier_id LEFT JOIN mst_user u ON u.id = g.created_by
      WHERE g.company_id = ? AND g.status <> 'CANCELLED' AND (l.so_id IN (?) OR g.io_no IN (?)) GROUP BY l.so_id, g.id, v.party_name, u.full_name`, [cid, ids, jobs]),
    load('yarnProc', `SELECT l.so_id, l.io_no, o.id, o.ypo_no, o.ypo_date, o.process_code, o.status, o.expected_return_date, o.created_at,
        v.party_name, u.full_name by_name, SUM(l.qty_kg) sent_kg, SUM(COALESCE(l.good_kg,0)) good_kg
      FROM trx_yarn_process_order o JOIN trx_yarn_process_order_line l ON l.ypo_id = o.id
      LEFT JOIN mst_party v ON v.id = o.vendor_id LEFT JOIN mst_user u ON u.id = o.created_by
      WHERE o.company_id = ? AND o.status <> 'CANCELLED' AND (l.so_id IN (?) OR l.io_no IN (?)) GROUP BY l.so_id, l.io_no, o.id, v.party_name, u.full_name`, [cid, ids, jobs]),
    load('knitting', `SELECT k.so_id, k.io_no, k.id, k.program_no, k.program_date, k.required_date, k.required_qty_kg, k.status, k.part_name, k.created_at,
        v.party_name, u.full_name by_name
      FROM trx_knitting_program k LEFT JOIN mst_party v ON v.id = k.vendor_id LEFT JOIN mst_user u ON u.id = k.created_by
      WHERE k.company_id = ? AND k.status <> 'CANCELLED' AND (k.so_id IN (?) OR k.io_no IN (?))`, [cid, ids, jobs]),
    load('knitRolls', `SELECT k.so_id, k.io_no, r.program_id, r.receipt_date, SUM(r.net_weight_kg) kg
      FROM trx_knitting_roll r JOIN trx_knitting_program k ON k.id = r.program_id
      WHERE r.company_id = ? AND (k.so_id IN (?) OR k.io_no IN (?)) GROUP BY k.so_id, k.io_no, r.program_id, r.receipt_date`, [cid, ids, jobs]),
    load('fabricProc', `SELECT f.so_id, f.io_no, f.id, f.fpo_no, f.fpo_date, f.sub_process, f.color_name, f.status, f.expected_return_date,
        f.input_weight_kg, f.output_weight_kg, f.process_loss_kg, f.created_at, v.party_name, u.full_name by_name
      FROM trx_fabric_process_order f LEFT JOIN mst_party v ON v.id = f.vendor_id LEFT JOIN mst_user u ON u.id = f.created_by
      WHERE f.company_id = ? AND f.status <> 'CANCELLED' AND (f.so_id IN (?) OR f.io_no IN (?))`, [cid, ids, jobs]),
    load('cuttingPlans', `SELECT p.so_id, p.io_no, p.id, p.plan_no, p.plan_date, p.required_date, p.status, p.part_name, p.planned_cut_qty, p.actual_cut_qty,
        p.created_at, u.full_name by_name
      FROM trx_cutting_plan p LEFT JOIN mst_user u ON u.id = p.created_by
      WHERE p.company_id = ? AND p.status <> 'CANCELLED' AND (p.so_id IN (?) OR p.io_no IN (?))`, [cid, ids, jobs]),
    load('cuttings', `SELECT c.io_no, c.id, c.cut_no, c.cut_date, c.total_pieces, c.created_at, u.full_name by_name
      FROM trx_cutting c LEFT JOIN mst_user u ON u.id = c.created_by WHERE c.company_id = ? AND c.is_cancelled = 0 AND c.io_no IN (?)`, [cid, jobs]),
    load('lays', `SELECT l.so_id, l.io_no, l.id, l.lay_no, l.lay_date, l.status, l.planned_cut_qty, l.actual_cut_qty, l.created_at
      FROM trx_lay_plan l WHERE l.company_id = ? AND l.status <> 'CANCELLED' AND l.io_no IN (?)`, [cid, jobs]),
    load('bundles', `SELECT b.io_no, b.color_id, b.size_id, UPPER(TRIM(b.part_name)) part_name, c.color_name, z.size_code, z.sort_order, b.status, b.qty,
        b.balance_qty, b.sew_in_qty, b.sew_good_qty, b.sew_reject_qty, b.fin_in_qty, b.fin_good_qty, b.fin_reject_qty, b.qc_pass_qty, b.qc_reject_qty, b.packed_qty, b.cut_loss_qty, b.sewn_loss_qty, b.pack_loss_qty, b.out_cut_qty, b.out_sewn_qty, b.out_pack_qty, b.chk_pass_qty, b.chk_reject_qty, b.out_wip_qty, b.wip_loss_qty, b.fg_qty
      FROM trx_cutting_bundle b LEFT JOIN trx_cutting ct ON ct.id = b.cutting_id
      LEFT JOIN mst_color c ON c.id = b.color_id LEFT JOIN mst_size z ON z.id = b.size_id
      WHERE COALESCE(b.company_id, ct.company_id) = ? AND b.io_no IN (?) AND b.status NOT IN ('SPLIT','CANCELLED')`, [cid, jobs]),
    load('dcs', `SELECT COALESCE(j.io_no, l.io_no) io_no, j.id, j.challan_no, j.challan_date, j.expected_return, j.status, j.created_at, j.issued_at,
        ps.stage_code, ps.stage_name, v.party_name, j.unit_id, u.full_name by_name,
        SUM(l.qty) qty, SUM(l.received_qty) received, SUM(l.rejected_qty) rejected, SUM(l.shortage_qty + l.loss_qty) lost, SUM(l.returned_qty) returned
      FROM trx_jobwork_challan j JOIN trx_jobwork_challan_line l ON l.challan_id = j.id
      LEFT JOIN cfg_process_stage ps ON ps.id = j.stage_id LEFT JOIN mst_party v ON v.id = j.vendor_id LEFT JOIN mst_user u ON u.id = j.created_by
      WHERE j.company_id = ? AND j.status NOT IN ('CANCELLED','DRAFT') AND (j.io_no IN (?) OR l.io_no IN (?))
      GROUP BY j.id, COALESCE(j.io_no, l.io_no), ps.stage_code, ps.stage_name, v.party_name, u.full_name`, [cid, jobs, jobs]),
    load('mpJobs', `SELECT m.so_id, m.io_no, m.id, m.job_no, m.job_date, m.process_kind, m.status, m.planned_qty, m.planned_end, m.completed_at, m.created_at, u.full_name by_name
      FROM trx_mp_job m LEFT JOIN mst_user u ON u.id = m.created_by
      WHERE m.company_id = ? AND m.status <> 'CANCELLED' AND (m.so_id IN (?) OR m.io_no IN (?))`, [cid, ids, jobs]),
    load('sewingOut', `SELECT io_no, MIN(output_date) first_date, MAX(output_date) last_date, SUM(output_qty) qty
      FROM trx_sewing_output WHERE company_id = ? AND io_no IN (?) AND COALESCE(status,'') <> 'CANCELLED' GROUP BY io_no`, [cid, jobs]),
    load('finalQc', `SELECT io_no, MIN(qc_date) first_date, MAX(qc_date) last_date, SUM(passed_qty) passed, SUM(reject_qty) rejected
      FROM trx_final_qc WHERE company_id = ? AND io_no IN (?) GROUP BY io_no`, [cid, jobs]),
    load('fgReceipts', `SELECT r.so_id, r.io_no, r.id, r.receipt_no, r.receipt_date, r.source_type, r.total_qty, r.created_at, u.full_name by_name,
        UPPER(TRIM(COALESCE(l.part_name,''))) part_name, l.color_id, l.size_id, SUM(COALESCE(l.good_qty, l.qty, 0)) line_qty
      FROM trx_fg_receipt r LEFT JOIN trx_fg_receipt_line l ON l.fg_receipt_id = r.id LEFT JOIN mst_user u ON u.id = r.created_by
      WHERE r.company_id = ? AND r.cancelled_at IS NULL AND COALESCE(r.status,'') <> 'CANCELLED' AND (r.so_id IN (?) OR r.io_no IN (?))
      GROUP BY r.id, u.full_name, UPPER(TRIM(COALESCE(l.part_name,''))), l.color_id, l.size_id`, [cid, ids, jobs]),
    load('packings', `SELECT p.so_id, p.io_no, p.id, p.pack_no, p.pack_date, p.target_date, p.completed_at, p.order_status, p.planned_qty, p.total_qty,
        p.total_cartons, UPPER(TRIM(p.part_name)) part_name, p.created_at, u.full_name by_name
      FROM trx_packing p LEFT JOIN mst_user u ON u.id = p.created_by
      WHERE p.company_id = ? AND COALESCE(p.order_status,'') <> 'CANCELLED' AND (p.so_id IN (?) OR p.io_no IN (?))`, [cid, ids, jobs]),
    load('packingLists', `SELECT p.so_id, p.io_no, p.id, p.pl_no, p.pl_date, p.status, p.total_qty, p.total_cartons, p.confirmed_at, p.created_at, u.full_name by_name
      FROM trx_packing_list p LEFT JOIN mst_user u ON u.id = p.created_by
      WHERE p.company_id = ? AND p.status <> 'CANCELLED' AND (p.so_id IN (?) OR p.io_no IN (?))`, [cid, ids, jobs]),
    load('dispatches', `SELECT d.so_id, d.io_no, d.id, d.dispatch_no, d.dispatch_date, d.total_qty, d.total_cartons, d.vehicle_no, d.lr_no, d.delivered_date, d.created_at, u.full_name by_name
      FROM trx_dispatch d LEFT JOIN mst_user u ON u.id = d.created_by WHERE d.company_id = ? AND (d.so_id IN (?) OR d.io_no IN (?))`, [cid, ids, jobs]),
    load('shipments', `SELECT s.so_id, s.io_no, s.id, s.shipment_no, s.mode, s.total_qty, s.tracking_status, s.etd, s.eta, s.atd, s.ata, s.bl_no, s.vessel_name, s.created_at
      FROM trx_shipment s WHERE s.company_id = ? AND COALESCE(s.tracking_status,'') <> 'CANCELLED' AND (s.so_id IN (?) OR s.io_no IN (?))`, [cid, ids, jobs]),
    loadFinance(cid, ids, out),
    loadStyleRecords(cid, ids, out),
    loadTna(cid, ids, out),
    detail ? load('orderSkus', `SELECT l.so_id, k.color_id, k.size_id, c.color_name, z.size_code, z.sort_order, UPPER(TRIM(l.part_name)) part_name, SUM(s.qty) qty
      FROM trx_sales_order_sku s JOIN trx_sales_order_line l ON l.id = s.so_line_id JOIN mst_style_sku k ON k.id = s.sku_id
      JOIN mst_color c ON c.id = k.color_id JOIN mst_size z ON z.id = k.size_id
      WHERE l.so_id IN (?) GROUP BY l.so_id, k.color_id, k.size_id, c.color_name, z.size_code, z.sort_order, UPPER(TRIM(l.part_name))`, [ids]) : null,
    load('movements', `SELECT m.io_no, DATE(m.moved_at) \`day\`, m.txn_type, MAX(m.moved_at) at, SUM(m.moved_qty) qty, COUNT(DISTINCT m.bundle_id) bundles, u.full_name by_name
      FROM trx_bundle_movement m LEFT JOIN mst_user u ON u.id = m.moved_by
      WHERE m.company_id = ? AND m.io_no IN (?) GROUP BY m.io_no, DATE(m.moved_at), m.txn_type, u.full_name`, [cid, jobs]),
    detail ? load('audit', `SELECT a.record_id so_id, a.action, a.new_values, a.changed_at, u.full_name by_name
      FROM log_audit a LEFT JOIN mst_user u ON u.id = a.changed_by
      WHERE a.company_id = ? AND a.table_name = 'trx_sales_order' AND a.record_id IN (?) ORDER BY a.changed_at`, [cid, ids]) : null,
  ]);
  return [...out.values()];
}

/** Costing and samples belong to the style (a sample also to the orders its cost was allocated to). */
async function loadStyleRecords(cid: number, ids: number[], out: Map<number, OrderFacts>) {
  const [costings, samples] = await Promise.all([
    query<any>(`SELECT DISTINCT l.so_id, c.id, c.costing_no, c.version, c.costing_date, c.approved_at, c.created_at, u.full_name by_name
      FROM trx_sales_order_line l JOIN trx_costing c ON c.style_id = l.style_id AND c.company_id = ? AND c.is_deleted = 0
      LEFT JOIN mst_user u ON u.id = c.created_by WHERE l.so_id IN (?)`, [cid, ids]),
    query<any>(`SELECT DISTINCT so.id so_id, s.id, s.sample_no, s.sample_type, s.request_date, s.target_date, s.submit_date, s.completed_date,
        s.status, s.approval_status, s.created_at, u.full_name by_name
      FROM trx_sales_order so
      JOIN trx_sales_order_line l ON l.so_id = so.id
      JOIN trx_sample s ON s.company_id = so.company_id AND s.is_deleted = 0 AND s.style_id = l.style_id AND (s.buyer_id IS NULL OR s.buyer_id = so.buyer_id)
      LEFT JOIN mst_user u ON u.id = s.created_by
      WHERE so.id IN (?) AND so.company_id = ? AND COALESCE(s.status,'') <> 'CANCELLED'`, [ids, cid]),
  ]);
  for (const r of costings) out.get(Number(r.so_id))?.costings.push(r);
  for (const r of samples) out.get(Number(r.so_id))?.samples.push(r);
}

async function loadFinance(cid: number, ids: number[], out: Map<number, OrderFacts>) {
  // an invoice can cover several orders: the goods lines say which part of it belongs to each
  const invoices = await query<any>(
    `SELECT COALESCE(l.so_id, i.so_id) so_id, i.id, i.invoice_no, i.invoice_date, i.doc_status, i.total_value invoice_total, i.created_at, i.finalized_at,
            cur.code AS currency_code, u.full_name by_name,
            SUM(CASE WHEN l.line_kind = 'GOODS' THEN l.qty ELSE 0 END) qty, SUM(COALESCE(l.amount,0)) amount, MAX(l.uqc) uqc
       FROM trx_commercial_invoice i
       LEFT JOIN trx_commercial_invoice_line l ON l.invoice_id = i.id
       LEFT JOIN cfg_currency cur ON cur.id = i.currency_id LEFT JOIN mst_user u ON u.id = i.created_by
      WHERE i.company_id = ? AND COALESCE(i.doc_status,'DRAFT') <> 'CANCELLED' AND COALESCE(l.so_id, i.so_id) IN (?)
      GROUP BY COALESCE(l.so_id, i.so_id), i.id, cur.code, u.full_name`, [cid, ids]);
  if (!invoices.length) return;
  const invIds = [...new Set(invoices.map((i) => Number(i.id)))];
  const [sbs, receipts, incentives] = await Promise.all([
    query<any>(`SELECT id, invoice_id, sb_no, sb_date, leo_date, bl_awb_no, bl_awb_date, brc_due_date, created_at FROM trx_shipping_bill WHERE company_id = ? AND invoice_id IN (?)`, [cid, invIds]),
    query<any>(`SELECT m.invoice_id, r.id, r.receipt_no, r.receipt_date, m.allocated_fc, r.created_at, u.full_name by_name
      FROM map_receipt_invoice m JOIN trx_receipt r ON r.id = m.receipt_id LEFT JOIN mst_user u ON u.id = r.created_by
      WHERE r.company_id = ? AND r.status <> 'CANCELLED' AND m.invoice_id IN (?)`, [cid, invIds]),
    query<any>(`SELECT id, invoice_id, incentive_type, claim_amount, received_amount, claim_date, credit_date, status, created_at
      FROM trx_export_incentive WHERE company_id = ? AND invoice_id IN (?)`, [cid, invIds]),
  ]);
  for (const inv of invoices) {
    const f = out.get(Number(inv.so_id));
    if (!f) continue;
    // share of a multi-order invoice that belongs to this order
    const share = Number(inv.invoice_total) > 0 ? Math.min(Number(inv.amount) / Number(inv.invoice_total), 1) : 1;
    f.invoices.push({ ...inv, share });
    for (const r of sbs) if (Number(r.invoice_id) === Number(inv.id)) f.shippingBills.push(r);
    for (const r of receipts) if (Number(r.invoice_id) === Number(inv.id)) f.receipts.push({ ...r, share });
    for (const r of incentives) if (Number(r.invoice_id) === Number(inv.id)) f.incentives.push(r);
  }
}

/** The latest live Time & Action plan of each order supplies the planned dates. */
async function loadTna(cid: number, ids: number[], out: Map<number, OrderFacts>) {
  const heads = await query<any>(
    `SELECT id, sales_order_id, tna_no, status, shipment_date, template_id FROM trx_tna_header
      WHERE company_id = ? AND sales_order_id IN (?) AND status <> 'CANCELLED' ORDER BY version DESC, id DESC`, [cid, ids]);
  for (const h of heads) { const f = out.get(Number(h.sales_order_id)); if (f && !f.tna) f.tna = h; }
  const tnaIds = [...out.values()].filter((f) => f.tna).map((f) => Number(f.tna.id));
  if (!tnaIds.length) return;
  const acts = await query<any>(`SELECT a.*, u.full_name completed_by_name FROM trx_tna_activity a LEFT JOIN mst_user u ON u.id = a.completed_by
     WHERE a.tna_id IN (?) ORDER BY a.sequence_no, a.id`, [tnaIds]);
  for (const f of out.values()) if (f.tna) f.tnaActivities = acts.filter((a) => Number(a.tna_id) === Number(f.tna.id));
}
