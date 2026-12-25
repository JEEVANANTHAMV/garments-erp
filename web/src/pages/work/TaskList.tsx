import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Check, History, Pause, Play, RotateCcw } from 'lucide-react';
import { ApiError, http } from '../../lib/api';
import { fmtDate, fmtDateTime, humanize } from '../../lib/format';
import { Button, Select } from '../../components/ui';
import { useToast } from '../../hooks/useToast';
import { PRIORITY, STATUS, type Task, type TeamDept } from './model';

const STEP = 25;

export function StatusChip({ task }: { task: Task }) {
  const s = STATUS[task.overdue ? 'OVERDUE' : task.status];
  return <span className={clsx('inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-caption font-semibold', s.badge)}>{s.label}</span>;
}

export default function TaskList({ tasks, team, empty }: { tasks: Task[]; team: TeamDept[]; empty: string }) {
  const [limit, setLimit] = useState(STEP);
  if (!tasks.length) return <p className="px-4 pb-4 text-body text-ink-secondary">{empty}</p>;
  return (
    <>
      <ul className="divide-y divide-surface-divider border-t border-surface-divider">
        {tasks.slice(0, limit).map((t) => <Row key={t.key} t={t} team={team} />)}
      </ul>
      {tasks.length > limit && <button type="button" className="w-full border-t border-surface-divider py-2 text-small font-semibold text-brand-700 hover:bg-surface-hover" onClick={() => setLimit(limit + STEP)}>Show more ({tasks.length - limit} left)</button>}
    </>
  );
}

