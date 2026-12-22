import { useQuery } from '@tanstack/react-query';
import { http } from '../../lib/api';

/**
 * Buyer → internal colour mapping on the CAD screen — OPTIONAL (client SRS 22-Dec-2026). Mirrors
 * server/src/core/colourMap.ts: a colour without a mapping (or DIRECT) is planned by the buyer colour; INTERNAL, or
 * CONDITIONAL with an internal colour, is planned by the internal colour once approved (FRONT + PAGEANT BLUE → WHITE
 * AOP · AOP). The cut sheet always shows buyer name + code + internal reference ("—" when not mapped).
 */
export type MappingMode = 'DIRECT' | 'INTERNAL' | 'CONDITIONAL';
export interface ApprovedMap {
  id: number; placement: string; buyer_color_id: number; buyer_colour_name: string; buyer_colour_code: string | null;
  mapping_mode: MappingMode;
  internal_colour_id: number | null; internal_colour_code: string | null; internal_colour_name: string | null; process_type: string | null;
  revision_no: number; techpack_ref: string | null;
}
export interface StyleColourMapData {
  style: { id: number; style_code: string; style_name: string; buyer_name?: string | null };
  colours: { color_id: number; color_name: string; color_code: string | null }[];
  rows: any[];
  approved: ApprovedMap[];
  in_use: boolean;
}
export type ColourState = 'MAPPED' | 'DIRECT' | 'PENDING_APPROVAL' | 'NO_PLACEMENT';
export interface ColourResolution {
  state: ColourState;
  mode: MappingMode;
  placement: string | null;
  buyer_colour_name: string;
  buyer_colour_code: string | null;
  map?: ApprovedMap;
}
/** a buyer colour behind a fabric program / cut sheet row; `mode` is missing on rows calculated before 22-Dec-2026 */
export interface BuyerColourRef {
  placement: string | null; name: string; code: string | null; map_id?: number | null; revision?: number | null;
  mode?: MappingMode; internal?: string | null; process?: string | null;
}

export const normPlacement = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const up = (v: unknown) => String(v ?? '').trim().toUpperCase();

export function useStyleColourMap(styleId: number | string | null | undefined) {
  const sid = Number(styleId) || 0;
  return useQuery({
    queryKey: ['colour-map-style', sid],
    queryFn: async () => (await http.get<{ data: StyleColourMapData }>(`/colour-maps/style/${sid}`)).data,
    enabled: sid > 0,
    staleTime: 30_000,
  });
}

/** Resolve one marker placement × buyer colour. `codes` = colour name → buyer code (order colours). */
export function resolveColour(data: StyleColourMapData | undefined, placement: string | null | undefined, colour: string, codes: Record<string, string | null>): ColourResolution {
  const p = normPlacement(placement) || null;
  const code = codes[up(colour)] ?? null;
  const direct: ColourResolution = { state: 'DIRECT', mode: 'DIRECT', placement: p, buyer_colour_name: colour, buyer_colour_code: code };
  if (!data) return direct;
  const same = (r: { placement: string; buyer_colour_name: string }) => normPlacement(r.placement) === p && up(r.buyer_colour_name) === up(colour);
  const approvedKeys = new Set(data.approved.map((m) => `${normPlacement(m.placement)}|${up(m.buyer_colour_name)}`));
  // given an internal colour, never approved so far (an open revision leaves the approved row in force)
  const pending = (data.rows || []).filter((r: any) => ['DRAFT', 'SUBMITTED'].includes(r.status) && r.internal_colour_id
    && !approvedKeys.has(`${normPlacement(r.placement)}|${up(r.buyer_colour_name)}`));
  if (!p) {
    const special = [...data.approved.filter((m) => m.internal_colour_id), ...pending].some((r) => up(r.buyer_colour_name) === up(colour));
    return special ? { ...direct, state: 'NO_PLACEMENT' } : direct;
  }
  const map = data.approved.find(same);
  if (map) {
    return { state: map.internal_colour_id ? 'MAPPED' : 'DIRECT', mode: map.mapping_mode, placement: p, buyer_colour_name: map.buyer_colour_name, buyer_colour_code: map.buyer_colour_code ?? code, map };
  }
  const wait = pending.find(same);
  return wait ? { ...direct, state: 'PENDING_APPROVAL', mode: wait.mapping_mode } : direct;
}

/** states that stop the CAD release */
export const isBlocking = (s: ColourState) => s === 'PENDING_APPROVAL' || s === 'NO_PLACEMENT';

export const COLOUR_STATE_TEXT: Record<ColourState, string> = {
  MAPPED: 'internal colour', DIRECT: 'planned by the buyer colour', PENDING_APPROVAL: 'internal colour waits for approval',
  NO_PLACEMENT: 'has an internal colour for some placements — set the marker placement',
};
