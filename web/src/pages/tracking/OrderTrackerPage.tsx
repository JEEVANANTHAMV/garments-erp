import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { AlertTriangle, ArrowLeft, ChevronRight, Download, RefreshCw } from 'lucide-react';
import { http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtNumber } from '../../lib/format';
import { Button, EmptyState, ErrorState, LoadingBlock, PageHeader, Pager, SearchInput, Select } from '../../components/ui';
import { HEALTH, HEALTH_ORDER, isOpen, type Health, type OrderSummary } from './model';
import { HealthBadge, ShipDate, StageStrip } from './parts';

const PAGE = 25;
const SORTS: Record<string, { label: string; fn: (a: OrderSummary, b: OrderSummary) => number }> = {
  urgent: { label: 'Most urgent first', fn: (a, b) => HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health) || (a.days_left ?? 1e9) - (b.days_left ?? 1e9) || (b.last_activity ?? '').localeCompare(a.last_activity ?? '') },
  ship: { label: 'Ship date', fn: (a, b) => (a.ship_date ?? '9999').localeCompare(b.ship_date ?? '9999') },
  recent: { label: 'Latest activity', fn: (a, b) => (b.last_activity ?? '').localeCompare(a.last_activity ?? '') },
  newest: { label: 'Newest order', fn: (a, b) => (b.so_date ?? '').localeCompare(a.so_date ?? '') || b.id - a.id },
  progress: { label: 'Least progress', fn: (a, b) => a.progress - b.progress },
};

