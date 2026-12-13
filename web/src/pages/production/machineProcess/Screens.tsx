import { useState } from 'react';
import { Plus, Scissors, CheckCircle2, RotateCcw, Send } from 'lucide-react';
import { api } from '../../../lib/api';
import { Button, Card, DataTable, Input, Modal, Select, Badge } from '../../../components/ui';
import { useToast } from '../../../hooks/useToast';
import { fmtDate, today } from '../../../lib/format';
import { BASE, errMsg, human, money, num, qty, ST_TONE, useGet, usePerm } from './shared';

/**
 * Printing — Screen Making, Polyester Mesh Roll Tracking & Screen Costing
 * (Integrated SRS Addendum: Mesh Roll Register & Cut/Remnant, Screen Register & QC, Job Issue/Return).
 */
export function ScreensTab() {
  const [sub, setSub] = useState<'screens' | 'mesh' | 'issues'>('screens');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {([
          ['screens', 'Screen Register & Making'],
          ['mesh', 'Polyester Mesh Rolls & Cut'],
          ['issues', 'Job Screen Issue & Return'],
        ] as const).map(([k, label]) => (
          <Button key={k} size="sm" variant={sub === k ? 'primary' : 'secondary'} onClick={() => setSub(k)}>{label}</Button>
        ))}
      </div>
      {sub === 'screens' && <ScreenRegister />}
      {sub === 'mesh' && <MeshRolls />}
      {sub === 'issues' && <ScreenIssues />}
    </div>
  );
}

