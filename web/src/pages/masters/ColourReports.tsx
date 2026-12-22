import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { http } from '../../lib/api';
import { fmtDecimal, fmtNumber } from '../../lib/format';
import { Badge, Button } from '../../components/ui';
import { downloadCsv, type Col } from '../stores/shared';

/** Colour reports over the saved CADs (client SRS 22-Dec-2026 §13); latest version of each CAD. */
type View = 'CONSUMPTION' | 'CUT' | 'RECON';
interface Buyer { placement: string | null; name: string; code: string | null; internal: string | null }
interface Data { truncated: boolean; limit: number; cad_count: number; totals: any[]; consumption: any[]; cut_sheet: any[]; reconciliation: any[] }
const VIEWS: { key: View; label: string; hint: string }[] = [
  { key: 'CONSUMPTION', label: 'Fabric by planning colour', hint: 'F.PRGM grand total (with buffer and sample) by the colour the fabric is planned in.' },
  { key: 'CUT', label: 'Cut sheet colours', hint: 'Buyer name, buyer code and internal reference of every cut sheet line, as printed.' },
  { key: 'RECON', label: 'CAD vs cut sheet', hint: 'Each fabric program line against its cut sheet line: colour, code, placement, internal reference and cut pieces.' },
];
const lines = (b: Buyer[] | undefined, f: (x: Buyer) => string | null) => (b ?? []).map((x) => f(x) || '—');
const flat = (b: Buyer[] | undefined, f: (x: Buyer) => string | null) => lines(b, f).join(' / ');

