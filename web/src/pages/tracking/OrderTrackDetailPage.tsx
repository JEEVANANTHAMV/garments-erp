import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, Circle, CircleDashed, Info, Loader, RefreshCw } from 'lucide-react';
import { ApiError, http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtMoney, fmtNumber, humanize } from '../../lib/format';
import { Button, EmptyState, ErrorState, Input, LoadingBlock, Select, StatusBadge, Tabs } from '../../components/ui';
import { useToast } from '../../hooks/useToast';
import { HEALTH, STATUS_LABEL, STEP_TONE, type OrderDetail, type Stage } from './model';
import { HealthBadge, Ring, ShipDate, StageStrip } from './parts';
import { Changes, PeopleCard, Team } from './People';

const qty = (v: number | null | undefined, unit = '') => (v == null ? '—' : `${fmtNumber(v, Number.isInteger(v) ? 0 : 2)}${unit ? ` ${unit}` : ''}`);
const POSITION_TONE: Record<string, string> = {
  cut: 'bg-sky-400', out_cut: 'bg-violet-400', sewing: 'bg-brand-600', sewn: 'bg-cyan-500', out_sewn: 'bg-violet-500', finishing: 'bg-orange-400',
  ready: 'bg-amber-400', fg: 'bg-teal-500', packed: 'bg-emerald-500', shipped: 'bg-emerald-700', lost: 'bg-red-500',
};

