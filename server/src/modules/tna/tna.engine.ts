import { query, queryOne, txQuery, txExecute } from '../../config/db.js';
import { loadFacts } from '../orderTracking/facts.js';
import { computeOrder, STAGES, ymd } from '../orderTracking/compute.js';

export interface WorkingCalendarConfig {
  workingDays: Set<number>; // 0=Sunday, 1=Monday, etc.
  holidays: Set<string>;   // 'YYYY-MM-DD'
}

/**
 * Load company working days and holidays.
 */
export async function loadCalendarConfig(companyId: number, tx?: any): Promise<WorkingCalendarConfig> {
  const runner = tx ? (sql: string, params: any[]) => txQuery(tx, sql, params) : query;

  const calRows = await runner(
    `SELECT day_of_week, is_working_day FROM cfg_working_calendar WHERE company_id = ?`,
    [companyId]
  );
  const holRows = await runner(
    `SELECT holiday_date FROM cfg_holiday WHERE company_id = ?`,
    [companyId]
  );

  const workingDays = new Set<number>();
  if (calRows.length > 0) {
    for (const r of calRows) {
      if (r.is_working_day) workingDays.add(Number(r.day_of_week));
    }
  } else {
    // Default Mon(1) to Sat(6), Sun(0) off
    for (let i = 1; i <= 6; i++) workingDays.add(i);
  }

  const holidays = new Set<string>();
  for (const h of holRows) {
    const dStr = new Date(h.holiday_date).toISOString().slice(0, 10);
    holidays.add(dStr);
  }

  return { workingDays, holidays };
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isWorkingDay(d: Date, cal: WorkingCalendarConfig): boolean {
  const day = d.getDay();
  if (!cal.workingDays.has(day)) return false;
  const dateStr = formatDate(d);
  if (cal.holidays.has(dateStr)) return false;
  return true;
}

/**
 * Add working days to a start date.
 */
export function addWorkingDays(startDateStr: string, days: number, cal: WorkingCalendarConfig): string {
  const d = new Date(startDateStr);
  let added = 0;
  // Ensure start date itself is counted if working
  while (added < days) {
    d.setDate(d.getDate() + 1);
    if (isWorkingDay(d, cal)) {
      added++;
    }
  }
  return formatDate(d);
}

/**
 * Subtract working days from an end date (for backward planning).
 */
export function subtractWorkingDays(endDateStr: string, days: number, cal: WorkingCalendarConfig): string {
  const d = new Date(endDateStr);
  let subtracted = 0;
  while (subtracted < days) {
    d.setDate(d.getDate() - 1);
    if (isWorkingDay(d, cal)) {
      subtracted++;
    }
  }
  return formatDate(d);
}

/**
 * Backward planning algorithm:
 * Given shipment date, works backwards through dependency sequence and activity durations.
 */
export async function scheduleBackward(
  shipmentDateStr: string,
  templateActivities: any[],
  cal: WorkingCalendarConfig
): Promise<any[]> {
  // Sort descending by sequence_no
  const sorted = [...templateActivities].sort((a, b) => b.sequence_no - a.sequence_no);
  const plannedMap = new Map<number, { planned_start_date: string; planned_end_date: string }>();

  // The last activity ends on shipmentDate
  let currentEnd = shipmentDateStr;

  for (const act of sorted) {
    const duration = Math.max(1, Number(act.default_duration) || 1);

    // If activity has dependents that rely on it, its planned_end cannot be later than min(dependent.planned_start - 1 working day)
    let actEnd = currentEnd;
    const dependents = templateActivities.filter((t) => t.dependency_sequence === act.sequence_no);
    if (dependents.length > 0) {
      let earliestDepStart: string | null = null;
      for (const dep of dependents) {
        const depPlan = plannedMap.get(dep.sequence_no);
        if (depPlan) {
          if (!earliestDepStart || depPlan.planned_start_date < earliestDepStart) {
            earliestDepStart = depPlan.planned_start_date;
          }
        }
      }
      if (earliestDepStart) {
        actEnd = subtractWorkingDays(earliestDepStart, 1, cal);
      }
    }

    const actStart = duration > 1 ? subtractWorkingDays(actEnd, duration - 1, cal) : actEnd;
    plannedMap.set(act.sequence_no, { planned_start_date: actStart, planned_end_date: actEnd });
    currentEnd = actStart;
  }

  return templateActivities.map((act) => {
    const plan = plannedMap.get(act.sequence_no) || {
      planned_start_date: shipmentDateStr,
      planned_end_date: shipmentDateStr,
    };
    return {
      ...act,
      planned_start_date: plan.planned_start_date,
      planned_end_date: plan.planned_end_date,
    };
  });
}

/**
 * Recalculate health status, delay days, completion %, and shipment risk for a T&A.
 */
export async function evaluateTnaHealth(tnaId: number, companyId: number, tx?: any) {
  const runner = tx ? (sql: string, params: any[]) => txQuery(tx, sql, params) : query;
  const exec = tx ? (sql: string, params: any[]) => txExecute(tx, sql, params) : query;

  const tna = await (tx ? txQuery(tx, `SELECT * FROM trx_tna_header WHERE id = ? AND company_id = ?`, [tnaId, companyId])
                         : query(`SELECT * FROM trx_tna_header WHERE id = ? AND company_id = ?`, [tnaId, companyId]));
  if (!tna || !tna[0]) return null;
  const header = tna[0];

  const activities = await runner(
    `SELECT * FROM trx_tna_activity WHERE tna_id = ? ORDER BY sequence_no ASC`,
    [tnaId]
  );

  const todayStr = new Date().toISOString().slice(0, 10);
  const today = new Date(todayStr).getTime();

  let totalMandatory = 0;
  let completedMandatory = 0;
  let delayedCount = 0;
  let atRiskCount = 0;
  let criticalCount = 0;

  for (const act of activities) {
    let delayDays = 0;
    let health: 'ON_TRACK' | 'AT_RISK' | 'DELAYED' | 'CRITICAL' = 'ON_TRACK';

    const isMandatory = Boolean(act.mandatory);
    if (isMandatory) totalMandatory++;

    if (act.status === 'COMPLETED') {
      if (isMandatory) completedMandatory++;
      if (act.actual_end_date && act.planned_end_date) {
        const actualEnd = new Date(act.actual_end_date).getTime();
        const plannedEnd = new Date(act.planned_end_date).getTime();
        const diffDays = Math.round((actualEnd - plannedEnd) / (1000 * 3600 * 24));
        delayDays = Math.max(0, diffDays);
        health = delayDays > 0 ? 'DELAYED' : 'ON_TRACK';
      }
    } else {
      // Incomplete
      if (act.planned_end_date) {
        const plannedEnd = new Date(act.planned_end_date).getTime();
        const diffDays = Math.round((today - plannedEnd) / (1000 * 3600 * 24));
        if (diffDays > 0) {
          delayDays = diffDays;
          health = delayDays > 4 ? 'CRITICAL' : 'DELAYED';
          delayedCount++;
          if (delayDays > 4) criticalCount++;
        } else if (Math.abs(diffDays) <= (act.alert_before_days || 2)) {
          health = 'AT_RISK';
          atRiskCount++;
        }
      }
    }

    await exec(
      `UPDATE trx_tna_activity
          SET delay_days = ?, health_status = ?
        WHERE id = ?`,
      [delayDays, health, act.id]
    );
  }

  // Calculate overall completion %
  const completionPct = totalMandatory > 0 ? (completedMandatory / totalMandatory) * 100 : 0;

  // Calculate shipment risk
  let shipmentRisk: 'ON_TRACK' | 'AT_RISK' | 'CRITICAL' = 'ON_TRACK';
  const shipDate = new Date(header.shipment_date).getTime();
  const daysToShipment = Math.round((shipDate - today) / (1000 * 3600 * 24));

  if (daysToShipment < 0 && completionPct < 100) {
    shipmentRisk = 'CRITICAL';
  } else if (criticalCount > 0 || (daysToShipment <= 7 && completionPct < 75)) {
    shipmentRisk = 'CRITICAL';
  } else if (delayedCount > 2 || atRiskCount > 3 || (daysToShipment <= 14 && completionPct < 50)) {
    shipmentRisk = 'AT_RISK';
  } else {
    shipmentRisk = 'ON_TRACK';
  }

  await exec(
    `UPDATE trx_tna_header
        SET completion_percentage = ?, shipment_risk = ?
      WHERE id = ?`,
    [completionPct.toFixed(2), shipmentRisk, tnaId]
  );

  return {
    completionPercentage: Number(completionPct.toFixed(2)),
    shipmentRisk,
    totalActivities: activities.length,
    completedCount: completedMandatory,
    delayedCount,
    atRiskCount,
    criticalCount,
  };
}

/**
 * Synchronize live ERP transactions with T&A activities. The Order Tracker works out every step from the records the
 * floor enters, so the plan and the tracker always agree. Ticks made by a person are never undone.
 */
export async function syncErpEventsToTna(tnaId: number, companyId: number) {
  const tna = await queryOne<any>(`SELECT * FROM trx_tna_header WHERE id = ? AND company_id = ?`, [tnaId, companyId]);
  if (!tna) return null;
  const [facts] = await loadFacts(companyId, [Number(tna.sales_order_id)]);
  if (!facts) return evaluateTnaHealth(tnaId, companyId);
  const today = ymd(new Date())!;
  const { stages } = computeOrder(facts, { today, money: false });
  const activities = await query<any>(`SELECT * FROM trx_tna_activity WHERE tna_id = ?`, [tnaId]);

  for (const act of activities) {
    if (act.status === 'COMPLETED' || act.status === 'CANCELLED') continue;
    // the separate sample steps (proto, fit, PP …) and document booking cannot be told apart from records
    const def = STAGES.find((d) => (d.codes as readonly string[]).includes(act.activity_code));
    if (!def || def.key === 'SAMPLES' || act.activity_code === 'ACT_DOC_BOOK') continue;
    const stage = stages.find((x) => x.key === def.key)!;
    // only what the records show: a stage with no document of its own is left for the person to tick
    if (stage.status === 'DONE' && stage.note !== 'Marked complete in Time & Action') {
      const end = stage.actual_end ?? stage.actual_start ?? today;
      await query(
        `UPDATE trx_tna_activity SET status = 'COMPLETED', actual_start_date = COALESCE(actual_start_date, ?), actual_end_date = ?,
                source_event = ?, completed_at = NOW() WHERE id = ?`,
        [stage.actual_start ?? end, end, `ERP_${def.key}`, act.id]);
      if (def.key === 'SHIPMENT') await query(`UPDATE trx_tna_header SET status = 'CLOSED' WHERE id = ?`, [tnaId]);
    } else if (stage.status === 'IN_PROGRESS' && act.status === 'NOT_STARTED') {
      await query(
        `UPDATE trx_tna_activity SET status = 'IN_PROGRESS', actual_start_date = ?, source_event = ? WHERE id = ?`,
        [stage.actual_start ?? today, `ERP_${def.key}`, act.id]);
    }
  }
  return evaluateTnaHealth(tnaId, companyId);
}
