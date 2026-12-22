import { query, queryOne } from '../config/db.js';

/**
 * Buyer → internal colour mapping — OPTIONAL (client SRS "Optional Buyer & Internal Colour Mapping" + voice notes
 * 22-Dec-2026, F3156: only the FRONT panel of PAGEANT BLUE is white fabric printed AOP; OVERLAND TREK / AMAZON STRIPE
 * is planned by its own colour and needs no mapping).
 *
 * A CAD marker has a placement (FRONT / BACK …); each colourway of the marker is a buyer (order) colour. The colour the
 * fabric program is planned by:
 *   no row / DIRECT          → the buyer colour (nothing to set up)
 *   INTERNAL, approved       → the internal colour (e.g. WHITE AOP)
 *   CONDITIONAL, approved    → the internal colour when one is given, else the buyer colour
 * CAD release is blocked only for a colour that was explicitly given an internal colour and is not ready: the mapping
 * is not approved yet, or the marker has no placement so it cannot be told whether the mapping applies.
 * The same rules run in the CAD screen (web/src/pages/production/cadColourMap.ts) — keep the two in step.
 */

export const MAPPING_MODES = ['DIRECT', 'INTERNAL', 'CONDITIONAL'] as const;
export type MappingMode = (typeof MAPPING_MODES)[number];

export interface ApprovedMap {
  id: number; placement: string; buyer_color_id: number; buyer_colour_name: string; buyer_colour_code: string | null;
  mapping_mode: MappingMode;
  internal_colour_id: number | null; internal_colour_code: string | null; internal_colour_name: string | null; process_type: string | null;
  revision_no: number; techpack_ref: string | null;
}

export type ColourLineState = 'MAPPED' | 'DIRECT' | 'PENDING_APPROVAL' | 'NO_PLACEMENT';

export interface CadColourLine {
  marker_ref: string; fabric_type: string; placement: string | null;
  buyer_colour_name: string; buyer_colour_code: string | null;
  mapping_mode: MappingMode; resolved_source: 'BUYER' | 'INTERNAL'; planning_colour: string; order_pcs: number;
  internal_colour_id: number | null; internal_colour_code: string | null; internal_colour_name: string | null;
  process_type: string | null; map_id: number | null; revision_no: number | null; state: ColourLineState;
}

export const normPlacement = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const up = (v: unknown) => String(v ?? '').trim().toUpperCase();
const keyOf = (placement: unknown, colour: unknown) => `${normPlacement(placement)}|${up(colour)}`;

/** true when the style has a special (INTERNAL / CONDITIONAL) colour row — only then the CAD shows the mapping. */
export async function mappingInUse(cid: number, styleId: number): Promise<boolean> {
  const r = await queryOne<{ n: number }>(
    `SELECT COUNT(*) n FROM mst_style_colour_map WHERE company_id = ? AND style_id = ? AND status <> 'INACTIVE' AND mapping_mode <> 'DIRECT'`, [cid, styleId]);
  return Number(r?.n) > 0;
}

export async function approvedMaps(cid: number, styleId: number): Promise<ApprovedMap[]> {
  return query<ApprovedMap>(
    `SELECT m.id, m.placement, m.buyer_color_id, m.buyer_colour_name, m.buyer_colour_code, m.mapping_mode, m.internal_colour_id,
            ic.colour_code AS internal_colour_code, ic.colour_name AS internal_colour_name, ic.process_type,
            m.revision_no, m.techpack_ref
       FROM mst_style_colour_map m LEFT JOIN mst_internal_colour ic ON ic.id = m.internal_colour_id
      WHERE m.company_id = ? AND m.style_id = ? AND m.status = 'APPROVED'
      ORDER BY m.placement, m.buyer_colour_name`, [cid, styleId]);
}

