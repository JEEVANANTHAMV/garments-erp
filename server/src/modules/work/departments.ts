/**
 * Departments of the work planner: which steps each one owns, and which department a login belongs to. The ERP has no
 * department on a user, so it comes from the role; an administrator can override it per user (trx_work_user).
 */
import { query } from '../../config/db.js';
import type { AuthUser } from '../../types/express.js';

export const DEPARTMENTS = [
  'Merchandising', 'Sampling', 'CAD', 'Purchase', 'Stores', 'Knitting', 'Fabric processing', 'Cutting',
  'Printing & embroidery', 'Sewing', 'Quality', 'Finishing', 'Packing', 'Shipping', 'Accounts', 'Transport',
] as const;
export type Department = typeof DEPARTMENTS[number];

type Membership = [department: Department, manager: boolean];
const lead = (...d: Department[]): Membership[] => d.map((x) => [x, true]);
const staff = (...d: Department[]): Membership[] => d.map((x) => [x, false]);

const ROLE_DEPARTMENTS: Record<string, Membership[]> = {
  MERCHANDISER: staff('Merchandising', 'Sampling'),
  PRODUCTION_MANAGER: lead('Cutting', 'Printing & embroidery', 'Sewing', 'Finishing', 'Packing'),
  PRODUCTION_USER: staff('Fabric processing', 'Sewing'),
  PROCESS_MANAGER: lead('Knitting', 'Fabric processing'),
  QC_INSPECTOR: staff('Quality'), QA: staff('Quality'),
  STORE_KEEPER: staff('Stores'), FABRIC_STORE: staff('Stores'),
  PURCHASE_OFFICER: staff('Purchase'),
  EXPORT_EXECUTIVE: staff('Shipping'),
  ACCOUNTANT: staff('Accounts'),
  CUTTING_OPERATOR: staff('Cutting'), CUTTING_SUPERVISOR: lead('Cutting'), CUTTING_PLANNER: staff('Cutting', 'CAD'),
  CAD_OPERATOR: staff('CAD'), CAD_APPROVER: lead('CAD'),
  EMBROIDERY_OPERATOR: staff('Printing & embroidery'), EMBROIDERY_SUPERVISOR: lead('Printing & embroidery'),
  PRINTING_OPERATOR: staff('Printing & embroidery'), PRINTING_SUPERVISOR: lead('Printing & embroidery'),
  TRANSPORT_COORDINATOR: lead('Transport'), DRIVER: staff('Transport'),
};

export interface Member { user_id: number; name: string; departments: Department[]; manages: Department[]; custom: boolean }

/** Every active user of the company with the departments they work in. */
export async function loadMembers(cid: number): Promise<Member[]> {
  const [users, custom] = await Promise.all([
    query<any>(`SELECT u.id, u.full_name, r.role_code FROM mst_user u
        LEFT JOIN map_user_role ur ON ur.user_id = u.id
        LEFT JOIN mst_role r ON r.id = ur.role_id AND r.company_id = ? AND r.is_active = 1
       WHERE u.is_deleted = 0 AND u.is_active = 1
         AND (u.company_id = ? OR EXISTS (SELECT 1 FROM map_user_company m WHERE m.user_id = u.id AND m.company_id = ?))
       ORDER BY u.full_name`, [cid, cid, cid]),
    query<any>(`SELECT user_id, department, is_manager FROM trx_work_user WHERE company_id = ?`, [cid]),
  ]);
  const members = new Map<number, { name: string; roles: string[] }>();
  for (const u of users) {
    const m = members.get(Number(u.id)) ?? members.set(Number(u.id), { name: u.full_name, roles: [] }).get(Number(u.id))!;
    if (u.role_code) m.roles.push(u.role_code);
  }
  return [...members].map(([user_id, m]) => {
    const own = custom.filter((c) => Number(c.user_id) === user_id);
    const list: Membership[] = own.length
      ? own.map((c) => [c.department as Department, !!c.is_manager])
      : m.roles.flatMap((r) => ROLE_DEPARTMENTS[r] ?? []);
    return {
      user_id, name: m.name, custom: own.length > 0,
      departments: [...new Set(list.map(([d]) => d))],
      manages: [...new Set(list.filter(([, lead_]) => lead_).map(([d]) => d))],
    };
  });
}

/** The signed-in user's view: `all` sees every department (super administrator and administrator). */
export function viewer(user: AuthUser, members: Member[]) {
  const me = members.find((m) => m.user_id === user.id);
  const all = user.isSuperAdmin || user.roles.includes('ADMIN');
  return {
    id: user.id, name: user.fullName, all,
    departments: all ? [...DEPARTMENTS] : me?.departments ?? [],
    manages: all ? [...DEPARTMENTS] : me?.manages ?? [],
    can: (permission: string) => user.isSuperAdmin || user.permissions.has(permission),
  };
}
export type Viewer = ReturnType<typeof viewer>;
