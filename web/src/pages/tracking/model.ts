/** Order Tracker — shapes returned by /api/order-tracking and the few rules the screens share. */
export type StageStatus = 'DONE' | 'IN_PROGRESS' | 'PENDING' | 'NOT_REQUIRED' | 'NOT_RECORDED';
export type Health = 'CANCELLED' | 'CLOSED' | 'SHIPPED' | 'LATE' | 'DELAYED' | 'AT_RISK' | 'DRAFT' | 'NO_DATE' | 'ON_TRACK';

export interface StripStep { key: string; label: string; status: StageStatus; pct: number; overdue: boolean }
export interface OrderSummary {
  id: number; so_no: string; io_no: string | null; job_no: string; buyer: string | null; buyer_po_no: string | null; season: string | null;
  merchandiser: string | null; so_date: string | null; ship_date: string | null; days_left: number | null; approval_state: string;
  qty: number; unit: 'pcs' | 'sets'; pcs: number; value: number | null; currency: string | null;
  styles: { code: string; name: string | null; image: string | null }[];
  health: Health; progress: number; current: { key: string; label: string; pct: number; status: StageStatus } | null;
  strip: StripStep[]; cut: number; sewn: number; packed: number; shipped: number;
  last_activity: string | null; idle_days: number | null; alert_count: number; top_alert: string | null; scheduled: boolean;
  assigned_to: string | null; involved: string[]; last_by: string | null; last_by_date: string | null;
}
export interface Doc { type: string; no: string; date: string | null; due?: string | null; status?: string | null; qty?: number | null; unit?: string; party?: string | null; link?: string | null; overdue?: boolean }
export interface Stage {
  key: string; label: string; phase: string; status: StageStatus; done: number | null; target: number | null; unit: string; pct: number;
  planned_start: string | null; planned_end: string | null; due: string | null; actual_start: string | null; actual_end: string | null;
  overdue_days: number; late_days: number; note: string | null; docs: Doc[];
}
export interface Change {
  at: string; by: string | null; stage: string; doc: string; link: string | null; action: string; reason: string | null;
  fields: { field: string; from: string | null; to: string | null }[];
}
export interface OrderPeople {
  assigned_to: string | null; owner: { user_id: number; name: string } | null;
  followers: { id: number; user_id: number; name: string; added_by: string | null }[];
  team: { name: string; roles: string[]; areas: string[]; days: number; last: string | null }[];
}
export interface OrderDetail {
  summary: OrderSummary; stages: Stage[]; people: OrderPeople; changes: Change[];
  alerts: { severity: 'HIGH' | 'MEDIUM' | 'INFO'; stage: string; text: string }[];
  position: { key: string; label: string; qty: number }[];
  contractors: { challan_no: string; process: string | null; party: string; sent: number; received: number; pending: number; date: string | null; due: string | null; overdue_days: number }[];
  matrix: { part: string; color: string; size: string; ordered: number; cut: number; sewn: number; finished: number; fg: number; packed: number }[];
  events: { date: string; at: string; stage: string; title: string; detail: string | null; by: string | null }[];
  schedule: { id: number; tna_no: string; status: string; shipment_date: string | null;
    milestones: { code: string; name: string; planned_start: string | null; planned_end: string | null; actual_end: string | null; status: string; completed_by: string | null }[] } | null;
}

/** Most urgent first. */
export const HEALTH_ORDER: Health[] = ['LATE', 'DELAYED', 'AT_RISK', 'ON_TRACK', 'NO_DATE', 'DRAFT', 'SHIPPED', 'CLOSED', 'CANCELLED'];
export const HEALTH: Record<Health, { label: string; hint: string; badge: string; bar: string }> = {
  LATE: { label: 'Late', hint: 'Ship date has passed and goods are not dispatched', badge: 'bg-status-error-background text-status-error-text', bar: 'bg-red-500' },
  DELAYED: { label: 'Delayed', hint: 'A step is past its planned or promised date', badge: 'bg-status-warning-background text-status-warning-label', bar: 'bg-orange-500' },
  AT_RISK: { label: 'At risk', hint: 'A date is close and the work is not', badge: 'bg-status-pending-background text-status-pending-label', bar: 'bg-amber-400' },
  ON_TRACK: { label: 'On track', hint: 'Nothing is past its date', badge: 'bg-status-success-background text-status-success-text', bar: 'bg-emerald-500' },
  NO_DATE: { label: 'No ship date', hint: 'Delay cannot be judged without a ship date', badge: 'bg-status-neutral-background text-status-neutral-text', bar: 'bg-ink-muted' },
  DRAFT: { label: 'Draft', hint: 'Order not approved and no work recorded', badge: 'bg-status-neutral-background text-status-neutral-text', bar: 'bg-ink-disabled' },
  SHIPPED: { label: 'Dispatched', hint: 'The order quantity has left', badge: 'bg-status-info-background text-status-info-text', bar: 'bg-brand-600' },
  CLOSED: { label: 'Closed', hint: 'Order closed', badge: 'bg-status-neutral-background text-status-neutral-text', bar: 'bg-ink-muted' },
  CANCELLED: { label: 'Cancelled', hint: 'Order cancelled', badge: 'bg-status-neutral-background text-status-neutral-text', bar: 'bg-ink-disabled' },
};
/** Orders still being worked: everything that has not left, closed or been cancelled. */
export const isOpen = (h: Health) => !['SHIPPED', 'CLOSED', 'CANCELLED'].includes(h);

export const STEP_TONE = (s: { status: StageStatus; overdue?: boolean }) =>
  s.overdue ? 'bg-red-500' : s.status === 'DONE' ? 'bg-emerald-500' : s.status === 'IN_PROGRESS' ? 'bg-brand-500' : s.status === 'NOT_RECORDED' ? 'bg-surface-input' : 'bg-surface-border';
export const STATUS_LABEL: Record<StageStatus, string> = { DONE: 'Done', IN_PROGRESS: 'In progress', PENDING: 'To do', NOT_REQUIRED: 'Not used', NOT_RECORDED: 'No record' };
