import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, Trash2, Save, CheckCircle2, Sparkles, Check, X, PackageSearch, Layers, PlayCircle, ExternalLink, AlertCircle, CheckCircle, FileText, FilePlus2, Lock } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { AddOrderSize } from './AddOrderSize';
import { LineColourMapping } from './LineColourMapping';
import { OrderSampleCost } from '../samples/OrderSampleCost';
import { AmendOrderModal, AmendmentRequirementModal, AmendmentsTab, CloseOrderModal, CLOSURE_LABEL } from './SalesOrderAmendments';
import { http, ApiError } from '../../lib/api';
import { useLookup, toOptions, useStyleColors, useStyleSkus, useStatuses, toPlainOptions } from '../../hooks/useLookup';
import { useToast } from '../../hooks/useToast';
import {
  PageHeader, Input, Select, Spinner, Badge, StatusBadge, LoadingBlock, ErrorState, Tabs, Modal, Button
} from '../../components/ui';
import { fmtDate, fmtNumber, fmtDecimal, today, toDateInput } from '../../lib/format';

const INCOTERMS = ['FOB','CIF','CFR','EXW','DDP','DAP','FCA'];
const PAY_TERMS = ['LC','TT_ADVANCE','TT_AGAINST_DOC','DA','DP','CAD','OPEN'];
const STATES = ['DRAFT','PENDING','APPROVED','REJECTED','ON_HOLD','CLOSED','CANCELLED'];
/** Merchandiser groups — the first block of the SO number (G11E26CAPE0570). */
const GROUPS = Array.from({ length: 20 }, (_, i) => `G${String(i + 1).padStart(2, '0')}`);

interface Line {
  _key: string;
  id?: number;
  style_id: number | '';
  color_id: number | '';
  /** Assort colour — entered here and shown alongside the colour downstream */
  assort_color: string;
  /** Garment part: TOP / BOTTOM / COLLAR / CUFF / FOLDING */
  part_name?: string;
  description: string;
  /** Composition + description of goods for the commercial invoice / shipping bill (client 23-Oct-2026) */
  composition: string;
  goods_description: string;
  unit_price: number | '';
  excess_pct?: number | '';
  plan_cut_qty?: number;
  ship_date: string;
  /** skuId -> qty */
  skus: Record<number, number>;
  /**
   * skuId -> size-wise excess %. Entered once per size column (applied to that
   * size in every colour of the line); '' / absent = use the line / header %.
   */
  sku_excess: Record<number, number | ''>;
  /** Added by an ADDITIONAL amendment (A1, A2 …) — read-only tag */
  is_additional?: number;
  amendment_no?: string | null;
  cancelled_qty?: number;
  /**
   * SET entry (client 29-Oct-2026): skus are SETS per set colour × size, rate is per set; saved as one line per part
   * of the style's set composition. undefined = not decided yet (a set style defaults to sets), null = pieces.
   */
  set?: SetEntry | null;
}
interface SetPart { part_name: string; qty_per_set: number }
interface SetEntry {
  rate: number | '';
  parts: SetPart[];
  /** part → set colour id → that part's colour id (contrast colours); missing = same colour as the set */
  color_map: Record<string, Record<number, number>>;
}
const pcsPerSet = (e: SetEntry) => e.parts.reduce((a, p) => a + p.qty_per_set, 0) || 1;
const setLabel = (e: SetEntry) => e.parts.map((p) => `${p.qty_per_set > 1 ? `${p.qty_per_set} ` : ''}${p.part_name}`).join(' + ');

/**
 * The saved part lines of a set entry (same set_group) fold back into the one set line the merchandiser edits:
 * sets = the first part's pieces ÷ its pieces per set.
 */
function foldSetLines(raw: any[], mapped: Line[]): Line[] {
  const out: Line[] = [];
  const seen = new Set<string>();
  raw.forEach((l, i) => {
    if (!l.set_group) { out.push(mapped[i]); return; }
    if (seen.has(l.set_group)) return;
    seen.add(l.set_group);
    const group = raw.filter((x) => x.set_group === l.set_group);
    const qps = Number(l.qty_per_set) || 1;
    const color_map: SetEntry['color_map'] = {};
    for (const g of group) {
      const m = typeof g.set_color_map === 'string' ? JSON.parse(g.set_color_map) : g.set_color_map;
      if (m && Object.keys(m).length) color_map[g.part_name] = Object.fromEntries(Object.entries(m).map(([a, b]) => [Number(a), Number(b)]));
    }
    const base = mapped[i];
    out.push({
      ...base, part_name: undefined, unit_price: '',
      skus: Object.fromEntries(Object.entries(base.skus).map(([k, q]) => [Number(k), Math.round(Number(q) / qps)])),
      cancelled_qty: Math.round(Number(base.cancelled_qty || 0) / qps),
      set: { rate: Number(l.set_rate ?? 0), parts: group.map((g) => ({ part_name: g.part_name, qty_per_set: Number(g.qty_per_set) || 1 })), color_map },
    });
  });
  return out;
}

/** A set line counted in pieces of every part (sets × pieces per set), for plan cut / totals. */
const asPieces = (l: Line): Line[] => (l.set
  ? l.set.parts.map((p) => ({ ...l, skus: Object.fromEntries(Object.entries(l.skus).map(([k, q]) => [Number(k), (Number(q) || 0) * p.qty_per_set])) }))
  : [l]);

let keySeq = 0;
const newLine = (): Line => ({
  _key: `l${++keySeq}`, style_id: '', color_id: '', assort_color: '', part_name: undefined,
  description: '', composition: '', goods_description: '', unit_price: '', excess_pct: '', plan_cut_qty: 0, ship_date: '', skus: {}, sku_excess: {},
});

const GENDER_WORD: Record<string, string> = { MEN: 'MENS', WOMEN: 'LADIES', BOYS: 'BOYS', GIRLS: 'GIRLS', INFANT: 'INFANTS', UNISEX: 'UNISEX' };
/** The customs-style description the invoice builds when none is typed: COMPOSITION KNITTED/WOVEN GENDER GARMENT. */
const autoGoodsDescription = (composition: string, style: any) => {
  const ft = String(style?.fabric_type ?? '').toUpperCase();
  const knit = ft.startsWith('KNIT') ? 'KNITTED' : ft.startsWith('WOVEN') ? 'WOVEN' : String(style?.hsn_code ?? '').startsWith('61') ? 'KNITTED' : String(style?.hsn_code ?? '').startsWith('62') ? 'WOVEN' : '';
  return [composition, knit, GENDER_WORD[String(style?.gender ?? '')] ?? '', style?.product_name ?? ''].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ').toUpperCase();
};

/** Effective line excess %: the line's own, else the order header's. */
const lineExcessOf = (l: Line, headPct: number) =>
  (l.excess_pct !== '' && l.excess_pct !== undefined) ? Number(l.excess_pct) || 0 : (headPct || 0);

/**
 * Planned cut for one line — mirrors the server (salesOrder.routes writeLines):
 * each size gets qty × (1 + (size% ?? line% ?? header%)/100), rounded; when any
 * size has its own %, the line plan cut is the sum of those, otherwise the
 * original line-level rounding is kept. `onlySkuIds` limits to visible cells.
 */
function linePlan(l: Line, headPct: number, onlySkuIds?: Set<number>) {
  const linePct = lineExcessOf(l, headPct);
  let qty = 0, sizeSum = 0, hasSize = false;
  for (const [k, v] of Object.entries(l.skus)) {
    const skuId = Number(k);
    const q = Number(v) || 0;
    if (q <= 0 || (onlySkuIds && !onlySkuIds.has(skuId))) continue;
    const sp = l.sku_excess[skuId];
    const has = sp !== '' && sp !== undefined && sp !== null;
    if (has) hasSize = true;
    qty += q;
    sizeSum += Math.round(q * (1 + (has ? Number(sp) : linePct) / 100));
  }
  const planCut = hasSize ? sizeSum : Math.round(qty * (1 + linePct / 100));
  return { qty, planCut, linePct, hasSize };
}

