import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useToast } from '../hooks/useToast';
import { useLookup } from '../hooks/useLookup';
import { useMasterValues, type MasterAttr } from './MasterValueSelect';

/**
 * Master-backed pickers of the CAD screen (client voice notes 22-Dec-2026): garment parts are ticked from one master
 * list instead of typed ("BCK, FRT, SLV"), and the GSM / dia of a specialized part come from the GSM / dia masters.
 */

/** the short forms of the CAD marker sheets → the master part name */
const PART_SHORT: Record<string, string> = {
  FRT: 'FRONT', FR: 'FRONT', BCK: 'BACK', BK: 'BACK', SLV: 'SLEEVE', SLEEVES: 'SLEEVE', SLVS: 'SLEEVE', PKT: 'POCKET', COL: 'COLLAR',
};
/** "BCK, FRT" → ["BACK", "FRONT"]; "/" is not a separator (RIB / CUFF, N/RIB are one part) */
export const splitParts = (text: string | null | undefined): string[] => {
  const out: string[] = [];
  for (const raw of String(text ?? '').split(/[,;+\n]/)) {
    const v = raw.trim().toUpperCase().replace(/\s+/g, ' ');
    const name = PART_SHORT[v] ?? v;
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
};
export const joinParts = (parts: string[]) => parts.join(', ');
const MAX_TEXT = 255;   // trx_cad_marker.parts_in_lay

/** Tick one or more values of a master list; "+ Add" puts a missing one in the master. */
export function MasterValueMultiSelect({ type, value, onChange, id, disabled, placeholder = '— Tick parts —' }: {
  type: MasterAttr; value: string | null | undefined; onChange: (text: string, parts: string[]) => void; id?: string; disabled?: boolean; placeholder?: string;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data = [], isLoading } = useMasterValues(type);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const picked = useMemo(() => splitParts(value), [value]);
  const master = useMemo(() => data.map((d) => d.attr_value), [data]);
  // a name typed earlier that is not in the master stays visible and can be unticked
  const older = picked.filter((p) => !master.some((m) => m.toUpperCase() === p));

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const put = (parts: string[]) => {
    const text = joinParts(parts);
    if (text.length > MAX_TEXT) { toast('Too many parts on one marker', 'warning'); return; }
    onChange(text, parts);
  };
  const toggle = (v: string) => { const u = v.toUpperCase(); put(picked.includes(u) ? picked.filter((p) => p !== u) : [...picked, u]); };
  const add = async () => {
    const v = draft.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!v) return;
    if (/[,;+]/.test(v)) { toast('Add one part at a time', 'warning'); return; }
    try {
      if (!master.some((m) => m.toUpperCase() === v)) {
        await api.post('/material-attrs', { attr_type: type, attr_value: v, sort_order: 500, is_active: true });
        await qc.invalidateQueries({ queryKey: ['material-attrs', type] });
        toast(`"${v}" added to the master`);
      }
      if (!picked.includes(v)) put([...picked, v]);
      setDraft('');
    } catch (e: any) { toast(e?.message || 'Could not add the part', 'error'); }
  };

  return (
    <div className="relative" ref={box}>
      <button type="button" id={id} disabled={disabled} onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="w-full text-left font-medium border border-surface-input bg-white rounded px-2 py-1 mt-0.5 text-xs [overflow-wrap:anywhere] disabled:opacity-60">
        {picked.length ? joinParts(picked) : <span className="text-ink-muted">{isLoading ? 'Loading…' : placeholder}</span>}
      </button>
      {open && (
        <div className="absolute left-0 z-40 mt-1 w-60 rounded-lg border border-surface-border bg-white p-2 shadow-lg" id={id ? `${id}-list` : undefined}>
          <div className="max-h-56 overflow-y-auto">
            {[...master, ...older].map((v) => (
              <label key={v} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-surface-muted">
                <input type="checkbox" checked={picked.includes(v.toUpperCase())} onChange={() => toggle(v)} data-part={v} />
                <span>{v}</span>
                {older.includes(v) && <span className="text-micro text-amber-700">typed earlier, not in master</span>}
              </label>
            ))}
          </div>
          <div className="mt-2 flex gap-1 border-t border-surface-divider pt-2">
            <input className="input flex-1 px-2 py-1 text-xs" value={draft} placeholder="Add a new part" id={id ? `${id}-new` : undefined}
              onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} />
            <button type="button" className="rounded bg-brand-600 px-2 text-xs font-semibold text-white" id={id ? `${id}-add` : undefined} onClick={() => void add()}>Add</button>
            <button type="button" className="rounded border px-2 text-xs" id={id ? `${id}-done` : undefined} onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

const MASTERS = {
  gsm: { path: '/gsm', body: (v: number) => ({ gsm_value: v, is_active: true }), whole: true, unit: ' GSM', name: 'GSM' },
  dias: { path: '/dias', body: (v: number) => ({ dia_value: v, uom: 'INCH', is_active: true }), whole: false, unit: '"', name: 'dia' },
} as const;

/** A number picked from the GSM or dia master ("+ Add new…" for one that is not there). */
export function MasterNumberSelect({ master, value, onChange, id, className = '', extra = [] }: {
  master: keyof typeof MASTERS; value: string; onChange: (v: string) => void; id?: string; className?: string;
  /** fixed choices next to the master's numbers, e.g. ANY dia */
  extra?: { value: string; label: string }[];
}) {
  const m = MASTERS[master];
  const toast = useToast();
  const qc = useQueryClient();
  const { data = [] } = useLookup(master);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const nums = useMemo(() => [...new Set(data.map((d) => String(Number(d.code))))].filter((x) => Number(x) > 0).sort((a, b) => Number(a) - Number(b)), [data]);
  const known = !value || nums.includes(value) || extra.some((x) => x.value === value);
  const add = async () => {
    const v = Number(draft);
    if (!(v > 0) || (m.whole && !Number.isInteger(v))) { toast(`Enter the ${m.name} as a number`, 'warning'); return; }
    try {
      if (!nums.includes(String(v))) {
        await api.post(m.path, m.body(v));
        await qc.invalidateQueries({ queryKey: ['lookup', master] });
        toast(`${v}${m.unit} added to the ${m.name} master`);
      }
      onChange(String(v)); setAdding(false); setDraft('');
    } catch (e: any) { toast(e?.message || 'Could not add the value', 'error'); }
  };
  if (adding) {
    return (
      <div className={`flex gap-1 ${className}`}>
        <input autoFocus type="number" className="input w-16 px-1 py-1 text-xs" value={draft} id={id ? `${id}-new` : undefined}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } if (e.key === 'Escape') setAdding(false); }} />
        <button type="button" className="rounded bg-brand-600 px-1.5 text-xs font-semibold text-white" id={id ? `${id}-save` : undefined} onClick={() => void add()}>Add</button>
        <button type="button" className="rounded border px-1.5 text-xs" onClick={() => setAdding(false)}>✕</button>
      </div>
    );
  }
  return (
    <select id={id} value={value} className={`text-xs tabular-nums border border-surface-input rounded px-1 py-1 bg-white ${className}`}
      onChange={(e) => { if (e.target.value === '__add__') { setAdding(true); setDraft(''); } else onChange(e.target.value); }}>
      <option value="">—</option>
      {!known && <option value={value}>{value}{m.unit}</option>}
      {extra.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
      {nums.map((x) => <option key={x} value={x}>{x}{m.unit}</option>)}
      <option value="__add__">+ Add new…</option>
    </select>
  );
}

/** `48" TUBE`, `DIA-ANY (TUBE)`, `30` → dia + form */
export const readDiaSpec = (text: string | null | undefined) => {
  const t = String(text ?? '').toUpperCase();
  const num = t.match(/\d+(\.\d+)?/)?.[0];
  return { dia: num ? String(Number(num)) : /ANY/.test(t) ? 'ANY' : '', form: /TUB/.test(t) ? 'TUBE' : /OPEN/.test(t) ? 'OPEN' : '' };
};
const writeDiaSpec = (dia: string, form: string) => [dia === 'ANY' ? 'ANY DIA' : dia ? `${dia}"` : '', form].filter(Boolean).join(' ');

/** Dia from the master + open / tube, kept as one text (dia_spec) as before; an older typed text shows until it is changed. */
export function DiaSpecSelect({ value, onChange, id }: { value: string | null | undefined; onChange: (v: string) => void; id?: string }) {
  const { dia, form } = readDiaSpec(value);
  const unread = !!String(value ?? '').trim() && !dia && !form;
  return (
    <div className="flex w-24 flex-col gap-1">
      <MasterNumberSelect master="dias" id={id} value={dia} onChange={(v) => onChange(writeDiaSpec(v, form))} extra={[{ value: 'ANY', label: 'Any dia' }]} className="w-full" />
      <select id={id ? `${id}-form` : undefined} value={form} onChange={(e) => onChange(writeDiaSpec(dia, e.target.value))}
        className="w-full text-xs border border-surface-input rounded px-1 py-1 bg-white">
        <option value="">Form —</option><option value="OPEN">Open</option><option value="TUBE">Tube</option>
      </select>
      {unread && <span className="text-micro text-amber-700">{value}</span>}
    </div>
  );
}
