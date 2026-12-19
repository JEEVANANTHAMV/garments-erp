import { query, queryOne } from '../config/db.js';
import { settingFlag } from './inwardControls.js';

/**
 * Buyer → internal colour mapping (client SRS "Buyer & Internal Colour Mapping — CAD Fabric Program to Cut Sheet",
 * voice note 19-Dec-2026, CP-3156: the buyer gives PAGEANT BLUE / OVERLAND TREK-AMAZON STRIPE, but the FRONT panel is
 * white fabric printed AOP — CAD must plan "WHITE AOP" fabric for it, while the cut sheet still shows the buyer's
 * exact colour name + code).
 *
 * A CAD marker has a placement (FRONT / BACK …); each colourway of the marker is a buyer (order) colour. The approved
 * mapping Style + Placement + Buyer colour → Internal colour gives the colour the fabric program is grouped by.
 *
 * The mapping is "in use" for a style when the style has any mapping row (not inactive), or for every style when the
 * company setting CAD_COLOUR_MAPPING_REQUIRED = 1. A style that does not use it plans by the buyer colour, as before.
 * The same rules run in the CAD screen (web/src/pages/production/cadColourMap.ts) — keep the two in step.
 */

export interface ApprovedMap {
  id: number; placement: string; buyer_color_id: number; buyer_colour_name: string; buyer_colour_code: string | null;
  internal_colour_id: number; internal_colour_code: string; internal_colour_name: string; process_type: string | null;
  revision_no: number; techpack_ref: string | null;
}

export type ColourLineState = 'MAPPED' | 'UNMAPPED' | 'PENDING_APPROVAL' | 'NO_PLACEMENT' | 'NOT_REQUIRED';

export interface CadColourLine {
  marker_ref: string; fabric_type: string; placement: string | null;
  buyer_colour_name: string; buyer_colour_code: string | null;
  internal_colour_id: number | null; internal_colour_code: string | null; internal_colour_name: string | null;
  process_type: string | null; map_id: number | null; revision_no: number | null; state: ColourLineState;
}

export const normPlacement = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const up = (v: unknown) => String(v ?? '').trim().toUpperCase();

export async function mappingRequired(cid: number) {
  return settingFlag(cid, 'CAD_COLOUR_MAPPING_REQUIRED', false);
}

/** true when CAD of this style must resolve every marker colour through an approved mapping. */
export async function mappingInUse(cid: number, styleId: number): Promise<boolean> {
  if (await mappingRequired(cid)) return true;
  const r = await queryOne<{ n: number }>(
    `SELECT COUNT(*) n FROM mst_style_colour_map WHERE company_id = ? AND style_id = ? AND status <> 'INACTIVE'`, [cid, styleId]);
  return Number(r?.n) > 0;
}

export async function approvedMaps(cid: number, styleId: number): Promise<ApprovedMap[]> {
  return query<ApprovedMap>(
    `SELECT m.id, m.placement, m.buyer_color_id, m.buyer_colour_name, m.buyer_colour_code, m.internal_colour_id,
            ic.colour_code AS internal_colour_code, ic.colour_name AS internal_colour_name, ic.process_type,
            m.revision_no, m.techpack_ref
       FROM mst_style_colour_map m JOIN mst_internal_colour ic ON ic.id = m.internal_colour_id
      WHERE m.company_id = ? AND m.style_id = ? AND m.status = 'APPROVED'
      ORDER BY m.placement, m.buyer_colour_name`, [cid, styleId]);
}

/** Resolve every marker colourway with pieces to its internal colour. */
export async function resolveCadColours(cid: number, styleId: number, markers: any[]): Promise<{ inUse: boolean; lines: CadColourLine[]; problems: string[] }> {
  const inUse = await mappingInUse(cid, styleId);
  const maps = await approvedMaps(cid, styleId);
  const pending = await query<{ placement: string; buyer_colour_name: string }>(
    `SELECT placement, buyer_colour_name FROM mst_style_colour_map WHERE company_id = ? AND style_id = ? AND status IN ('DRAFT', 'SUBMITTED')`, [cid, styleId]);
  const codes = await query<{ color_name: string; color_code: string }>(`SELECT color_name, color_code FROM mst_color WHERE company_id = ?`, [cid]);
  const codeOf = new Map(codes.map((c) => [up(c.color_name), c.color_code]));
  const byKey = new Map(maps.map((m) => [`${normPlacement(m.placement)}|${up(m.buyer_colour_name)}`, m]));
  const pend = new Set(pending.map((p) => `${normPlacement(p.placement)}|${up(p.buyer_colour_name)}`));

  const lines: CadColourLine[] = [];
  for (const mk of Array.isArray(markers) ? markers : []) {
    const placement = normPlacement(mk?.placement) || null;
    for (const cw of Array.isArray(mk?.colorways) ? mk.colorways : []) {
      const pcs = (Array.isArray(cw?.quantities) ? cw.quantities : []).reduce((a: number, q: any) => a + (Number(q) || 0), 0);
      const name = String(cw?.color_name ?? '').trim();
      if (!(pcs > 0) || !name) continue;
      const hit = placement ? byKey.get(`${placement}|${up(name)}`) : undefined;
      const state: ColourLineState = !inUse ? 'NOT_REQUIRED' : !placement ? 'NO_PLACEMENT' : hit ? 'MAPPED'
        : pend.has(`${placement}|${up(name)}`) ? 'PENDING_APPROVAL' : 'UNMAPPED';
      lines.push({
        marker_ref: String(mk?.marker_ref ?? ''), fabric_type: String(mk?.fabric_type || 'Main Fabric'), placement,
        buyer_colour_name: hit?.buyer_colour_name ?? name, buyer_colour_code: hit?.buyer_colour_code ?? codeOf.get(up(name)) ?? null,
        internal_colour_id: hit ? Number(hit.internal_colour_id) : null, internal_colour_code: hit?.internal_colour_code ?? null,
        internal_colour_name: hit?.internal_colour_name ?? null, process_type: hit?.process_type ?? null,
        map_id: hit ? Number(hit.id) : null, revision_no: hit ? Number(hit.revision_no) : null, state,
      });
    }
  }
  const why: Record<string, string> = {
    NO_PLACEMENT: 'no placement on the marker', UNMAPPED: 'no approved colour mapping', PENDING_APPROVAL: 'colour mapping waits for approval',
  };
  const problems = lines.filter((l) => l.state !== 'MAPPED' && l.state !== 'NOT_REQUIRED')
    .map((l) => `Marker ${l.marker_ref}${l.placement ? ` (${l.placement})` : ''} · ${l.buyer_colour_name}: ${why[l.state]}`);
  return { inUse, lines, problems: [...new Set(problems)] };
}

/**
 * The saved fabric program must be grouped by the mapped internal colours (it is worked out on the CAD screen when
 * "Calculate" runs). A mapping approved after the last calculation leaves it planned by the buyer colour — refuse.
 */
export function fabricProgramMismatches(lines: CadColourLine[], fabricProgram: any[]): string[] {
  const fp = (Array.isArray(fabricProgram) ? fabricProgram : []).map((r) => `${up(r?.fabric_type || 'Main Fabric')}|${up(r?.color_name)}`);
  const have = new Set(fp);
  const out = new Set<string>();
  for (const l of lines) {
    if (l.state !== 'MAPPED') continue;
    if (!have.has(`${up(l.fabric_type)}|${up(l.internal_colour_name)}`)) out.add(`${l.fabric_type} · ${l.internal_colour_name} (marker ${l.marker_ref})`);
  }
  return [...out];
}
