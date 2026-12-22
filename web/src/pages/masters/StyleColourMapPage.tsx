import { useMemo, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { http } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useLookup } from '../../hooks/useLookup';
import { useToast } from '../../hooks/useToast';
import { PageHeader, Tabs, Badge, Modal, Button, EmptyState } from '../../components/ui';
import { MasterValueSelect } from '../../components/MasterValueSelect';
import { fmtDate } from '../../lib/format';
import { ColourReports } from './ColourReports';
import { TechPackImport } from './TechPackImport';
import type { MappingMode, StyleColourMapData } from '../production/cadColourMap';

/**
 * Style Colour Mapping — OPTIONAL (client SRS "Optional Buyer & Internal Colour Mapping", 22-Dec-2026).
 * Every buyer colour is DIRECT by default: CAD plans by the buyer colour and nothing is entered here. A row is made only
 * for a special colour: Style + Placement + Buyer colour → INTERNAL (e.g. FRONT · PAGEANT BLUE → WHITE AOP) or
 * CONDITIONAL (internal colour optional; blank = buyer colour). The cut sheet prints buyer name + code + internal ref.
 * Draft → Submitted → Approved; an approved row is changed only by a new revision (with a reason).
 */
const MODES: { key: MappingMode; label: string; hint: string }[] = [
  { key: 'INTERNAL', label: 'INTERNAL — plan by an internal colour', hint: 'Mandatory. CAD is not released until this row is approved.' },
  { key: 'CONDITIONAL', label: 'CONDITIONAL — internal colour only if needed', hint: 'Optional. Left blank, CAD plans by the buyer colour.' },
  { key: 'DIRECT', label: 'DIRECT — plan by the buyer colour', hint: 'Not needed for DIRECT. This is already the default without a row.' },
];
const MODE_TONE: Record<string, any> = { DIRECT: 'gray', INTERNAL: 'indigo', CONDITIONAL: 'amber' };
/** a DIRECT row changes nothing, so it needs no approval — unless it replaces an approved special mapping */
const needsApproval = (r: any) => r.mapping_mode !== 'DIRECT' || !!r.supersedes_id;
const STATUS_TONE: Record<string, any> = { DRAFT: 'gray', SUBMITTED: 'amber', APPROVED: 'green', INACTIVE: 'red' };

type ReasonAction = { kind: 'reject' | 'revise' | 'inactivate'; row: any } | null;