function Row({ t, team }: { t: Task; team: TeamDept[] }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [hold, setHold] = useState<string | null>(null);
  const [log, setLog] = useState(false);
  const fail = (e: unknown) => toast((e as ApiError).message || 'Could not save', 'error');
  const refresh = () => qc.invalidateQueries({ queryKey: ['my-work'] });
  const status = useMutation({
    mutationFn: (v: { status: string; note?: string }) => http.post('/my-work/status', { key: t.key, ...v }),
    onSuccess: () => { setHold(null); toast('Task updated'); return refresh(); }, onError: fail,
  });
  const assign = useMutation({
    mutationFn: (v: { user_id: number | null; priority?: string | null }) => http.post('/my-work/assign', { key: t.key, ...v }),
    onSuccess: () => { toast('Saved'); return refresh(); }, onError: fail,
  });
  const history = useQuery({
    queryKey: ['my-work', 'history', t.key], enabled: log,
    queryFn: async () => (await http.get<{ data: { change_type: string; new_value: string | null; note: string | null; changed_at: string; by_name: string | null }[] }>(`/my-work/history?key=${encodeURIComponent(t.key)}`)).data,
  });
  const people = team.find((d) => d.department === t.dept)?.people ?? [];
  const busy = status.isPending || assign.isPending;
  const target = t.link ?? t.order_link;

  return (
    <li className="grid gap-x-4 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2">
          <span className={clsx('h-2.5 w-2.5 shrink-0 rounded-full', PRIORITY[t.priority].dot)} title={`${PRIORITY[t.priority].label} priority`} />
          {target ? <Link to={target} className="text-body-lg font-semibold text-ink-heading hover:underline">{t.title}</Link> : <span className="text-body-lg font-semibold text-ink-heading">{t.title}</span>}
          <StatusChip task={t} />
          {t.is_new && t.status !== 'COMPLETED' && <span className="rounded-full bg-brand-100 px-2 py-0.5 text-caption font-semibold text-brand-700">New order</span>}
        </p>
        <p className="text-small text-ink">
          {t.order_link ? <Link className="font-semibold text-brand-700 hover:underline" to={t.order_link}>{t.order_no ?? t.ref}</Link> : <span className="font-semibold">{t.order_no ?? t.ref}</span>}
          {t.order_no && t.ref !== t.order_no ? ` · ${t.ref}` : ''}{t.style ? ` · ${t.style}` : ''} · {t.dept}
        </p>
        <p className="text-small text-ink-secondary">{t.action}{t.progress ? ` · ${t.progress}` : ''}</p>
        {t.note && <p className="text-caption text-status-warning-label">Note: {t.note}</p>}
      </div>
      <dl className="grid grid-cols-3 content-start gap-x-3 text-small lg:grid-cols-2">
        <div><dt className="text-caption text-ink-secondary">Assigned</dt><dd>{t.assigned_on ? fmtDate(t.assigned_on) : '—'}</dd></div>
        <div>
          <dt className="text-caption text-ink-secondary">{t.status === 'COMPLETED' ? 'Completed' : 'Due'}</dt>
          <dd className={clsx('font-semibold', t.overdue && 'text-status-error-text')}>
            {t.status === 'COMPLETED' ? fmtDate(t.completed_on) : t.due ? fmtDate(t.due) : 'No date'}
            {t.estimated && t.status !== 'COMPLETED' && <span className="font-normal text-ink-secondary" title="Worked back from the ship date with the standard schedule"> (est.)</span>}
          </dd>
        </div>
        <div><dt className="text-caption text-ink-secondary">Priority</dt><dd>{PRIORITY[t.priority].label}</dd></div>
        <div><dt className="text-caption text-ink-secondary">With</dt><dd>{t.assignee ?? 'Department'}</dd></div>
      </dl>
      <div className="flex flex-wrap content-start items-center gap-1.5 lg:justify-end">
        {t.link && <Link className="btn-secondary btn-sm" to={t.link}>Open</Link>}
        {t.can.update && t.status !== 'IN_PROGRESS' && t.status !== 'PENDING_APPROVAL' && <Button variant="secondary" size="sm" disabled={busy} onClick={() => status.mutate({ status: 'IN_PROGRESS' })}><Play size={13} /> {t.status === 'ON_HOLD' ? 'Resume' : 'Start'}</Button>}
        {t.can.update && t.status !== 'ON_HOLD' && t.status !== 'PENDING_APPROVAL' && <Button variant="secondary" size="sm" disabled={busy} onClick={() => setHold(hold == null ? '' : null)}><Pause size={13} /> Hold</Button>}
        {t.can.update && t.status !== 'PENDING_APPROVAL' && <Button size="sm" disabled={busy} onClick={() => status.mutate({ status: 'DONE' })}><Check size={13} /> Done</Button>}
        {t.can.confirm && <Button size="sm" disabled={busy} onClick={() => status.mutate({ status: 'DONE' })}><Check size={13} /> Confirm done</Button>}
        {t.can.update && t.status === 'PENDING_APPROVAL' && <Button variant="secondary" size="sm" disabled={busy} onClick={() => status.mutate({ status: 'IN_PROGRESS' })}><RotateCcw size={13} /> Send back</Button>}
        <button type="button" className="rounded p-1.5 text-ink-secondary hover:bg-surface-hover" aria-label="Task history" aria-expanded={log} onClick={() => setLog(!log)}><History size={15} /></button>
        {t.can.assign && (
          <span className="flex w-full gap-1.5 lg:justify-end">
            <Select aria-label="Assign to" className="w-44" disabled={busy} value={t.assignee_id ? String(t.assignee_id) : ''} onChange={(e) => assign.mutate({ user_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Whole department</option>{people.map((p) => <option key={p.user_id} value={p.user_id}>{p.name}</option>)}
            </Select>
            <Select aria-label="Priority" className="w-28" disabled={busy} value={t.priority} onChange={(e) => assign.mutate({ user_id: t.assignee_id, priority: e.target.value })}>
              {Object.entries(PRIORITY).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
            </Select>
          </span>
        )}
      </div>
      {hold != null && (
        <form className="flex flex-wrap gap-2 lg:col-span-3" onSubmit={(e) => { e.preventDefault(); if (hold.trim()) status.mutate({ status: 'ON_HOLD', note: hold.trim() }); }}>
          <input className="input min-w-0 flex-1" autoFocus aria-label="Reason for hold" placeholder="Why is it on hold?" maxLength={500} value={hold} onChange={(e) => setHold(e.target.value)} />
          <Button size="sm" type="submit" disabled={!hold.trim() || busy}>Put on hold</Button>
        </form>
      )}
      {log && (
        <ul className="rounded-md bg-surface-hover px-3 py-2 text-caption text-ink-secondary lg:col-span-3">
          {history.isLoading ? <li>Loading…</li> : !history.data?.length ? <li>No changes made to this task here.</li> : history.data.map((h, i) => (
            <li key={i}>{fmtDateTime(h.changed_at)} · {h.by_name} · {h.change_type === 'STATUS' ? (h.new_value ? humanize(h.new_value) : 'Not started') : 'Assignment changed'}{h.note ? ` · ${h.note}` : ''}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