function MeshRolls() {
  const toast = useToast();
  const p = usePerm('PRINTING');
  const list = useGet<any[]>(`${BASE.PRINTING}/mesh-rolls`);
  const [addOpen, setAddOpen] = useState(false);
  const [cutRoll, setCutRoll] = useState<any>(null);
  const [form, setForm] = useState({ roll_no: '', lot_no: '', mesh_count: '120', width_mtr: '1.2', received_mtr: '', rate_per_mtr: '', supplier_name: '', grn_no: '', location_bin: '' });
  const [cut, setCut] = useState({ cut_length_mtr: '', wastage_mtr: '0', create_remnant_roll: true, remarks: '' });
  const [busy, setBusy] = useState(false);

  const saveRoll = async () => {
    setBusy(true);
    try {
      await api.post(`${BASE.PRINTING}/mesh-rolls`, {
        roll_no: form.roll_no || null, lot_no: form.lot_no || null, mesh_count: form.mesh_count,
        width_mtr: num(form.width_mtr) || 1, received_mtr: num(form.received_mtr), rate_per_mtr: num(form.rate_per_mtr),
        supplier_name: form.supplier_name || null, grn_no: form.grn_no || null, location_bin: form.location_bin || null,
      });
      toast('Mesh roll added'); setAddOpen(false); void list.reload();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };

  const doCut = async () => {
    setBusy(true);
    try {
      await api.post(`${BASE.PRINTING}/mesh-rolls/${cutRoll.id}/cut`, {
        cut_length_mtr: num(cut.cut_length_mtr), wastage_mtr: num(cut.wastage_mtr),
        create_remnant_roll: cut.create_remnant_roll, remarks: cut.remarks || null,
      });
      toast('Mesh cut recorded'); setCutRoll(null); void list.reload();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };

  return (
    <Card title="Polyester Screen Mesh Rolls" subtitle="Roll/lot-wise mesh stock with parent-child remnant genealogy"
      actions={p.master && <Button size="sm" onClick={() => setAddOpen(true)}><Plus size={13} className="mr-1 inline" />Add mesh roll</Button>}>
      <DataTable data={list.data ?? []} loading={list.loading} emptyTitle="No mesh rolls yet"
        columns={[
          { key: 'roll_no', header: 'Roll no', render: (r: any) => <span className="font-semibold text-brand-700">{r.roll_no}{r.parent_roll_no ? <span className="ml-1 text-micro text-ink-muted">↳ {r.parent_roll_no}</span> : null}</span> },
          { key: 'mesh_count', header: 'Mesh count' },
          { key: 'lot_no', header: 'Lot no', render: (r: any) => r.lot_no || '—' },
          { key: 'width_mtr', header: 'Width (m)', align: 'right' as const, render: (r: any) => qty(r.width_mtr, 2) },
          { key: 'received_mtr', header: 'Received (m)', align: 'right' as const, render: (r: any) => qty(r.received_mtr, 3) },
          { key: 'balance_mtr', header: 'Balance (m)', align: 'right' as const, render: (r: any) => <span className="font-semibold">{qty(r.balance_mtr, 3)}</span> },
          { key: 'rate_per_mtr', header: 'Rate / m', align: 'right' as const, render: (r: any) => money(r.rate_per_mtr) },
          { key: 'status', header: 'Status', render: (r: any) => <Badge tone={r.status === 'AVAILABLE' ? 'green' : r.status === 'PARTIAL' ? 'blue' : 'gray'}>{human(r.status)}</Badge> },
          { key: 'act', header: '', render: (r: any) => r.balance_mtr > 0 && p.store && <Button size="sm" variant="secondary" onClick={() => { setCutRoll(r); setCut({ cut_length_mtr: '', wastage_mtr: '0', create_remnant_roll: true, remarks: '' }); }}><Scissors size={12} className="mr-1 inline" />Cut</Button> },
        ]} />
      {addOpen && (
        <Modal open onClose={() => setAddOpen(false)} title="Add Polyester Mesh Roll" footer={<><Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button><Button loading={busy} onClick={saveRoll}>Save</Button></>}>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Roll no (blank = auto)" value={form.roll_no} onChange={(e) => setForm({ ...form, roll_no: e.target.value })} />
            <Input label="Mesh count *" value={form.mesh_count} onChange={(e) => setForm({ ...form, mesh_count: e.target.value })} />
            <Input label="Width (MTR)" type="number" value={form.width_mtr} onChange={(e) => setForm({ ...form, width_mtr: e.target.value })} />
            <Input label="Received (MTR) *" type="number" value={form.received_mtr} onChange={(e) => setForm({ ...form, received_mtr: e.target.value })} />
            <Input label="Rate / MTR (₹)" type="number" value={form.rate_per_mtr} onChange={(e) => setForm({ ...form, rate_per_mtr: e.target.value })} />
            <Input label="Lot no" value={form.lot_no} onChange={(e) => setForm({ ...form, lot_no: e.target.value })} />
            <Input label="Supplier" value={form.supplier_name} onChange={(e) => setForm({ ...form, supplier_name: e.target.value })} />
            <Input label="GRN no" value={form.grn_no} onChange={(e) => setForm({ ...form, grn_no: e.target.value })} />
          </div>
        </Modal>
      )}
      {cutRoll && (
        <Modal open onClose={() => setCutRoll(null)} title={`Cut Mesh Roll ${cutRoll.roll_no} (${qty(cutRoll.balance_mtr, 3)} m avail.)`}
          footer={<><Button variant="secondary" onClick={() => setCutRoll(null)}>Cancel</Button><Button loading={busy} onClick={doCut}>Post Cut</Button></>}>
          <div className="grid gap-3">
            <Input label="Cut length (MTR) *" type="number" value={cut.cut_length_mtr} onChange={(e) => setCut({ ...cut, cut_length_mtr: e.target.value })} />
            <Input label="Wastage (MTR)" type="number" value={cut.wastage_mtr} onChange={(e) => setCut({ ...cut, wastage_mtr: e.target.value })} />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={cut.create_remnant_roll} onChange={(e) => setCut({ ...cut, create_remnant_roll: e.target.checked })} />
              Create traceable child remnant roll for remaining balance
            </label>
            <Input label="Remarks" value={cut.remarks} onChange={(e) => setCut({ ...cut, remarks: e.target.value })} />
          </div>
        </Modal>
      )}
    </Card>
  );
}

function ScreenRegister() {
  const toast = useToast();
  const p = usePerm('PRINTING');
  const list = useGet<any[]>(`${BASE.PRINTING}/screens`);
  const designs = useGet<any[]>(`${BASE.PRINTING}/designs`, { status: 'APPROVED' });
  const meshRolls = useGet<any[]>(`${BASE.PRINTING}/mesh-rolls`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    screen_no: '', design_id: '', color_name: '', special_effect: '', mesh_count: '120', frame_id: '', frame_size: '20x24"',
    mesh_roll_id: '', mesh_consumed_mtr: '0.75', mesh_wastage_mtr: '0', chemical_cost: '150', labour_cost: '200',
    cost_policy: 'FULL_FIRST_JOB', expected_uses: '1', qc_status: 'PASS', remarks: '',
  });

  const save = async () => {
    setBusy(true);
    try {
      await api.post(`${BASE.PRINTING}/screens`, {
        screen_no: f.screen_no || null, design_id: f.design_id ? num(f.design_id) : null,
        color_name: f.color_name || null, special_effect: f.special_effect || null, mesh_count: f.mesh_count || null,
        frame_id: f.frame_id || null, frame_size: f.frame_size || null,
        mesh_roll_id: f.mesh_roll_id ? num(f.mesh_roll_id) : null,
        mesh_consumed_mtr: num(f.mesh_consumed_mtr), mesh_wastage_mtr: num(f.mesh_wastage_mtr),
        chemical_cost: num(f.chemical_cost), labour_cost: num(f.labour_cost),
        cost_policy: f.cost_policy, expected_uses: num(f.expected_uses) || 1, qc_status: f.qc_status, remarks: f.remarks || null,
      });
      toast('Screen created'); setOpen(false); void list.reload(); void meshRolls.reload();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };

  return (
    <Card title="Screen Making & Screen Register" subtitle="Tracks mesh consumed, chemical & labour making cost, QC status, and reuse count"
      actions={p.master && <Button size="sm" onClick={() => setOpen(true)}><Plus size={13} className="mr-1 inline" />New screen</Button>}>
      <DataTable data={list.data ?? []} loading={list.loading} emptyTitle="No screens yet"
        columns={[
          { key: 'screen_no', header: 'Screen ID', render: (r: any) => <span className="font-semibold text-brand-700">{r.screen_no}</span> },
          { key: 'design_code', header: 'Design', render: (r: any) => r.design_code ? `${r.design_code} · ${r.design_name}` : '—' },
          { key: 'color_name', header: 'Colour / Effect', render: (r: any) => `${r.color_name || '—'}${r.special_effect ? ` (${r.special_effect})` : ''}` },
          { key: 'mesh_count', header: 'Mesh / Frame', render: (r: any) => `${r.mesh_count || '—'} · ${r.frame_size || '—'}` },
          { key: 'mesh_consumed_mtr', header: 'Mesh (m)', align: 'right' as const, render: (r: any) => qty(r.mesh_consumed_mtr, 3) },
          { key: 'total_making_cost', header: 'Making Cost', align: 'right' as const, render: (r: any) => <span className="font-semibold">{money(r.total_making_cost)}</span> },
          { key: 'usage_count', header: 'Uses', align: 'right' as const },
          { key: 'qc_status', header: 'QC', render: (r: any) => <Badge tone={r.qc_status === 'PASS' ? 'green' : r.qc_status === 'REJECT' ? 'red' : 'amber'}>{human(r.qc_status)}</Badge> },
          { key: 'status', header: 'Status', render: (r: any) => <Badge tone={ST_TONE[r.status] || 'blue'}>{human(r.status)}</Badge> },
        ]} />
      {open && (
        <Modal open size="lg" onClose={() => setOpen(false)} title="Create Screen (Screen Making)"
          footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} onClick={save}><CheckCircle2 size={13} className="mr-1 inline" />Save Screen</Button></>}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Input label="Screen ID (blank = auto)" value={f.screen_no} onChange={(e) => setF({ ...f, screen_no: e.target.value })} />
            <Select label="Print Design" value={f.design_id} placeholder="— optional —" onChange={(e) => setF({ ...f, design_id: e.target.value })}
              options={(designs.data ?? []).map((d: any) => ({ value: d.id, label: `${d.design_code} · ${d.design_name}` }))} />
            <Input label="Colour" value={f.color_name} onChange={(e) => setF({ ...f, color_name: e.target.value })} />
            <Input label="Special Effect" placeholder="Puff / Foil / Underbase" value={f.special_effect} onChange={(e) => setF({ ...f, special_effect: e.target.value })} />
            <Input label="Mesh count" value={f.mesh_count} onChange={(e) => setF({ ...f, mesh_count: e.target.value })} />
            <Input label="Frame size" value={f.frame_size} onChange={(e) => setF({ ...f, frame_size: e.target.value })} />
            <Select label="Mesh roll (deducts stock)" value={f.mesh_roll_id} placeholder="— none —" onChange={(e) => setF({ ...f, mesh_roll_id: e.target.value })}
              options={(meshRolls.data ?? []).filter((m: any) => num(m.balance_mtr) > 0).map((m: any) => ({ value: m.id, label: `${m.roll_no} · ${m.mesh_count} (${qty(m.balance_mtr, 2)} m)` }))} />
            <Input label="Mesh consumed (MTR)" type="number" value={f.mesh_consumed_mtr} onChange={(e) => setF({ ...f, mesh_consumed_mtr: e.target.value })} />
            <Input label="Chemical cost (₹)" type="number" value={f.chemical_cost} onChange={(e) => setF({ ...f, chemical_cost: e.target.value })} />
            <Input label="Labour cost (₹)" type="number" value={f.labour_cost} onChange={(e) => setF({ ...f, labour_cost: e.target.value })} />
            <Select label="Cost allocation policy" value={f.cost_policy} onChange={(e) => setF({ ...f, cost_policy: e.target.value })}
              options={[{ value: 'FULL_FIRST_JOB', label: 'Full cost to first job' }, { value: 'AMORTIZED', label: 'Amortized across uses' }]} />
            <Input label="Expected uses" type="number" value={f.expected_uses} onChange={(e) => setF({ ...f, expected_uses: e.target.value })} />
            <Select label="QC decision" value={f.qc_status} onChange={(e) => setF({ ...f, qc_status: e.target.value })}
              options={['PASS', 'PENDING', 'REWORK', 'REJECT'].map((x) => ({ value: x, label: human(x) }))} />
            <Input label="Remarks" className="sm:col-span-2" value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} />
          </div>
        </Modal>
      )}
    </Card>
  );
}

