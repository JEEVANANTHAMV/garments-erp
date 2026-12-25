import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Settings2 } from 'lucide-react';
import { ApiError, http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtNumber } from '../../lib/format';
import { Button, Select } from '../../components/ui';
import { useToast } from '../../hooks/useToast';
import type { TeamDept } from './model';

const COLS = [['open', 'Open'], ['in_progress', 'In progress'], ['overdue', 'Overdue'], ['completed', 'Done (30 days)']] as const;

/** Department heads: the load of each department and person. */
export function Workload({ team, onPick }: { team: TeamDept[]; onPick: (department: string) => void }) {
  return (
    <section className="card overflow-x-auto" aria-label="Department workload">
      <h2 className="px-4 py-3 text-body-lg font-semibold text-ink-heading">Department workload</h2>
      <table className="w-full">
        <thead><tr><th scope="col" className="th">Department / person</th>{COLS.map(([k, label]) => <th key={k} scope="col" className="th text-right">{label}</th>)}</tr></thead>
        <tbody>{team.flatMap((d) => [
          <tr key={d.department} className="bg-surface-hover font-semibold">
            <td className="td"><button type="button" className="text-brand-700 hover:underline" onClick={() => onPick(d.department)}>{d.department}</button>
              {d.unassigned > 0 && <span className="ml-2 text-caption font-normal text-ink-secondary">{fmtNumber(d.unassigned)} not given to a person</span>}</td>
            {COLS.map(([k]) => <td key={k} className={clsx('td text-right tabular-nums', k === 'overdue' && d[k] > 0 && 'text-status-error-text')}>{fmtNumber(d[k])}</td>)}
          </tr>,
          ...d.people.map((p) => <tr key={`${d.department}-${p.user_id}`} className="row-hover">
            <td className="td pl-8">{p.name}</td>
            {COLS.map(([k]) => <td key={k} className={clsx('td text-right tabular-nums', k === 'overdue' && p[k] > 0 && 'font-semibold text-status-error-text', p[k] === 0 && 'text-ink-muted')}>{fmtNumber(p[k])}</td>)}
          </tr>),
        ])}</tbody>
      </table>
    </section>
  );
}

interface Member { user_id: number; name: string; departments: string[]; manages: string[]; custom: boolean }

/** Administrators: which departments each user works in, where the role does not say it. */
export function Setup() {
  const { company } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [draft, setDraft] = useState<{ departments: string[]; manages: string[] } | null>(null);
  const q = useQuery({
    queryKey: ['my-work', 'setup', company?.id], enabled: open,
    queryFn: async () => (await http.get<{ data: { departments: string[]; users: Member[] } }>('/my-work/setup')).data,
  });
  const user = q.data?.users.find((u) => String(u.user_id) === userId);
  const value = draft ?? { departments: user?.departments ?? [], manages: user?.manages ?? [] };
  const save = useMutation({
    mutationFn: (v: { departments: string[]; manages: string[] }) => http.put(`/my-work/setup/${userId}`, v),
    onSuccess: () => { toast('Departments saved'); setDraft(null); return qc.invalidateQueries({ queryKey: ['my-work'] }); },
    onError: (e: unknown) => toast((e as ApiError).message || 'Could not save', 'error'),
  });
  const toggle = (list: string[], d: string) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]);
  const without = q.data?.users.filter((u) => !u.departments.length).length ?? 0;

  return (
    <section className="card p-4">
      <button type="button" className="flex items-center gap-2 text-body-lg font-semibold text-ink-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Settings2 size={16} /> Who works in which department
      </button>
      {open && (q.isLoading ? <p className="mt-2 text-small text-ink-secondary">Loading…</p> : q.data && (
        <div className="mt-3 space-y-3">
          <p className="text-small text-ink-secondary">Departments come from each user's role. Change them here where the role does not say enough.{without > 0 ? ` ${without} user(s) have no department and see no tasks.` : ''}</p>
          <Select aria-label="User" className="w-full max-w-sm" value={userId} onChange={(e) => { setUserId(e.target.value); setDraft(null); }}>
            <option value="">Choose a user…</option>
            {q.data.users.map((u) => <option key={u.user_id} value={u.user_id}>{u.name}{u.departments.length ? ` — ${u.departments.join(', ')}` : ' — no department'}</option>)}
          </Select>
          {user && <>
            <table className="w-full max-w-md">
              <thead><tr><th scope="col" className="th">Department</th><th scope="col" className="th">Works here</th><th scope="col" className="th">Is the head</th></tr></thead>
              <tbody>{q.data.departments.map((d) => <tr key={d}>
                <td className="td">{d}</td>
                <td className="td"><input type="checkbox" aria-label={`Works in ${d}`} checked={value.departments.includes(d)} onChange={() => setDraft({ departments: toggle(value.departments, d), manages: value.manages.filter((x) => x !== d) })} /></td>
                <td className="td"><input type="checkbox" aria-label={`Head of ${d}`} checked={value.manages.includes(d)} onChange={() => setDraft({ manages: toggle(value.manages, d), departments: [...new Set([...value.departments, d])] })} /></td>
              </tr>)}</tbody>
            </table>
            <div className="flex gap-2">
              <Button size="sm" disabled={!draft} loading={save.isPending} onClick={() => save.mutate(value)}>Save</Button>
              {user.custom && <Button size="sm" variant="secondary" onClick={() => save.mutate({ departments: [], manages: [] })}>Use the role's departments</Button>}
            </div>
          </>}
        </div>
      ))}
    </section>
  );
}
