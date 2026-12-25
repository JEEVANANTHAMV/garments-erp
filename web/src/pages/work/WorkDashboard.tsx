import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { RefreshCw } from 'lucide-react';
import { http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtNumber } from '../../lib/format';
import { Button, ErrorState, LoadingBlock, PageHeader, SearchInput, Select } from '../../components/ui';
import { bucketsOf, byUrgency, type Bucket, type Work } from './model';
import TaskList from './TaskList';
import Timeline from './Timeline';
import { Setup, Workload } from './Team';

const CARDS: { key: Bucket; label: string; hint: string; bar: string }[] = [
  { key: 'today', label: "Today's tasks", hint: 'Due or running today', bar: 'bg-brand-600' },
  { key: 'open', label: 'Pending tasks', hint: 'All work not finished', bar: 'bg-amber-400' },
  { key: 'overdue', label: 'Overdue tasks', hint: 'Past the due date', bar: 'bg-red-500' },
  { key: 'done', label: 'Completed tasks', hint: 'In the last 30 days', bar: 'bg-emerald-500' },
  { key: 'upcoming', label: 'Upcoming tasks', hint: 'In the next 10 days', bar: 'bg-violet-500' },
];
const TITLE: Record<Bucket, string> = { today: "Today's work", open: 'All pending work', overdue: 'Overdue work', done: 'Completed work', upcoming: 'Coming in the next 10 days', new: 'Work from new orders' };

export default function WorkDashboard() {
  const { user, company, can } = useAuth();
  const [bucket, setBucket] = useState<Bucket>('today');
  const [dept, setDept] = useState('');
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['my-work', company?.id, user?.id], staleTime: 30_000, refetchOnMount: 'always', refetchInterval: 120_000,
    queryFn: () => http.get<{ data: Work; meta: { today: string } }>('/my-work'),
  });
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(new Date()));
  const hello = `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, ${user?.fullName ?? ''}`;

  if (q.isLoading) return <div><PageHeader title={hello} /><div className="card"><LoadingBlock rows={8} /></div></div>;
  if (q.error || !q.data) return <div><PageHeader title={hello} /><div className="card"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div></div>;
  const { me, tasks, team } = q.data.data;
  const today = q.data.meta.today;
  const needle = search.trim().toLowerCase();
  const scoped = tasks.filter((t) => (!dept || t.dept === dept) && (!mine || t.assignee_id === me.id)
    && (!needle || [t.ref, t.order_no, t.style, t.title, t.action, t.assignee].some((v) => String(v ?? '').toLowerCase().includes(needle))));
  const inBucket = (b: Bucket) => scoped.filter((t) => bucketsOf(t, today).includes(b));
  // today's work also carries what is overdue: it is the first thing to do today
  const list = (bucket === 'today' ? [...inBucket('overdue'), ...inBucket('today')] : inBucket(bucket))
    .sort(bucket === 'done' ? (a, b) => (b.completed_on ?? '').localeCompare(a.completed_on ?? '') : byUrgency);
  const departments = [...new Set(tasks.map((t) => t.dept))].sort();
  const fresh = inBucket('new').length;

  return (
    <div className="space-y-3">
      <PageHeader title={hello} subtitle={`${me.all ? 'All departments' : me.departments.join(', ') || 'No department set'} · ${fmtDate(today)}`}
        actions={<>
          {can('SALES_ORDER.VIEW') && <Link className="btn-secondary" to="/order-tracker">Order tracker</Link>}
          <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}><RefreshCw size={15} /> Refresh</Button>
        </>} />
      {!me.departments.length && <p className="card p-4 text-body text-ink">Your login is not linked to a department, so no department work is shown. Ask your administrator to set your department.</p>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {CARDS.map((c) => (
          <button key={c.key} type="button" aria-pressed={bucket === c.key} onClick={() => setBucket(c.key)}
            className={clsx('card relative overflow-hidden p-3 pl-4 text-left hover:shadow-card-hover', bucket === c.key && 'ring-2 ring-brand-600')}>
            <span className={clsx('absolute inset-y-0 left-0 w-1', c.bar)} aria-hidden="true" />
            <span className="block text-small font-semibold text-ink-secondary">{c.label}</span>
            <span className={clsx('block text-page font-bold tabular-nums', c.key === 'overdue' && inBucket(c.key).length ? 'text-status-error-text' : 'text-ink-heading')}>{fmtNumber(inBucket(c.key).length)}</span>
            <span className="block text-caption text-ink-secondary">{c.hint}</span>
          </button>
        ))}
      </div>

      <section className="card" aria-label={TITLE[bucket]}>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <h2 className="mr-auto text-body-lg font-semibold text-ink-heading">{TITLE[bucket]} <span className="font-normal text-ink-secondary">({fmtNumber(list.length)})</span></h2>
          {fresh > 0 && <button type="button" aria-pressed={bucket === 'new'} className="rounded-full bg-brand-100 px-3 py-1 text-small font-semibold text-brand-700" onClick={() => setBucket(bucket === 'new' ? 'today' : 'new')}>{fmtNumber(fresh)} from new orders</button>}
          <label className="flex items-center gap-1.5 text-small text-ink"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Given to me</label>
          {departments.length > 1 && <Select aria-label="Department" className="w-52" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">All my departments</option>{departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>}
          <SearchInput className="w-full sm:w-64" value={search} onChange={setSearch} placeholder="Order, style, task or person…" />
        </div>
        <TaskList key={`${bucket}|${dept}`} tasks={list} team={team}
          empty={bucket === 'today' ? 'Nothing is due today. See Pending or Upcoming for what comes next.' : 'No tasks here.'} />
      </section>

      <Timeline tasks={scoped} today={today} />
      {team.length > 0 && <Workload team={team} onPick={(d) => { setDept(d); setBucket('open'); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />}
      {me.all && <Setup />}
    </div>
  );
}
