/** Work planner — shapes returned by /api/my-work and the few rules the screens share. */
export type TaskStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'PENDING_APPROVAL' | 'ON_HOLD' | 'COMPLETED';
export type Priority = 'HIGH' | 'MEDIUM' | 'LOW';
export interface Task {
  key: string; dept: string; kind: string; ref: string; order_no: string | null; style: string | null; title: string; action: string;
  assigned_on: string | null; start: string | null; due: string | null; estimated: boolean; completed_on: string | null;
  status: TaskStatus; priority: Priority; overdue: boolean; is_new: boolean;
  assignee_id: number | null; assignee: string | null; note: string | null; progress: string | null;
  link: string | null; order_link: string | null;
  can: { update: boolean; confirm: boolean; assign: boolean };
}
export interface Load { open: number; in_progress: number; overdue: number; completed: number }
export interface TeamDept extends Load { department: string; unassigned: number; people: (Load & { user_id: number; name: string })[] }
export interface Work {
  me: { id: number; name: string; all: boolean; departments: string[]; manages: string[] };
  tasks: Task[]; team: TeamDept[];
}

export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

export type Bucket = 'today' | 'open' | 'overdue' | 'done' | 'upcoming' | 'new';

export function bucketsOf(t: Task, today: string): Bucket[] {
  if (t.status === 'COMPLETED') return ['done'];
  const out: Bucket[] = ['open'];
  const now = t.due === today || t.status === 'IN_PROGRESS' || (t.status === 'PENDING_APPROVAL' && !t.due)
    || (!!t.start && t.start <= today && !!t.due && t.due >= today);
  const until = addDays(today, 10);
  const soon = [t.start, t.due].some((d) => !!d && d > today && d <= until);
  if (t.overdue) out.push('overdue');
  else if (now) out.push('today');
  else if (soon) out.push('upcoming');
  if (t.is_new) out.push('new');
  return out;
}

export const STATUS: Record<TaskStatus | 'OVERDUE', { label: string; badge: string }> = {
  NOT_STARTED: { label: 'Not started', badge: 'bg-status-neutral-background text-status-neutral-text' },
  IN_PROGRESS: { label: 'In progress', badge: 'bg-status-info-background text-status-info-text' },
  PENDING_APPROVAL: { label: 'Pending approval', badge: 'bg-status-pending-background text-status-pending-label' },
  ON_HOLD: { label: 'On hold', badge: 'bg-status-warning-background text-status-warning-label' },
  COMPLETED: { label: 'Completed', badge: 'bg-status-success-background text-status-success-text' },
  OVERDUE: { label: 'Overdue', badge: 'bg-status-error-background text-status-error-text' },
};
export const PRIORITY: Record<Priority, { label: string; dot: string; rank: number }> = {
  HIGH: { label: 'High', dot: 'bg-red-500', rank: 0 }, MEDIUM: { label: 'Medium', dot: 'bg-amber-400', rank: 1 }, LOW: { label: 'Low', dot: 'bg-ink-disabled', rank: 2 },
};
export const byUrgency = (a: Task, b: Task) => Number(b.overdue) - Number(a.overdue) || PRIORITY[a.priority].rank - PRIORITY[b.priority].rank
  || (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.ref.localeCompare(b.ref);
