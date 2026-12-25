import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, Route as RouteIcon } from 'lucide-react';
import { http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtNumber } from '../../lib/format';
import { ErrorState, LoadingBlock } from '../../components/ui';
import { HEALTH, HEALTH_ORDER, isOpen, type Health, type OrderSummary } from './model';
import { HealthBadge, ShipDate, StageStrip } from './parts';

/** The dashboard's way into the Order Tracker (the screen has no menu entry). */
export default function DashboardTrackerPanel() {
  const { company, can } = useAuth();
  const q = useQuery({
    queryKey: ['order-tracking', company?.id], enabled: can('SALES_ORDER.VIEW'), staleTime: 60_000,
    queryFn: async () => (await http.get<{ data: OrderSummary[] }>('/order-tracking')).data,
  });
  if (!can('SALES_ORDER.VIEW')) return null;
  const open = (q.data ?? []).filter((o) => isOpen(o.health));
  const urgent = [...open].sort((a, b) => HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health)
    || (a.days_left ?? 1e9) - (b.days_left ?? 1e9) || (b.last_activity ?? '').localeCompare(a.last_activity ?? '')).slice(0, 5);
  return (
    <section className="card overflow-hidden" aria-label="Order Tracker">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-lg bg-brand-600 text-white"><RouteIcon size={22} /></span>
          <div>
            <h2 className="text-title font-semibold text-ink-heading">Order Tracker</h2>
            <p className="text-caption text-ink-secondary">Every order, step by step: where it is, what is late and why</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/work" className="btn-secondary">Department work</Link>
          <Link to="/order-tracker" className="btn-primary">Open Order Tracker <ArrowRight size={15} /></Link>
        </div>
      </div>
      {q.isLoading ? <LoadingBlock rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
        <div className="flex flex-wrap gap-2 px-4 py-3">
          <Chip to="/order-tracker" label="Open orders" value={open.length} bar="bg-brand-600" />
          {(['LATE', 'DELAYED', 'AT_RISK', 'ON_TRACK', 'NO_DATE'] as Health[]).map((h) => (
            <Chip key={h} to={`/order-tracker?view=${h}`} label={HEALTH[h].label} value={open.filter((o) => o.health === h).length} bar={HEALTH[h].bar} />
          ))}
        </div>
        {urgent.length > 0 && <ul className="border-t border-surface-divider">
          {urgent.map((o) => <li key={o.id} className="border-b border-surface-divider last:border-b-0">
            <Link to={`/order-tracker/${o.id}`} className="grid items-center gap-x-4 gap-y-1 px-4 py-2 text-small hover:bg-surface-hover md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.6fr)_minmax(0,1fr)_auto]">
              <span className="min-w-0"><span className="block truncate font-bold text-ink-heading">{o.job_no}</span><span className="block truncate text-caption text-ink-secondary">{o.buyer}</span></span>
              <span className="min-w-0"><span className="mb-1 block truncate text-caption text-ink">{o.current?.label ?? 'All steps done'} · {o.progress}%</span><StageStrip steps={o.strip} /></span>
              <span><ShipDate o={o} /></span>
              <HealthBadge health={o.health} />
            </Link>
          </li>)}
        </ul>}
      </>}
    </section>
  );
}

function Chip({ to, label, value, bar }: { to: string; label: string; value: number; bar: string }) {
  return (
    <Link to={to} className="relative min-w-28 overflow-hidden rounded-lg border border-surface-border py-1.5 pl-3.5 pr-4 hover:bg-surface-hover">
      <span className={clsx('absolute inset-y-0 left-0 w-1', bar)} aria-hidden="true" />
      <span className="block text-caption text-ink-secondary">{label}</span>
      <span className="text-title-lg font-bold tabular-nums text-ink-heading">{fmtNumber(value)}</span>
    </Link>
  );
}