function ScreenIssues() {
  const toast = useToast();
  const p = usePerm('PRINTING');
  const list = useGet<any[]>(`${BASE.PRINTING}/screen-issues`);
  const jobs = useGet<any[]>(`${BASE.PRINTING}/jobs`);
  const screens = useGet<any[]>(`${BASE.PRINTING}/screens`);
  const [issueOpen, setIssueOpen] = useState(false);
  const [retRow, setRetRow] = useState<any>(null);
  const [form, setForm] = useState({ job_id: '', screen_id: '', issue_date: today(), remarks: '' });
  const [ret, setRet] = useState({ return_date: today(), return_outcome: 'REUSABLE_CLEAN', reclaim_cost: '0', remarks: '' });
  const [busy, setBusy] = useState(false);

  const issue = async () => {
    setBusy(true);
    try {
      await api.post(`${BASE.PRINTING}/screen-issues`, { job_id: num(form.job_id), screen_id: num(form.screen_id), issue_date: form.issue_date, remarks: form.remarks || null });
      toast('Screen issued to job'); setIssueOpen(false); void list.reload(); void screens.reload();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };

  const doReturn = async () => {
    setBusy(true);
    try {
      await api.post(`${BASE.PRINTING}/screen-issues/${retRow.id}/return`, { return_date: ret.return_date, return_outcome: ret.return_outcome, reclaim_cost: num(ret.reclaim_cost), remarks: ret.remarks || null });
      toast('Screen returned'); setRetRow(null); void list.reload(); void screens.reload();
    } catch (e) { toast(errMsg(e), 'error'); } finally { setBusy(false); }
  };

  return (
    <Card title="Job Screen Issue, Return & Cost Allocation" subtitle="Allocated screen making cost rolls automatically into Printing Job Costing"
      actions={p.store && <Button size="sm" onClick={() => setIssueOpen(true)}><Send size={13} className="mr-1 inline" />Issue screen to job</Button>}>
      <DataTable data={list.data ?? []} loading={list.loading} emptyTitle="No screen issues yet"
        columns={[
          { key: 'issue_no', header: 'Issue no', render: (r: any) => <span className="font-semibold text-brand-700">{r.issue_no}</span> },
          { key: 'job_no', header: 'Job' },
          { key: 'screen_no', header: 'Screen ID', render: (r: any) => `${r.screen_no}${r.color_name ? ` · ${r.color_name}` : ''}` },
          { key: 'issue_date', header: 'Issued', render: (r: any) => fmtDate(r.issue_date) },
          { key: 'allocated_cost', header: 'Allocated Cost', align: 'right' as const, render: (r: any) => money(r.allocated_cost) },
          { key: 'reclaim_cost', header: 'Reclaim Cost', align: 'right' as const, render: (r: any) => money(r.reclaim_cost) },
          { key: 'return_outcome', header: 'Return Outcome', render: (r: any) => r.return_outcome ? human(r.return_outcome) : <Badge tone="amber">With floor</Badge> },
          { key: 'act', header: '', render: (r: any) => !r.return_date && p.store && <Button size="sm" variant="secondary" onClick={() => setRetRow(r)}><RotateCcw size={12} className="mr-1 inline" />Return</Button> },
        ]} />
      {issueOpen && (
        <Modal open onClose={() => setIssueOpen(false)} title="Issue Screen to Printing Job"
          footer={<><Button variant="secondary" onClick={() => setIssueOpen(false)}>Cancel</Button><Button loading={busy} onClick={issue}>Issue Screen</Button></>}>
          <div className="grid gap-3">
            <Select label="Printing Job *" value={form.job_id} placeholder="— select job —" onChange={(e) => setForm({ ...form, job_id: e.target.value })}
              options={(jobs.data ?? []).filter((j: any) => j.status !== 'CANCELLED').map((j: any) => ({ value: j.id, label: `${j.job_no} · ${j.io_no || 'Stock'}` }))} />
            <Select label="Screen (PASS & Available) *" value={form.screen_id} placeholder="— select screen —" onChange={(e) => setForm({ ...form, screen_id: e.target.value })}
              options={(screens.data ?? []).filter((s: any) => s.qc_status === 'PASS' && ['AVAILABLE', 'RETURNED'].includes(s.status)).map((s: any) => ({ value: s.id, label: `${s.screen_no} · ${s.color_name || ''} (${money(s.total_making_cost)})` }))} />
            <Input label="Issue date" type="date" value={form.issue_date} onChange={(e) => setForm({ ...form, issue_date: e.target.value })} />
            <Input label="Remarks" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
          </div>
        </Modal>
      )}
      {retRow && (
        <Modal open onClose={() => setRetRow(null)} title={`Return Screen ${retRow.screen_no}`}
          footer={<><Button variant="secondary" onClick={() => setRetRow(null)}>Cancel</Button><Button loading={busy} onClick={doReturn}>Confirm Return</Button></>}>
          <div className="grid gap-3">
            <Input label="Return date" type="date" value={ret.return_date} onChange={(e) => setRet({ ...ret, return_date: e.target.value })} />
            <Select label="Outcome *" value={ret.return_outcome} onChange={(e) => setRet({ ...ret, return_outcome: e.target.value })}
              options={['REUSABLE_CLEAN', 'NEEDS_CLEANING', 'RECLAIM', 'REPAIR_REMESH', 'DAMAGED'].map((x) => ({ value: x, label: human(x) }))} />
            <Input label="Reclaim / cleaning cost (₹)" type="number" value={ret.reclaim_cost} onChange={(e) => setRet({ ...ret, reclaim_cost: e.target.value })} />
            <Input label="Remarks" value={ret.remarks} onChange={(e) => setRet({ ...ret, remarks: e.target.value })} />
          </div>
        </Modal>
      )}
    </Card>
  );
}
