import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Palette } from 'lucide-react';
import { http } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Button, Input, LoadingBlock, Modal, Select } from '../../components/ui';
import { useToast } from '../../hooks/useToast';
import { errText } from '../production/fabricProcess/shared';

/**
 * Correct roll colour (client 22-Dec-2026): a dyed roll in stock under the wrong colour name (dye colours swapped on the
 * dyeing quotation). Only the roll changes; the dyeing DC and receipt stay as entered. Reason + approval + history.
 */
const same = (a: unknown, b: unknown) => String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();
const kg = (v: unknown) => (Math.round((Number(v) || 0) * 1000) / 1000).toFixed(3);
export const COLOUR_FIX_STATUS: Record<string, string> = { PENDING_APPROVAL: 'Waiting for approval', POSTED: 'Corrected', REJECTED: 'Rejected' };

export function RollColourModal({ rollId, preset, onClose, onDone }: { rollId: number | null; preset?: string | null; onClose: () => void; onDone?: () => void }) {
  const toast = useToast(); const qc = useQueryClient();
  const info = useQuery({ queryKey: ['roll-colour-info', rollId], enabled: !!rollId, gcTime: 0, staleTime: 0,
    queryFn: async () => (await http.get<{ data: any }>(`/inventory/fabric-rolls/${rollId}/colour-info`)).data });
  const [colour, setColour] = useState('');
  const [reason, setReason] = useState('');
  const [others, setOthers] = useState<number[]>([]);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = info.data;
  useEffect(() => { setColour(''); setReason(''); setOthers([]); setChecked(false); }, [rollId]);
  useEffect(() => { if (d && preset) setColour((c) => c || ((d.colours as string[]).find((x) => same(x, preset)) ?? '')); }, [d, preset]);
  const groups = useMemo(() => {
    if (!d) return [];
    const master = (d.colours as string[]).filter((c) => !same(c, d.roll.color_name));
    const inList = (names: string[]) => master.filter((c) => names.some((x) => same(x, c)));
    const cad = inList(d.cad?.colours ?? []);
    const order = inList(d.order_colours).filter((c) => !cad.includes(c));
    return [{ label: 'CAD: this fabric is planned for', items: cad }, { label: 'Other colours of the order', items: order }, { label: 'All colours', items: master.filter((c) => !cad.includes(c) && !order.includes(c)) }].filter((g) => g.items.length);
  }, [d]);
  const notPlanned = !!colour && d?.cad?.colours?.length > 0 && !d.cad.colours.some((c: string) => same(c, colour));
  const go = async () => {
    setBusy(true);
    try {
      const r = await http.post<any>('/inventory/fabric-rolls/colour-fixes', { roll_ids: [rollId, ...others], new_colour: colour, reason, checked });
      toast(r.message, 'success'); void qc.invalidateQueries(); onDone?.(); onClose();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!rollId} onClose={onClose} size="md" icon={<Palette size={16} />} title={`Correct roll colour${d ? ` — ${d.roll.roll_no}` : ''}`}
      subtitle="Use this when the cloth is right but the colour name on the roll is wrong. KG, lot and GSM do not change; the dyeing DC stays as it was entered."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={go} loading={busy} id="btn-roll-colour" disabled={!d || d.problems.length > 0 || !colour || reason.trim().length < 3 || !checked}>{d?.needs_approval ? 'Send for approval' : 'Correct colour'}</Button></>}>
      {info.error ? <p className="text-red-700">{errText(info.error)}</p> : !d ? <LoadingBlock /> : (
        <div className="space-y-3 text-left text-body">
          <div className="grid grid-cols-2 gap-2 rounded-lg bg-surface-muted p-3" id="rc-roll">
            <div>Fabric: <b>{d.roll.fabric_name}</b></div><div>In store: <b>{kg(d.roll.balance_kg)} KG</b></div>
            <div>Job: <b>{d.roll.job_no ?? 'General stock'}</b></div><div>Came from: <b>{d.roll.fpo_no ?? d.roll.grn_no ?? '—'}</b></div>
            <div className="col-span-2">Colour now: <b className="text-red-700" id="rc-old">{d.roll.color_name ?? 'none'}</b></div>
          </div>
          {d.problems.length > 0 && <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-950" id="rc-problems">{d.problems.map((p: string) => <p key={p}>{p}</p>)}</div>}
          <Select label="Right colour *" value={colour} onChange={(e) => setColour(e.target.value)} id="rc-colour" placeholder="— Pick the colour of the cloth —" disabled={d.problems.length > 0}>
            {groups.map((g) => <optgroup key={g.label} label={g.label}>{g.items.map((c) => <option key={c} value={c}>{c}</option>)}</optgroup>)}
          </Select>
          {notPlanned && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950" id="rc-warn">In {d.cad.cad_nos.join(', ')} this fabric is planned for {d.cad.colours.join(', ')}, not for {colour}. Check before you go on.</p>}
          {d.siblings.length > 0 && d.problems.length === 0 && (
            <div id="rc-others"><p className="label">Other rolls that came in the same way with this colour — tick them to correct them together</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">{d.siblings.map((s: any) => <label key={s.id} className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" data-roll={s.roll_no} checked={others.includes(Number(s.id))}
                onChange={(e) => setOthers(e.target.checked ? [...others, Number(s.id)] : others.filter((x) => x !== Number(s.id)))} />{s.roll_no} ({kg(s.balance_kg)} KG)</label>)}</div></div>)}
          <Input label="Reason *" value={reason} onChange={(e) => setReason(e.target.value)} id="rc-reason" placeholder="e.g. dye colours were swapped on the dyeing quotation" />
          <label className="flex cursor-pointer items-center gap-2 font-medium"><input type="checkbox" id="rc-checked" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I have checked the cloth: it is really this colour</label>
          {d.needs_approval && <p className="text-caption text-ink-secondary">The roll changes after the store supervisor approves it (Fabric Roll Cutting &amp; Reports → Colour corrections).</p>}
          {d.history.length > 0 && <div id="rc-history"><p className="label">Earlier corrections</p>{d.history.map((h: any) => <p key={h.id} className="text-caption text-ink-secondary">{h.fix_no} · {fmtDateTime(h.requested_at)} · {h.old_color_name ?? 'none'} → {h.new_color_name} · {COLOUR_FIX_STATUS[h.status]} · {h.requested_by_name} · {h.reason}</p>)}</div>}
        </div>)}
    </Modal>
  );
}
