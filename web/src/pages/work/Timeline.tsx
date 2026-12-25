import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { fmtDate } from '../../lib/format';
import { addDays, bucketsOf, byUrgency, PRIORITY, type Task } from './model';

const RANGES = [['day', 'Day', 1], ['week', 'Week', 7], ['ten', '10 days', 11]] as const;
const CHIPS = 8;

/** Work by date: what is due (and what starts) on each day, with anything overdue on top. */
export default function Timeline({ tasks, today }: { tasks: Task[]; today: string }) {
  const [range, setRange] = useState<string>('ten');
  const [open, setOpen] = useState<string[]>([]);
  const length = RANGES.find((r) => r[0] === range)![2];
  const live = tasks.filter((t) => t.status !== 'COMPLETED').sort(byUrgency);
  const rows = [
    { key: 'overdue', label: 'Overdue', list: live.filter((t) => t.overdue), starts: new Set<string>() },
    ...Array.from({ length }, (_, i) => {
      const day = addDays(today, i);
      // today also carries whatever is running now, even if it is due later
      const due = live.filter((t) => t.due === day || (i === 0 && bucketsOf(t, today).includes('today')));
      const starting = live.filter((t) => t.start === day && t.due !== day && !t.overdue && !due.includes(t));
      return { key: day, label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short' }), list: [...due, ...starting], starts: new Set(starting.map((t) => t.key)) };
    }),
  ];
  const most = Math.max(1, ...rows.filter((r) => r.key !== 'overdue').map((r) => r.list.length));

  return (
    <section className="card" aria-label="Work calendar">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-body-lg font-semibold text-ink-heading">Work calendar</h2>
        <div className="flex rounded-lg border border-surface-border p-0.5" role="group" aria-label="Calendar range">
          {RANGES.map(([key, label]) => <button key={key} type="button" aria-pressed={range === key} onClick={() => setRange(key)}
            className={clsx('rounded-md px-3 py-1 text-small font-semibold', range === key ? 'bg-brand-600 text-white' : 'text-ink-secondary hover:bg-surface-hover')}>{label}</button>)}
        </div>
      </div>
      <ol className="divide-y divide-surface-divider border-t border-surface-divider">
        {rows.filter((r) => r.key !== 'overdue' || r.list.length).map((r) => {
          const all = open.includes(r.key);
          return (
            <li key={r.key} className={clsx('grid gap-2 px-4 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]', r.key === today && 'bg-brand-100/40')}>
              <div>
                <p className={clsx('text-small font-bold', r.key === 'overdue' ? 'text-status-error-text' : 'text-ink-heading')}>{r.label}</p>
                <p className="text-caption text-ink-secondary">{r.key === 'overdue' ? '' : `${fmtDate(r.key)} · `}{r.list.length} task{r.list.length === 1 ? '' : 's'}</p>
                {r.key !== 'overdue' && <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-surface-divider"><div className="h-full rounded-full bg-brand-600" style={{ width: `${(r.list.length / most) * 100}%` }} /></div>}
              </div>
              <ul className="flex flex-wrap content-start gap-1.5">
                {!r.list.length && <li className="text-caption text-ink-muted">Nothing due</li>}
                {(all ? r.list : r.list.slice(0, CHIPS)).map((t) => {
                  const chip = <><span className={clsx('h-2 w-2 shrink-0 rounded-full', PRIORITY[t.priority].dot)} />
                    <span className="truncate">{t.title} · {t.order_no ?? t.ref}{r.starts.has(t.key) ? ' (starts)' : ''}</span></>;
                  const to = t.link ?? t.order_link;
                  const tone = clsx('flex max-w-64 items-center gap-1.5 rounded-md border px-2 py-1 text-caption font-semibold',
                    t.overdue ? 'border-status-error-text bg-status-error-background text-status-error-text' : t.is_new ? 'border-brand-600 bg-white text-ink' : 'border-surface-border bg-white text-ink');
                  return <li key={t.key}>{to ? <Link to={to} className={clsx(tone, 'hover:shadow-card-hover')} title={t.action}>{chip}</Link> : <span className={tone} title={t.action}>{chip}</span>}</li>;
                })}
                {r.list.length > CHIPS && <li><button type="button" className="px-2 py-1 text-caption font-semibold text-brand-700 hover:underline" onClick={() => setOpen(all ? open.filter((k) => k !== r.key) : [...open, r.key])}>{all ? 'Show less' : `+${r.list.length - CHIPS} more`}</button></li>}
              </ul>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
