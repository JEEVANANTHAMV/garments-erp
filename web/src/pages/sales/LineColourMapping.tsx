import { useStyleColourMap } from '../production/cadColourMap';

/**
 * Internal order form (client SRS 22-Dec-2026): the internal colour references the CAD plans this line by, with the
 * buyer colour (exact name + code) as cross-reference — e.g. FRONT · PAGEANT BLUE (PGTB) → WHITE AOP · AOP.
 * Read-only; maintained in Masters › Style Colour Mapping. Shows only the special colours — every other colour is planned
 * by the buyer colour itself, so a normal line shows nothing.
 */
export function LineColourMapping({ styleId, colourNames }: { styleId: number | null; colourNames: string[] }) {
  const map = useStyleColourMap(styleId);
  const want = new Set(colourNames.map((c) => c.trim().toUpperCase()));
  const rows = (map.data?.approved ?? [])
    .filter((m) => m.internal_colour_id && (!want.size || want.has(m.buyer_colour_name.trim().toUpperCase())));
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-md border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-small" data-line-colour-map>
      <span className="font-semibold text-indigo-900">Internal colour (CAD planning):</span>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {rows.map((m) => (
          <span key={m.id} className="inline-flex flex-wrap items-center gap-1 rounded border border-indigo-200 bg-white px-2 py-0.5">
            <span className="text-ink-secondary">{m.placement} ·</span>
            <span className="text-ink">{m.buyer_colour_name}{m.buyer_colour_code ? ` (${m.buyer_colour_code})` : ''}</span>
            <span className="text-ink-muted">→</span>
            <strong className="text-indigo-800">{m.internal_colour_name}</strong>
            {m.process_type && <span className="text-micro rounded bg-indigo-100 px-1 text-indigo-800">{m.process_type}</span>}
          </span>
        ))}
      </div>
      <div className="mt-1 text-micro text-ink-secondary">All other colours and placements: planned by the buyer colour.</div>
    </div>
  );
}