export default function SalesOrderDetail() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();

  const [tab, setTab] = useState('lines');
  const [head, setHead] = useState<Record<string, any>>({
    order_type: 'EXPORT',
    so_date: today(),
    incoterm: 'FOB',
    payment_term: 'LC',
    exchange_rate: 1,
    excess_pct: 5,
    tolerance_plus_pct: 5,
    tolerance_minus_pct: 3,
  });
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [stateModal, setStateModal] = useState(false);
  const [amendOpen, setAmendOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [postedAmendment, setPostedAmendment] = useState<{ id: number; amendment_no: string; amendment_type: string } | null>(null);

  const buyers = useLookup('buyers');
  const agents = useLookup('agents');
  const merchandisers = useLookup('merchandisers');
  const currencies = useLookup('currencies');
  const countries = useLookup('countries');
  const branches = useLookup('branches');
  const statuses = useStatuses('SALES_ORDER');

  // Live preview of the auto SO number once group, type, date and buyer are known.
  const soPreviewKey = {
    order_group: head.order_group || '', merchandiser_id: head.merchandiser_id || '',
    order_type: head.order_type || 'EXPORT', so_date: head.so_date || '', buyer_id: head.buyer_id || '',
  };
  const soPreview = useQuery({
    queryKey: ['sales-orders', 'next-so-number', soPreviewKey],
    queryFn: async () => (await http.get<{ data: { so_no: string | null; hint?: string } }>(
      `/sales-orders/next-so-number?${new URLSearchParams(
        Object.entries(soPreviewKey).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)]),
      )}`)).data,
    enabled: isNew && !!head.buyer_id,
  });
  const groupOptions = useMemo(() => {
    const all = new Set(GROUPS);
    for (const m of merchandisers.data ?? []) if ((m as any).group_code) all.add(String((m as any).group_code));
    if (head.order_group) all.add(String(head.order_group));
    return [...all].sort().map((g) => ({ value: g, label: g }));
  }, [merchandisers.data, head.order_group]);

  const detail = useQuery({
    queryKey: ['sales-orders', 'item', id],
    queryFn: async () => (await http.get<{ data: any }>(`/sales-orders/${id}`)).data,
    enabled: !isNew,
  });

  // Hydrate the form once the record arrives.
  useEffect(() => {
    if (!detail.data) return;
    const d = detail.data;
    setHead({
      ...d,
      excess_pct: d.excess_pct !== null && d.excess_pct !== undefined ? Number(d.excess_pct) : 5,
      tolerance_plus_pct: d.tolerance_plus_pct !== null && d.tolerance_plus_pct !== undefined ? Number(d.tolerance_plus_pct) : 5,
      tolerance_minus_pct: d.tolerance_minus_pct !== null && d.tolerance_minus_pct !== undefined ? Number(d.tolerance_minus_pct) : 3,
      so_date: toDateInput(d.so_date), buyer_po_date: toDateInput(d.buyer_po_date),
      lc_date: toDateInput(d.lc_date), lc_expiry: toDateInput(d.lc_expiry),
      ship_date: toDateInput(d.ship_date), delivery_date: toDateInput(d.delivery_date),
    });
    setLines(foldSetLines(d.lines ?? [], (d.lines ?? []).map((l: any) => ({
      _key: `l${++keySeq}`, id: l.id, style_id: l.style_id, color_id: l.color_id ?? '',
      assort_color: l.assort_color ?? '',
      part_name: l.part_name ?? undefined,
      description: l.description ?? '', unit_price: Number(l.unit_price),
      composition: l.composition ?? '', goods_description: l.goods_description ?? '',
      excess_pct: l.excess_pct !== null && l.excess_pct !== undefined ? Number(l.excess_pct) : '',
      plan_cut_qty: Number(l.plan_cut_qty || 0),
      ship_date: toDateInput(l.ship_date),
      is_additional: Number(l.is_additional || 0), amendment_no: l.amendment_no ?? null,
      cancelled_qty: Number(l.cancelled_qty || 0),
      skus: Object.fromEntries((l.skus ?? []).map((s: any) => [s.sku_id, Number(s.qty)])),
      sku_excess: Object.fromEntries((l.skus ?? [])
        .filter((s: any) => s.excess_pct !== null && s.excess_pct !== undefined)
        .map((s: any) => [s.sku_id, Number(s.excess_pct)])),
      set: null,
    }))));
  }, [detail.data]);

  const totals = useMemo(() => {
    let qty = 0, amount = 0, planCutQty = 0, sets = 0;
    const defaultExcess = Number(head.excess_pct) || 0;
    for (const l of lines) {
      if (l.set) {
        const s = linePlan(l, defaultExcess).qty;
        sets += s;
        amount += s * (Number(l.set.rate) || 0);
        for (const pl of asPieces(l)) { const r = linePlan(pl, defaultExcess); qty += r.qty; planCutQty += r.planCut; }
        continue;
      }
      const { qty: q, planCut: linePlanCut } = linePlan(l, defaultExcess);
      qty += q;
      planCutQty += linePlanCut;
      amount += q * (Number(l.unit_price) || 0);
    }
    const excessQty = Math.max(0, planCutQty - qty);
    const excessPct = qty > 0 ? (excessQty / qty) * 100 : defaultExcess;
    const tolPlusPct = Number(head.tolerance_plus_pct) || 0;
    const tolMinusPct = Number(head.tolerance_minus_pct) || 0;
    const maxShipment = Math.round(qty * (1 + tolPlusPct / 100));
    const minShipment = Math.round(qty * (1 - tolMinusPct / 100));

    return { qty, sets, amount, planCutQty, excessQty, excessPct, tolPlusPct, tolMinusPct, maxShipment, minShipment };
  }, [lines, head.excess_pct, head.tolerance_plus_pct, head.tolerance_minus_pct]);

  const selectedCurrency = currencies.data?.find((c) => c.id === Number(head.currency_id));
  const currencyCode = String(selectedCurrency?.code ?? 'USD');
  const currencySymbol = String((selectedCurrency as any)?.symbol ?? (currencyCode === 'INR' ? '₹' : '$'));
  const isForeign = currencyCode !== 'INR';
  const exchangeRate = Number(head.exchange_rate) > 0 ? Number(head.exchange_rate) : (isForeign ? 83.5 : 1);
  const inrAmount = totals.amount * (Number(head.exchange_rate) || 1);

  const locked = !isNew && ['APPROVED', 'CLOSED', 'CANCELLED'].includes(head.approval_state);
  const editable = (isNew ? can('SALES_ORDER.CREATE') : can('SALES_ORDER.UPDATE')) && !locked;
  /** A running (approved / on-hold) order is amended (additional / cancelled qty), never edited. */
  const canAmend = !isNew && can('SALES_ORDER.UPDATE') && ['APPROVED', 'ON_HOLD'].includes(head.approval_state);
  const canClose = !isNew && can('SALES_ORDER.APPROVE') && !['CLOSED', 'CANCELLED'].includes(head.approval_state);

  const setH = (k: string, v: unknown) => setHead((s) => ({ ...s, [k]: v }));
  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((s) => s.map((l) => (l._key === key ? { ...l, ...patch } : l)));

  const handleGenerateIo = async (bId?: number | null) => {
    const targetBuyerId = bId ?? head.buyer_id;
    if (!targetBuyerId) {
      toast('Please select a Buyer first', 'error');
      return;
    }
    try {
      const res = await http.get<{ data: { io_no: string; prefix: string } }>(`/sales-orders/next-io-number?buyer_id=${targetBuyerId}`);
      if (res.data?.io_no) {
        setH('io_no', res.data.io_no);
        toast(`Generated I/O Number: ${res.data.io_no}`, 'success');
      }
    } catch {
      toast('Could not auto-generate I/O number', 'error');
    }
  };

  const handleBuyerChange = (bId: string) => {
    setH('buyer_id', bId);
    if (bId && (!head.io_no || isNew)) {
      void handleGenerateIo(Number(bId));
    }
    const buyer = buyers.data?.find((b: any) => b.id === Number(bId));
    if (buyer?.currency_id && (!head.currency_id || isNew)) {
      setH('currency_id', buyer.currency_id);
      const curr = currencies.data?.find((c: any) => c.id === Number(buyer.currency_id));
      if (curr?.code === 'USD' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 83.5);
      else if (curr?.code === 'EUR' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 91.0);
      else if (curr?.code === 'GBP' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 106.0);
      else if (curr?.code === 'INR') setH('exchange_rate', 1);
    }
  };

  const handleCurrencyChange = (cId: string) => {
    setH('currency_id', cId);
    const curr = currencies.data?.find((c: any) => c.id === Number(cId));
    if (curr?.code === 'USD' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 83.5);
    else if (curr?.code === 'EUR' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 91.0);
    else if (curr?.code === 'GBP' && (!head.exchange_rate || Number(head.exchange_rate) === 1)) setH('exchange_rate', 106.0);
    else if (curr?.code === 'INR') setH('exchange_rate', 1);
  };

  const save = async (asDraft = false) => {
    setErrors({}); setSaving(true);
    try {
      const defaultExcess = Number(head.excess_pct) || 0;
      const payload = {
        ...head,
        ...(asDraft ? { approval_state: 'DRAFT' } : {}),
        excess_pct: Number(head.excess_pct || 0),
        tolerance_plus_pct: Number(head.tolerance_plus_pct || 0),
        tolerance_minus_pct: Number(head.tolerance_minus_pct || 0),
        lines: lines
          .filter((l) => l.style_id)
          .map((l) => {
            const planCut = l.set ? undefined : linePlan(l, defaultExcess).planCut;
            return {
              style_id: Number(l.style_id),
              color_id: l.color_id === '' ? null : Number(l.color_id),
              assort_color: l.assort_color.trim() || null,
              part_name: l.set ? null : l.part_name || null,
              set: l.set ? { rate: Number(l.set.rate) || 0, color_map: Object.fromEntries(Object.entries(l.set.color_map).map(([p, m]) => [p, Object.fromEntries(Object.entries(m).filter(([a, b]) => Number(a) !== Number(b)))]).filter(([, m]) => Object.keys(m).length)) } : null,
              description: l.description || null,
              composition: l.composition.trim() || null,
              goods_description: l.goods_description.trim() || null,
              unit_price: Number(l.unit_price) || 0,
              excess_pct: l.excess_pct === '' || l.excess_pct === undefined ? null : Number(l.excess_pct),
              plan_cut_qty: planCut,
              ship_date: l.ship_date || null,
              skus: Object.entries(l.skus)
                .filter(([, q]) => Number(q) > 0)
                .map(([sku_id, qty]) => {
                  const sp = l.sku_excess[Number(sku_id)];
                  return {
                    sku_id: Number(sku_id), qty: Number(qty),
                    excess_pct: sp === '' || sp === undefined || sp === null ? null : Number(sp),
                  };
                }),
            };
          }),
      };
      if (!asDraft && !payload.lines.length) { toast('Add at least one order line', 'error'); setSaving(false); return; }

      const res = isNew
        ? await http.post<{ data: any }>('/sales-orders', payload)
        : await http.put<{ data: any }>(`/sales-orders/${id}`, payload);

      toast(asDraft ? 'Saved as Draft — resume anytime' : `Sales order ${isNew ? 'created' : 'updated'} successfully`);
      void qc.invalidateQueries({ queryKey: ['sales-orders'] });
      if (isNew) nav(`/sales/orders/${res.data.id}`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors);
        toast(e.message, 'error');
      }
    } finally { setSaving(false); }
  };

  const changeState = async (newState: string) => {
    try {
      await http.post(`/sales-orders/${id}/approval-state`, { approval_state: newState });
      toast(`Order moved to ${newState.replace(/_/g, ' ').toLowerCase()}`);
      void detail.refetch();
      void qc.invalidateQueries({ queryKey: ['sales-orders'] });
      setStateModal(false);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not change state', 'error');
    }
  };

  if (!isNew && detail.isLoading) return <div className="card"><LoadingBlock rows={8} /></div>;
  if (!isNew && detail.error) return <div className="card"><ErrorState error={detail.error} onRetry={() => void detail.refetch()} /></div>;

  const d = detail.data;

  return (
    <>
      <PageHeader
        breadcrumb={['Sales', 'Sales Orders']}
        title={isNew ? 'New Sales Order' : d?.so_no ?? 'Sales Order'}
        subtitle={isNew ? 'Capture a confirmed buyer order' : `${d?.buyer_name ?? ''} · ${fmtDate(d?.so_date)}`}
        actions={<>
          <button className="btn-secondary" onClick={() => nav('/sales/orders')}>
            <ArrowLeft size={15} /> Back
          </button>
          {canClose && (
            <button id="so-close-order" className="btn-secondary" onClick={() => setCloseOpen(true)}>
              <Lock size={15} /> Close order
            </button>
          )}
          {canAmend && (
            <button id="so-amend-order" className="btn-primary" onClick={() => setAmendOpen(true)}>
              <FilePlus2 size={15} /> Amend order
            </button>
          )}
          {!isNew && can('SALES_ORDER.APPROVE') && (
            <button className="btn-secondary" onClick={() => setStateModal(true)}>
              <CheckCircle2 size={15} /> Change state
            </button>
          )}
          {editable && isNew && (
            <button className="btn-secondary" onClick={() => void save(true)} disabled={saving}>
              {saving ? <Spinner size={15} /> : <FileText size={15} />} Save as Draft
            </button>
          )}
          {editable && (
            <button className="btn-primary" onClick={() => void save()} disabled={saving}>
              {saving ? <Spinner size={15} /> : <Save size={15} />}
              {isNew ? 'Create Order' : head.approval_state === 'DRAFT' ? 'Submit Order' : 'Save'}
            </button>
          )}
        </>} />

      {locked && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-body text-amber-900">
          This order is <strong>{head.approval_state?.toLowerCase()}</strong> and is locked for editing.
          {canAmend ? <> Use <strong>Amend order</strong> to add or cancel quantity.</> : ' Change its state to make further changes.'}
          {d?.closure_type && (
            <div id="so-closure" className="mt-1 text-body">
              {CLOSURE_LABEL[d.closure_type] ?? d.closure_type} on {fmtDate(d.closed_date)}{d.close_reason ? ` — ${d.close_reason}` : ''}
            </div>
          )}
        </div>
      )}

      {!isNew && !locked && head.approval_state === 'DRAFT' && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-body text-blue-900">
          <div className="flex items-center gap-2">
            <FileText size={14} className="shrink-0 text-blue-600" />
            <span>This order is saved as a <strong>Draft</strong>. Complete the details and click <strong>Submit Order</strong> when ready.</span>
          </div>
          <button className="btn-secondary btn-sm shrink-0" onClick={() => void save(true)} disabled={saving}>
            Update Draft
          </button>
        </div>
      )}

      {/* Section 1: Order & Buyer Details */}
      <div className="card mb-3 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-surface-border bg-surface-muted/60 px-4 py-2.5">
          <span className="h-2 w-2 rounded-full bg-brand-500" />
          <h4 className="text-small font-bold uppercase tracking-wider text-ink">Order &amp; Buyer Details</h4>
        </div>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <div>
            <label className="mb-1 block text-small font-medium text-ink">SO number</label>
            <input
              className="input tabular-nums font-semibold w-full"
              placeholder={isNew ? (soPreview.data?.so_no ?? 'Auto-generated') : undefined}
              value={head.so_no ?? ''}
              onChange={(e) => setH('so_no', e.target.value)}
              disabled={!editable}
            />
            {errors.so_no ? (
              <p className="text-small text-red-600 mt-1">{errors.so_no}</p>
            ) : isNew ? (
              <p className="text-caption text-ink-muted mt-1">
                {head.so_no?.trim()
                  ? 'Manual number — clear to auto-generate'
                  : soPreview.data?.so_no
                    ? <>Blank to auto-generate: <span className="tabular-nums font-bold text-brand-700">{soPreview.data.so_no}</span></>
                    : 'Blank to auto-generate — pick group, order type, date and buyer'}
              </p>
            ) : null}
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-small font-medium text-ink">IO number (Internal Order)</label>
              {editable && (
                <button
                  type="button"
                  onClick={() => void handleGenerateIo()}
                  className="text-caption font-semibold text-brand-600 hover:text-brand-800 bg-brand-50 hover:bg-brand-100 px-1.5 py-0.5 rounded border border-brand-200 transition-colors"
                  title="Auto-generate based on Buyer code / prefix"
                >
                  ⚡ Auto-Gen
                </button>
              )}
            </div>
            <input
              className="input tabular-nums font-semibold text-brand-700 w-full"
              placeholder="e.g. ZAR-IO-2026-001"
              value={head.io_no ?? ''}
              onChange={(e) => setH('io_no', e.target.value)}
              disabled={!editable}
            />
            {errors.io_no ? (
              <p className="text-small text-red-600 mt-1">{errors.io_no}</p>
            ) : (
              <p className="text-caption text-ink-muted mt-1">Master factory production &amp; procurement reference</p>
            )}
          </div>
          <Select
            label="Order Type"
            options={[
              { value: 'SAMPLE', label: 'Sample' },
              { value: 'PROJECTION', label: 'Projection' },
              { value: 'DOMESTIC', label: 'Domestic' },
              { value: 'EXPORT', label: 'Export' },
              { value: 'JOB_WORK', label: 'Job work' },
            ]}
            value={head.order_type ?? 'EXPORT'}
            onChange={(e) => setH('order_type', e.target.value)}
            disabled={!editable}
          />
          <Input label="SO date" type="date" required value={head.so_date ?? ''}
            onChange={(e) => setH('so_date', e.target.value)} disabled={!editable} error={errors.so_date} />
          <Select label="Buyer" required options={toOptions(buyers.data)} placeholder="— Select buyer —"
            value={head.buyer_id ?? ''} onChange={(e) => handleBuyerChange(e.target.value)}
            disabled={!editable} error={errors.buyer_id} />
          <Select label="Agent" options={toOptions(agents.data)} placeholder="— None —"
            value={head.agent_id ?? ''} onChange={(e) => setH('agent_id', e.target.value)} disabled={!editable} />
          <Select label="Merchandiser" options={toOptions(merchandisers.data)} placeholder="— Select merchandiser —"
            value={head.merchandiser_id ?? ''} disabled={!editable}
            onChange={(e) => {
              setH('merchandiser_id', e.target.value);
              // The order group follows the merchandiser's group unless picked by hand.
              const m = merchandisers.data?.find((x) => x.id === Number(e.target.value)) as any;
              if (m?.group_code) setH('order_group', m.group_code);
            }} />
          <Select label="Merchandiser group" options={groupOptions} placeholder="— Select group —"
            hint="First block of the SO number — blank uses the merchandiser's group, else the company default"
            value={head.order_group ?? ''} onChange={(e) => setH('order_group', e.target.value || null)}
            disabled={!editable} error={errors.order_group} />
          <Input label="Buyer PO no" value={head.buyer_po_no ?? ''}
            onChange={(e) => setH('buyer_po_no', e.target.value)} disabled={!editable} />
          <Input label="Buyer PO date" type="date" value={head.buyer_po_date ?? ''}
            onChange={(e) => setH('buyer_po_date', e.target.value)} disabled={!editable} />
          <Input label="Season" placeholder="e.g. SS26" value={head.season ?? ''}
            onChange={(e) => setH('season', e.target.value)} disabled={!editable} />
          <Select label="Branch" options={toOptions(branches.data)} placeholder="— Select —"
            value={head.branch_id ?? ''} onChange={(e) => setH('branch_id', e.target.value)} disabled={!editable} />
        </div>
      </div>

      {/* Section 2: Commercial Terms & Tolerances */}
      <div className="card mb-3 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-surface-border bg-surface-muted/60 px-4 py-2.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" />
          <h4 className="text-small font-bold uppercase tracking-wider text-ink">Commercial Terms &amp; Tolerances</h4>
        </div>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Select label="Currency" required options={toOptions(currencies.data)} placeholder="— Select —"
            value={head.currency_id ?? ''} onChange={(e) => handleCurrencyChange(e.target.value)}
            disabled={!editable} error={errors.currency_id} />
          <Input
            label="Exchange rate (to INR)"
            type="number" step="0.0001"
            value={head.exchange_rate ?? ''}
            hint={isForeign ? `1 ${currencyCode} = ₹ ${exchangeRate.toFixed(2)}` : '1.00 for INR'}
            placeholder={isForeign ? '83.50' : '1.00'}
            onChange={(e) => setH('exchange_rate', e.target.value)}
            disabled={!editable}
          />
          <Select label="Incoterm" options={INCOTERMS.map((v) => ({ value: v, label: v }))}
            value={head.incoterm ?? 'FOB'} onChange={(e) => setH('incoterm', e.target.value)} disabled={!editable} />
          <Select label="Payment term" options={PAY_TERMS.map((v) => ({ value: v, label: v.replace(/_/g, ' ') }))}
            value={head.payment_term ?? 'LC'} onChange={(e) => setH('payment_term', e.target.value)} disabled={!editable} />
          <Input
            label="Excess Cutting %"
            type="number" step="0.1" min="0" placeholder="5.0"
            value={head.excess_pct ?? ''}
            hint="Factory defect buffer"
            onChange={(e) => setH('excess_pct', e.target.value === '' ? '' : Number(e.target.value))}
            disabled={!editable}
          />
          <Input
            label="Shipment Tolerance + %"
            type="number" step="0.1" min="0" placeholder="5.0"
            value={head.tolerance_plus_pct ?? ''}
            hint="Max allowable overage"
            onChange={(e) => setH('tolerance_plus_pct', e.target.value === '' ? '' : Number(e.target.value))}
            disabled={!editable}
          />
          <Input
            label="Shipment Tolerance - %"
            type="number" step="0.1" min="0" placeholder="3.0"
            value={head.tolerance_minus_pct ?? ''}
            hint="Max allowable shortage"
            onChange={(e) => setH('tolerance_minus_pct', e.target.value === '' ? '' : Number(e.target.value))}
            disabled={!editable}
          />
          <Select label="Status" options={toPlainOptions(statuses.data)} placeholder="— Select —"
            value={head.status_id ?? ''} onChange={(e) => setH('status_id', e.target.value)} disabled={!editable} />
        </div>
      </div>

      {/* Section 3: Shipping Logistics & LC */}
      <div className="card mb-4 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-surface-border bg-surface-muted/60 px-4 py-2.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          <h4 className="text-small font-bold uppercase tracking-wider text-ink">Shipping &amp; Letter of Credit</h4>
        </div>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Input label="Port of loading" value={head.port_of_loading ?? ''}
            onChange={(e) => setH('port_of_loading', e.target.value)} disabled={!editable} />
          <Select label="Destination country" options={toOptions(countries.data)} placeholder="— Select —"
            value={head.destination_country ?? ''} onChange={(e) => setH('destination_country', e.target.value)}
            disabled={!editable} />
          <Input label="Destination port" value={head.destination_port ?? ''}
            onChange={(e) => setH('destination_port', e.target.value)} disabled={!editable} />
          <Input label="Ship date" type="date" value={head.ship_date ?? ''}
            onChange={(e) => setH('ship_date', e.target.value)} disabled={!editable} />
          <Input label="Delivery date" type="date" value={head.delivery_date ?? ''}
            onChange={(e) => setH('delivery_date', e.target.value)} disabled={!editable} />
          <Input label="LC number" value={head.lc_no ?? ''}
            onChange={(e) => setH('lc_no', e.target.value)} disabled={!editable} />
          <Input label="LC expiry" type="date" value={head.lc_expiry ?? ''}
            onChange={(e) => setH('lc_expiry', e.target.value)} disabled={!editable} />
        </div>
      </div>

      {!isNew && (
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'lines', label: 'Order Lines', count: lines.length },
          { key: 'bom', label: 'Bill of Materials' },
          { key: 'requirements', label: 'Material Requirements' },
          { key: 'amendments', label: 'Amendments', count: d?.amendments?.length ?? 0 },
          ...((d?.lines ?? []).some((l: any) => l.set_group) ? [{ key: 'sets', label: 'Set status' }] : []),
          { key: 'production', label: 'Production', count: d?.production_orders?.length ?? 0 },
          { key: 'invoices', label: 'Invoices', count: d?.invoices?.length ?? 0 },
          ...(can('SAMPLE.VIEW') || can('REPORT.VIEW') ? [{ key: 'sample-cost', label: 'Sample cost' }] : []),
        ]} />
      )}

      {(isNew || tab === 'lines') && (
        <div className="space-y-3">
          {lines.map((line, idx) => (
            <LineCard
              key={line._key}
              line={line}
              index={idx}
              editable={editable}
              currencyCode={currencyCode}
              currencySymbol={currencySymbol}
              exchangeRate={exchangeRate}
              isForeign={isForeign}
              headExcessPct={Number(head.excess_pct) || 0}
              onChange={(patch) => setLine(line._key, patch)}
              onRemove={() => setLines((s) => s.filter((l) => l._key !== line._key))}
              canRemove={lines.length > 1}
              soId={isNew ? null : Number(id)}
              goodsEditable={can('SALES_ORDER.UPDATE') || can('EXPORT.UPDATE')}
            />
          ))}

          {editable && (
            <button className="btn-secondary w-full justify-center border-dashed py-2.5"
              onClick={() => setLines((s) => [...s, newLine()])}>
              <Plus size={15} /> Add order line
            </button>
          )}

          {/* Unified Order Totals & Values Card */}
          <div className="card overflow-hidden border border-surface-border/90 bg-white shadow-sm">
            {/* Contextual Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-divider bg-surface-muted/80 px-5 py-2.5">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                {isForeign ? (
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-white border border-brand-200 px-2.5 py-1 text-ink shadow-2xs">
                    <span className="font-semibold text-ink-secondary">Applied Exchange Rate:</span>
                    <span className="tabular-nums font-bold text-brand-800">
                      1 {currencyCode} = ₹ {exchangeRate.toFixed(2)} INR
                    </span>
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-white border border-surface-border px-2.5 py-1 text-ink shadow-2xs">
                    <span className="font-semibold text-ink-secondary">Order Currency:</span>
                    <span className="tabular-nums font-bold text-ink">INR (Domestic)</span>
                  </div>
                )}
                {totals.qty > 0 && (
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-white border border-surface-border px-2.5 py-1 text-ink shadow-2xs">
                    <span className="font-semibold text-ink-secondary">Shipment Tolerance Window:</span>
                    <span className="tabular-nums font-bold text-ink">
                      {fmtNumber(totals.minShipment)} – {fmtNumber(totals.maxShipment)} pcs
                    </span>
                    <span className="text-caption font-medium text-ink-muted">
                      (-{totals.tolMinusPct}% / +{totals.tolPlusPct}%)
                    </span>
                  </div>
                )}
              </div>

              <div className="text-xs font-medium text-ink-secondary">
                {lines.filter(l => l.style_id).length} Style Line{lines.filter(l => l.style_id).length === 1 ? '' : 's'}
              </div>
            </div>

            {/* Metrics KPI Grid */}
            <div className="grid grid-cols-2 gap-y-4 gap-x-2 p-5 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-surface-divider">
              {/* Tile 1: Order Qty */}
              <div className="flex flex-col justify-between px-3 pt-2 sm:pt-0">
                <div>
                  <span className="text-caption font-bold uppercase tracking-wider text-ink-secondary block mb-1">
                    Order Qty
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold tabular-nums text-ink">
                      {fmtNumber(totals.qty)}
                    </span>
                    <span className="text-xs font-semibold text-ink-muted">pcs</span>
                  </div>
                  {totals.sets > 0 && (
                    <div className="text-small font-semibold text-indigo-700" data-order-sets>= {fmtNumber(totals.sets)} sets</div>
                  )}
                </div>
                <p className="mt-1.5 text-caption text-ink-muted">Buyer invoice contracted volume</p>
              </div>

              {/* Tile 2: Excess Buffer */}
              <div className="flex flex-col justify-between px-3 pt-2 sm:pt-0 sm:pl-5">
                <div>
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="text-caption font-bold uppercase tracking-wider text-amber-800">
                      Cutting Buffer
                    </span>
                    <span className="rounded bg-amber-100/80 px-1.5 py-0.5 text-caption font-bold text-amber-800 border border-amber-200">
                      +{totals.excessPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold tabular-nums text-amber-700">
                      +{fmtNumber(totals.excessQty)}
                    </span>
                    <span className="text-xs font-semibold text-amber-600">pcs</span>
                  </div>
                </div>
                <p className="mt-1.5 text-caption text-amber-700/80">Factory reject & defect buffer</p>
              </div>

              {/* Tile 3: Planned Cut Qty */}
              <div className="flex flex-col justify-between px-3 pt-2 sm:pt-0 sm:pl-5">
                <div>
                  <span className="text-caption font-bold uppercase tracking-wider text-brand-800 block mb-1">
                    Planned Cut Qty
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold tabular-nums text-brand-900">
                      {fmtNumber(totals.planCutQty)}
                    </span>
                    <span className="text-xs font-semibold text-brand-600">pcs</span>
                  </div>
                </div>
                <p className="mt-1.5 text-caption text-brand-700/80">Feeds fabric & trims MRP explosion</p>
              </div>

              {/* Tile 4: Total Value in Foreign Currency */}
              <div className="flex flex-col justify-between px-3 pt-2 sm:pt-0 sm:pl-5">
                <div>
                  <span className="text-caption font-bold uppercase tracking-wider text-ink-secondary block mb-1">
                    Total Value ({currencyCode})
                  </span>
                  <div className="flex items-baseline gap-1">
                    <span className="text-sm font-bold text-ink-secondary">{currencySymbol}</span>
                    <span className="text-2xl font-bold tabular-nums text-ink">
                      {totals.amount.toLocaleString(isForeign ? 'en-US' : 'en-IN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-caption text-ink-muted">Order Qty × Unit Price</p>
              </div>

              {/* Tile 5: Total Value in INR */}
              {isForeign ? (
                <div className="flex flex-col justify-between rounded-xl bg-gradient-to-br from-brand-50 to-brand-100/50 p-3.5 border border-brand-200/80 sm:ml-3">
                  <div>
                    <span className="text-caption font-bold uppercase tracking-wider text-brand-800 block mb-1">
                      Total Value in INR (₹)
                    </span>
                    <div className="flex items-baseline gap-1">
                      <span className="text-sm font-bold text-brand-700">₹</span>
                      <span className="text-2xl font-bold tabular-nums text-brand-950">
                        {inrAmount.toLocaleString('en-IN', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>
                  <p className="mt-1.5 text-caption font-medium text-brand-700">
                    Converted at 1 {currencyCode} = ₹{exchangeRate.toFixed(2)}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col justify-between px-3 pt-2 sm:pt-0 sm:pl-5">
                  <div>
                    <span className="text-caption font-bold uppercase tracking-wider text-ink-secondary block mb-1">
                      Settlement Mode
                    </span>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-lg font-bold text-ink">Domestic (INR)</span>
                    </div>
                  </div>
                  <p className="mt-1.5 text-caption text-ink-muted">Direct INR billing without FX</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {!isNew && tab === 'bom' && (
        <BomTab lines={lines} soId={Number(id)} />
      )}

      {!isNew && tab === 'sets' && <SetStatusTab soId={Number(id)} />}

      {!isNew && tab === 'amendments' && (
        <AmendmentsTab soId={Number(id)} amendments={d?.amendments ?? []} canAmend={canAmend}
          onAmend={() => setAmendOpen(true)}
          onChanged={() => { void detail.refetch(); void qc.invalidateQueries({ queryKey: ['sales-orders'] }); }} />
      )}

      {!isNew && tab === 'requirements' && (
        <RequirementsTab soId={Number(id)} soNo={d?.so_no ?? ''} />
      )}

      {!isNew && tab === 'production' && (
        <div className="card overflow-hidden">
          {d?.production_orders?.length ? (
            <>
              <div className="border-b border-surface-divider px-4 py-3">
                <span className="text-small font-semibold text-ink">{d.production_orders.length} work order{d.production_orders.length !== 1 ? 's' : ''} linked to this order</span>
              </div>
              <table className="w-full">
                <thead><tr>
                  <th className="th">Work Order</th>
                  <th className="th text-right">Order Qty</th>
                  <th className="th text-right">Produced</th>
                  <th className="th">Progress</th>
                  <th className="th">State</th>
                </tr></thead>
                <tbody>
                  {d.production_orders.map((p: any) => {
                    const pct = p.order_qty > 0 ? Math.min(100, Math.round((Number(p.produced_qty) / Number(p.order_qty)) * 100)) : 0;
                    return (
                      <tr key={p.id} className="row-hover">
                        <td className="td tabular-nums text-small text-brand-700 font-semibold">{p.po_prod_no}</td>
                        <td className="td text-right tabular-nums">{fmtNumber(p.order_qty)}</td>
                        <td className="td text-right tabular-nums">{fmtNumber(p.produced_qty)}</td>
                        <td className="td">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-28 rounded-full bg-surface-header overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${pct >= 100 ? 'bg-emerald-500' : pct > 50 ? 'bg-brand-500' : 'bg-amber-500'}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-small tabular-nums text-ink-secondary font-medium">{pct}%</span>
                          </div>
                        </td>
                        <td className="td"><StatusBadge value={p.approval_state} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-14">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-header text-ink-muted">
                <Layers size={22} />
              </div>
              <p className="text-body font-medium text-ink-secondary">No production orders raised yet</p>
              <p className="text-small text-ink-muted">Production orders will appear here once they are created against this sales order.</p>
            </div>
          )}
        </div>
      )}

      {!isNew && tab === 'sample-cost' && <OrderSampleCost soId={Number(id)} />}

      {!isNew && tab === 'invoices' && (
        <div className="card overflow-hidden">
          {d?.invoices?.length ? (
            <table className="w-full">
              <thead><tr>
                <th className="th">Invoice No.</th><th className="th">Date</th><th className="th text-right">Value</th>
              </tr></thead>
              <tbody>
                {d.invoices.map((i: any) => (
                  <tr key={i.id} className="row-hover">
                    <td className="td tabular-nums text-small text-brand-700 font-semibold">{i.invoice_no}</td>
                    <td className="td">{fmtDate(i.invoice_date)}</td>
                    <td className="td text-right tabular-nums font-medium">{fmtDecimal(i.total_value, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 py-14">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-header text-ink-muted">
                <PackageSearch size={22} />
              </div>
              <p className="text-body font-medium text-ink-secondary">No invoices raised yet</p>
            </div>
          )}
        </div>
      )}

      {amendOpen && d && (
        <AmendOrderModal soId={Number(id)} soNo={d.so_no} lines={d.lines ?? []}
          onClose={() => setAmendOpen(false)}
          onPosted={(a) => {
            setAmendOpen(false);
            setPostedAmendment(a);
            void detail.refetch();
            void qc.invalidateQueries({ queryKey: ['sales-orders'] });
          }} />
      )}
      {postedAmendment && (
        <AmendmentRequirementModal soId={Number(id)} amendment={postedAmendment} onClose={() => setPostedAmendment(null)} />
      )}
      {closeOpen && d && (
        <CloseOrderModal soId={Number(id)} soNo={d.so_no} state={head.approval_state}
          onClose={() => setCloseOpen(false)}
          onDone={() => { setCloseOpen(false); void detail.refetch(); void qc.invalidateQueries({ queryKey: ['sales-orders'] }); }} />
      )}

      <Modal open={stateModal} onClose={() => setStateModal(false)} title="Change order state" size="sm"
        subtitle="Pick the new approval state for this order"
        footer={<button className="btn-secondary" onClick={() => setStateModal(false)}>Cancel</button>}>
        <p className="mb-3 text-body text-ink-secondary">
          Current state: <StatusBadge value={head.approval_state} />
        </p>
        <div className="grid grid-cols-2 gap-2">
          {STATES.filter((s) => s !== head.approval_state).map((s) => (
            <button key={s} className="btn-secondary justify-start" onClick={() => void changeState(s)}>
              {s.replace(/_/g, ' ')}
            </button>
          ))}
        </div>
      </Modal>
    </>
  );
}

/* ============================================================ BOM TAB */
function BomTab({ lines }: { lines: Line[]; soId?: number }) {
  // Unique style IDs across all lines
  const styleIds = useMemo(() =>
    [...new Set(lines.map((l) => l.style_id).filter((id): id is number => !!id))],
    [lines]
  );

  const boms = useQuery({
    queryKey: ['boms', 'so-tab', styleIds],
    queryFn: async () => {
      if (!styleIds.length) return [];
      const results = await Promise.all(
        styleIds.map((sid) =>
          http.get<{ data: any[] }>(`/boms?style_id=${sid}&pageSize=1`).then((r) => r.data ?? [])
        )
      );
      return results.flat();
    },
    enabled: styleIds.length > 0,
  });

  // For each BOM, load its lines
  const bomIds = useMemo(() => (boms.data ?? []).map((b: any) => b.id), [boms.data]);
  const bomDetails = useQuery({
    queryKey: ['boms', 'so-tab-lines', bomIds],
    queryFn: async () => {
      if (!bomIds.length) return {};
      const details = await Promise.all(
        bomIds.map((bid: number) =>
          http.get<{ data: any }>(`/boms/${bid}`).then((r) => r.data)
        )
      );
      return Object.fromEntries(details.map((d: any) => [d.style_id, d]));
    },
    enabled: bomIds.length > 0,
  });

  if (!styleIds.length) {
    return (
      <div className="card flex flex-col items-center justify-center gap-3 py-14">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-header text-ink-muted"><PackageSearch size={22} /></div>
        <p className="text-body text-ink-secondary">Add order lines to see Bill of Materials.</p>
      </div>
    );
  }

  if (boms.isLoading || bomDetails.isLoading) return <div className="card"><LoadingBlock rows={6} /></div>;
  if (boms.error) return <div className="card"><ErrorState error={boms.error} onRetry={() => void boms.refetch()} /></div>;

  return (
    <div className="space-y-4">
      {styleIds.map((sid) => {
        const bom = (bomDetails.data as any)?.[sid];
        return (
          <div key={sid} className="card overflow-hidden">
            {/* Style header */}
            <div className="flex items-center justify-between border-b border-surface-divider bg-surface-muted/60 px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-100 text-brand-700">
                  <Layers size={14} />
                </div>
                <div>
                  <span className="text-body font-bold text-ink">
                    {bom ? `${bom.style_code} — ${bom.style_name}` : `Style ID ${sid}`}
                  </span>
                  {bom && (
                    <span className="ml-2 text-caption text-ink-muted">BOM {bom.bom_no} · v{bom.version}</span>
                  )}
                </div>
              </div>
              {bom ? (
                <div className="flex items-center gap-2">
                  <Badge tone="blue">{bom.lines?.length ?? 0} components</Badge>
                  <a
                    href={`/masters/boms/${bom.id}`}
                    className="inline-flex items-center gap-1 text-small font-medium text-brand-600 hover:text-brand-800"
                    target="_blank" rel="noreferrer"
                  >
                    Open BOM <ExternalLink size={11} />
                  </a>
                </div>
              ) : (
                <a
                  href={`/masters/boms/new`}
                  className="inline-flex items-center gap-1 text-small font-medium text-amber-700 hover:text-amber-900 rounded-lg bg-amber-50 px-2.5 py-1 border border-amber-200"
                  target="_blank" rel="noreferrer"
                >
                  <Plus size={12} /> Create BOM
                </a>
              )}
            </div>

            {/* BOM lines table */}
            {bom?.lines?.length ? (
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Type</th>
                    <th className="th">Material</th>
                    <th className="th">Colour</th>
                    <th className="th text-right">Consumption</th>
                    <th className="th">UOM</th>
                    <th className="th text-right">Wastage %</th>
                    <th className="th text-right">Gross / gmt</th>
                  </tr>
                </thead>
                <tbody>
                  {bom.lines.map((l: any) => {
                    const name = l.yarn_name || l.fabric_name || l.trim_name || '—';
                    const gross = Number(l.consumption) * (1 + Number(l.wastage_pct || 0) / 100);
                    const typeColor: Record<string, string> = {
                      YARN: 'blue', FABRIC: 'green', TRIM: 'purple',
                    };
                    return (
                      <tr key={l.id} className="row-hover">
                        <td className="td"><Badge tone={typeColor[l.material_type] as any ?? 'blue'}>{l.material_type}</Badge></td>
                        <td className="td font-medium text-ink">{name}</td>
                        <td className="td text-ink-secondary">{l.color_name ?? '—'}</td>
                        <td className="td text-right tabular-nums">{fmtDecimal(l.consumption, 4)}</td>
                        <td className="td text-ink-secondary">{l.uom_code}</td>
                        <td className="td text-right tabular-nums text-amber-700">
                          {Number(l.wastage_pct) > 0 ? `+${l.wastage_pct}%` : '—'}
                        </td>
                        <td className="td text-right tabular-nums font-semibold text-brand-800">{fmtDecimal(gross, 4)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : !bom ? (
              <div className="flex items-center gap-2.5 px-4 py-5 text-body text-amber-800 bg-amber-50">
                <AlertCircle size={15} />
                No active BOM found for this style. Create a BOM to enable MRP explosion and material planning.
              </div>
            ) : (
              <p className="px-4 py-5 text-body text-ink-muted">This BOM has no component lines yet.</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================ REQUIREMENTS TAB */
type ReqFilter = 'ALL' | 'YARN' | 'FABRIC' | 'TRIM';

function RequirementsTab({ soId, soNo }: { soId: number; soNo: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const [filter, setFilter] = useState<ReqFilter>('ALL');
  const [running, setRunning] = useState(false);

  // Fetch latest MRP run for this SO
  const mrpList = useQuery({
    queryKey: ['mrp', 'by-so', soId],
    queryFn: async () => (await http.get<{ data: any[] }>(`/mrp?so_id=${soId}&pageSize=1`)).data ?? [],
    enabled: !!soId,
  });

  const latestRun = (mrpList.data as any[])?.[0] ?? null;

  // Load requirements if a run exists
  const mrpDetail = useQuery({
    queryKey: ['mrp', 'so-tab-detail', latestRun?.id],
    queryFn: async () => (await http.get<{ data: any }>(`/mrp/${latestRun.id}`)).data,
    enabled: !!latestRun?.id,
  });

  const requirements: any[] = mrpDetail.data?.requirements ?? [];

  const filtered = filter === 'ALL' ? requirements : requirements.filter((r) => r.material_type === filter);

  const shortfalls = requirements.filter((r) => Number(r.net_required) > 0).length;
  const yarn = requirements.filter((r) => r.material_type === 'YARN').length;
  const fabric = requirements.filter((r) => r.material_type === 'FABRIC').length;
  const trim = requirements.filter((r) => r.material_type === 'TRIM').length;

  const runMrp = async () => {
    setRunning(true);
    try {
      await http.post('/mrp/run', { so_id: soId, run_date: today() });
      toast('MRP run completed — requirements loaded');
      void mrpList.refetch();
      void qc.invalidateQueries({ queryKey: ['mrp'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'MRP run failed', 'error');
    } finally { setRunning(false); }
  };

  if (mrpList.isLoading) return <div className="card"><LoadingBlock rows={6} /></div>;

  // No MRP run yet
  if (!latestRun) {
    return (
      <div className="card">
        <div className="flex flex-col items-center justify-center gap-4 py-16">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-500">
            <PlayCircle size={28} />
          </div>
          <div className="text-center">
            <p className="text-title font-bold text-ink">No MRP run for this order</p>
            <p className="mt-1 text-body text-ink-secondary max-w-sm">
              Run Material Requirements Planning to explode the BOM against this order's quantities
              and calculate yarn, fabric and accessory needs.
            </p>
          </div>
          {can('MRP.CREATE') && (
            <button className="btn-primary" onClick={() => void runMrp()} disabled={running}>
              {running ? <Spinner size={15} /> : <PlayCircle size={15} />}
              Run MRP for {soNo}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Run summary bar */}
      <div className="card p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-divider bg-surface-muted/60 px-4 py-3">
          <div className="flex flex-wrap items-center gap-4 text-body">
            <span className="tabular-nums font-bold text-brand-700">{latestRun.mrp_no}</span>
            <span className="text-ink-secondary">Run date: <strong className="text-ink">{fmtDate(latestRun.run_date)}</strong></span>
            {shortfalls > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-red-50 border border-red-200 px-2 py-0.5 text-small font-semibold text-red-700">
                <AlertCircle size={12} /> {shortfalls} shortfall{shortfalls !== 1 ? 's' : ''}
              </span>
            ) : requirements.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-small font-semibold text-emerald-700">
                <CheckCircle size={12} /> All materials covered
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {can('MRP.CREATE') && (
              <button
                className="btn-secondary btn-sm"
                onClick={() => void runMrp()} disabled={running}
                title="Re-run MRP to refresh requirements"
              >
                {running ? <Spinner size={13} /> : <PlayCircle size={13} />}
                Re-run MRP
              </button>
            )}
          </div>
        </div>

        {/* Type filter pills */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-surface-divider">
          {([
            { key: 'ALL', label: `All (${requirements.length})` },
            { key: 'YARN', label: `Yarn (${yarn})` },
            { key: 'FABRIC', label: `Fabric (${fabric})` },
            { key: 'TRIM', label: `Accessories (${trim})` },
          ] as { key: ReqFilter; label: string }[]).map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`rounded-full px-3 py-1 text-small font-semibold transition-all border ${
                filter === key
                  ? 'bg-brand-600 text-white border-brand-600 shadow-xs'
                  : 'bg-white text-ink-secondary border-surface-border hover:border-brand-300 hover:text-brand-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Requirements table */}
        {mrpDetail.isLoading ? (
          <div className="p-4"><LoadingBlock rows={5} /></div>
        ) : filtered.length ? (
          <table className="w-full">
            <thead>
              <tr>
                <th className="th">Type</th>
                <th className="th">Material</th>
                <th className="th">Style</th>
                <th className="th text-right">Gross Required</th>
                <th className="th text-right">In Stock</th>
                <th className="th text-right">On Order</th>
                <th className="th text-right">Net Required</th>
                <th className="th">UOM</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r: any) => {
                const net = Number(r.net_required);
                const name = r.yarn_name || r.fabric_name || r.trim_name || '—';
                const typeColor: Record<string, string> = { YARN: 'blue', FABRIC: 'green', TRIM: 'purple' };
                return (
                  <tr key={r.id} className={net > 0 ? 'bg-red-50/30' : ''}>
                    <td className="td">
                      <Badge tone={typeColor[r.material_type] as any ?? 'blue'}>{r.material_type}</Badge>
                    </td>
                    <td className="td font-medium text-ink">{name}</td>
                    <td className="td text-small tabular-nums text-ink-secondary">{r.style_code ?? '—'}</td>
                    <td className="td text-right tabular-nums">{fmtDecimal(r.gross_required, 3)}</td>
                    <td className="td text-right tabular-nums text-emerald-700">{fmtDecimal(r.in_stock, 3)}</td>
                    <td className="td text-right tabular-nums text-blue-700">{fmtDecimal(r.on_order, 3)}</td>
                    <td className="td text-right">
                      <span className={`font-bold tabular-nums ${
                        net > 0 ? 'text-red-600' : 'text-emerald-600'
                      }`}>
                        {net > 0 ? `+${fmtDecimal(net, 3)}` : fmtDecimal(0, 3)}
                      </span>
                    </td>
                    <td className="td text-ink-secondary">{r.uom_code}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 py-10">
            <CheckCircle className="text-emerald-500" size={22} />
            <p className="text-body text-ink-secondary">No {filter !== 'ALL' ? filter.toLowerCase() : ''} requirements for this filter.</p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Hare-Niemeyer Largest Remainder Distribution for exact integer split with 0 rounding discrepancies */
function distributeByRatio(
  targetQty: number,
  ratios: { key: string; ratio: number }[]
): Record<string, number> {
  const valid = ratios.map((r) => ({ ...r, ratio: Math.max(0, Number(r.ratio) || 0) }));
  const totalRatio = valid.reduce((sum, r) => sum + r.ratio, 0);

  if (totalRatio <= 0 || targetQty <= 0) {
    return Object.fromEntries(valid.map((r) => [r.key, 0]));
  }

  const allocations = valid.map((r) => {
    const exact = (targetQty * r.ratio) / totalRatio;
    const base = Math.floor(exact);
    const remainder = exact - base;
    return { key: r.key, base, remainder, ratio: r.ratio };
  });

  const currentSum = allocations.reduce((sum, a) => sum + a.base, 0);
  const diff = targetQty - currentSum;

  const sorted = [...allocations].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < diff; i++) {
    sorted[i % sorted.length].base += 1;
  }

  return Object.fromEntries(sorted.map((a) => [a.key, a.base]));
}

/* ------------------------------------------------------ Ratio Split Assistant */
function RatioSplitAssistant({
  sizes,
  colorGroups,
  activeColorId,
  excessPct = 0,
  onApply,
  onClear,
  onClose,
}: {
  sizes: { size_code: string; sort_order: number }[];
  colorGroups: [string, any[]][];
  activeColorId?: number | '';
  excessPct?: number;
  onApply: (skusToSet: Record<number, number>) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'target' | 'pack'>('target');
  const [targetQty, setTargetQty] = useState<string>('10000');
  const [packCount, setPackCount] = useState<string>('500');
  const [ratioStr, setRatioStr] = useState<string>('');
  const [selectedColor, setSelectedColor] = useState<string>('ALL');
  const [splitMultiColor, setSplitMultiColor] = useState<'each' | 'equal'>('each');

  // Initial default ratio (1 for each size or standard preset)
  const [ratios, setRatios] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    if (sizes.length === 4) {
      [1, 2, 2, 1].forEach((r, idx) => { if (sizes[idx]) init[sizes[idx].size_code] = r; });
    } else if (sizes.length === 5) {
      [1, 2, 3, 2, 1].forEach((r, idx) => { if (sizes[idx]) init[sizes[idx].size_code] = r; });
    } else if (sizes.length === 6) {
      [1, 2, 3, 3, 2, 1].forEach((r, idx) => { if (sizes[idx]) init[sizes[idx].size_code] = r; });
    } else {
      sizes.forEach((s) => { init[s.size_code] = 1; });
    }
    return init;
  });

  const totalRatioUnits = useMemo(() => {
    return sizes.reduce((sum, s) => sum + (Number(ratios[s.size_code]) || 0), 0);
  }, [sizes, ratios]);

  // Handle quick text ratio string change (e.g. "1:2:3:2:1" or "1 2 3 2 1" or "1-2-2-1")
  const applyRatioString = (str: string) => {
    setRatioStr(str);
    const parts = str.trim().split(/[:\s,\-_/]+/).map((v) => Number(v)).filter((v) => !isNaN(v) && v >= 0);
    if (parts.length > 0) {
      const next: Record<string, number> = { ...ratios };
      sizes.forEach((s, idx) => {
        if (idx < parts.length) {
          next[s.size_code] = parts[idx];
        }
      });
      setRatios(next);
    }
  };

  const applyPreset = (preset: number[]) => {
    const next: Record<string, number> = { ...ratios };
    sizes.forEach((s, idx) => {
      next[s.size_code] = idx < preset.length ? preset[idx] : 1;
    });
    setRatios(next);
    setRatioStr(preset.join(':'));
  };

  // Determine presets based on size count
  const presets: { label: string; values: number[] }[] = useMemo(() => {
    if (sizes.length === 4) {
      return [
        { label: '1 : 2 : 2 : 1 (6-pack)', values: [1, 2, 2, 1] },
        { label: '1 : 2 : 3 : 2 (8-pack)', values: [1, 2, 3, 2] },
        { label: '2 : 3 : 3 : 2 (10-pack)', values: [2, 3, 3, 2] },
        { label: '1 : 1 : 1 : 1 (Equal)', values: [1, 1, 1, 1] },
      ];
    }
    if (sizes.length === 5) {
      return [
        { label: '1 : 2 : 3 : 2 : 1 (9-pack)', values: [1, 2, 3, 2, 1] },
        { label: '1 : 2 : 2 : 2 : 1 (8-pack)', values: [1, 2, 2, 2, 1] },
        { label: '1 : 3 : 4 : 3 : 1 (12-pack)', values: [1, 3, 4, 3, 1] },
        { label: '2 : 3 : 4 : 3 : 2 (14-pack)', values: [2, 3, 4, 3, 2] },
        { label: '1 : 1 : 1 : 1 : 1 (Equal)', values: [1, 1, 1, 1, 1] },
      ];
    }
    if (sizes.length === 6) {
      return [
        { label: '1 : 2 : 3 : 3 : 2 : 1 (12-pack)', values: [1, 2, 3, 3, 2, 1] },
        { label: '1 : 2 : 4 : 4 : 2 : 1 (14-pack)', values: [1, 2, 4, 4, 2, 1] },
        { label: '1 : 1 : 1 : 1 : 1 : 1 (Equal)', values: [1, 1, 1, 1, 1, 1] },
      ];
    }
    return [
      { label: 'Equal (1:1:...:1)', values: sizes.map(() => 1) },
    ];
  }, [sizes]);

  // Target per color calculation
  const effectiveTargetPerColor = useMemo(() => {
    if (mode === 'pack') {
      const p = Number(packCount) || 0;
      return p * totalRatioUnits;
    }
    const t = Number(targetQty) || 0;
    const targetColorsCount = (selectedColor === 'ALL' && !activeColorId) ? colorGroups.length : 1;
    if (targetColorsCount > 1 && splitMultiColor === 'equal') {
      return Math.round(t / targetColorsCount);
    }
    return t;
  }, [mode, packCount, targetQty, totalRatioUnits, selectedColor, activeColorId, colorGroups.length, splitMultiColor]);

  // Size distribution breakdown per color
  const sizeDistribution = useMemo(() => {
    if (mode === 'pack') {
      const p = Number(packCount) || 0;
      const res: Record<string, number> = {};
      sizes.forEach((s) => {
        res[s.size_code] = (Number(ratios[s.size_code]) || 0) * p;
      });
      return res;
    }
    const ratioItems = sizes.map((s) => ({ key: s.size_code, ratio: Number(ratios[s.size_code]) || 0 }));
    return distributeByRatio(effectiveTargetPerColor, ratioItems);
  }, [mode, packCount, sizes, ratios, effectiveTargetPerColor]);

  const previewColorCount = (selectedColor === 'ALL' && !activeColorId) ? colorGroups.length : 1;
  const singleColorTotal = Object.values(sizeDistribution).reduce((a, b) => a + b, 0);
  const grandTotalPreview = singleColorTotal * previewColorCount;

  // Handle Apply
  const handleApply = () => {
    const nextSkus: Record<number, number> = {};
    const targetGroups = (selectedColor === 'ALL' && !activeColorId)
      ? colorGroups
      : colorGroups.filter(([cName]) => cName === selectedColor || activeColorId);

    targetGroups.forEach(([, skusList]) => {
      skusList.forEach((sku) => {
        const qty = sizeDistribution[sku.size_code] ?? 0;
        nextSkus[sku.id] = qty;
      });
    });

    onApply(nextSkus);
  };

  return (
    <div className="mb-4 rounded-xl border-2 border-brand-300 bg-gradient-to-br from-brand-50/40 via-white to-slate-50 p-4 shadow-md">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-white shadow-xs">
            <Sparkles size={16} />
          </div>
          <div>
            <h4 className="text-sm font-bold text-ink">⚡ Ratio-Based Size Split Assistant</h4>
            <p className="text-xs text-ink-secondary">Auto-distribute bulk order quantities or pre-pack cartons across sizes</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClear}
            className="text-xs text-rose-600 hover:text-rose-800 font-semibold px-2 py-1 hover:bg-rose-50 rounded"
          >
            Clear Quantities
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-muted hover:bg-surface-header hover:text-ink-secondary"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Modes & Settings */}
      <div className="mt-3.5 grid grid-cols-1 md:grid-cols-3 gap-3.5">
        {/* Mode Selector */}
        <div>
          <label className="text-small font-bold text-ink uppercase tracking-wide block mb-1.5">
            Distribution Mode
          </label>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-surface-header rounded-lg border border-surface-border">
            <button
              type="button"
              onClick={() => setMode('target')}
              className={`text-xs py-1.5 px-2 rounded-md font-semibold transition-all ${
                mode === 'target'
                  ? 'bg-white text-brand-800 shadow-xs border border-brand-200'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              🎯 Total Qty Split
            </button>
            <button
              type="button"
              onClick={() => setMode('pack')}
              className={`text-xs py-1.5 px-2 rounded-md font-semibold transition-all ${
                mode === 'pack'
                  ? 'bg-white text-brand-800 shadow-xs border border-brand-200'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              📦 Pack Multiplier
            </button>
          </div>
        </div>

        {/* Input Target */}
        <div>
          <label className="text-small font-bold text-ink uppercase tracking-wide block mb-1.5">
            {mode === 'target' ? 'Target Total Quantity (pcs)' : 'Number of Packs / Cartons'}
          </label>
          <input
            type="number"
            min="1"
            className="input font-bold text-base text-brand-800"
            value={mode === 'target' ? targetQty : packCount}
            onChange={(e) => mode === 'target' ? setTargetQty(e.target.value) : setPackCount(e.target.value)}
            placeholder={mode === 'target' ? 'e.g. 10000' : 'e.g. 500'}
          />
          {mode === 'target' && Number(targetQty) > 0 && excessPct > 0 && (
            <p className="mt-1 text-caption text-amber-800 font-medium">
              +{excessPct}% Cutting Buffer: +{fmtNumber(Math.round(Number(targetQty) * excessPct / 100))} pcs → <strong className="font-bold">{fmtNumber(Math.round(Number(targetQty) * (1 + excessPct / 100)))} pcs Planned Cut</strong>
            </p>
          )}
        </div>

        {/* Colour Scope */}
        {colorGroups.length > 1 && !activeColorId ? (
          <div>
            <label className="text-small font-bold text-ink uppercase tracking-wide block mb-1.5">
              Apply to Colour
            </label>
            <select
              className="input text-xs"
              value={selectedColor}
              onChange={(e) => setSelectedColor(e.target.value)}
            >
              <option value="ALL">All {colorGroups.length} Colours</option>
              {colorGroups.map(([cName]) => (
                <option key={cName} value={cName}>{cName}</option>
              ))}
            </select>
            {selectedColor === 'ALL' && mode === 'target' && (
              <div className="mt-1.5 flex items-center gap-3 text-caption text-ink-secondary">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="multiColorMode"
                    checked={splitMultiColor === 'each'}
                    onChange={() => setSplitMultiColor('each')}
                  />
                  <span>Each colour</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="multiColorMode"
                    checked={splitMultiColor === 'equal'}
                    onChange={() => setSplitMultiColor('equal')}
                  />
                  <span>Split equally</span>
                </label>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center pt-5">
            <span className="text-xs text-ink-secondary bg-surface-header px-3 py-2 rounded-lg border border-surface-border">
              Applying to: <strong className="text-ink">{colorGroups[0]?.[0] || 'Selected Colour'}</strong>
            </span>
          </div>
        )}
      </div>

      {/* Preset Quick Buttons & Text Parser */}
      <div className="mt-3 pt-3 border-t border-surface-border">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-small font-bold text-ink uppercase tracking-wide">
            Industry Ratio Presets:
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-caption text-ink-secondary font-medium">Quick Paste Ratio:</span>
            <input
              type="text"
              placeholder="e.g. 1:2:3:2:1"
              value={ratioStr}
              onChange={(e) => applyRatioString(e.target.value)}
              className="w-28 rounded border border-surface-input px-2 py-0.5 text-xs tabular-nums focus:border-brand-500 focus:outline-none"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => applyPreset(p.values)}
              className="text-xs bg-white hover:bg-brand-50 text-ink hover:text-brand-700 border border-surface-border hover:border-brand-300 px-2.5 py-1 rounded-lg font-medium shadow-2xs transition-colors"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Size Ratio Inputs */}
      <div className="mt-3.5 rounded-lg bg-surface-muted/80 p-3 border border-surface-border">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold text-ink">Set Ratio per Size:</span>
          <span className="text-xs font-semibold px-2.5 py-0.5 bg-brand-100 text-brand-800 rounded-full border border-brand-200">
            Pack Ratio Sum: <strong className="font-bold">{totalRatioUnits}</strong> units
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
          {sizes.map((s) => {
            const pieces = sizeDistribution[s.size_code] ?? 0;
            const pct = singleColorTotal > 0 ? ((pieces / singleColorTotal) * 100).toFixed(1) : '0';

            return (
              <div
                key={s.size_code}
                className="flex flex-col rounded-lg bg-white p-2 border border-surface-border shadow-2xs text-center"
              >
                <span className="text-xs font-bold text-ink mb-1">{s.size_code}</span>
                <div className="flex items-center justify-center gap-1 mb-1.5">
                  <span className="text-caption text-ink-muted font-semibold">Ratio:</span>
                  <input
                    type="number"
                    min="0"
                    value={ratios[s.size_code] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value));
                      setRatios((prev) => ({ ...prev, [s.size_code]: val }));
                    }}
                    className="w-12 rounded border border-surface-input py-0.5 px-1 text-center font-bold text-brand-700 text-sm focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <div className="mt-auto border-t border-surface-divider pt-1 text-caption">
                  <p className="font-bold text-ink tabular-nums">{fmtNumber(pieces)} pcs</p>
                  <p className="text-micro text-ink-muted font-medium">{pct}%</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Preview Summary Bar & Apply Button */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-brand-100">
        <div className="text-xs text-ink-secondary">
          <span>Will distribute: </span>
          <strong className="text-sm font-bold text-brand-800 tabular-nums">
            {fmtNumber(grandTotalPreview)} pcs
          </strong>
          {previewColorCount > 1 && (
            <span className="text-ink-secondary">
              {' '}({fmtNumber(singleColorTotal)} pcs $\times$ {previewColorCount} colours)
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary btn-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="btn-primary btn-sm flex items-center gap-1.5 shadow-sm font-semibold"
          >
            <Check size={14} />
            Apply Ratio to Order Grid
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------ order line card */
function LineCard({
  line, index, editable, currencyCode, currencySymbol, exchangeRate, isForeign, headExcessPct, onChange, onRemove, canRemove, soId, goodsEditable
}: {
  line: Line; index: number; editable: boolean;
  currencyCode: string; currencySymbol: string; exchangeRate: number; isForeign: boolean;
  headExcessPct: number;
  onChange: (p: Partial<Line>) => void; onRemove: () => void; canRemove: boolean;
  soId?: number | null; goodsEditable?: boolean;
}) {
  const toast = useToast();
  const [showRatioTool, setShowRatioTool] = useState(false);
  const styles = useLookup('styles');
  const colors = useStyleColors(line.style_id ? Number(line.style_id) : null);
  const skus = useStyleSkus(line.style_id ? Number(line.style_id) : null);
  // set composition of the style: 2+ parts = a set style, entered in sets by default (pieces on request)
  const setParts = useQuery({
    queryKey: ['style-set-parts', line.style_id],
    queryFn: async () => (await http.get<{ data: SetPart[] }>(`/styles/${line.style_id}/set-parts`)).data ?? [],
    enabled: !!line.style_id, staleTime: 60_000,
  });
  const isSetStyle = (setParts.data?.length ?? 0) >= 2;
  useEffect(() => {
    if (line.set === undefined && setParts.data && editable) onChange({ set: isSetStyle ? { rate: '', parts: setParts.data, color_map: {} } : null });
  }, [line.set, setParts.data, isSetStyle, editable]); // eslint-disable-line react-hooks/exhaustive-deps
  const setE = line.set ?? null;
  const pps = setE ? pcsPerSet(setE) : 1;

  // Only show sizes for the colour chosen on this line.
  const visibleSkus = useMemo(() => {
    const all = skus.data ?? [];
    return line.color_id ? all.filter((s) => s.color_id === Number(line.color_id)) : all;
  }, [skus.data, line.color_id]);

  const distinctSizes = useMemo(() => {
    return [...new Map(visibleSkus.map((s) => [s.size_code, s])).values()]
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [visibleSkus]);

  const colorGroups = useMemo(() => groupByColor(visibleSkus), [visibleSkus]);

  const lineQty = Object.entries(line.skus)
    .filter(([id]) => visibleSkus.some((s) => s.id === Number(id)))
    .reduce((a, [, q]) => a + (Number(q) || 0), 0);
  const lineAmount = setE ? lineQty * (Number(setE.rate) || 0) : lineQty * (Number(line.unit_price) || 0);

  const visibleIds = useMemo(() => new Set(visibleSkus.map((s) => s.id)), [visibleSkus]);
  const plan = linePlan(line, headExcessPct, visibleIds);
  const unitWord = setE ? 'sets' : 'pcs';
  const lineExcessPct = plan.linePct;
  const linePlanCutQty = plan.planCut;
  const lineExcessPcs = Math.max(0, linePlanCutQty - lineQty);
  const effectiveExcessPct = lineQty > 0 ? Math.round((lineExcessPcs / lineQty) * 1000) / 10 : lineExcessPct;

  /** Size-wise excess shown in a size column: the first visible SKU of that size carrying one. */
  const sizeExcessValue = (sizeCode: string): number | '' => {
    for (const s of visibleSkus) {
      if (s.size_code !== sizeCode) continue;
      const v = line.sku_excess[s.id];
      if (v !== '' && v !== undefined && v !== null) return v;
    }
    return '';
  };
  const setSizeExcess = (sizeCode: string, raw: string) => {
    let v: number | '' = raw === '' ? '' : Number(raw);
    if (v !== '' && (!Number.isFinite(v) || v < 0)) v = 0;
    if (v !== '' && v > 100) { toast('Size excess % cannot exceed 100', 'error'); v = 100; }
    const next = { ...line.sku_excess };
    for (const s of visibleSkus) if (s.size_code === sizeCode) next[s.id] = v;
    onChange({ sku_excess: next });
  };
  /** Planned cut for one size column across the visible colours. */
  const sizePlanCut = (sizeCode: string) => visibleSkus
    .filter((s) => s.size_code === sizeCode)
    .reduce((a, s) => {
      const q = Number(line.skus[s.id]) || 0;
      if (q <= 0) return a;
      const sp = line.sku_excess[s.id];
      const pct = sp !== '' && sp !== undefined && sp !== null ? Number(sp) : lineExcessPct;
      return a + Math.round(q * (1 + pct / 100));
    }, 0);

  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="flex items-center gap-1.5">
          <span className="rounded-md bg-surface-header px-2 py-0.5 text-caption font-semibold text-ink-secondary">
            Line {index + 1}
          </span>
          {line.is_additional ? (
            <span data-additional-tag className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-caption font-semibold text-amber-800">
              Additional · {line.amendment_no ?? 'A?'}
            </span>
          ) : null}
          {line.cancelled_qty ? (
            <span className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-caption font-semibold text-red-700">
              {fmtNumber(line.cancelled_qty)} cancelled
            </span>
          ) : null}
        </span>
        {editable && canRemove && (
          <button onClick={onRemove} className="rounded-md p-1.5 text-ink-muted hover:bg-red-50 hover:text-red-600"
            title="Remove line">
            <Trash2 size={15} />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-5">
        <Select label="Style" required options={toOptions(styles.data)} placeholder="— Select style —"
          value={line.style_id} disabled={!editable}
          onChange={(e) => {
            const st = (styles.data ?? []).find((s: any) => String(s.id) === e.target.value) as any;
            onChange({ style_id: e.target.value ? Number(e.target.value) : '', color_id: '', skus: {}, sku_excess: {}, set: undefined,
              composition: st?.composition ? String(st.composition).toUpperCase() : '', goods_description: '' });
          }} />
        <Select label="Colour" options={colors.data?.map((c) => ({ value: c.id, label: c.label })) ?? []}
          placeholder={line.style_id ? '— All colours —' : 'Select a style first'}
          value={line.color_id} disabled={!editable || !line.style_id}
          onChange={(e) => onChange({ color_id: e.target.value ? Number(e.target.value) : '', skus: {}, sku_excess: {} })} />
        <Input label="Assort colour" placeholder="e.g. Navy / Grey Mel" maxLength={80}
          value={line.assort_color} disabled={!editable}
          onChange={(e) => onChange({ assort_color: e.target.value })} />
        {/* Part Name — TOP / BOTTOM / COLLAR / CUFF / FOLDING; a set line covers every part of the set */}
        {setE ? (
          <div data-set-line>
            <label className="mb-1 block text-small font-medium text-ink">Sold as</label>
            <div className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-small font-semibold text-indigo-800"
              title="Saved as one line per part: pieces = sets × pieces per set">
              SET = {setLabel(setE)}
            </div>
          </div>
        ) : (
        <div>
          <label className="mb-1 block text-small font-medium text-ink">
            Part
            {line.part_name && (
              <span className={`ml-2 inline-flex items-center rounded border px-1.5 py-0.5 text-micro font-bold ${
                line.part_name === 'TOP'    ? 'bg-sky-100 text-sky-800 border-sky-200' :
                line.part_name === 'BOTTOM' ? 'bg-violet-100 text-violet-800 border-violet-200' :
                line.part_name === 'COLLAR' ? 'bg-rose-100 text-rose-800 border-rose-200' :
                line.part_name === 'CUFF'   ? 'bg-amber-100 text-amber-800 border-amber-200' :
                line.part_name === 'FOLDING'? 'bg-emerald-100 text-emerald-800 border-emerald-200' :
                'bg-surface-header text-ink border-surface-border'
              }`}>{line.part_name}</span>
            )}
          </label>
          <select
            className="input w-full"
            value={line.part_name ?? ''}
            disabled={!editable}
            onChange={(e) => onChange({ part_name: e.target.value || undefined })}
            id={`line-part-${line._key}`}
          >
            <option value="">— None —</option>
            <option value="TOP">TOP</option>
            <option value="BOTTOM">BOTTOM</option>
            <option value="COLLAR">COLLAR</option>
            <option value="CUFF">CUFF</option>
            <option value="FOLDING">FOLDING</option>
            <option value="OTHER">OTHER</option>
            {(setParts.data ?? []).filter((p) => !['TOP', 'BOTTOM', 'COLLAR', 'CUFF', 'FOLDING', 'OTHER'].includes(p.part_name)).map((p) => (
              <option key={p.part_name} value={p.part_name}>{p.part_name}</option>
            ))}
          </select>
        </div>
        )}
        {setE ? (
          <Input id={`line-set-rate-${line._key}`} label={`Rate per set (${currencyCode})`} type="number" step="0.0001" placeholder="0.00" value={setE.rate}
            disabled={!editable} hint={`${pps} pcs per set`}
            onChange={(e) => onChange({ set: { ...setE, rate: e.target.value === '' ? '' : Number(e.target.value) } })} />
        ) : (
        <Input label={`Unit price (${currencyCode})`} type="number" step="0.0001" placeholder="0.00" value={line.unit_price}
          disabled={!editable}
          onChange={(e) => onChange({ unit_price: e.target.value === '' ? '' : Number(e.target.value) })} />
        )}
        <Input
          label="Excess % (Cut buffer)"
          type="number"
          step="0.1"
          min="0"
          placeholder={`${headExcessPct}%`}
          value={line.excess_pct !== undefined ? line.excess_pct : ''}
          disabled={!editable}
          hint={line.excess_pct !== '' && line.excess_pct !== undefined ? `${line.excess_pct}% custom` : `Default (${headExcessPct}%)`}
          onChange={(e) => onChange({ excess_pct: e.target.value === '' ? '' : Number(e.target.value) })}
        />
        <Input label="Line ship date" type="date" value={line.ship_date} disabled={!editable}
          onChange={(e) => onChange({ ship_date: e.target.value })} />
      </div>

      {/* Description of goods for the commercial invoice / shipping bill (client 23-Oct-2026) */}
      <GoodsDescription line={line} styleRow={(styles.data ?? []).find((s: any) => String(s.id) === String(line.style_id))}
        editable={editable} lockedEditable={!editable && !!goodsEditable && !!soId && !!line.id} soId={soId ?? null} onChange={onChange} />

      {/* Size grid */}
      {/* internal colour references the CAD plans this line by — buyer colour as cross-reference (client SRS 19-Dec-2026) */}
      {line.style_id && (
        <LineColourMapping styleId={Number(line.style_id)} colourNames={[...new Set(visibleSkus.map((x) => x.color_name))]} />
      )}
      <div className="mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <p className="text-small font-semibold text-ink">Size-wise breakdown{setE ? ' — in SETS' : ''}</p>
            {isSetStyle && editable && (
              <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-small font-semibold text-indigo-800"
                title="A set style is sold in sets; untick to enter one part (TOP / BOTTOM …) in pieces on this line">
                <input type="checkbox" id={`line-as-set-${line._key}`} checked={!!setE}
                  onChange={(e) => onChange(e.target.checked
                    ? { set: { rate: Number(line.unit_price) ? Number(line.unit_price) * pcsPerSet({ rate: '', parts: setParts.data ?? [], color_map: {} }) : '', parts: setParts.data ?? [], color_map: {} }, part_name: undefined }
                    : { set: null, unit_price: setE?.rate !== '' && setE ? Number(setE.rate) / pps : line.unit_price })} />
                Enter as sets ({setLabel({ rate: '', parts: setParts.data ?? [], color_map: {} })})
              </label>
            )}
            {editable && line.style_id && visibleSkus.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRatioTool((s) => !s)}
                className={`btn-xs flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-all ${
                  showRatioTool
                    ? 'border-brand-400 bg-brand-100 text-brand-900 shadow-xs'
                    : 'border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 hover:border-brand-300'
                }`}
                title="Open ratio calculator to auto-split quantities by size ratio"
              >
                <Sparkles size={13} className="text-brand-600" />
                {showRatioTool ? 'Close Ratio Tool' : '⚡ Ratio Split / Auto-Distribute'}
              </button>
            )}
            {editable && line.style_id && (
              <AddOrderSize styleId={Number(line.style_id)} existingCodes={distinctSizes.map((x) => x.size_code)} onAdded={() => void skus.refetch()} />
            )}
          </div>
          {lineQty > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 text-small">
              <span className="inline-flex items-center gap-1 rounded bg-surface-header px-2 py-0.5 font-medium text-ink border border-surface-border">
                Order: <strong className="font-bold text-ink">{fmtNumber(lineQty)}</strong> {unitWord}
                {setE && <> = <strong className="font-bold text-ink">{fmtNumber(lineQty * pps)}</strong> pcs</>}
              </span>
              <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-800 border border-amber-200"
                title={plan.hasSize ? `Size-wise excess applied (line default +${lineExcessPct}%)` : `Cutting allowance: +${lineExcessPct}%`}>
                +{plan.hasSize ? effectiveExcessPct : lineExcessPct}% Excess{plan.hasSize ? ' (size-wise)' : ''}: <strong className="font-bold text-amber-900">+{fmtNumber(lineExcessPcs)} {unitWord}</strong>
              </span>
              <span className="inline-flex items-center gap-1 rounded bg-brand-50 px-2 py-0.5 font-semibold text-brand-800 border border-brand-200" title="Total planned cutting quantity with buffer">
                Planned Cut: <strong className="font-bold text-brand-950">{fmtNumber(linePlanCutQty)}</strong> {unitWord}
              </span>
              <span className="font-semibold text-ink ml-1">
                {currencyCode} {currencySymbol}{lineAmount.toLocaleString(isForeign ? 'en-US' : 'en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              {isForeign && (
                <span className="font-bold text-brand-700">
                  (₹ {(lineAmount * exchangeRate).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                </span>
              )}
            </div>
          )}
        </div>

        {/* Ratio Split Assistant Drawer */}
        {showRatioTool && distinctSizes.length > 0 && (
          <RatioSplitAssistant
            sizes={distinctSizes}
            colorGroups={colorGroups}
            activeColorId={line.color_id}
            excessPct={lineExcessPct}
            onApply={(newSkus) => {
              onChange({ skus: { ...line.skus, ...newSkus } });
              toast('Applied ratio split across sizes');
              setShowRatioTool(false);
            }}
            onClear={() => {
              const resetSkus: Record<number, number> = {};
              visibleSkus.forEach((s) => { resetSkus[s.id] = 0; });
              onChange({ skus: { ...line.skus, ...resetSkus } });
              toast('Cleared size quantities');
            }}
            onClose={() => setShowRatioTool(false)}
          />
        )}

        {!line.style_id ? (
          <p className="rounded-lg bg-surface-muted px-3 py-3 text-body text-ink-muted">
            Select a style to enter size-wise quantities.
          </p>
        ) : skus.isLoading ? (
          <div className="skeleton h-14" />
        ) : visibleSkus.length === 0 ? (
          <p className="rounded-lg bg-amber-50 px-3 py-3 text-body text-amber-800">
            This style has no SKUs yet. Generate them from the style screen first.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-surface-border">
            <table className="w-full">
              <thead>
                <tr>
                  {!line.color_id && <th className="th">Colour</th>}
                  {[...new Map(visibleSkus.map((s) => [s.size_code, s])).values()]
                    .sort((a, b) => a.sort_order - b.sort_order)
                    .map((s) => <th key={s.size_code} className="th text-center">{s.size_code}</th>)}
                  <th className="th text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {groupByColor(visibleSkus).map(([colorName, group]) => {
                  const rowTotal = group.reduce((a, s) => a + (Number(line.skus[s.id]) || 0), 0);
                  return (
                    <tr key={colorName}>
                      {!line.color_id && (
                        <td className="td whitespace-nowrap font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="inline-block h-3 w-3 rounded-sm border border-surface-border"
                              style={{ background: group[0]?.hex_value ?? '#f1f5f9' }} />
                            {colorName}
                          </span>
                        </td>
                      )}
                      {group.sort((a, b) => a.sort_order - b.sort_order).map((s) => (
                        <td key={s.id} className="td p-1 text-center">
                          <input type="number" min={0} disabled={!editable}
                            className="w-[68px] rounded-md border border-surface-border px-1.5 py-1 text-center
                                       text-body tabular-nums focus:border-brand-500 focus:outline-none
                                       focus:ring-1 focus:ring-brand-500/25 disabled:bg-surface-muted"
                            value={line.skus[s.id] ?? ''}
                            placeholder="0"
                            onChange={(e) => {
                              const q = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value));
                              onChange({ skus: { ...line.skus, [s.id]: q } });
                            }} />
                        </td>
                      ))}
                      <td className="td text-right font-semibold tabular-nums">{fmtNumber(rowTotal)}</td>
                    </tr>
                  );
                })}
                {/* Size-wise excess %: blank = line / header default */}
                <tr className="bg-amber-50/50">
                  {!line.color_id && (
                    <td className="td whitespace-nowrap text-small font-semibold text-amber-800">Excess %</td>
                  )}
                  {distinctSizes.map((sz) => (
                    <td key={sz.size_code} className="td p-1 text-center">
                      <input type="number" min={0} max={100} step="0.1" disabled={!editable}
                        className="w-[68px] rounded-md border border-amber-200 bg-white px-1.5 py-1 text-center
                                   text-small tabular-nums focus:border-amber-500 focus:outline-none
                                   focus:ring-1 focus:ring-amber-500/25 disabled:bg-surface-muted"
                        value={sizeExcessValue(sz.size_code)}
                        placeholder={`${lineExcessPct}`}
                        title={`Excess % for size ${sz.size_code}. Leave blank to use ${lineExcessPct}% (line/order default).`}
                        onChange={(e) => setSizeExcess(sz.size_code, e.target.value)} />
                    </td>
                  ))}
                  <td className="td text-right text-caption text-amber-800">
                    {line.color_id ? 'Excess %' : ''}
                  </td>
                </tr>
                <tr className="bg-brand-50/40">
                  {!line.color_id && (
                    <td className="td whitespace-nowrap text-small font-semibold text-brand-800">Planned cut</td>
                  )}
                  {distinctSizes.map((sz) => (
                    <td key={sz.size_code} className="td text-center text-small font-semibold tabular-nums text-brand-900">
                      {fmtNumber(sizePlanCut(sz.size_code))}
                    </td>
                  ))}
                  <td className="td text-right font-bold tabular-nums text-brand-900">
                    {fmtNumber(linePlanCutQty)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* Set: what each part is per set colour — same colour by default, a contrast colour where the buyer asks */}
        {setE && line.style_id && (() => {
          const setColours = [...new Map(visibleSkus.filter((k) => Number(line.skus[k.id]) > 0).map((k) => [k.color_id, k.color_name])).entries()];
          const lead = setE.parts[0]?.part_name;
          return (
            <div className="mt-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3" data-set-parts>
              <p className="mb-2 text-small font-semibold text-indigo-900">
                Parts of each set — saved as {setE.parts.length} part lines ({setE.parts.map((p) => `${p.part_name} ${fmtNumber(lineQty * p.qty_per_set)} pcs`).join(' · ')})
              </p>
              {setColours.length === 0 ? (
                <p className="text-small text-ink-secondary">Enter the sets per colour and size above; the set colour is the {lead} colour.</p>
              ) : (
                <table className="text-small">
                  <thead>
                    <tr>
                      <th className="th">Set colour ({lead})</th>
                      {setE.parts.slice(1).map((p) => <th key={p.part_name} className="th">{p.part_name} colour</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {setColours.map(([cid, cname]) => (
                      <tr key={cid}>
                        <td className="td font-medium">{cname}</td>
                        {setE.parts.slice(1).map((p) => (
                          <td key={p.part_name} className="td p-1">
                            <select className="input py-1 text-small" disabled={!editable} id={`set-colour-${line._key}-${p.part_name}-${cid}`}
                              value={setE.color_map[p.part_name]?.[cid] ?? cid}
                              onChange={(e) => onChange({ set: { ...setE, color_map: { ...setE.color_map, [p.part_name]: { ...(setE.color_map[p.part_name] ?? {}), [cid]: Number(e.target.value) } } } })}>
                              {(colors.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.label}{Number(c.id) === cid ? ' (same)' : ''}</option>)}
                            </select>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

/**
 * Set status (client 29-Oct-2026, set spec §11): per set colour × size, the ordered sets and the complete sets each
 * stage makes — cut, final QC passed, FG received, ready to pack (matched in the FG store), packed — and the pieces of
 * a part waiting for their partner part (unmatched).
 */
function SetStatusTab({ soId }: { soId: number }) {
  const q = useQuery({
    queryKey: ['so-set-status', soId],
    queryFn: async () => (await http.get<{ data: any }>(`/sales-orders/${soId}/set-status`)).data,
  });
  if (q.isLoading) return <div className="skeleton h-40" />;
  if (q.isError || !q.data) return <p className="text-body text-red-600">Could not load the set status.</p>;
  const T = q.data.totals;
  const STAGES: [string, string][] = [['ordered', 'Ordered'], ['cut', 'Cut'], ['qc_passed', 'Final QC passed'], ['fg_received', 'FG received'], ['ready', 'Ready to pack'], ['packed', 'Packed'], ['balance', 'Balance to pack']];
  return (
    <div className="space-y-4" data-set-status>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {[...STAGES, ['invoiced', 'Invoiced'] as [string, string]].map(([k, label]) => (
          <div key={k} className="card px-3 py-2">
            <div className="text-caption font-semibold uppercase tracking-wider text-ink-secondary">{label}</div>
            <div className="text-lg font-bold tabular-nums text-ink" data-total={k}>{fmtNumber(T[k] ?? 0)} <span className="text-caption font-medium text-ink-muted">sets</span></div>
          </div>
        ))}
      </div>
      <p className="text-small text-ink-secondary">
        Each stage counts complete sets: the smallest number of sets every part can make (pieces ÷ pieces per set). Unmatched = pieces of a part in the FG store waiting for their partner part.
      </p>
      {q.data.groups.map((g: any) => (
        <div key={g.set_group} className="card overflow-x-auto p-0">
          <div className="border-b border-surface-divider px-4 py-2 text-body font-semibold text-ink">
            {g.style_code} · Set {g.set_group} = {g.parts.map((p: any) => `${p.qty_per_set > 1 ? `${p.qty_per_set} ` : ''}${p.part}`).join(' + ')}
          </div>
          <table className="w-full text-body">
            <thead>
              <tr>
                <th className="th">Set colour</th><th className="th">Size</th>
                {STAGES.map(([k, label]) => <th key={k} className="th text-right">{label}</th>)}
                <th className="th">Unmatched (pcs)</th>
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r: any) => (
                <tr key={`${r.set_colour_id}:${r.size_id}`} data-set-row={`${r.set_colour}|${r.size_code}`}>
                  <td className="td font-medium">{r.set_colour}</td>
                  <td className="td">{r.size_code}</td>
                  {STAGES.map(([k]) => <td key={k} className={`td text-right tabular-nums ${k === 'balance' && r[k] > 0 ? 'font-semibold text-amber-700' : ''}`}>{fmtNumber(r[k])}</td>)}
                  <td className="td text-small">
                    {r.parts.filter((p: any) => p.unmatched_pcs > 0).map((p: any) => (
                      <span key={p.part} className="mr-1.5 inline-block rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800"
                        title={`${p.part} ${p.color_name ?? ''}: ${p.on_hand_pcs} in FG store`}>{p.part} +{fmtNumber(p.unmatched_pcs)}</span>
                    ))}
                    {!r.parts.some((p: any) => p.unmatched_pcs > 0) && <span className="text-ink-muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {!q.data.groups.length && <p className="text-body text-ink-secondary">This order has no set lines.</p>}
    </div>
  );
}

function groupByColor(skus: { id: number; color_name: string; hex_value: string | null; size_code: string; sort_order: number }[]) {
  const map = new Map<string, typeof skus>();
  for (const s of skus) {
    if (!map.has(s.color_name)) map.set(s.color_name, []);
    map.get(s.color_name)!.push(s);
  }
  return [...map.entries()];
}

/** Composition + description of goods of an order line. Blank description = the invoice builds it
 *  (composition + knitted / woven + gender + garment). On an approved order it is saved on its own. */
function GoodsDescription({ line, styleRow, editable, lockedEditable, soId, onChange }: {
  line: Line; styleRow?: any; editable: boolean; lockedEditable: boolean; soId: number | null; onChange: (p: Partial<Line>) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const auto = autoGoodsDescription(line.composition || String(styleRow?.composition ?? '').toUpperCase(), styleRow);
  const can = editable || lockedEditable;
  const set = (p: Partial<Line>) => { onChange(p); setDirty(true); };
  const saveLocked = async () => {
    setBusy(true);
    try {
      await http.put(`/sales-orders/${soId}/lines/${line.id}/goods`, { composition: line.composition || null, goods_description: line.goods_description || null });
      toast('Description of goods saved'); setDirty(false);
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save', 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border border-surface-border bg-surface-muted/60 p-3 sm:grid-cols-5" data-goods={line._key}>
      <Input label="Composition" placeholder={String(styleRow?.composition ?? 'e.g. 95% COTTON 5% ELASTANE').toUpperCase()} value={line.composition} disabled={!can}
        id={`line-composition-${line._key}`} onChange={(e) => set({ composition: e.target.value.toUpperCase() })} hint="From the style's fabric — edit if needed" />
      <Input className="sm:col-span-3" label="Description of goods (invoice / shipping bill)" placeholder={auto || 'Built from composition, knit / woven, gender, garment'}
        value={line.goods_description} disabled={!can} id={`line-goods-${line._key}`} onChange={(e) => set({ goods_description: e.target.value.toUpperCase() })}
        hint={line.goods_description ? 'Typed — the invoice uses it as is' : `Blank = ${auto || 'built on the invoice'}`} />
      <div className="flex items-end">
        {lockedEditable && <Button size="sm" variant="secondary" loading={busy} disabled={!dirty} id={`line-goods-save-${line._key}`} onClick={() => void saveLocked()}>Save description</Button>}
      </div>
    </div>
  );
}
