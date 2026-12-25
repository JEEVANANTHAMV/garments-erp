import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, UserPlus, X } from 'lucide-react';
import { ApiError, http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime, fmtNumber } from '../../lib/format';
import { Select } from '../../components/ui';
import { useToast } from '../../hooks/useToast';
import type { OrderDetail } from './model';

const KEY_ROLES = ['Entered the order', 'Approved the order', 'Wrote the CAD', 'Uploaded the marker', 'Set the colour mapping', 'Approved the colour mapping', 'Made the BOM', 'Approved the BOM', 'Planned the cutting', 'Corrected roll colour'];

/** Who the order is with: assigned person, followers and the authors of the key documents. */
export function PeopleCard({ d, onChanged }: { d: OrderDetail; onChanged: () => void }) {
  const { can, company } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const edit = can('SALES_ORDER.UPDATE');
  const users = useQuery({
    queryKey: ['order-tracking-users', company?.id], enabled: edit, staleTime: 300_000,
    queryFn: async () => (await http.get<{ data: { id: number; full_name: string }[] }>('/order-tracking/users')).data,
  });
  const done = () => { void qc.invalidateQueries({ queryKey: ['order-tracking'] }); onChanged(); };
  const fail = (e: unknown) => toast((e as ApiError).message || 'Could not save', 'error');
  const add = useMutation({
    mutationFn: (v: { user_id: number; role: 'OWNER' | 'FOLLOWER' }) => http.post(`/order-tracking/${d.summary.id}/people`, v),
    onSuccess: () => { toast('Saved'); done(); }, onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: number) => http.del(`/order-tracking/${d.summary.id}/people/${id}`),
    onSuccess: () => { toast('Removed'); done(); }, onError: fail,
  });
  const p = d.people;
  const following = new Set(p.followers.map((f) => f.user_id));
  const authors = KEY_ROLES.map((role) => ({ role, names: p.team.filter((t) => t.roles.includes(role)).map((t) => t.name) })).filter((r) => r.names.length);
  const last = d.changes.find((c) => c.by);

  return (
    <section className="card mt-3 p-4" aria-label="People on this order">
      <h2 className="mb-3 text-body-lg font-semibold text-ink-heading">People on this order</h2>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.6fr)]">
        <div>
          <p className="text-caption text-ink-secondary">Assigned to</p>
          <p className="text-title-lg font-bold text-ink-heading">{p.assigned_to ?? 'Nobody yet'}</p>
          {edit && (
            <Select aria-label="Assign the order to" className="mt-1.5 w-full max-w-xs" value={p.owner ? String(p.owner.user_id) : ''} disabled={add.isPending}
              onChange={(e) => e.target.value && add.mutate({ user_id: Number(e.target.value), role: 'OWNER' })}>
              <option value="">{p.assigned_to ? 'Change…' : 'Choose a person…'}</option>
              {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
            </Select>
          )}
          {last && <p className="mt-2 text-small text-ink-secondary">Last change by <span className="font-semibold text-ink">{last.by}</span>, {fmtDateTime(last.at)}</p>}
        </div>
        <div>
          <p className="text-caption text-ink-secondary">Following</p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {p.followers.map((f) => (
              <li key={f.id} className="flex items-center gap-1 rounded-full bg-brand-100 py-1 pl-3 pr-1.5 text-small font-semibold text-brand-700" title={f.added_by ? `Added by ${f.added_by}` : undefined}>
                {f.name}
                {edit && <button type="button" aria-label={`Remove ${f.name}`} className="rounded-full p-0.5 hover:bg-white" onClick={() => remove.mutate(f.id)}><X size={12} /></button>}
              </li>
            ))}
            {!p.followers.length && <li className="text-small text-ink-secondary">No followers added.</li>}
          </ul>
          {edit && (
            <div className="mt-2 flex items-center gap-1.5">
              <UserPlus size={15} className="text-ink-secondary" aria-hidden="true" />
              <Select aria-label="Add a follower" className="w-full max-w-xs" value="" disabled={add.isPending}
                onChange={(e) => e.target.value && add.mutate({ user_id: Number(e.target.value), role: 'FOLLOWER' })}>
                <option value="">Add a follower…</option>
                {(users.data ?? []).filter((u) => !following.has(Number(u.id))).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
              </Select>
            </div>
          )}
        </div>
        <dl className="grid content-start gap-x-4 gap-y-1.5 text-small sm:grid-cols-2">
          {authors.map((a) => <div key={a.role}><dt className="text-caption text-ink-secondary">{a.role}</dt><dd className="font-semibold text-ink-heading">{a.names.join(', ')}</dd></div>)}
          {!authors.some((a) => a.role === 'Wrote the CAD') && <div><dt className="text-caption text-ink-secondary">CAD</dt><dd className="text-ink-secondary">No CAD linked to this order</dd></div>}
        </dl>
      </div>
    </section>
  );
}