export default function StyleColourMapPage() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const canEdit = can('COLOUR_MAP.EDIT');
  const canApprove = can('COLOUR_MAP.APPROVE');
  const [tab, setTab] = useState('STYLE');
  const styleId = Number(sp.get('style')) || 0;
  const styles = useLookup('styles');
  const internal = useLookup('internal-colours');

  const data = useQuery({
    queryKey: ['colour-map-style', styleId],
    queryFn: async () => (await http.get<{ data: StyleColourMapData }>(`/colour-maps/style/${styleId}`)).data,
    enabled: styleId > 0,
  });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['colour-map-style', styleId] });
    await qc.invalidateQueries({ queryKey: ['colour-maps'] });
  };

  // ---- add draft rows: one placement × the ticked buyer colours → one internal colour
  const [placement, setPlacement] = useState('');
  const [pickColours, setPickColours] = useState<number[]>([]);
  const [importing, setImporting] = useState(false);
  const [mode, setMode] = useState<MappingMode>('INTERNAL');
  const [internalId, setInternalId] = useState('');
  const [techpack, setTechpack] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); await refresh(); toast(ok, 'success'); }
    catch (e: any) { toast(e?.message || 'Failed', 'error'); }
    finally { setBusy(false); }
  };
  const addRows = () => {
    if (!placement) { toast('Pick the placement (Front / Back …)', 'warning'); return; }
    if (!pickColours.length) { toast('Tick at least one buyer colour', 'warning'); return; }
    if (mode === 'INTERNAL' && !internalId) { toast('Pick the internal colour (INTERNAL needs one)', 'warning'); return; }
    void run(() => http.post(`/colour-maps/style/${styleId}`, {
      rows: pickColours.map((c) => ({ placement, buyer_color_id: c, mapping_mode: mode, internal_colour_id: mode !== 'DIRECT' && internalId ? Number(internalId) : null, techpack_ref: techpack || null })),
    }), `${pickColours.length} draft mapping(s) added`).then(() => { setPickColours([]); setTechpack(''); });
  };

  // ---- new internal colour
  const [icOpen, setIcOpen] = useState(false);
  const [ic, setIc] = useState({ colour_code: '', colour_name: '', process_type: '', colour_family: '', description: '' });
  const saveIc = async () => {
    if (!ic.colour_code.trim() || !ic.colour_name.trim()) { toast('Code and name are required', 'warning'); return; }
    try {
      const r = await http.post<{ data: { id: number } }>('/internal-colours', { ...ic, colour_code: ic.colour_code.trim().toUpperCase(), colour_name: ic.colour_name.trim().toUpperCase(), is_active: true });
      await qc.invalidateQueries({ queryKey: ['lookup', 'internal-colours'] });
      setInternalId(String(r.data?.id ?? ''));
      setIcOpen(false); setIc({ colour_code: '', colour_name: '', process_type: '', colour_family: '', description: '' });
      toast('Internal colour added', 'success');
    } catch (e: any) { toast(e?.message || 'Could not add the internal colour', 'error'); }
  };

  // ---- reason dialogs (reject / revise / inactivate) and history
  const [reasonAct, setReasonAct] = useState<ReasonAction>(null);
  const [reason, setReason] = useState('');
  const [reviseTo, setReviseTo] = useState('');
  const [reviseMode, setReviseMode] = useState<MappingMode>('INTERNAL');
  // a draft switched to INTERNAL without an internal colour is saved once the colour is picked
  const [draftMode, setDraftMode] = useState<Record<number, MappingMode>>({});
  const correctDraft = (r: any, nextMode: MappingMode, icId: number | null) => {
    if (nextMode === 'INTERNAL' && !icId) { setDraftMode((p) => ({ ...p, [r.id]: nextMode })); toast('Now pick the internal colour', 'info'); return; }
    void run(() => http.put(`/colour-maps/${r.id}`, { mapping_mode: nextMode, internal_colour_id: nextMode === 'DIRECT' ? null : icId }), 'Draft corrected')
      .then(() => setDraftMode(({ [r.id]: _done, ...rest }) => rest));
  };
  const doReason = () => {
    if (!reasonAct) return;
    if (reason.trim().length < 3) { toast('Give the reason', 'warning'); return; }
    const { kind, row } = reasonAct;
    const body: any = { reason: reason.trim() };
    if (kind === 'revise') {
      if (reviseMode === 'INTERNAL' && !reviseTo) { toast('Pick the internal colour (INTERNAL needs one)', 'warning'); return; }
      body.mapping_mode = reviseMode; body.internal_colour_id = reviseMode !== 'DIRECT' && reviseTo ? Number(reviseTo) : null;
    }
    void run(() => http.post(`/colour-maps/${row.id}/${kind}`, body), kind === 'revise' ? 'New draft revision created — submit and approve it' : kind === 'reject' ? 'Sent back to draft' : 'Mapping inactivated')
      .then(() => { setReasonAct(null); setReason(''); setReviseTo(''); });
  };
  const [historyId, setHistoryId] = useState<number | null>(null);
  const history = useQuery({
    queryKey: ['colour-map-history', historyId],
    queryFn: async () => (await http.get<{ data: { revisions: any[]; logs: any[] } }>(`/colour-maps/${historyId}/history`)).data,
    enabled: !!historyId,
  });

  const rows = useMemo(() => {
    const r = [...(data.data?.rows ?? [])];
    const rank: Record<string, number> = { DRAFT: 0, SUBMITTED: 1, APPROVED: 2, INACTIVE: 3 };
    return r.sort((a, b) => String(a.placement).localeCompare(String(b.placement)) || String(a.buyer_colour_name).localeCompare(String(b.buyer_colour_name)) || rank[a.status] - rank[b.status] || b.revision_no - a.revision_no);
  }, [data.data]);

  // ---- all mappings + unmapped report
  const [search, setSearch] = useState('');
  const all = useQuery({
    queryKey: ['colour-maps', 'list', search],
    queryFn: async () => (await http.get<{ data: any[] }>('/colour-maps', { search: search || undefined })).data,
    enabled: tab === 'ALL',
  });
  const unmapped = useQuery({
    queryKey: ['colour-maps', 'unmapped'],
    queryFn: async () => (await http.get<{ data: { cad_lines: any[]; conditional: any[]; styles: any[] } }>('/colour-maps/report/unmapped')).data,
    enabled: tab === 'UNMAPPED',
  });

  const th = 'py-2 px-2 text-left font-bold';
  const td = 'py-2 px-2 align-top whitespace-normal break-words';

  return (
    <div className="space-y-4" id="style-colour-map-page">
      <PageHeader title="Style Colour Mapping" breadcrumb={['Masters', 'Style Colour Mapping']}
        subtitle="Optional — only for special colours. Every other colour is planned by the buyer colour and needs nothing here. The cut sheet always prints buyer name, buyer code and internal reference."
        actions={can('COLOR.CREATE') ? <Button variant="outline" onClick={() => setIcOpen(true)} id="scm-new-internal">+ Internal colour</Button> : undefined} />

      <Tabs active={tab} onChange={setTab} tabs={[{ key: 'STYLE', label: 'Style mapping' }, { key: 'ALL', label: 'All mappings' }, { key: 'UNMAPPED', label: 'Pending & summary' }, { key: 'REPORTS', label: 'Reports' }]} />

      {tab === 'STYLE' && (
        <div className="space-y-4">
          <div className="card p-4 flex flex-wrap items-end gap-3">
            <label className="min-w-64">
              <span className="label">Style</span>
              <select className="input" id="scm-style" value={styleId || ''} onChange={(e) => setSp(e.target.value ? { style: e.target.value } : {})}>
                <option value="">— Select style —</option>
                {(styles.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{s.code} — {s.label}</option>)}
              </select>
            </label>
            {data.data && (
              <div className="text-small text-ink-secondary">
                {data.data.style.buyer_name ? <>Buyer <strong className="text-ink">{data.data.style.buyer_name}</strong> · </> : null}
                {data.data.in_use ? <Badge tone="green">Has special colours</Badge> : <Badge tone="gray">All colours DIRECT — nothing to map</Badge>}
              </div>
            )}
            {data.data && canEdit && <Button variant="outline" id="scm-import" onClick={() => setImporting(true)}>Import tech pack colours</Button>}
          </div>

          {styleId > 0 && canEdit && data.data && (
            <div className="card p-4 space-y-3" id="scm-add">
              <div className="text-small font-bold text-ink">Map a special colour (draft)</div>
              <p className="text-small text-ink-secondary">Tick only the colours that need it. Colours you leave out stay DIRECT and never stop the CAD.</p>
              <div className="grid gap-3 md:grid-cols-5">
                <MasterValueSelect type="PLACEMENT" label="Placement" id="scm-placement" value={placement} onChange={setPlacement} />
                <div className="md:col-span-1">
                  <span className="label">Buyer colours (exact tech-pack)</span>
                  <div className="space-y-1 max-h-40 overflow-auto rounded border border-surface-border p-2">
                    {data.data.colours.length === 0 && <div className="text-small text-ink-muted">No colours on this style or its orders</div>}
                    {data.data.colours.map((c) => (
                      <label key={c.color_id} className="flex items-center gap-2 text-small">
                        <input type="checkbox" data-scm-colour={c.color_name} checked={pickColours.includes(c.color_id)}
                          onChange={(e) => setPickColours((p) => e.target.checked ? [...p, c.color_id] : p.filter((x) => x !== c.color_id))} />
                        <span><strong>{c.color_name}</strong>{c.color_code ? <span className="text-ink-secondary"> · {c.color_code}</span> : null}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <label>
                  <span className="label">Mode</span>
                  <select className="input" id="scm-mode" value={mode} onChange={(e) => setMode(e.target.value as MappingMode)}>
                    {MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                </label>
                <label>
                  <span className="label">Internal colour reference</span>
                  <select className="input" id="scm-internal" disabled={mode === 'DIRECT'} value={mode === 'DIRECT' ? '' : internalId} onChange={(e) => setInternalId(e.target.value)}>
                    <option value="">— Select —</option>
                    {(internal.data ?? []).map((i: any) => <option key={i.id} value={i.id}>{i.label} [{i.code}]</option>)}
                  </select>
                  <span className="text-micro text-ink-secondary">{MODES.find((m) => m.key === mode)?.hint}</span>
                </label>
                <label>
                  <span className="label">Tech-pack reference</span>
                  <input className="input" id="scm-techpack" value={techpack} onChange={(e) => setTechpack(e.target.value)} placeholder="tech pack no / page" />
                </label>
              </div>
              <div><Button onClick={addRows} loading={busy} id="scm-add-rows">Add draft rows</Button></div>
            </div>
          )}

          {styleId > 0 && (
            <div className="card p-0 overflow-x-auto">
              {data.isLoading ? <div className="p-4 text-small text-ink-muted">Loading…</div> : rows.length === 0 && !data.data?.colours.length ? (
                <EmptyState title="No colours on this style" message="Add the colours to the style or its sales order first." />
              ) : (
                <table className="w-full text-small border-collapse" id="scm-table">
                  <thead><tr className="bg-surface-muted border-b border-surface-border">
                    <th className={th}>Placement</th><th className={th}>Buyer colour name</th><th className={th}>Buyer code</th><th className={th}>Tech-pack ref</th><th className={th}>Mode</th>
                    <th className={th}>Internal colour reference</th><th className={th}>Rev</th><th className={th}>Status</th><th className={th}>By</th><th className={th}>Actions</th>
                  </tr></thead>
                  <tbody className="divide-y divide-surface-divider">
                    {rows.map((r: any) => (
                      <tr key={r.id} data-scm-row={`${r.placement}|${r.buyer_colour_name}|${r.revision_no}`} className={r.status === 'INACTIVE' ? 'text-ink-muted' : ''}>
                        <td className={`${td} font-semibold`}>{r.placement}</td>
                        <td className={`${td} font-bold`}>{r.buyer_colour_name}</td>
                        <td className={`${td} tabular-nums`}>{r.buyer_colour_code || '—'}</td>
                        <td className={td}>{r.techpack_ref || '—'}</td>
                        <td className={td}>
                          {r.status === 'DRAFT' && canEdit ? (
                            <select className="input py-1 text-small" value={draftMode[r.id] ?? r.mapping_mode} data-scm-mode={r.id}
                              onChange={(e) => correctDraft(r, e.target.value as MappingMode, r.internal_colour_id)}>
                              {MODES.map((m) => <option key={m.key} value={m.key}>{m.key}</option>)}
                            </select>
                          ) : <Badge tone={MODE_TONE[r.mapping_mode] ?? 'gray'}>{r.mapping_mode}</Badge>}
                        </td>
                        <td className={td}>
                          {r.status === 'DRAFT' && canEdit ? (
                            <select className="input py-1 text-small" value={r.internal_colour_id ?? ''} data-scm-internal={r.id} disabled={(draftMode[r.id] ?? r.mapping_mode) === 'DIRECT'}
                              onChange={(e) => correctDraft(r, draftMode[r.id] ?? r.mapping_mode, Number(e.target.value) || null)}>
                              <option value="">—</option>
                              {(internal.data ?? []).map((i: any) => <option key={i.id} value={i.id}>{i.label}</option>)}
                            </select>
                          ) : !r.internal_colour_id ? <span className="text-ink-secondary">— (buyer colour)</span> : (
                            <span className="font-bold text-indigo-800">{r.internal_colour_name}{r.process_type ? <span className="ml-1 text-micro px-1 rounded bg-indigo-100">{r.process_type}</span> : null}</span>
                          )}
                          {r.change_reason && <div className="text-micro text-ink-secondary">Reason: {r.change_reason}</div>}
                        </td>
                        <td className={`${td} tabular-nums`}>{r.revision_no}</td>
                        <td className={td}>{r.status === 'DRAFT' && !needsApproval(r) ? <span className="text-ink-secondary">No approval needed</span> : <Badge tone={STATUS_TONE[r.status] ?? 'gray'}>{r.status}</Badge>}</td>
                        <td className={`${td} text-micro text-ink-secondary`}>
                          {r.approved_by_name ? <>Appr. {r.approved_by_name}<br />{fmtDate(r.approved_at)}</> : r.submitted_by_name ? <>Sub. {r.submitted_by_name}</> : r.created_by_name}
                        </td>
                        <td className={`${td} whitespace-nowrap`}>
                          <div className="flex flex-wrap gap-1">
                            {r.status === 'DRAFT' && canEdit && needsApproval(r) && <Button size="sm" variant="outline" data-scm-act="submit" onClick={() => void run(() => http.post(`/colour-maps/${r.id}/submit`), 'Submitted for approval')}>Submit</Button>}
                            {['DRAFT', 'SUBMITTED'].includes(r.status) && canApprove && needsApproval(r) && <Button size="sm" data-scm-act="approve" onClick={() => void run(() => http.post(`/colour-maps/${r.id}/approve`, {}), 'Approved')}>Approve</Button>}
                            {r.status === 'SUBMITTED' && canApprove && <Button size="sm" variant="outline" data-scm-act="reject" onClick={() => setReasonAct({ kind: 'reject', row: r })}>Reject</Button>}
                            {r.status === 'APPROVED' && canEdit && <Button size="sm" variant="outline" data-scm-act="revise" onClick={() => { setReviseMode(r.mapping_mode); setReviseTo(String(r.internal_colour_id ?? '')); setReasonAct({ kind: 'revise', row: r }); }}>Revise</Button>}
                            {r.status !== 'INACTIVE' && (r.status === 'APPROVED' ? canApprove : canEdit) && <Button size="sm" variant="ghost" data-scm-act="inactivate" onClick={() => setReasonAct({ kind: 'inactivate', row: r })}>Inactivate</Button>}
                            {['DRAFT', 'SUBMITTED'].includes(r.status) && !r.approved_at && canEdit && <Button size="sm" variant="ghost" data-scm-act="delete" onClick={() => void run(() => http.del(`/colour-maps/${r.id}`), 'Draft deleted')}>Delete</Button>}
                            <Button size="sm" variant="ghost" data-scm-act="history" onClick={() => setHistoryId(r.id)}>History</Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {/* what a colour without a row does — nothing has to be entered for it */}
                  <tbody className="divide-y divide-surface-divider border-t border-surface-border" id="scm-defaults">
                    {(data.data?.colours ?? []).map((c) => (
                      <tr key={c.color_id} data-scm-default={c.color_name} className="bg-surface-muted/40">
                        <td className={`${td} text-ink-secondary`}>{rows.some((r: any) => r.buyer_color_id === c.color_id && r.status !== 'INACTIVE') ? 'All other placements' : 'All placements'}</td>
                        <td className={`${td} font-bold`}>{c.color_name}</td><td className={`${td} tabular-nums`}>{c.color_code || '—'}</td><td className={td}>—</td>
                        <td className={td}><Badge tone="gray">DIRECT</Badge></td><td className={`${td} text-ink-secondary`}>— (buyer colour)</td>
                        <td className={td}>—</td><td className={`${td} text-ink-secondary`} colSpan={3}>Default, no approval needed</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'ALL' && (
        <div className="card p-0 overflow-x-auto">
          <div className="p-3"><input className="input max-w-md" placeholder="Search style, buyer colour / code, internal colour, placement…" value={search} onChange={(e) => setSearch(e.target.value)} id="scm-search" /></div>
          <table className="w-full text-small border-collapse">
            <thead><tr className="bg-surface-muted border-b border-surface-border">
              <th className={th}>Style</th><th className={th}>Buyer</th><th className={th}>Placement</th><th className={th}>Buyer colour name</th><th className={th}>Buyer code</th>
              <th className={th}>Mode</th><th className={th}>Internal colour</th><th className={th}>Process</th><th className={th}>Rev</th><th className={th}>Status</th>
            </tr></thead>
            <tbody className="divide-y divide-surface-divider">
              {(all.data ?? []).map((r: any) => (
                <tr key={r.id} className="hover:bg-surface-muted/60 cursor-pointer" onClick={() => { setSp({ style: String(r.style_id) }); setTab('STYLE'); }}>
                  <td className={`${td} font-semibold text-brand-700`}>{r.style_code}</td><td className={td}>{r.buyer_name || '—'}</td><td className={td}>{r.placement}</td>
                  <td className={`${td} font-bold`}>{r.buyer_colour_name}</td><td className={`${td} tabular-nums`}>{r.buyer_colour_code || '—'}</td>
                  <td className={td}><Badge tone={MODE_TONE[r.mapping_mode] ?? 'gray'}>{r.mapping_mode}</Badge></td>
                  <td className={`${td} font-bold text-indigo-800`}>{r.internal_colour_name || '—'}</td><td className={td}>{r.process_type || '—'}</td>
                  <td className={`${td} tabular-nums`}>{r.revision_no}</td><td className={td}><Badge tone={STATUS_TONE[r.status] ?? 'gray'}>{r.status}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!all.isLoading && !(all.data ?? []).length && <div className="p-4 text-small text-ink-muted">No mappings</div>}
        </div>
      )}

      {tab === 'REPORTS' && <ColourReports />}
      {importing && data.data && (
        <TechPackImport styleId={styleId} styleLabel={`${data.data.style.style_code} — ${data.data.style.style_name}`} onClose={() => setImporting(false)}
          onDone={() => { setImporting(false); void refresh(); void qc.invalidateQueries({ queryKey: ['lookup'] }); }} />
      )}

      {tab === 'UNMAPPED' && (
        <div className="space-y-4" id="scm-unmapped">
          <div className="card p-0 overflow-x-auto">
            <div className="p-3 text-small font-bold">Special colours that stop a CAD</div>
            <table className="w-full text-small border-collapse">
              <thead><tr className="bg-surface-muted border-b border-surface-border">
                <th className={th}>CAD</th><th className={th}>IO</th><th className={th}>Style</th><th className={th}>Marker</th><th className={th}>Placement</th><th className={th}>Buyer colour</th><th className={th}>Why</th>
              </tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {(unmapped.data?.cad_lines ?? []).map((l: any, i: number) => (
                  <tr key={i} className="hover:bg-surface-muted/60">
                    <td className={`${td} text-brand-700 font-semibold cursor-pointer`} onClick={() => nav(`/production/cad-requirements/${l.cad_id}`)}>{l.req_no} {l.cad_version}</td>
                    <td className={td}>{l.io_no}</td>
                    <td className={`${td} cursor-pointer text-brand-700`} onClick={() => { setSp({ style: String(l.style_id) }); setTab('STYLE'); }}>{l.style_code}</td>
                    <td className={td}>{l.marker_ref}</td><td className={td}>{l.placement || '—'}</td>
                    <td className={`${td} font-bold`}>{l.buyer_colour_name}{l.buyer_colour_code ? ` · ${l.buyer_colour_code}` : ''}</td>
                    <td className={`${td} text-red-700`}>{({ NO_PLACEMENT: 'marker has no placement', PENDING_APPROVAL: 'internal colour waits for approval' } as Record<string, string>)[l.state] ?? l.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!unmapped.isLoading && !(unmapped.data?.cad_lines ?? []).length && <div className="p-4 text-small text-ink-muted">Nothing waiting</div>}
          </div>
          <div className="card p-0 overflow-x-auto">
            <div className="p-3 text-small font-bold">CONDITIONAL colours without an internal colour <span className="font-normal text-ink-secondary">(allowed — planned by the buyer colour)</span></div>
            <table className="w-full text-small border-collapse">
              <thead><tr className="bg-surface-muted border-b border-surface-border"><th className={th}>Style</th><th className={th}>Placement</th><th className={th}>Buyer colour</th><th className={th}>Buyer code</th><th className={th}>Status</th></tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {(unmapped.data?.conditional ?? []).map((c: any) => (
                  <tr key={c.id} className="hover:bg-surface-muted/60 cursor-pointer" onClick={() => { setSp({ style: String(c.style_id) }); setTab('STYLE'); }}>
                    <td className={`${td} text-brand-700 font-semibold`}>{c.style_code}</td><td className={td}>{c.placement}</td><td className={`${td} font-bold`}>{c.buyer_colour_name}</td>
                    <td className={`${td} tabular-nums`}>{c.buyer_colour_code || '—'}</td><td className={td}><Badge tone={STATUS_TONE[c.status] ?? 'gray'}>{c.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!unmapped.isLoading && !(unmapped.data?.conditional ?? []).length && <div className="p-4 text-small text-ink-muted">None</div>}
          </div>
          <div className="card p-0 overflow-x-auto">
            <div className="p-3 text-small font-bold">Styles with mapping rows <span className="font-normal text-ink-secondary">(styles not listed are fully DIRECT)</span></div>
            <table className="w-full text-small border-collapse">
              <thead><tr className="bg-surface-muted border-b border-surface-border"><th className={th}>Style</th><th className={th}>INTERNAL</th><th className={th}>CONDITIONAL</th><th className={th}>DIRECT rows</th><th className={th}>Waiting for approval</th></tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {(unmapped.data?.styles ?? []).map((s: any) => (
                  <tr key={s.style_id} className="hover:bg-surface-muted/60 cursor-pointer" onClick={() => { setSp({ style: String(s.style_id) }); setTab('STYLE'); }}>
                    <td className={`${td} text-brand-700 font-semibold`}>{s.style_code}</td>
                    {['internal_count', 'conditional_count', 'direct_count', 'open_count'].map((k) => <td key={k} className={`${td} tabular-nums`}>{Number(s[k]) || 0}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {!unmapped.isLoading && !(unmapped.data?.styles ?? []).length && <div className="p-4 text-small text-ink-muted">No style has a mapping</div>}
          </div>
        </div>
      )}

      <Modal open={icOpen} onClose={() => setIcOpen(false)} title="New internal colour" subtitle="The colour reference CAD plans fabric by — e.g. WHITE AOP (process AOP)"
        footer={<><Button variant="outline" onClick={() => setIcOpen(false)}>Cancel</Button><Button onClick={() => void saveIc()} id="scm-ic-save">Save</Button></>}>
        <div className="grid gap-3 md:grid-cols-2">
          <label><span className="label">Code</span><input className="input" id="scm-ic-code" value={ic.colour_code} onChange={(e) => setIc({ ...ic, colour_code: e.target.value })} /></label>
          <label><span className="label">Name</span><input className="input" id="scm-ic-name" value={ic.colour_name} onChange={(e) => setIc({ ...ic, colour_name: e.target.value })} /></label>
          <MasterValueSelect type="COLOUR_PROCESS" label="Process" id="scm-ic-process" value={ic.process_type} onChange={(v) => setIc({ ...ic, process_type: v })} />
          <label><span className="label">Colour family</span><input className="input" value={ic.colour_family} onChange={(e) => setIc({ ...ic, colour_family: e.target.value })} placeholder="WHITE / BLUE …" /></label>
          <label className="md:col-span-2"><span className="label">Description</span><input className="input" value={ic.description} onChange={(e) => setIc({ ...ic, description: e.target.value })} /></label>
        </div>
      </Modal>

      <Modal open={!!reasonAct} onClose={() => setReasonAct(null)}
        title={reasonAct?.kind === 'revise' ? 'Revise approved mapping' : reasonAct?.kind === 'reject' ? 'Reject mapping' : 'Inactivate mapping'}
        subtitle={reasonAct ? `${reasonAct.row.placement} · ${reasonAct.row.buyer_colour_name} → ${reasonAct.row.internal_colour_name || 'buyer colour'} (rev ${reasonAct.row.revision_no})` : undefined}
        footer={<><Button variant="outline" onClick={() => setReasonAct(null)}>Cancel</Button><Button onClick={doReason} loading={busy} id="scm-reason-ok">OK</Button></>}>
        <div className="space-y-3">
          {reasonAct?.kind === 'revise' && (
            <label><span className="label">Mode</span>
              <select className="input" id="scm-revise-mode" value={reviseMode} onChange={(e) => setReviseMode(e.target.value as MappingMode)}>
                {MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
            </label>
          )}
          {reasonAct?.kind === 'revise' && (
            <label><span className="label">New internal colour</span>
              <select className="input" id="scm-revise-internal" disabled={reviseMode === 'DIRECT'} value={reviseMode === 'DIRECT' ? '' : reviseTo} onChange={(e) => setReviseTo(e.target.value)}>
                <option value="">—</option>
                {(internal.data ?? []).map((i: any) => <option key={i.id} value={i.id}>{i.label}</option>)}
              </select>
              <span className="text-micro text-ink-secondary">CADs already approved keep the mapping they were released with.</span>
            </label>
          )}
          <label><span className="label">Reason (required)</span><textarea className="input" rows={3} id="scm-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </div>
      </Modal>

      <Modal open={!!historyId} onClose={() => setHistoryId(null)} title="Mapping history" size="lg">
        {history.isLoading ? <div className="text-small">Loading…</div> : (
          <div className="space-y-4 text-small" id="scm-history">
            <table className="w-full border-collapse">
              <thead><tr className="bg-surface-muted"><th className={th}>Rev</th><th className={th}>Internal colour</th><th className={th}>Status</th><th className={th}>Approved</th><th className={th}>Reason</th></tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {(history.data?.revisions ?? []).map((r: any) => (
                  <tr key={r.id}><td className={td}>{r.revision_no}</td><td className={`${td} font-bold`}>{r.internal_colour_name || '—'} <Badge tone={MODE_TONE[r.mapping_mode] ?? 'gray'}>{r.mapping_mode}</Badge></td><td className={td}><Badge tone={STATUS_TONE[r.status] ?? 'gray'}>{r.status}</Badge></td>
                    <td className={td}>{r.approved_by_name ? `${r.approved_by_name} · ${fmtDate(r.approved_at)}` : '—'}</td><td className={td}>{r.change_reason || '—'}</td></tr>
                ))}
              </tbody>
            </table>
            <table className="w-full border-collapse">
              <thead><tr className="bg-surface-muted"><th className={th}>When</th><th className={th}>Who</th><th className={th}>Action</th><th className={th}>Reason</th></tr></thead>
              <tbody className="divide-y divide-surface-divider">
                {(history.data?.logs ?? []).map((l: any) => (
                  <tr key={l.id}><td className={td}>{fmtDate(l.created_at)}</td><td className={td}>{l.user_name || '—'}</td><td className={`${td} font-semibold`}>{l.action}</td><td className={td}>{l.reason || '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </div>
  );
}