export default function OrderTrackDetailPage() {
  const { id } = useParams();
  const { company } = useAuth();
  const [tab, setTab] = useState('journey');
  const [person, setPerson] = useState('');
  const q = useQuery({
    queryKey: ['order-tracking', company?.id, id], staleTime: 30_000, refetchOnMount: 'always', retry: 1,
    queryFn: async () => (await http.get<{ data: OrderDetail }>(`/order-tracking/${id}`)).data,
  });
  const back = <Link to="/order-tracker" className="mb-2 inline-flex items-center gap-1 text-small font-semibold text-brand-700 hover:underline"><ArrowLeft size={14} /> All orders</Link>;
  if (q.isLoading) return <div>{back}<div className="card"><LoadingBlock rows={10} /></div></div>;
  if (q.error || !q.data) return <div>{back}<div className="card"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div></div>;
  const d = q.data;
  const o = d.summary;
  const current = d.stages.find((s) => s.key === o.current?.key);
  const alsoRunning = d.stages.filter((s) => s.status === 'IN_PROGRESS' && s.key !== o.current?.key && s.phase !== 'Finance' && !['ORDER', 'SAMPLES'].includes(s.key));
  const serious = d.alerts.filter((a) => a.severity !== 'INFO');

  return (
    <div>
      {back}
      <header className="card relative overflow-hidden p-4 pl-5">
        <span className={clsx('absolute inset-y-0 left-0 w-1.5', HEALTH[o.health].bar)} aria-hidden="true" />
        <div className="flex flex-wrap items-start gap-4">
          <Ring value={o.progress} label="Order progress" />
          <div className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-page font-semibold text-ink-heading">{o.job_no}</h1>
              <HealthBadge health={o.health} />
              <StatusBadge value={o.approval_state} />
            </div>
            <p className="text-body-lg text-ink">{o.buyer ?? 'No buyer'} · {o.styles.map((s) => [s.code, s.name].filter(Boolean).join(' ')).join(', ')}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 text-small sm:grid-cols-3 xl:grid-cols-6">
              <Fact label="Order">{o.so_no} · {fmtDate(o.so_date)}</Fact>
              <Fact label="Buyer PO">{o.buyer_po_no || '—'}</Fact>
              <Fact label="Quantity">{fmtNumber(o.qty)} {o.unit}{o.unit === 'sets' ? ` · ${fmtNumber(o.pcs)} pcs` : ''}</Fact>
              <Fact label="Ship date"><ShipDate o={o} /></Fact>
              <Fact label="Assigned to">{o.assigned_to || '—'}</Fact>
              <Fact label={o.value != null ? 'Order value' : 'Last activity'}>{o.value != null ? fmtMoney(o.value, o.currency ?? '') : fmtDate(o.last_activity)}</Fact>
            </dl>
          </div>
          <Button variant="secondary" className="ml-auto sm:ml-0" onClick={() => void q.refetch()} loading={q.isFetching}><RefreshCw size={15} /> Refresh</Button>
        </div>
        <StageStrip steps={o.strip} className="mt-4" />
      </header>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <section className="card p-4" aria-label="Where the order is now">
          <p className="text-small font-semibold uppercase text-ink-secondary">The order is now at</p>
          <p className="mt-1 text-page font-bold text-ink-heading">{current?.label ?? 'All steps done'}</p>
          {current && <>
            <p className="text-body-lg text-ink">
              {current.target ? `${qty(current.done ?? 0)} of ${qty(current.target, current.unit)} (${current.pct}%)` : STATUS_LABEL[current.status]}
              {current.due ? ` · due ${fmtDate(current.due)}` : ''}
              {current.overdue_days > 0 && <span className="font-semibold text-status-error-text"> · {current.overdue_days} day(s) overdue</span>}
            </p>
            {current.target ? <Bar pct={current.pct} late={current.overdue_days > 0} /> : null}
          </>}
          {alsoRunning.length > 0 && <p className="mt-2 text-small text-ink-secondary">Also in progress: {alsoRunning.map((s) => s.label.toLowerCase()).join(', ')}</p>}
          <p className="mt-2 text-small text-ink-secondary">
            {o.last_activity ? `Last activity ${fmtDate(o.last_activity)}${o.idle_days ? ` (${o.idle_days} day(s) ago)` : ' (today)'}` : 'No activity recorded'}
          </p>
        </section>
        <section className="card p-4" aria-label="Needs attention">
          <p className="mb-2 text-small font-semibold uppercase text-ink-secondary">Needs attention{serious.length ? ` (${serious.length})` : ''}</p>
          {!d.alerts.length ? <p className="flex items-center gap-2 text-body text-status-success-text"><Check size={16} /> Nothing needs attention.</p> : (
            <ul className="max-h-44 space-y-1.5 overflow-y-auto">
              {d.alerts.map((a, i) => (
                <li key={i} className={clsx('flex items-start gap-2 rounded-md px-2.5 py-1.5 text-body',
                  a.severity === 'HIGH' ? 'bg-status-error-background text-status-error-text' : a.severity === 'MEDIUM' ? 'bg-status-warning-background text-status-warning-label' : 'bg-status-info-background text-status-info-text')}>
                  {a.severity === 'INFO' ? <Info size={15} className="mt-0.5 shrink-0" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0" />}<span>{a.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <PeopleCard d={d} onChanged={() => void q.refetch()} />

      <div className="mt-4">
        <Tabs active={tab} onChange={setTab} tabs={[
          { key: 'journey', label: 'Journey' }, { key: 'pieces', label: 'Where the pieces are' }, { key: 'matrix', label: 'Colour & size' },
          { key: 'history', label: `History (${d.events.length})` }, { key: 'changes', label: `Changes (${d.changes.length})` },
          { key: 'team', label: `Team (${d.people.team.length})` }, { key: 'schedule', label: 'Schedule' },
        ]} />
      </div>
      <div>
        {tab === 'journey' && <Journey stages={d.stages} current={o.current?.key} />}
        {tab === 'pieces' && <Pieces d={d} />}
        {tab === 'matrix' && <Matrix d={d} />}
        {tab === 'history' && <History d={d} />}
        {tab === 'changes' && <Changes d={d} person={person} onPerson={setPerson} />}
        {tab === 'team' && <Team d={d} onPick={(name) => { setPerson(name); setTab('changes'); }} />}
        {tab === 'schedule' && <Schedule d={d} onChanged={() => void q.refetch()} />}
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-caption text-ink-secondary">{label}</dt><dd className="font-semibold text-ink-heading">{children}</dd></div>;
}
function Bar({ pct, late }: { pct: number; late?: boolean }) {
  return <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-divider"><div className={clsx('h-full rounded-full', late ? 'bg-red-500' : pct >= 100 ? 'bg-emerald-500' : 'bg-brand-600')} style={{ width: `${Math.min(pct, 100)}%` }} /></div>;
}

/* ---------------------------------------------------------------- Journey */
function Journey({ stages, current }: { stages: Stage[]; current?: string }) {
  const [open, setOpen] = useState<string[]>(current ? [current] : []);
  const [all, setAll] = useState(false);
  const visible = stages.filter((s) => all || s.status !== 'NOT_REQUIRED');
  const hidden = stages.length - stages.filter((s) => s.status !== 'NOT_REQUIRED').length;
  const phases = [...new Set(visible.map((s) => s.phase))];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-ink-secondary">
        {(['DONE', 'IN_PROGRESS', 'PENDING', 'NOT_RECORDED'] as const).map((s) => <span key={s} className="flex items-center gap-1.5"><span className={clsx('h-2 w-4 rounded-sm', STEP_TONE({ status: s }))} />{STATUS_LABEL[s]}</span>)}
        <span className="flex items-center gap-1.5"><span className="h-2 w-4 rounded-sm bg-red-500" />Overdue</span>
        {hidden > 0 && <button type="button" className="ml-auto font-semibold text-brand-700 hover:underline" onClick={() => setAll(!all)}>{all ? 'Hide' : 'Show'} {hidden} step(s) this order does not use</button>}
      </div>
      {phases.map((phase) => (
        <section key={phase} aria-label={phase}>
          <h2 className="mb-1.5 text-body-lg font-semibold text-ink-heading">{phase}</h2>
          <ol>
            {visible.filter((s) => s.phase === phase).map((s) => {
              const isOpen = open.includes(s.key);
              const late = s.overdue_days > 0;
              const Icon = s.status === 'DONE' ? Check : s.status === 'IN_PROGRESS' ? Loader : s.status === 'PENDING' ? Circle : CircleDashed;
              return (
                <li key={s.key} className="relative pb-2 pl-10">
                  <span className="absolute bottom-0 left-[0.875rem] top-0 w-px bg-surface-border" aria-hidden="true" />
                  <span className={clsx('absolute left-0 top-2.5 grid h-7 w-7 place-items-center rounded-full',
                    late ? 'bg-red-500 text-white' : s.status === 'DONE' ? 'bg-emerald-500 text-white' : s.status === 'IN_PROGRESS' ? 'bg-brand-600 text-white' : 'border border-surface-input bg-white text-ink-muted')}>
                    <Icon size={14} />
                  </span>
                  <div className={clsx('card overflow-hidden', s.key === current && 'ring-2 ring-brand-600', s.status === 'NOT_REQUIRED' && 'opacity-60')}>
                    <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? open.filter((k) => k !== s.key) : [...open, s.key])}
                      className="grid w-full gap-x-4 gap-y-1 px-3 py-2.5 text-left hover:bg-surface-hover md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] md:items-center">
                      <span className="min-w-0">
                        <span className="block text-body-lg font-semibold text-ink-heading">{s.label}</span>
                        <span className={clsx('text-caption font-semibold', late ? 'text-status-error-text' : s.status === 'DONE' ? 'text-status-success-text' : s.status === 'IN_PROGRESS' ? 'text-status-info-text' : 'text-ink-secondary')}>
                          {late ? `Overdue by ${s.overdue_days} day(s)` : STATUS_LABEL[s.status]}{s.late_days > 0 ? ` · ${s.late_days} day(s) late` : ''}
                        </span>
                        {s.note && <span className="block text-caption text-ink-secondary">{s.note}</span>}
                      </span>
                      <span className="min-w-0 text-small tabular-nums text-ink">
                        {s.done != null && (s.target ? `${qty(s.done)} of ${qty(s.target, s.unit)}` : qty(s.done, s.unit))}
                        {s.target && s.done != null ? <Bar pct={s.status === 'DONE' ? 100 : s.pct} late={late} /> : null}
                      </span>
                      <span className="grid grid-cols-2 gap-x-3 text-small">
                        <span><span className="block text-caption text-ink-secondary">{s.planned_end ? 'Planned' : 'Due'}</span><span className={clsx('font-semibold', late && 'text-status-error-text')}>{s.due ? fmtDate(s.due) : '—'}</span></span>
                        <span><span className="block text-caption text-ink-secondary">{s.actual_end ? 'Finished' : 'Started'}</span><span className="font-semibold">{s.actual_end || s.actual_start ? fmtDate(s.actual_end ?? s.actual_start) : '—'}</span></span>
                      </span>
                      <span className="flex items-center gap-1 text-caption text-ink-secondary">{s.docs.length} doc{s.docs.length === 1 ? '' : 's'}<ChevronDown size={15} className={clsx('transition-transform', isOpen && 'rotate-180')} /></span>
                    </button>
                    {isOpen && <div className="border-t border-surface-divider">
                      {!s.docs.length ? <p className="px-3 py-3 text-small text-ink-secondary">{s.done ? 'Recorded on the floor screens; there is no separate document.' : 'No document recorded for this step.'}</p> : (
                        <div className="overflow-x-auto"><table className="w-full">
                          <thead><tr>{['Document', 'Number', 'Date', 'Due', 'With', 'Quantity', 'Status'].map((h) => <th key={h} scope="col" className={clsx('th', h === 'Quantity' && 'text-right')}>{h}</th>)}</tr></thead>
                          <tbody>{s.docs.map((x, i) => (
                            <tr key={`${x.no}-${i}`} className="row-hover">
                              <td className="td">{humanize(x.type)}</td>
                              <td className="td font-semibold">{x.link ? <Link className="text-brand-700 hover:underline" to={x.link}>{x.no}</Link> : x.no}</td>
                              <td className="td whitespace-nowrap">{x.date ? fmtDate(x.date) : '—'}</td>
                              <td className={clsx('td whitespace-nowrap', x.overdue && 'font-semibold text-status-error-text')}>{x.due ? fmtDate(x.due) : '—'}</td>
                              <td className="td">{x.party || '—'}</td>
                              <td className="td whitespace-nowrap text-right tabular-nums">{x.qty != null ? qty(x.qty, x.unit) : '—'}</td>
                              <td className="td">{x.status ? <StatusBadge value={x.status} /> : '—'}</td>
                            </tr>
                          ))}</tbody>
                        </table></div>
                      )}
                    </div>}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Pieces */
function Pieces({ d }: { d: OrderDetail }) {
  const rows = d.position.filter((p) => p.qty > 0);
  const total = rows.reduce((a, p) => a + p.qty, 0);
  return (
    <div className="space-y-3">
      <section className="card p-4">
        <h2 className="mb-2 text-body-lg font-semibold text-ink-heading">Where the cut pieces are right now</h2>
        {!total ? <p className="text-body text-ink-secondary">No bundles have been created for this order yet.</p> : <>
          <div className="flex h-6 w-full overflow-hidden rounded-md" role="img" aria-label={rows.map((p) => `${p.label}: ${p.qty}`).join(', ')}>
            {rows.map((p) => <div key={p.key} className={POSITION_TONE[p.key]} style={{ width: `${(p.qty / total) * 100}%` }} title={`${p.label}: ${fmtNumber(p.qty)} pcs`} />)}
          </div>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {rows.map((p) => <li key={p.key} className="flex items-center gap-2 rounded-lg border border-surface-border px-3 py-2">
              <span className={clsx('h-8 w-1.5 rounded-full', POSITION_TONE[p.key])} aria-hidden="true" />
              <span className="min-w-0"><span className="block text-title-lg font-bold tabular-nums text-ink-heading">{fmtNumber(p.qty)} pcs</span><span className="block text-caption text-ink-secondary">{p.label} · {Math.round((p.qty / total) * 100)}%</span></span>
            </li>)}
          </ul>
        </>}
      </section>
      <section className="card overflow-hidden">
        <h2 className="px-4 py-3 text-body-lg font-semibold text-ink-heading">Pieces held outside, on process DCs</h2>
        {!d.contractors.length ? <p className="px-4 pb-4 text-body text-ink-secondary">Nothing is waiting to come back.</p> : (
          <div className="overflow-x-auto"><table className="w-full">
            <thead><tr>{['DC', 'Process', 'With', 'Sent on', 'Due back', 'Sent', 'Received', 'Still there'].map((h, i) => <th key={h} scope="col" className={clsx('th', i > 4 && 'text-right')}>{h}</th>)}</tr></thead>
            <tbody>{d.contractors.map((c) => <tr key={c.challan_no} className="row-hover">
              <td className="td font-semibold">{c.challan_no}</td><td className="td">{c.process}</td><td className="td">{c.party}</td><td className="td">{fmtDate(c.date)}</td>
              <td className={clsx('td', c.overdue_days > 0 && 'font-semibold text-status-error-text')}>{c.due ? fmtDate(c.due) : '—'}{c.overdue_days > 0 ? ` (${c.overdue_days} d over)` : ''}</td>
              <td className="td text-right tabular-nums">{fmtNumber(c.sent)}</td><td className="td text-right tabular-nums">{fmtNumber(c.received)}</td><td className="td text-right font-bold tabular-nums">{fmtNumber(c.pending)}</td>
            </tr>)}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- Colour × size */
const COLS = [['ordered', 'Ordered'], ['cut', 'Cut'], ['sewn', 'Sewn'], ['finished', 'Finished'], ['fg', 'In FG receipts'], ['packed', 'Packed']] as const;
function Matrix({ d }: { d: OrderDetail }) {
  if (!d.matrix.length) return <div className="card"><EmptyState title="No colour and size detail" message="The order has no colour and size quantities and nothing is cut yet." /></div>;
  const withPart = new Set(d.matrix.map((r) => r.part)).size > 1;
  return (
    <section className="card overflow-x-auto">
      <table className="w-full">
        <thead><tr>{withPart && <th scope="col" className="th">Part</th>}<th scope="col" className="th">Colour</th><th scope="col" className="th">Size</th>{COLS.map(([k, label]) => <th key={k} scope="col" className="th text-right">{label}</th>)}</tr></thead>
        <tbody>{d.matrix.map((r, i) => <tr key={i} className="row-hover">
          {withPart && <td className="td">{r.part || '—'}</td>}<td className="td">{r.color}</td><td className="td">{r.size}</td>
          {COLS.map(([k]) => <td key={k} className={clsx('td text-right tabular-nums', k !== 'ordered' && r.ordered > 0 && r[k] >= r.ordered && 'font-semibold text-status-success-text', r[k] === 0 && 'text-ink-muted')}>{fmtNumber(r[k])}</td>)}
        </tr>)}</tbody>
        <tfoot><tr className="font-bold"><td className="td" colSpan={withPart ? 3 : 2}>Total</td>{COLS.map(([k]) => <td key={k} className="td text-right tabular-nums">{fmtNumber(d.matrix.reduce((a, r) => a + r[k], 0))}</td>)}</tr></tfoot>
      </table>
    </section>
  );
}

/* ---------------------------------------------------------------- History */
function History({ d }: { d: OrderDetail }) {
  const [step, setStep] = useState('');
  const steps = useMemo(() => d.stages.filter((s) => d.events.some((e) => e.stage === s.key)), [d]);
  const events = d.events.filter((e) => !step || e.stage === step);
  const days = [...new Set(events.map((e) => e.date))];
  const label = (k: string) => d.stages.find((s) => s.key === k)?.label ?? k;
  return (
    <section className="card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body-lg font-semibold text-ink-heading">Everything that happened, newest first</h2>
        <Select aria-label="Step" className="w-60" value={step} onChange={(e) => setStep(e.target.value)}>
          <option value="">All steps</option>{steps.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
      </div>
      {!days.length ? <p className="text-body text-ink-secondary">Nothing recorded yet.</p> : <ol className="space-y-4">
        {days.map((day) => <li key={day}>
          <h3 className="mb-1 text-small font-bold text-ink-heading">{fmtDate(day)}</h3>
          <ul className="border-l-2 border-surface-border">
            {events.filter((e) => e.date === day).map((e, i) => <li key={i} className="relative py-1.5 pl-4">
              <span className="absolute -left-[0.3125rem] top-3 h-2 w-2 rounded-full bg-brand-600" aria-hidden="true" />
              <p className="text-body font-semibold text-ink">{e.title}</p>
              <p className="text-caption text-ink-secondary">{[label(e.stage), e.detail, e.by && `by ${e.by}`].filter(Boolean).join(' · ')}</p>
            </li>)}
          </ul>
        </li>)}
      </ol>}
    </section>
  );
}

/* ---------------------------------------------------------------- Schedule (Time & Action) */
function Schedule({ d, onChanged }: { d: OrderDetail; onChanged: () => void }) {
  const { can, company } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [shipDate, setShipDate] = useState(d.summary.ship_date ?? '');
  const [template, setTemplate] = useState('');
  const templates = useQuery({
    queryKey: ['tna-templates', company?.id], enabled: !d.schedule && can('PRODUCTION.CREATE'),
    queryFn: async () => (await http.get<{ data: { id: number; template_name: string }[] }>('/tna/templates')).data,
  });
  const done = (message: string) => { toast(message); void qc.invalidateQueries({ queryKey: ['order-tracking'] }); onChanged(); };
  const fail = (e: unknown) => toast((e as ApiError).message || 'Could not save the schedule', 'error');
  const create = useMutation({
    mutationFn: () => http.post('/tna', { sales_order_id: d.summary.id, shipment_date: shipDate, template_id: Number(template || templates.data?.[0]?.id) }),
    onSuccess: () => done('Schedule created from the ship date'), onError: fail,
  });
  const sync = useMutation({ mutationFn: () => http.post(`/tna/${d.schedule!.id}/recalculate`, {}), onSuccess: () => done('Schedule updated from the records'), onError: fail });
  const today = new Date().toLocaleDateString('en-CA');

  if (!d.schedule) {
    return (
      <section className="card p-4">
        <h2 className="text-body-lg font-semibold text-ink-heading">No schedule for this order yet</h2>
        <p className="mb-3 text-body text-ink-secondary">Give the ship date and a template. A planned date is worked backwards for every step, and the tracker then shows what is early or late.</p>
        {!can('PRODUCTION.CREATE') ? <p className="text-body text-ink-secondary">You do not have the right to create a schedule.</p> : (
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
            <Input type="date" label="Ship date" required value={shipDate} onChange={(e) => setShipDate(e.target.value)} />
            <Select label="Template" className="w-72" required value={template || String(templates.data?.[0]?.id ?? '')} onChange={(e) => setTemplate(e.target.value)}>
              {(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.template_name}</option>)}
            </Select>
            <Button type="submit" loading={create.isPending} disabled={!shipDate || !templates.data?.length}>Create schedule</Button>
          </form>
        )}
      </section>
    );
  }
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-body-lg font-semibold text-ink-heading">{d.schedule.tna_no} · ship {fmtDate(d.schedule.shipment_date)}</h2>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending}><RefreshCw size={15} /> Update from records</Button>
          <Link className="btn-secondary" to={`/tna/${d.schedule.id}`}>Edit dates</Link>
        </div>
      </div>
      <div className="overflow-x-auto"><table className="w-full">
        <thead><tr>{['Activity', 'Planned start', 'Planned end', 'Finished', 'Done by', 'Status'].map((h) => <th key={h} scope="col" className="th">{h}</th>)}</tr></thead>
        <tbody>{d.schedule.milestones.map((m) => {
          const late = m.status !== 'COMPLETED' && !!m.planned_end && m.planned_end < today;
          return <tr key={m.code} className="row-hover"><td className="td">{m.name}</td><td className="td">{fmtDate(m.planned_start)}</td>
            <td className={clsx('td', late && 'font-semibold text-status-error-text')}>{fmtDate(m.planned_end)}</td><td className="td">{m.actual_end ? fmtDate(m.actual_end) : '—'}</td><td className="td">{m.completed_by ?? '—'}</td>
            <td className="td"><StatusBadge value={late ? 'OVERDUE' : m.status} /></td></tr>;
        })}</tbody>
      </table></div>
    </section>
  );
}
