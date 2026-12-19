import { useQuery } from '@tanstack/react-query';
import { http } from '../../lib/api';

/**
 * Buyer → internal colour mapping on the CAD screen (client SRS 19-Dec-2026). Mirrors server/src/core/colourMap.ts:
 * a marker's placement + a colourway's buyer colour → the APPROVED mapping's internal colour (e.g. FRONT + PAGEANT BLUE
 * → WHITE AOP · AOP). The fabric program is grouped by the internal colour; the cut sheet shows buyer name + code +
 * internal reference. A style that does not use the mapping (no rows, setting off) plans by the buyer colour.
 */
export interface ApprovedMap {
  id: number; placement: string; buyer_color_id: number; buyer_colour_name: string; buyer_colour_code: string | null;
  internal_colour_id: number; internal_colour_code: string; internal_colour_name: string; process_type: string | null;
  revision_no: number; techpack_ref: string | null;
}
export interface StyleColourMapData {
  style: { id: number; style_code: string; style_name: string; buyer_name?: string | null };
  colours: { color_id: number; color_name: string; color_code: string | null }[];
  rows: any[];
  approved: ApprovedMap[];
  in_use: boolean;
  required: boolean;
}
export type ColourState = 'MAPPED' | 'UNMAPPED' | 'PENDING_APPROVAL' | 'NO_PLACEMENT' | 'NOT_REQUIRED';
export interface ColourResolution {
  state: ColourState;
  placement: string | null;
  buyer_colour_name: string;
  buyer_colour_code: string | null;
  map?: ApprovedMap;
}
/** a buyer colour behind a fabric program / cut sheet row */
export interface BuyerColourRef { placement: string | null; name: string; code: string | null; map_id?: number | null; revision?: number | null }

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
  if (!data?.in_use) return { state: 'NOT_REQUIRED', placement: p, buyer_colour_name: colour, buyer_colour_code: code };
  if (!p) return { state: 'NO_PLACEMENT', placement: null, buyer_colour_name: colour, buyer_colour_code: code };
  const map = data.approved.find((m) => normPlacement(m.placement) === p && up(m.buyer_colour_name) === up(colour));
  if (map) return { state: 'MAPPED', placement: p, buyer_colour_name: map.buyer_colour_name, buyer_colour_code: map.buyer_colour_code ?? code, map };
  const pending = (data.rows || []).some((r: any) => ['DRAFT', 'SUBMITTED'].includes(r.status) && normPlacement(r.placement) === p && up(r.buyer_colour_name) === up(colour));
  return { state: pending ? 'PENDING_APPROVAL' : 'UNMAPPED', placement: p, buyer_colour_name: colour, buyer_colour_code: code };
}

export const COLOUR_STATE_TEXT: Record<ColourState, string> = {
  MAPPED: 'mapped', UNMAPPED: 'no approved mapping', PENDING_APPROVAL: 'mapping waits for approval',
  NO_PLACEMENT: 'set the marker placement', NOT_REQUIRED: 'buyer colour',
};