/** Everyone who has touched the order, and what they did. */
export function Team({ d, onPick }: { d: OrderDetail; onPick: (name: string) => void }) {
  if (!d.people.team.length) return <p className="card p-4 text-body text-ink-secondary">Nobody is recorded against this order yet.</p>;
  return (
    <section className="card overflow-x-auto">
      <table className="w-full">
        <thead><tr>{['Person', 'Part played', 'Worked on', 'Days active', 'Last seen', ''].map((h, i) => <th key={i} scope="col" className={clsx('th', h === 'Days active' && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{d.people.team.map((t) => (
          <tr key={t.name} className="row-hover">
            <td className="td whitespace-nowrap font-semibold">{t.name}</td>
            <td className="td">{t.roles.join(', ') || '—'}</td>
            <td className="td">{t.areas.join(', ') || '—'}</td>
            <td className="td text-right tabular-nums">{fmtNumber(t.days)}</td>
            <td className="td whitespace-nowrap">{t.last ? fmtDate(t.last) : '—'}</td>
            <td className="td whitespace-nowrap">{d.changes.some((c) => c.by === t.name) && <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => onPick(t.name)}>See changes</button>}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

const STEP = 50;

/** The audit trail of the order: who changed which field, from what to what. */
export function Changes({ d, person, onPerson }: { d: OrderDetail; person: string; onPerson: (name: string) => void }) {
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(STEP);
  const names = useMemo(() => [...new Set(d.changes.map((c) => c.by).filter(Boolean) as string[])].sort(), [d]);
  const needle = text.trim().toLowerCase();
  const rows = d.changes.filter((c) => (!person || c.by === person)
    && (!needle || [c.doc, c.action, c.reason, ...c.fields.flatMap((f) => [f.field, f.from, f.to])].some((v) => String(v ?? '').toLowerCase().includes(needle))));
  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-2 p-4">
        <h2 className="mr-auto text-body-lg font-semibold text-ink-heading">Who changed what, newest first</h2>
        <input type="search" className="input w-60" aria-label="Find in changes" placeholder="Colour, date, quantity…" value={text} onChange={(e) => { setText(e.target.value); setLimit(STEP); }} />
        <Select aria-label="Person" className="w-56" value={person} onChange={(e) => { onPerson(e.target.value); setLimit(STEP); }}>
          <option value="">Everyone</option>{names.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </div>
      {!rows.length ? <p className="px-4 pb-4 text-body text-ink-secondary">No changes match.</p> : (
        <ol className="divide-y divide-surface-divider border-t border-surface-divider">
          {rows.slice(0, limit).map((c, i) => (
            <li key={i} className="grid gap-x-4 gap-y-1 px-4 py-2.5 md:grid-cols-[11rem_minmax(0,1fr)]">
              <div>
                <p className="text-body font-semibold text-ink-heading">{c.by ?? 'System'}</p>
                <p className="text-caption text-ink-secondary">{fmtDateTime(c.at)}</p>
              </div>
              <div className="min-w-0">
                <p className="text-body text-ink">{c.action} · {c.link ? <Link className="font-semibold text-brand-700 hover:underline" to={c.link}>{c.doc}</Link> : <span className="font-semibold">{c.doc}</span>}</p>
                {c.fields.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-small">
                    {c.fields.map((f, j) => (
                      <li key={j} className="flex flex-wrap items-center gap-1.5">
                        <span className="text-ink-secondary">{f.field}:</span>
                        {f.from != null && <><span className="break-words text-ink-secondary line-through">{f.from}</span><ArrowRight size={12} className="text-ink-muted" aria-label="changed to" /></>}
                        <span className="break-words font-semibold text-ink">{f.to ?? 'blank'}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {c.reason && <p className="mt-0.5 text-caption text-ink-secondary">Reason: {c.reason}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {rows.length > limit && <button type="button" className="w-full border-t border-surface-divider py-2 text-small font-semibold text-brand-700 hover:bg-surface-hover" onClick={() => setLimit(limit + STEP)}>Show more ({rows.length - limit} left)</button>}
    </section>
  );
}