export function ColourReports() {
  const nav = useNavigate();
  const [view, setView] = useState<View>('CONSUMPTION');
  const [typed, setTyped] = useState(''); const [search, setSearch] = useState('');
  const [status, setStatus] = useState(''); const [onlyIssues, setOnlyIssues] = useState(false);
  const q = useQuery({
    queryKey: ['colour-maps', 'cad-report', search, status],
    queryFn: async () => (await http.get<{ data: Data }>('/colour-maps/report/cad', { search: search || undefined, status: status || undefined })).data,
  });
  const d = q.data;
  const recon = (d?.reconciliation ?? []).filter((r) => !onlyIssues || r.issues.length);
  const issues = (d?.reconciliation ?? []).filter((r) => r.issues.length).length;

  const exportCsv = () => {
    if (!d) return;
    const head: Col[] = [{ key: 'req_no', label: 'CAD' }, { key: 'cad_version', label: 'Version' }, { key: 'status', label: 'Status' }, { key: 'io_no', label: 'IO' }, { key: 'style_code', label: 'Style' }, { key: 'buyer_name', label: 'Buyer' }, { key: 'fabric_type', label: 'Fabric' }];
    const ident = (r: any) => ({ ...r, placement: flat(r.buyers, (b) => b.placement), name: flat(r.buyers, (b) => b.name), code: flat(r.buyers, (b) => b.code), ref: flat(r.buyers, (b) => b.internal) });
    const id: Col[] = [{ key: 'placement', label: 'Placement' }, { key: 'name', label: 'Buyer colour name' }, { key: 'code', label: 'Buyer colour code' }, { key: 'ref', label: 'Internal colour ref' }];
    const sheet: Col[] = [...head, { key: 'gsm', label: 'GSM' }, { key: 'dia', label: 'Dia' }];
    if (view === 'CONSUMPTION') downloadCsv('Fabric by planning colour', [...sheet, { key: 'planning_colour', label: 'Planning colour' }, ...id, { key: 'order_pcs', label: 'Order pcs' }, { key: 'qty', label: 'Fabric qty' }, { key: 'uom', label: 'UOM' }], d.consumption.map(ident));
    if (view === 'CUT') downloadCsv('Cut sheet colours', [...sheet, ...id, { key: 'order_pcs', label: 'Cut pcs' }], d.cut_sheet.map(ident));
    if (view === 'RECON') downloadCsv('CAD vs cut sheet', [...head, { key: 'dia', label: 'Dia' }, { key: 'planning_colour', label: 'Planning colour' }, { key: 'cad_c', label: 'CAD buyer colour' }, { key: 'cut_c', label: 'Cut sheet buyer colour' }, { key: 'result', label: 'Result' }],
      recon.map((r) => ({ ...r, cad_c: flat(r.cad?.buyers, (b) => `${b.name}${b.code ? ` (${b.code})` : ''}`), cut_c: flat(r.cut?.buyers, (b) => `${b.name}${b.code ? ` (${b.code})` : ''}`), result: r.issues.join('; ') || 'OK' })));
  };

  const th = 'py-2 px-2 text-left font-bold'; const td = 'py-2 px-2 align-top whitespace-normal break-words'; const n = 'text-right tabular-nums';
  const stack = (b: Buyer[] | undefined, f: (x: Buyer) => string | null) => lines(b, f).map((x, i) => <div key={i}>{x}</div>);
  const cad = (r: any) => (
    <>
      <td className={`${td} whitespace-nowrap`}><button type="button" className="font-semibold text-brand-700" onClick={() => nav(`/production/cad-requirements/${r.cad_id}`)}>{r.req_no}</button> {r.cad_version}<div className="text-micro text-ink-secondary">{r.status}</div></td>
      <td className={td}>{r.io_no}<div className="text-micro text-ink-secondary">{r.style_code}{r.buyer_name ? ` · ${r.buyer_name}` : ''}</div></td>
    </>
  );
  const fabric = (r: any) => <td className={td}>{r.fabric_type || '—'}<div className="text-micro text-ink-secondary">{[r.gsm ? `${r.gsm} GSM` : '', r.dia].filter(Boolean).join(' · ')}</div></td>;
  const cadHead = <><th className={th}>CAD</th><th className={th}>IO / style</th><th className={th}>Fabric</th></>;
  const table = (id: string, head: React.ReactNode, body: React.ReactNode, count: number) => (
    <div className="card p-0 overflow-x-auto">
      <table className="w-full text-small border-collapse" id={id}>
        <thead><tr className="bg-surface-muted border-b border-surface-border">{head}</tr></thead>
        <tbody className="divide-y divide-surface-divider">{body}</tbody>
      </table>
      {!count && <div className="p-4 text-small text-ink-muted">{q.isLoading ? 'Loading…' : 'Nothing for this filter'}</div>}
    </div>
  );

  return (
    <div className="space-y-4" id="colour-reports">
      <div className="card p-4 flex flex-wrap items-end gap-3">
        <label className="min-w-56"><span className="label">Report</span>
          <select className="input" id="cr-view" value={view} onChange={(e) => setView(e.target.value as View)}>{VIEWS.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}</select></label>
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(typed.trim()); }}>
          <label><span className="label">CAD, IO, style or buyer</span><input className="input" id="cr-search" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={() => setSearch(typed.trim())} /></label>
        </form>
        <label><span className="label">CAD status</span>
          <select className="input" id="cr-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="APPROVED">Approved</option><option value="OPEN">Not approved yet</option></select></label>
        <Button variant="outline" disabled={!d} onClick={exportCsv}><Download size={14} className="mr-1 inline" /> Excel (CSV)</Button>
        <p className="w-full text-small text-ink-secondary">{VIEWS.find((v) => v.key === view)?.hint} Latest version of each CAD.</p>
      </div>
      {q.isError && <div className="card p-4 text-small text-red-700">{(q.error as any)?.message || 'The report could not be loaded'}</div>}
      {d?.truncated && <div className="card p-3 text-small text-amber-900 bg-amber-50">Only the newest {d.limit} CADs are included — filter by buyer, style or IO for the rest.</div>}

      {view === 'CONSUMPTION' && <>
        {table('cr-totals', <><th className={th}>Planning colour</th><th className={th}>From</th><th className={th}>Buyer colours</th><th className={`${th} text-right`}>CADs</th><th className={`${th} text-right`}>Fabric</th></>,
          (d?.totals ?? []).map((t, i) => (
            <tr key={i}><td className={`${td} font-bold`}>{t.planning_colour}{t.process ? <span className="ml-1 text-micro font-normal text-ink-secondary">{t.process}</span> : null}</td>
              <td className={td}><Badge tone={t.source === 'INTERNAL' ? 'indigo' : 'gray'}>{t.source === 'INTERNAL' ? 'Internal' : 'Buyer'}</Badge></td>
              <td className={td}>{t.buyers.join(', ')}</td><td className={`${td} ${n}`}>{t.cads}</td><td className={`${td} ${n} font-bold`}>{fmtDecimal(t.qty, 3)} {t.uom}</td></tr>
          )), d?.totals.length ?? 0)}
        {table('cr-consumption', <>{cadHead}<th className={th}>Planning colour</th><th className={th}>Placement</th><th className={th}>Buyer colour</th><th className={`${th} text-right`}>Order pcs</th><th className={`${th} text-right`}>Fabric</th></>,
          (d?.consumption ?? []).map((r, i) => (
            <tr key={i}>{cad(r)}{fabric(r)}<td className={`${td} font-bold`}>{r.planning_colour}</td><td className={td}>{stack(r.buyers, (b) => b.placement)}</td>
              <td className={td}>{stack(r.buyers, (b) => `${b.name}${b.code ? ` (${b.code})` : ''}`)}</td><td className={`${td} ${n}`}>{fmtNumber(r.order_pcs)}</td><td className={`${td} ${n}`}>{fmtDecimal(r.qty, 3)} {r.uom}</td></tr>
          )), d?.consumption.length ?? 0)}
      </>}

      {view === 'CUT' && table('cr-cut', <>{cadHead}<th className={th}>Placement</th><th className={th}>Buyer colour name</th><th className={th}>Buyer colour code</th><th className={th}>Internal colour ref</th><th className={`${th} text-right`}>Cut pcs</th></>,
        (d?.cut_sheet ?? []).map((r, i) => (
          <tr key={i}>{cad(r)}{fabric(r)}<td className={td}>{stack(r.buyers, (b) => b.placement)}</td><td className={`${td} font-bold`}>{stack(r.buyers, (b) => b.name)}</td>
            <td className={td}>{stack(r.buyers, (b) => b.code)}</td><td className={`${td} font-bold`}>{stack(r.buyers, (b) => b.internal)}</td><td className={`${td} ${n}`}>{fmtNumber(r.order_pcs)}</td></tr>
        )), d?.cut_sheet.length ?? 0)}

      {view === 'RECON' && <>
        <label className="flex items-center gap-2 text-small"><input type="checkbox" id="cr-only-issues" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
          Only differences ({issues} of {d?.reconciliation.length ?? 0})</label>
        {table('cr-recon', <>{cadHead}<th className={th}>Planning colour</th><th className={th}>CAD buyer colour</th><th className={th}>Cut sheet buyer colour</th><th className={th}>Result</th></>,
          recon.map((r, i) => (
            <tr key={i}>{cad(r)}{fabric(r)}<td className={`${td} font-bold`}>{r.planning_colour}</td>
              <td className={td}>{r.cad ? stack(r.cad.buyers, (b) => `${b.placement ? `${b.placement} · ` : ''}${b.name}${b.code ? ` (${b.code})` : ''}`) : '—'}</td>
              <td className={td}>{r.cut ? stack(r.cut.buyers, (b) => `${b.placement ? `${b.placement} · ` : ''}${b.name}${b.code ? ` (${b.code})` : ''}`) : '—'}</td>
              <td className={td}>{r.issues.length ? <><Badge tone="red">Differs</Badge>{r.issues.map((x: string) => <div key={x} className="text-micro text-red-700">{x}</div>)}</> : <Badge tone="green">OK</Badge>}</td></tr>
          )), recon.length)}
      </>}
    </div>
  );
}
