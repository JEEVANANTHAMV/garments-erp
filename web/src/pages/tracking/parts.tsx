import clsx from 'clsx';
import { fmtDate, fmtNumber } from '../../lib/format';
import { HEALTH, STATUS_LABEL, STEP_TONE, type Health, type OrderSummary, type StripStep } from './model';

export function HealthBadge({ health }: { health: Health }) {
  const h = HEALTH[health];
  return <span className={clsx('badge font-semibold', h.badge)} title={h.hint}>{h.label}</span>;
}

/** One segment per step of the order's journey. */
export function StageStrip({ steps, className }: { steps: StripStep[]; className?: string }) {
  const done = steps.filter((s) => s.status === 'DONE').length;
  return (
    <div className={clsx('flex w-full items-center gap-0.5', className)} role="img" aria-label={`${done} of ${steps.length} steps done`}>
      {steps.map((s) => (
        <span key={s.key} title={`${s.label}: ${s.overdue ? 'overdue' : STATUS_LABEL[s.status].toLowerCase()}${s.status === 'IN_PROGRESS' ? ` (${s.pct}%)` : ''}`}
          className={clsx('h-2 min-w-1 flex-1 rounded-sm', STEP_TONE(s))} />
      ))}
    </div>
  );
}

export function Ring({ value, size = 96, label }: { value: number; size?: number; label: string }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`${label}: ${value}%`} className="shrink-0">
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" className="stroke-surface-divider" />
      <circle cx="50" cy="50" r={r} fill="none" strokeWidth="9" strokeLinecap="round" className={value >= 100 ? 'stroke-emerald-500' : 'stroke-brand-600'}
        strokeDasharray={`${(value / 100) * c} ${c}`} transform="rotate(-90 50 50)" />
      <text x="50" y="50" textAnchor="middle" dominantBaseline="central" className="fill-ink-heading text-title-lg font-bold tabular-nums">{value}%</text>
    </svg>
  );
}

export function ShipDate({ o }: { o: Pick<OrderSummary, 'ship_date' | 'days_left' | 'health'> }) {
  if (!o.ship_date) return <span className="text-ink-muted">Not set</span>;
  const open = !['SHIPPED', 'CLOSED', 'CANCELLED'].includes(o.health);
  const d = o.days_left ?? 0;
  return (
    <span className="whitespace-nowrap">
      {fmtDate(o.ship_date)}
      {open && <span className={clsx('ml-1.5 text-caption font-semibold', d < 0 ? 'text-status-error-text' : d <= 14 ? 'text-status-pending-label' : 'text-ink-secondary')}>
        {d < 0 ? `${fmtNumber(-d)} d over` : d === 0 ? 'today' : `${fmtNumber(d)} d left`}
      </span>}
    </span>
  );
}
