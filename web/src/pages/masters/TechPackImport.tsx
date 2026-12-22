import { useRef, useState } from 'react';
import { Plus, Trash2, Upload } from 'lucide-react';
import { http } from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { Badge, Button, Modal } from '../../components/ui';

/**
 * Tech-pack import of buyer colours (client SRS 22-Dec-2026). Excel / CSV / PDF or pasted text → a list the user checks
 * and corrects → colour master + style, everything DIRECT. Nothing is saved before "Import". No internal colour is made.
 */
interface Line { name: string; code: string; pantone: string; placement: string; status?: 'NEW' | 'EXISTS' | 'DUPLICATE' | 'ERROR'; message?: string; on_style?: boolean }
const TONE: Record<string, any> = { NEW: 'blue', EXISTS: 'green', DUPLICATE: 'gray', ERROR: 'red' };
const TEXT: Record<string, string> = { NEW: 'New', EXISTS: 'Existing', DUPLICATE: 'Skipped', ERROR: 'Correct this' };
const MAX_MB = 10;

export function TechPackImport({ styleId, styleLabel, onClose, onDone }: { styleId: number; styleLabel: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/colour-maps/style/${styleId}/techpack`;
  const body = (l: Line[]) => l.map(({ name, code, pantone, placement }) => ({ name, code, pantone, placement }));

  const read = async (payload: Record<string, unknown>, fileName?: string) => {
    setBusy(true); seq.current++;
    try {
      const r = await http.post<{ data: { rows: Line[] } }>(`${base}/parse`, payload);
      setLines(r.data.rows); if (fileName && !ref) setRef(fileName.replace(/\.[^.]+$/, '').slice(0, 120));
      toast(`${r.data.rows.length} colour line(s) read — check them before importing`, 'success');
    } catch (e: any) { toast(e?.message || 'The file could not be read', 'error'); }
    finally { setBusy(false); }
  };
  const pick = (f?: File) => {
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) { toast(`The file is over ${MAX_MB} MB — use only the colour pages`, 'warning'); return; }
    const fr = new FileReader();
    fr.onload = () => void read({ file_name: f.name, file_data: String(fr.result) }, f.name);
    fr.onerror = () => toast('The file could not be read', 'error');
    fr.readAsDataURL(f);
  };
  // the server says what each line will do; a slower, older answer never replaces a newer one
  const check = async (l: Line[]) => {
    const mine = ++seq.current;
    if (!l.length) return;
    try {
      const r = await http.post<{ data: { rows: Line[] } }>(`${base}/import`, { rows: body(l), dry_run: true });
      if (mine === seq.current) setLines((cur) => cur.map((c, i) => ({ ...c, status: r.data.rows[i]?.status, message: r.data.rows[i]?.message, on_style: r.data.rows[i]?.on_style })));
    } catch (e: any) { if (mine === seq.current) toast(e?.message || 'Could not check the lines', 'error'); }
  };
  const edit = (i: number, patch: Partial<Line>) => { seq.current++; setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch, status: undefined, message: undefined } : x))); };
  const remove = (i: number) => { const next = lines.filter((_, n) => n !== i); setLines(next); void check(next); };
  const errors = lines.filter((l) => l.status === 'ERROR').length;

  const save = async () => {
    setBusy(true); seq.current++;
    try {
      const r = await http.post<{ data: { colours_created: number; colours_added: number; direct_rows: number } }>(`${base}/import`, { rows: body(lines), techpack_ref: ref.trim() || null });
      const d = r.data;
      toast(`Imported: ${d.colours_created} new buyer colour(s), ${d.colours_added} added to the style, ${d.direct_rows} placement(s) — all DIRECT`, 'success');
      onDone();
    } catch (e: any) { toast(e?.message || 'Import failed', 'error'); void check(lines); }
    finally { setBusy(false); }
  };

  const input = 'input py-1 text-small';
  return (
    <Modal open onClose={onClose} size="xl" title="Import buyer colours from the tech pack" subtitle={`${styleLabel} · every colour comes in as DIRECT — map only the special ones afterwards`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button id="tp-import" loading={busy} disabled={!lines.length || errors > 0} onClick={() => void save()}>{errors ? `${errors} line(s) to correct` : `Import ${lines.filter((l) => l.status !== 'DUPLICATE').length} line(s)`}</Button></>}>
      <div className="space-y-4" id="tp-dialog">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-2">
            <span className="label">Tech pack file</span>
            <input ref={file} id="tp-file" type="file" accept=".xls,.xlsx,.csv,.pdf" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
            <div><Button variant="outline" loading={busy} onClick={() => file.current?.click()}><Upload size={14} className="mr-1 inline" /> Choose Excel, CSV or PDF</Button></div>
            <p className="text-micro text-ink-secondary">A scanned PDF or a photo has no text to read — paste or type the colours.</p>
            <label className="block"><span className="label">Tech-pack reference</span>
              <input className="input" id="tp-ref" maxLength={120} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="tech pack no / page" /></label>
          </div>
          <div className="space-y-2">
            <label className="block"><span className="label">Or paste from Excel (name, code, placement)</span>
              <textarea className="input" rows={4} id="tp-text" value={text} onChange={(e) => setText(e.target.value)} /></label>
            <Button variant="outline" id="tp-read-text" disabled={!text.trim()} loading={busy} onClick={() => void read({ text })}>Read pasted colours</Button>
          </div>
        </div>
        {lines.length > 0 && (
          <div className="overflow-x-auto rounded border border-surface-border">
            <table className="w-full text-small" id="tp-lines">
              <thead><tr className="bg-surface-muted text-left">
                {['Buyer colour name', 'Buyer code', 'Pantone', 'Placement', 'Result', ''].map((h) => <th key={h} className="px-2 py-2 font-bold">{h}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {lines.map((l, i) => (
                  <tr key={i} data-tp-line={i}>
                    {(['name', 'code', 'pantone', 'placement'] as const).map((k) => (
                      <td key={k} className="px-2 py-1 align-top"><input className={`${input} ${k === 'name' ? 'min-w-56' : 'min-w-28'}`} aria-label={k} data-tp={k} value={l[k] ?? ''}
                        onChange={(e) => edit(i, { [k]: e.target.value })} onBlur={() => { if (!l.status) void check(lines); }} /></td>
                    ))}
                    <td className="px-2 py-1.5 align-top" data-tp-status>{l.status ? <><Badge tone={TONE[l.status]}>{TEXT[l.status]}</Badge><div className="text-micro text-ink-secondary">{l.message}</div></> : <span className="text-ink-muted">…</span>}</td>
                    <td className="px-2 py-1.5 align-top"><button type="button" title="Remove this line" aria-label="Remove this line" className="text-ink-secondary hover:text-red-600" onClick={() => remove(i)}><Trash2 size={14} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Button variant="ghost" size="sm" id="tp-add-line" onClick={() => { seq.current++; setLines((l) => [...l, { name: '', code: '', pantone: '', placement: '' }]); }}><Plus size={14} className="mr-1 inline" /> Add a line</Button>
      </div>
    </Modal>
  );
}