function downloadCsv(rows: OrderSummary[]) {
  const head = ['I/O No', 'Order No', 'Buyer', 'Buyer PO', 'Style', 'Qty', 'Unit', 'Ship date', 'Days left', 'Status', 'Progress %', 'Now at', 'Cut', 'Sewn', 'Packed', 'Dispatched pcs', 'Last activity', 'Assigned to', 'Last change by', 'Last change on', 'Needs attention'];
  const body = rows.map((o) => [o.job_no, o.so_no, o.buyer, o.buyer_po_no, o.styles.map((s) => s.code).join(' / '), o.qty, o.unit, o.ship_date, o.days_left,
    HEALTH[o.health].label, o.progress, o.current?.label ?? 'Completed', o.cut, o.sewn, o.packed, o.shipped, o.last_activity, o.assigned_to, o.last_by, o.last_by_date, o.top_alert]);
  // cells that a spreadsheet would read as a formula are quoted as text
  const cell = (v: unknown) => `"${String(v ?? '').replace(/^([=+@-])(?!\d)/, "'$1").replace(/"/g, '""')}"`;
  const url = URL.createObjectURL(new Blob(['﻿' + [head, ...body].map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `order-tracker-${new Date().toLocaleDateString('en-CA')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function OrderTrackerPage() {
  const { company } = useAuth();
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const view = params.get('view') ?? 'open';
  const stage = params.get('stage') ?? '';
  const buyer = params.get('buyer') ?? '';
  // typed text is kept here: reading it back from the address bar lags a keystroke behind and drops letters
  const [search, setSearch] = useState(params.get('q') ?? '');
  const person = params.get('person') ?? '';
  const sort = SORTS[params.get('sort') ?? ''] ? params.get('sort')! : 'urgent';
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace: true });
    setPage(1);
  };
  const q = useQuery({
    queryKey: ['order-tracking', company?.id], staleTime: 30_000, refetchOnMount: 'always',
    queryFn: async () => (await http.get<{ data: OrderSummary[] }>('/order-tracking')).data,
  });
  const all = useMemo(() => q.data ?? [], [q.data]);

  // search and buyer narrow everything; the status tiles and stage chips count what is left
  const scoped = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return all.filter((o) => (!buyer || o.buyer === buyer) && (!person || (person === '-' ? !o.assigned_to : o.assigned_to === person || o.involved.includes(person)))
      && (!needle || [o.job_no, o.so_no, o.buyer, o.buyer_po_no, o.assigned_to, o.last_by, ...o.styles.flatMap((s) => [s.code, s.name])].some((v) => String(v ?? '').toLowerCase().includes(needle))));
  }, [all, search, buyer, person]);
  const inView = (o: OrderSummary) => view === 'all' || (view === 'open' ? isOpen(o.health) : view === 'attention' ? isOpen(o.health) && o.alert_count > 0 : o.health === view);
  const viewed = scoped.filter(inView);
  const stages = useMemo(() => {
    const m = new Map<string, { label: string; order: number; count: number; late: number }>();
    for (const o of viewed) {
      if (!o.current) continue;
      const cur = m.get(o.current.key) ?? { label: o.current.label, order: o.strip.findIndex((s) => s.key === o.current!.key), count: 0, late: 0 };
      cur.count += 1;
      if (o.health === 'LATE' || o.health === 'DELAYED') cur.late += 1;
      m.set(o.current.key, cur);
    }
    const ORDER = ['ORDER', 'MRP', 'MATERIAL_PO', 'MATERIAL_GRN', 'TRIM_PO', 'TRIM_GRN', 'YARN_PROCESS', 'KNITTING', 'FABRIC_PROCESS', 'CUTTING', 'PRINT_EMB', 'SEWING', 'CHECKING', 'FINISHING', 'FINAL_QC', 'FG_RECEIPT', 'PACKING', 'SHIPMENT', 'INVOICE', 'SHIPPING_BILL', 'PAYMENT'];
    return [...m.entries()].sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]));
  }, [viewed]);
  const rows = viewed.filter((o) => !stage || o.current?.key === stage).sort(SORTS[sort].fn);
  const pages = Math.max(Math.ceil(rows.length / PAGE), 1);
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const buyers = useMemo(() => [...new Set(all.map((o) => o.buyer).filter(Boolean) as string[])].sort(), [all]);
  const persons = useMemo(() => [...new Set(all.flatMap((o) => [...(o.assigned_to ? [o.assigned_to] : []), ...o.involved]))].sort(), [all]);
  const count = (f: (o: OrderSummary) => boolean) => scoped.filter(f).length;
  const openOrders = scoped.filter((o) => isOpen(o.health));

  const tiles: { key: string; label: string; value: number; sub: string; bar: string }[] = [
    { key: 'open', label: 'Open orders', value: openOrders.length, sub: `${fmtNumber(openOrders.reduce((a, o) => a + o.pcs, 0))} pcs`, bar: 'bg-brand-600' },
    ...(['LATE', 'DELAYED', 'AT_RISK', 'ON_TRACK', 'NO_DATE'] as Health[]).map((h) => ({ key: h, label: HEALTH[h].label, value: count((o) => o.health === h), sub: HEALTH[h].hint, bar: HEALTH[h].bar })),
    { key: 'SHIPPED', label: 'Dispatched', value: count((o) => o.health === 'SHIPPED'), sub: 'Goods have left', bar: 'bg-brand-600' },
  ];

  return (
    <div>
      <Link to="/" className="mb-2 inline-flex items-center gap-1 text-small font-semibold text-brand-700 hover:underline"><ArrowLeft size={14} /> Dashboard</Link>
      <PageHeader title="Order Tracker" subtitle={`Where every order of ${company?.trade_name || company?.legal_name || 'the company'} stands today`}
        actions={<>
          <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}><RefreshCw size={15} /> Refresh</Button>
          <Button variant="secondary" onClick={() => downloadCsv(rows)} disabled={!rows.length}><Download size={15} /> Export CSV</Button>
        </>} />
      {q.isLoading ? <div className="card"><LoadingBlock rows={8} /></div> : q.error ? <div className="card"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div> : <>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
          {tiles.map((t) => (
            <button key={t.key} type="button" aria-pressed={view === t.key} onClick={() => set({ view: t.key === 'open' ? '' : t.key, stage: '' })}
              className={clsx('card relative overflow-hidden p-3 pl-4 text-left hover:shadow-card-hover', view === t.key && 'ring-2 ring-brand-600')}>
              <span className={clsx('absolute inset-y-0 left-0 w-1', t.bar)} aria-hidden="true" />
              <span className="block text-small font-semibold text-ink-secondary">{t.label}</span>
              <span className="block text-page font-bold tabular-nums text-ink-heading">{fmtNumber(t.value)}</span>
              <span className="block text-caption text-ink-secondary">{t.sub}</span>
            </button>
          ))}
        </div>

        {stages.length > 0 && <section className="card mt-3 p-3" aria-label="Orders by current step">
          <h2 className="mb-2 text-body-lg font-semibold text-ink-heading">Where the orders are now</h2>
          <div className="flex flex-wrap gap-2">
            {stages.map(([key, s]) => (
              <button key={key} type="button" aria-pressed={stage === key} onClick={() => set({ stage: stage === key ? '' : key })}
                className={clsx('rounded-lg border px-3 py-1.5 text-left', stage === key ? 'border-brand-600 bg-brand-100' : 'border-surface-border bg-white hover:bg-surface-hover')}>
                <span className="block text-caption text-ink-secondary">{s.label}</span>
                <span className="text-title-lg font-bold tabular-nums text-ink-heading">{fmtNumber(s.count)}</span>
                {s.late > 0 && <span className="ml-1.5 text-caption font-semibold text-status-error-text">{fmtNumber(s.late)} late</span>}
              </button>
            ))}
          </div>
        </section>}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <SearchInput className="w-full sm:w-72" value={search} onChange={(v) => { setSearch(v); set({ q: v }); }} placeholder="I/O, order, buyer PO, style or person…" />
          <Select aria-label="Buyer" className="w-52" value={buyer} onChange={(e) => set({ buyer: e.target.value })}>
            <option value="">All buyers</option>{buyers.map((b) => <option key={b} value={b}>{b}</option>)}
          </Select>
          <Select aria-label="Person" className="w-52" value={person} onChange={(e) => set({ person: e.target.value })}>
            <option value="">All people</option><option value="-">Not assigned to anyone</option>{persons.map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
          <Select aria-label="Show" className="w-48" value={view} onChange={(e) => set({ view: e.target.value === 'open' ? '' : e.target.value, stage: '' })}>
            <option value="open">Open orders</option><option value="attention">Needs attention</option><option value="all">All orders</option>
            {HEALTH_ORDER.map((h) => <option key={h} value={h}>{HEALTH[h].label}</option>)}
          </Select>
          <Select aria-label="Sort by" className="w-48" value={sort} onChange={(e) => set({ sort: e.target.value })}>
            {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <span className="ml-auto text-small text-ink-secondary">{fmtNumber(rows.length)} order(s)</span>
        </div>

        {!rows.length ? <div className="card mt-3"><EmptyState title="No orders match" message="Change the status, step or search." /></div> : <ul className="mt-3 space-y-2">
          {shown.map((o) => (
            <li key={o.id}>
              <Link to={`/order-tracker/${o.id}`} className="card relative grid gap-3 overflow-hidden p-3 pl-4 hover:shadow-card-hover md:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_minmax(0,1.1fr)_auto] md:items-center">
                <span className={clsx('absolute inset-y-0 left-0 w-1', HEALTH[o.health].bar)} aria-hidden="true" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="text-title font-bold text-ink-heading">{o.job_no}</span><HealthBadge health={o.health} /></div>
                  <p className="truncate text-small text-ink">{o.buyer ?? 'No buyer'}</p>
                  <p className="truncate text-caption text-ink-secondary">{o.so_no}{o.buyer_po_no ? ` · PO ${o.buyer_po_no}` : ''} · {o.styles.map((s) => s.code).join(', ')}</p>
                </div>
                <div className="min-w-0">
                  <div className="mb-1 flex items-baseline justify-between gap-2">
                    <span className="truncate text-small font-semibold text-ink">{o.current ? o.current.label : 'All steps done'}</span>
                    <span className="text-small font-bold tabular-nums text-ink-heading">{o.progress}%</span>
                  </div>
                  <StageStrip steps={o.strip} />
                  <p className="mt-1 flex items-center gap-1 text-caption text-ink-secondary">
                    {o.top_alert && o.alert_count > 0 ? <><AlertTriangle size={12} className="shrink-0 text-status-warning-label" /><span className="truncate">{o.top_alert}{o.alert_count > 1 ? ` (+${o.alert_count - 1} more)` : ''}</span></>
                      : <span>{o.last_activity ? `Last activity ${fmtDate(o.last_activity)}` : 'No activity yet'}</span>}
                  </p>
                  <p className="mt-0.5 truncate text-caption text-ink-secondary">
                    Assigned: <span className={clsx('font-semibold', o.assigned_to ? 'text-ink' : 'text-status-warning-label')}>{o.assigned_to ?? 'nobody'}</span>
                    {o.last_by && <> · Last change: <span className="font-semibold text-ink">{o.last_by}</span>, {fmtDate(o.last_by_date)}</>}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-small md:grid-cols-[auto_1fr]">
                  <dt className="text-ink-secondary">Quantity</dt><dd className="font-semibold tabular-nums">{fmtNumber(o.qty)} {o.unit}</dd>
                  <dt className="text-ink-secondary">Ship</dt><dd><ShipDate o={o} /></dd>
                  <dt className="text-ink-secondary">Cut · sewn</dt><dd className="tabular-nums">{fmtNumber(o.cut)} · {fmtNumber(o.sewn)}</dd>
                  <dt className="text-ink-secondary">Packed</dt><dd className="tabular-nums">{fmtNumber(o.packed)}</dd>
                </dl>
                <ChevronRight size={18} className="hidden text-ink-muted md:block" />
              </Link>
            </li>
          ))}
        </ul>}
        {pages > 1 && <Pager page={Math.min(page, pages)} totalPages={pages} total={rows.length} pageSize={PAGE} onPage={setPage} />}
      </>}
    </div>
  );
}