/** Resolve every marker colourway with pieces to the colour the fabric is planned by. */
export async function resolveCadColours(cid: number, styleId: number, markers: any[]): Promise<{ inUse: boolean; lines: CadColourLine[]; problems: string[] }> {
  const inUse = await mappingInUse(cid, styleId);
  const maps = await approvedMaps(cid, styleId);
  const open = await query<{ placement: string; buyer_colour_name: string; mapping_mode: MappingMode; internal_colour_id: number | null }>(
    `SELECT placement, buyer_colour_name, mapping_mode, internal_colour_id FROM mst_style_colour_map
      WHERE company_id = ? AND style_id = ? AND status IN ('DRAFT', 'SUBMITTED')`, [cid, styleId]);
  const codes = await query<{ color_name: string; color_code: string }>(`SELECT color_name, color_code FROM mst_color WHERE company_id = ?`, [cid]);
  const codeOf = new Map(codes.map((c) => [up(c.color_name), c.color_code]));
  const byKey = new Map(maps.map((m) => [keyOf(m.placement, m.buyer_colour_name), m]));
  // given an internal colour, never approved so far (an open revision leaves the approved row in force)
  const pending = new Map(open.filter((o) => o.internal_colour_id && !byKey.has(keyOf(o.placement, o.buyer_colour_name)))
    .map((o) => [keyOf(o.placement, o.buyer_colour_name), o]));
  const special = new Set([...maps.filter((m) => m.internal_colour_id), ...pending.values()].map((m) => up(m.buyer_colour_name)));

  const lines: CadColourLine[] = [];
  for (const mk of Array.isArray(markers) ? markers : []) {
    const placement = normPlacement(mk?.placement) || null;
    for (const cw of Array.isArray(mk?.colorways) ? mk.colorways : []) {
      const pcs = (Array.isArray(cw?.quantities) ? cw.quantities : []).reduce((a: number, q: any) => a + (Number(q) || 0), 0);
      const name = String(cw?.color_name ?? '').trim();
      if (!(pcs > 0) || !name) continue;
      const row = placement ? byKey.get(keyOf(placement, name)) : undefined;
      const wait = placement ? pending.get(keyOf(placement, name)) : undefined;
      const hit = row?.internal_colour_id ? row : undefined;
      const state: ColourLineState = hit ? 'MAPPED' : wait ? 'PENDING_APPROVAL' : !placement && special.has(up(name)) ? 'NO_PLACEMENT' : 'DIRECT';
      lines.push({
        marker_ref: String(mk?.marker_ref ?? ''), fabric_type: String(mk?.fabric_type || 'Main Fabric'), placement,
        buyer_colour_name: row?.buyer_colour_name ?? name, buyer_colour_code: row?.buyer_colour_code ?? codeOf.get(up(name)) ?? null,
        mapping_mode: row?.mapping_mode ?? wait?.mapping_mode ?? 'DIRECT', resolved_source: hit ? 'INTERNAL' : 'BUYER',
        planning_colour: hit?.internal_colour_name ?? name, order_pcs: pcs,
        internal_colour_id: hit ? Number(hit.internal_colour_id) : null, internal_colour_code: hit?.internal_colour_code ?? null,
        internal_colour_name: hit?.internal_colour_name ?? null, process_type: hit?.process_type ?? null,
        map_id: row ? Number(row.id) : null, revision_no: row ? Number(row.revision_no) : null, state,
      });
    }
  }
  const why: Partial<Record<ColourLineState, string>> = {
    NO_PLACEMENT: 'this colour has an internal colour for some placements — set the marker placement',
    PENDING_APPROVAL: 'internal colour waits for approval',
  };
  const problems = lines.filter((l) => why[l.state])
    .map((l) => `Marker ${l.marker_ref}${l.placement ? ` (${l.placement})` : ''} · ${l.buyer_colour_name}: ${why[l.state]}`);
  return { inUse, lines, problems: [...new Set(problems)] };
}

/**
 * The saved fabric program must be planned by the colours the markers resolve to now (it is worked out on the CAD
 * screen when "Calculate" runs). A mapping approved, changed or removed after the last calculation leaves it on the
 * old colour — refuse. A CAD without any internal colour is not checked.
 */
export function fabricProgramMismatches(lines: CadColourLine[], fabricProgram: any[]): string[] {
  const fp = Array.isArray(fabricProgram) ? fabricProgram : [];
  const rowKey = (fabric: unknown, colour: unknown) => `${up(fabric || 'Main Fabric')}|${up(colour)}`;
  const internalRows = fp.filter((r) => r?.internal_colour_name && Number(r?.order_qty_pcs) > 0);
  if (!internalRows.length && !lines.some((l) => l.state === 'MAPPED')) return [];
  const have = new Set(fp.map((r) => rowKey(r?.fabric_type, r?.color_name)));
  const out = new Set<string>();
  for (const l of lines) {
    if (!have.has(rowKey(l.fabric_type, l.planning_colour))) out.add(`${l.fabric_type} · ${l.planning_colour} (marker ${l.marker_ref})`);
  }
  const mapped = new Set(lines.filter((l) => l.state === 'MAPPED').map((l) => rowKey(l.fabric_type, l.internal_colour_name)));
  for (const r of internalRows) {
    if (!mapped.has(rowKey(r.fabric_type, r.internal_colour_name))) out.add(`${r.fabric_type} · ${r.internal_colour_name} is no longer mapped`);
  }
  return [...out];
}
