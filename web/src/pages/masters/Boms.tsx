import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ArrowLeft, Save, Trash2, Layers, FileText, Zap, Sparkles, Grid, Printer, Check } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { http, ApiError } from '../../lib/api';
import { useList, useListState } from '../../hooks/useResource';
import { useLookup, toOptions, useStatuses, toPlainOptions, useStyleSkus } from '../../hooks/useLookup';
import { useToast } from '../../hooks/useToast';
import { DataTable } from '../../components/DataTable';
import {
  PageHeader, SearchInput, Input, Select, Spinner, Badge, StatusBadge, LoadingBlock, ErrorState, useDebounced, Modal, Button
} from '../../components/ui';
import { fmtDate, fmtDecimal, fmtNumber, today, toDateInput, humanize } from '../../lib/format';
import { BomOrderStrip, BomRequirementTable, TYPE_TONE, useOrderInfo } from './BomRequirement';
import { cellsFor, cellsPlanCut, lineRequirement } from '../../lib/bomRequirement';

const MATERIALS = ['FABRIC', 'YARN', 'TRIM', 'ACCESSORY', 'PACKING', 'GENERAL'] as const;

interface BomLine {
  _key: string;
  material_type: 'FABRIC' | 'YARN' | 'TRIM' | 'ACCESSORY' | 'PACKING' | 'GENERAL';
  yarn_id: number | '';
  fabric_id: number | '';
  trim_id: number | '';
  item_description: string;
  /** Free-text spec next to the material (poly bag size, care label text …) — printed on the BOM. */
  specification: string;
  /** Fabric: Dia (Dia master value) and GSM (GSM master value). */
  dia?: string;
  gsm?: number | '';
  /** Yarn: base + count; the base + count yarn variant is resolved by the server on save. */
  yarn_base_id?: number | '';
  yarn_count_id?: number | '';
  /** Fabric / yarn bought grey or dyed — the colour applies only when dyed. */
  dye_type?: '' | 'GREY' | 'DYED';
  material_color_id?: number | '';
  color_id: number | '';
  size_id: number | '';
  consumption_basis: string;
  applicability: string;
  source_type?: 'PURCHASE' | 'PRODUCTION' | 'STOCK' | 'TRANSFER';
  consumption: number | '';
  additional_qty: number | '';
  uom_id: number | '';
  wastage_pct: number | '';
  remarks: string;
}
let seq = 0;
const emptyLine = (type: BomLine['material_type'] = 'TRIM'): BomLine => ({
  _key: `b${++seq}`,
  material_type: type,
  source_type: type === 'FABRIC' ? 'PRODUCTION' : 'PURCHASE',
  yarn_id: '',
  fabric_id: '',
  trim_id: '',
  item_description: '',
  specification: '',
  dia: '',
  gsm: '',
  yarn_base_id: '',
  yarn_count_id: '',
  dye_type: '',
  material_color_id: '',
  color_id: '',
  size_id: '',
  consumption_basis: 'PER_PIECE',
  applicability: 'ALL',
  consumption: '',
  additional_qty: 0,
  uom_id: '',
  wastage_pct: 0,
  remarks: '',
});

interface TrimMatrixModalProps {
  open: boolean;
  line: BomLine | null;
  mode: 'SIZE_WISE' | 'COLOUR_WISE' | 'COLOUR_SIZE_WISE';
  materialName: string;
  sizes: any[];
  colors: any[];
  /** Where the sizes / colours came from — shown when there are none. */
  scopeNote: string;
  onClose: () => void;
  onApply: (newLines: BomLine[]) => void;
}

function TrimMatrixModal({
  open,
  line,
  mode: initialMode,
  materialName,
  sizes,
  colors,
  scopeNote,
  onClose,
  onApply,
}: TrimMatrixModalProps) {
  const [currentMode, setCurrentMode] = useState<'SIZE_WISE' | 'COLOUR_WISE' | 'COLOUR_SIZE_WISE'>(initialMode);
  const [defaultCons, setDefaultCons] = useState<number>(Number(line?.consumption) || 1);
  const [defaultWaste, setDefaultWaste] = useState<number>(Number(line?.wastage_pct) || 2);

  // Only the sizes / colours of the BOM's sales order (or its style's SKUs)
  // are passed in — never the whole master, and never placeholder rows.
  const activeSizes = sizes;
  const activeColors = colors;
  const missing =
    currentMode === 'SIZE_WISE' ? (activeSizes.length ? null : 'sizes')
    : currentMode === 'COLOUR_WISE' ? (activeColors.length ? null : 'colours')
    : (activeSizes.length && activeColors.length ? null : 'sizes / colours');

  const [sizeMap, setSizeMap] = useState<Record<number, { active: boolean; consumption: number; wastage_pct: number; additional_qty: number }>>({});
  const [colorMap, setColorMap] = useState<Record<number, { active: boolean; consumption: number; wastage_pct: number; additional_qty: number }>>({});
  const [gridMap, setGridMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!open || !line) return;
    setCurrentMode(initialMode);
    const baseCons = Number(line.consumption) || 1;
    const baseWaste = Number(line.wastage_pct) || 2;
    setDefaultCons(baseCons);
    setDefaultWaste(baseWaste);

    const sInit: Record<number, any> = {};
    activeSizes.forEach((s: any) => {
      sInit[s.id] = { active: true, consumption: baseCons, wastage_pct: baseWaste, additional_qty: 0 };
    });
    setSizeMap(sInit);

    const cInit: Record<number, any> = {};
    activeColors.forEach((c: any) => {
      cInit[c.id] = { active: true, consumption: baseCons, wastage_pct: baseWaste, additional_qty: 0 };
    });
    setColorMap(cInit);

    const gInit: Record<string, number> = {};
    activeColors.forEach((c: any) => {
      activeSizes.forEach((s: any) => {
        gInit[`${c.id}_${s.id}`] = baseCons;
      });
    });
    setGridMap(gInit);
  }, [open, line, initialMode, activeSizes, activeColors]);

  const handleFillAll = () => {
    if (currentMode === 'SIZE_WISE') {
      setSizeMap((prev) => {
        const copy = { ...prev };
        Object.keys(copy).forEach((k) => {
          copy[Number(k)] = { ...copy[Number(k)], consumption: defaultCons, wastage_pct: defaultWaste };
        });
        return copy;
      });
    } else if (currentMode === 'COLOUR_WISE') {
      setColorMap((prev) => {
        const copy = { ...prev };
        Object.keys(copy).forEach((k) => {
          copy[Number(k)] = { ...copy[Number(k)], consumption: defaultCons, wastage_pct: defaultWaste };
        });
        return copy;
      });
    } else {
      setGridMap((prev) => {
        const copy = { ...prev };
        Object.keys(copy).forEach((k) => {
          copy[k] = defaultCons;
        });
        return copy;
      });
    }
  };

  const handleApply = () => {
    if (!line || missing) return;
    const newLines: BomLine[] = [];

    if (currentMode === 'SIZE_WISE') {
      activeSizes.forEach((s: any) => {
        const row = sizeMap[s.id];
        if (row && row.active && row.consumption > 0) {
          newLines.push({
            ...line,
            _key: `b${++seq}`,
            applicability: 'SIZE_WISE',
            size_id: s.id,
            color_id: '',
            consumption: row.consumption,
            wastage_pct: row.wastage_pct,
            additional_qty: row.additional_qty || 0,
            remarks: `${line.remarks ? `${line.remarks} - ` : ''}Size: ${s.label || s.code}`,
          });
        }
      });
    } else if (currentMode === 'COLOUR_WISE') {
      activeColors.forEach((c: any) => {
        const row = colorMap[c.id];
        if (row && row.active && row.consumption > 0) {
          newLines.push({
            ...line,
            _key: `b${++seq}`,
            applicability: 'COLOUR_WISE',
            color_id: c.id,
            size_id: '',
            consumption: row.consumption,
            wastage_pct: row.wastage_pct,
            additional_qty: row.additional_qty || 0,
            remarks: `${line.remarks ? `${line.remarks} - ` : ''}Colour: ${c.label || c.code}`,
          });
        }
      });
    } else {
      // COLOUR_SIZE_WISE
      activeColors.forEach((c: any) => {
        activeSizes.forEach((s: any) => {
          const val = gridMap[`${c.id}_${s.id}`];
          if (val != null && val > 0) {
            newLines.push({
              ...line,
              _key: `b${++seq}`,
              applicability: 'COLOUR_SIZE_WISE',
              color_id: c.id,
              size_id: s.id,
              consumption: val,
              wastage_pct: defaultWaste,
              additional_qty: 0,
              remarks: `${line.remarks ? `${line.remarks} - ` : ''}${c.label || c.code} / ${s.label || s.code}`,
            });
          }
        });
      });
    }

    if (newLines.length === 0) {
      newLines.push({
        ...line,
        applicability: currentMode,
        consumption: defaultCons,
      });
    }

    onApply(newLines);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Matrix breakdown — ${materialName || 'Component'}`}
      subtitle="Set the consumption per size and / or colour; applying expands this component into per-size / colour BOM lines"
      icon={<Grid size={16} />}
      size="xl"
      footerStart={<>Mode: <strong>{humanize(currentMode)}</strong></>}
      footer={<>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={handleApply} disabled={!!missing} className="inline-flex items-center gap-1.5">
          <Sparkles size={14} />
          <span>Apply Matrix to BOM</span>
        </Button>
      </>}
    >
      <div className="space-y-4">
        {missing && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            No {missing} to break down. {scopeNote}
          </div>
        )}
        {/* Mode Selector & Quick Fill Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-surface-muted rounded-xl border border-surface-border">
          <div className="flex items-center gap-1">
            {[
              { id: 'SIZE_WISE', label: 'Size-wise Breakdown' },
              { id: 'COLOUR_WISE', label: 'Colour-wise Breakdown' },
              { id: 'COLOUR_SIZE_WISE', label: 'Colour × Size Matrix' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setCurrentMode(m.id as any)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  currentMode === m.id
                    ? 'bg-white text-indigo-700 shadow-sm border border-surface-border'
                    : 'text-ink-secondary hover:bg-white/60'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Quick-fill controls */}
          <div className="flex items-center gap-2 text-xs">
            <span className="text-ink-secondary font-medium">Quick Fill:</span>
            <input
              type="number"
              step="0.01"
              value={defaultCons}
              onChange={(e) => setDefaultCons(parseFloat(e.target.value) || 0)}
              className="w-16 text-xs text-right border border-surface-input rounded px-1.5 py-1 bg-white tabular-nums"
              placeholder="Cons"
              title="Default consumption"
            />
            <input
              type="number"
              step="0.5"
              value={defaultWaste}
              onChange={(e) => setDefaultWaste(parseFloat(e.target.value) || 0)}
              className="w-14 text-xs text-right border border-surface-input rounded px-1.5 py-1 bg-white tabular-nums"
              placeholder="Waste %"
              title="Wastage %"
            />
            <button
              type="button"
              onClick={handleFillAll}
              className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold rounded border border-indigo-200 text-xs"
            >
              Fill All
            </button>
          </div>
        </div>

        {/* 1. SIZE-WISE BREAKDOWN */}
        {currentMode === 'SIZE_WISE' && (
          <div className="overflow-x-auto border border-surface-border rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                  <th className="py-2.5 px-3 w-12 text-center">Active</th>
                  <th className="py-2.5 px-3">Garment Size</th>
                  <th className="py-2.5 px-3 w-36 text-right">Consumption / Pc *</th>
                  <th className="py-2.5 px-3 w-28 text-right">Wastage %</th>
                  <th className="py-2.5 px-3 w-28 text-right">Addl Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-divider">
                {activeSizes.map((s: any) => {
                  const r = sizeMap[s.id] || { active: true, consumption: defaultCons, wastage_pct: defaultWaste, additional_qty: 0 };
                  return (
                    <tr key={s.id} className="hover:bg-surface-muted/60">
                      <td className="py-2 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={r.active}
                          onChange={(e) => setSizeMap((p) => ({ ...p, [s.id]: { ...r, active: e.target.checked } }))}
                          className="rounded text-indigo-600"
                        />
                      </td>
                      <td className="py-2 px-3 font-semibold text-ink">
                        <span>{s.label || s.code}</span>
                        {s.code && s.label && s.code !== s.label && (
                          <span className="text-ink-muted font-normal ml-1">({s.code})</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="0.001"
                          disabled={!r.active}
                          value={r.consumption}
                          onChange={(e) =>
                            setSizeMap((p) => ({
                              ...p,
                              [s.id]: { ...r, consumption: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-28 text-xs text-right font-bold text-indigo-700 border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="0.5"
                          disabled={!r.active}
                          value={r.wastage_pct}
                          onChange={(e) =>
                            setSizeMap((p) => ({
                              ...p,
                              [s.id]: { ...r, wastage_pct: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-20 text-xs text-right border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="1"
                          disabled={!r.active}
                          value={r.additional_qty}
                          onChange={(e) =>
                            setSizeMap((p) => ({
                              ...p,
                              [s.id]: { ...r, additional_qty: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-20 text-xs text-right border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 2. COLOUR-WISE BREAKDOWN */}
        {currentMode === 'COLOUR_WISE' && (
          <div className="overflow-x-auto border border-surface-border rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                  <th className="py-2.5 px-3 w-12 text-center">Active</th>
                  <th className="py-2.5 px-3">Garment Colour</th>
                  <th className="py-2.5 px-3 w-36 text-right">Consumption / Pc *</th>
                  <th className="py-2.5 px-3 w-28 text-right">Wastage %</th>
                  <th className="py-2.5 px-3 w-28 text-right">Addl Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-divider">
                {activeColors.map((c: any) => {
                  const r = colorMap[c.id] || { active: true, consumption: defaultCons, wastage_pct: defaultWaste, additional_qty: 0 };
                  return (
                    <tr key={c.id} className="hover:bg-surface-muted/60">
                      <td className="py-2 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={r.active}
                          onChange={(e) => setColorMap((p) => ({ ...p, [c.id]: { ...r, active: e.target.checked } }))}
                          className="rounded text-indigo-600"
                        />
                      </td>
                      <td className="py-2 px-3 font-semibold text-ink">
                        <span>{c.label || c.code}</span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="0.001"
                          disabled={!r.active}
                          value={r.consumption}
                          onChange={(e) =>
                            setColorMap((p) => ({
                              ...p,
                              [c.id]: { ...r, consumption: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-28 text-xs text-right font-bold text-indigo-700 border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="0.5"
                          disabled={!r.active}
                          value={r.wastage_pct}
                          onChange={(e) =>
                            setColorMap((p) => ({
                              ...p,
                              [c.id]: { ...r, wastage_pct: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-20 text-xs text-right border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          step="1"
                          disabled={!r.active}
                          value={r.additional_qty}
                          onChange={(e) =>
                            setColorMap((p) => ({
                              ...p,
                              [c.id]: { ...r, additional_qty: parseFloat(e.target.value) || 0 },
                            }))
                          }
                          className="w-20 text-xs text-right border border-surface-input rounded px-2 py-1"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 3. COLOUR × SIZE 2D MATRIX */}
        {currentMode === 'COLOUR_SIZE_WISE' && (
          <div className="overflow-x-auto border border-surface-border rounded-xl">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                  <th className="py-2.5 px-3 min-w-[140px]">Colour \ Size</th>
                  {activeSizes.map((s: any) => (
                    <th key={s.id} className="py-2.5 px-2 text-center min-w-[90px]">
                      {s.label || s.code}
                    </th>
                  ))}
                  <th className="py-2.5 px-3 text-right w-24">Row Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-divider">
                {activeColors.map((c: any) => {
                  const rowSum = activeSizes.reduce(
                    (acc: number, s: any) => acc + (gridMap[`${c.id}_${s.id}`] || 0),
                    0
                  );
                  return (
                    <tr key={c.id} className="hover:bg-surface-muted/60">
                      <td className="py-2 px-3 font-semibold text-ink bg-surface-muted/30">
                        {c.label || c.code}
                      </td>
                      {activeSizes.map((s: any) => {
                        const val = gridMap[`${c.id}_${s.id}`] ?? 0;
                        return (
                          <td key={s.id} className="py-1.5 px-2 text-center">
                            <input
                              type="number"
                              step="0.01"
                              value={val}
                              onChange={(e) => {
                                const num = parseFloat(e.target.value) || 0;
                                setGridMap((p) => ({ ...p, [`${c.id}_${s.id}`]: num }));
                              }}
                              className="w-20 text-center text-xs font-bold text-indigo-700 border border-surface-input rounded px-1.5 py-1"
                            />
                          </td>
                        );
                      })}
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-ink">
                        {fmtDecimal(rowSum, 2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function BomsPage() {
  const { can } = useAuth();
  const nav = useNavigate();
  const { page, setPage, search, setSearch } = useListState();
  const debounced = useDebounced(search);
  const list = useList<any>('boms', { page, pageSize: 25, q: debounced || undefined });

  return (
    <>
      <PageHeader title="Bill of Materials (BOM)" subtitle="Per-garment CAD auto-consumption & tech pack trim requirements by style"
        actions={can('BOM.CREATE') && (
          <button className="btn-primary" onClick={() => nav('/masters/boms/new')}>
            <Plus size={15} /> New BOM
          </button>)} />

      <SearchInput value={search} onChange={setSearch} placeholder="Search BOM, style or order no…"
        className="mb-3 w-full max-w-sm" />

      <DataTable
        columns={[
          { key: 'bom_no', header: 'BOM no',
            render: (r: any) => <span className="tabular-nums text-small font-medium text-brand-700">{r.bom_no}</span> },
          { key: 'version', header: 'Version', render: (r: any) => `v${r.version}` },
          { key: 'style_code', header: 'Style',
            render: (r: any) => <div><p className="font-medium">{r.style_code}</p>
              <p className="text-caption text-ink-secondary">{r.style_name}</p></div> },
          { key: 'so_no', header: 'Mapped Order',
            render: (r: any) => r.so_no ? (
              <div>
                <span className="inline-flex items-center gap-1 tabular-nums text-small font-semibold text-brand-800 bg-brand-50 px-2 py-0.5 rounded border border-brand-200">
                  {r.so_no}
                </span>
                {r.buyer_po_no && <p className="text-caption text-ink-muted">PO: {r.buyer_po_no}</p>}
              </div>
            ) : (
              <span className="inline-flex items-center text-caption font-medium text-ink-secondary bg-surface-header px-2 py-0.5 rounded border border-surface-border">
                Master (All Orders)
              </span>
            ) },
          { key: 'line_count', header: 'Components', align: 'right',
            render: (r: any) => <Badge tone="blue">{r.line_count}</Badge> },
          { key: 'effective_date', header: 'Effective', render: (r: any) => fmtDate(r.effective_date) },
          { key: 'status_label', header: 'Status', render: (r: any) => <StatusBadge value={r.status_label} /> },
        ]}
        rows={list.data?.data ?? []}
        loading={list.isLoading} error={list.error} onRetry={() => void list.refetch()}
        rowKey={(r) => r.id}
        onRowClick={(r) => nav(`/masters/boms/${r.id}`)}
        pagination={list.data?.pagination} onPage={setPage}
        emptyTitle="No BOMs yet"
        emptyMessage="A BOM drives MRP, costing and material procurement. Create one per style." />
    </>
  );
}

export function BomDetailPage() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();

  const [head, setHead] = useState<Record<string, any>>({ version: 1, effective_date: today(), is_active: 1 });
  const [lines, setLines] = useState<BomLine[]>([emptyLine('FABRIC')]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [syncingCad, setSyncingCad] = useState(false);
  const [cadModalOpen, setCadModalOpen] = useState(false);
  const [cadSourcingPlan, setCadSourcingPlan] = useState<'YARN_PURCHASE' | 'FABRIC_PURCHASE' | 'BOTH'>('YARN_PURCHASE');
  const [cadYarnOverrides, setCadYarnOverrides] = useState<Record<number, number | ''>>({});
  const [activeTab, setActiveTab] = useState<'ALL' | 'FABRIC' | 'YARN' | 'TRIM' | 'ACCESSORY' | 'PACKING' | 'GENERAL'>('ALL');
  const [explodeQty, setExplodeQty] = useState(1);
  const [matrixModal, setMatrixModal] = useState<{
    open: boolean;
    line: BomLine | null;
    mode: 'SIZE_WISE' | 'COLOUR_WISE' | 'COLOUR_SIZE_WISE';
    materialName: string;
  }>({
    open: false,
    line: null,
    mode: 'SIZE_WISE',
    materialName: '',
  });

  const styles = useLookup('styles');
  const salesOrders = useLookup('sales-orders');
  const yarns = useLookup('yarns');
  const fabrics = useLookup('fabrics');
  const trims = useLookup('trims');
  const uoms = useLookup('uoms');
  const gsms = useLookup('gsm');
  const dias = useLookup('dias');
  const yarnCounts = useLookup('yarn-counts');
  const yarnBases = useLookup('yarn-bases');
  const fabricBases = useLookup('fabric-bases');
  const allColors = useLookup('colors');
  // A yarn line is picked as yarn base + count (Yarn master / Yarn Count master); saved lines
  // carry yarn_id — their base / count come from the yarn variant.
  const yarnOf = (l: BomLine) => (yarns.data ?? []).find((y: any) => y.id === Number(l.yarn_id)) as any;
  const yarnBaseOf = (l: BomLine) => l.yarn_base_id || yarnOf(l)?.yarn_base_id || '';
  const yarnCountOf = (l: BomLine) => {
    if (l.yarn_count_id) return l.yarn_count_id;
    const y = yarnOf(l); if (!y) return '';
    if (y.count_id) return y.count_id;
    return (yarnCounts.data ?? []).find((c: any) => String(c.count_value) === String(y.count_value) && String(c.count_type || 'Ne') === String(y.count_type || 'Ne'))?.id ?? '';
  };
  const statuses = useStatuses('BOM');

  const detail = useQuery({
    queryKey: ['boms', 'item', id],
    queryFn: async () => (await http.get<{ data: any }>(`/boms/${id}`)).data,
    enabled: !isNew,
  });

  // Colours / sizes a line may use: only those on the BOM's sales order (for
  // its style); a master BOM (no SO) uses the style's own SKUs. The full
  // colour / size masters are never offered.
  const soId = head.so_id ? Number(head.so_id) : null;
  const styleId = head.style_id ? Number(head.style_id) : null;
  const soScope = useQuery({
    queryKey: ['lookup', 'so-size-colors', soId, styleId],
    queryFn: async () => (await http.get<{ data: { colors: any[]; sizes: any[] } }>(
      `/lookups/so-size-colors/${soId}${styleId ? `?style_id=${styleId}` : ''}`)).data,
    enabled: !!soId,
    staleTime: 60 * 1000,
  });
  const styleSkus = useStyleSkus(!soId ? styleId : null);
  const scope = useMemo(() => {
    if (soId) {
      return {
        colors: soScope.data?.colors ?? [],
        sizes: soScope.data?.sizes ?? [],
        note: 'Only the colours and sizes entered on the selected sales order (for this style) are offered — add them to the order first.',
      };
    }
    if (styleId) {
      const all = styleSkus.data ?? [];
      const colors = [...new Map(all.map((k) => [k.color_id, { id: k.color_id, label: k.color_name, hex_value: k.hex_value }])).values()]
        .sort((a, b) => a.label.localeCompare(b.label));
      const sizes = [...new Map(all.map((k) => [k.size_id, { id: k.size_id, code: k.size_code, label: k.size_label || k.size_code, sort_order: k.sort_order }])).values()]
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      return { colors, sizes, note: 'Master BOM: the colours and sizes of the style\'s SKUs are offered — generate SKUs on the style first.' };
    }
    return { colors: [] as any[], sizes: [] as any[], note: 'Select a style (and optionally a sales order) first.' };
  }, [soId, styleId, soScope.data, styleSkus.data]);
  // Job strip + one-line-per-material requirement grid (needs the order's colour × size cells)
  const orderInfo = useOrderInfo(soId, styleId);
  const materialName = (l: any) => {
    if (l.material_type === 'YARN') {
      const y = yarnOf(l);
      const base = (yarnBases.data ?? []).find((b: any) => b.id === Number(yarnBaseOf(l)))?.label;
      const cnt = (yarnCounts.data ?? []).find((c: any) => c.id === Number(yarnCountOf(l)))?.label;
      return (l.yarn_base_id || !y) && base ? [base, cnt].filter(Boolean).join(' ') : y?.label || base || '—';
    }
    const src = l.material_type === 'FABRIC' ? fabrics.data : trims.data;
    const mid = l.material_type === 'YARN' ? l.yarn_id : l.material_type === 'FABRIC' ? l.fabric_id : l.trim_id;
    return (src ?? []).find((x: any) => x.id === Number(mid))?.label || l.item_description || '—';
  };
  const uomCode = (id: unknown) => (uoms.data ?? []).find((u: any) => u.id === Number(id))?.code ?? '';

  // Labels for colours / sizes already saved on lines but no longer on the
  // order, so an existing BOM still shows what it holds.
  const savedLabels = useMemo(() => {
    const colors = new Map<number, string>();
    const sizes = new Map<number, string>();
    for (const l of detail.data?.lines ?? []) {
      if (l.color_id) colors.set(Number(l.color_id), l.color_name ?? `#${l.color_id}`);
      if (l.size_id) sizes.set(Number(l.size_id), l.size_code ?? `#${l.size_id}`);
    }
    return { colors, sizes };
  }, [detail.data]);

  // Query latest approved CAD requirement for this Style
  const { data: latestCad, refetch: refetchCad } = useQuery({
    queryKey: ['bom-latest-cad', head.style_id, id],
    queryFn: async () => {
      if (!head.style_id) return null;
      // bom_id: the preview takes this BOM's yarn for fabrics whose master has no yarn (as the sync does)
      const res = await http.get<{ data: any }>(`/boms/latest-cad/${head.style_id}`, !isNew && id ? { bom_id: id } : undefined);
      return res.data;
    },
    enabled: Boolean(head.style_id),
  });

  useEffect(() => {
    if (!detail.data) return;
    const d = detail.data;
    setHead({ ...d, so_id: d.so_id ?? '', effective_date: toDateInput(d.effective_date) });
    setLines((d.lines ?? []).map((l: any) => ({
      _key: `b${++seq}`,
      material_type: l.material_type || 'TRIM',
      yarn_id: l.yarn_id ?? '',
      fabric_id: l.fabric_id ?? '',
      trim_id: l.trim_id ?? '',
      item_description: l.item_description ?? '',
      specification: l.specification ?? '',
      dia: l.dia ?? '',
      gsm: l.gsm ?? '',
      yarn_base_id: l.yarn_base_id ?? '',
      yarn_count_id: l.yarn_count_id ?? '',
      dye_type: l.dye_type ?? '',
      material_color_id: l.material_color_id ?? '',
      color_id: l.color_id ?? '',
      size_id: l.size_id ?? '',
      consumption_basis: l.consumption_basis || 'PER_PIECE',
      applicability: l.applicability || 'ALL',
      source_type: l.source_type || (l.material_type === 'FABRIC' ? 'PRODUCTION' : 'PURCHASE'),
      consumption: Number(l.consumption),
      additional_qty: Number(l.additional_qty ?? 0),
      uom_id: l.uom_id,
      wastage_pct: Number(l.wastage_pct ?? 0),
      remarks: l.remarks ?? '',
    })));
  }, [detail.data]);

  const editable = isNew ? can('BOM.CREATE') : can('BOM.UPDATE');

  // Handle Sync CAD Auto-Consumption (Job-Wise Material Sourcing)
  const handleSyncCad = () => {
    if (!latestCad?.has_approved_cad) {
      toast('No approved CAD consumption found for this style', 'warning');
      return;
    }
    setCadYarnOverrides({});
    setCadModalOpen(true);
  };

  const buildEffectiveCad = () => {
    const pv = latestCad?.bom_preview;
    if (!pv) return null;
    const fabTotals = new Map<number, { fabric_id: number; name: string; default_yarn_id: number | null; total_kg: number }>();
    for (const l of pv.lines ?? []) {
      if (l.material_type !== 'FABRIC' || l.uom !== 'KG' || !l.fabric_id) continue;
      const fid = Number(l.fabric_id);
      const cur = fabTotals.get(fid) ?? { fabric_id: fid, name: l.name, default_yarn_id: l.default_yarn_id ? Number(l.default_yarn_id) : null, total_kg: 0 };
      cur.total_kg = Math.round((cur.total_kg + Number(l.total_kg || 0)) * 1000) / 1000;
      fabTotals.set(fid, cur);
    }
    const fabGroups = Array.from(fabTotals.values());
    const fabricLines = (pv.lines ?? []).filter((l: any) => l.material_type === 'FABRIC');
    const collarLines = (pv.lines ?? []).filter((l: any) => l.material_type === 'YARN' && String(l.name || '').includes('collar / cuff'));
    const yarnMap = new Map<number, number>();
    const missingYarns: string[] = [];
    if (cadSourcingPlan !== 'FABRIC_PURCHASE') {
      for (const f of fabGroups) {
        const yid = Number(cadYarnOverrides[f.fabric_id]) || Number(f.default_yarn_id) || 0;
        if (!yid) {
          missingYarns.push(`Select a yarn for "${f.name}" above (or choose Direct Fabric Purchase)`);
        } else {
          yarnMap.set(yid, (yarnMap.get(yid) ?? 0) + f.total_kg);
        }
      }
    }
    const yarnLines: any[] = [];
    if (cadSourcingPlan !== 'FABRIC_PURCHASE') {
      for (const [yid, fabKg] of yarnMap.entries()) {
        const kg = Math.round(fabKg * 1.05 * 1000) / 1000;
        const yObj = (yarns.data ?? []).find((y: any) => Number(y.id) === yid) as any;
        yarnLines.push({
          material_type: 'YARN',
          fabric_id: null,
          yarn_id: yid,
          name: yObj?.label || `Yarn #${yid}`,
          dia: null,
          gsm: null,
          uom: 'KG',
          color_id: null,
          color_name: null,
          total_kg: kg,
          consumption: pv.plan_cut_pcs > 0 ? Math.round((kg / pv.plan_cut_pcs) * 100000) / 100000 : 0,
          remarks: `CAD ${pv.req_no} ${pv.cad_version}: ${Math.round(fabKg * 1000) / 1000} KG fabric + 5% knitting loss = ${kg} KG ÷ ${pv.plan_cut_pcs} ${pv.pcs_source}`,
        });
      }
      yarnLines.push(...collarLines);
    }
    const baseProblems = (pv.problems ?? []).filter((x: string) => !x.includes('has no yarn'));
    const problems = [...baseProblems, ...missingYarns];
    const yarn_kg = Math.round(yarnLines.reduce((a, l) => a + Number(l.total_kg || 0), 0) * 1000) / 1000;
    return { pv, fabGroups, lines: [...fabricLines, ...yarnLines], problems, yarn_kg };
  };

  const executeCadSync = async () => {
    setSyncingCad(true);
    try {
      const eff = buildEffectiveCad();
      const yarnOverrides: Record<number, number> = {};
      for (const [k, v] of Object.entries(cadYarnOverrides)) {
        if (Number(k) > 0 && Number(v) > 0) yarnOverrides[Number(k)] = Number(v);
      }
      if (!isNew && id) {
        // Backend auto-sync route with sourcing mode & per-job yarn overrides
        const res = await http.post<{ message: string; data?: any }>(`/boms/${id}/sync-cad`, {
          sourcing_mode: cadSourcingPlan,
          yarn_overrides: yarnOverrides,
        });
        toast((res as any)?.message || (res as any)?.data?.message || 'CAD Auto-Consumption synced successfully!', 'success');
        void qc.invalidateQueries({ queryKey: ['boms', 'item', id] });
        void refetchCad();
      } else {
        // In-memory sync for new BOM — the same lines the server writes (one per CAD fabric + yarn, CAD kg ÷ plan-cut pcs)
        if (!eff?.lines?.length) { toast('The CAD has no fabric to bring over', 'warning'); return; }
        if (eff.problems?.length) { toast(eff.problems.join('; '), 'error'); return; }
        const kgUom = (uoms.data ?? []).find((u: any) => u.code === 'KG')?.id || 5;
        const mtrUom = (uoms.data ?? []).find((u: any) => ['MTR', 'MTRS'].includes(String(u.code)))?.id || kgUom;
        // Keep non-fabric/yarn lines (Trims) and fabric / yarn lines added by hand
        // (blank starter rows with no material are dropped)
        const otherLines = lines.filter((l) => (!['FABRIC', 'YARN'].includes(l.material_type) || !String(l.remarks || '').startsWith('CAD'))
          && (l.fabric_id || l.yarn_id || l.trim_id || l.item_description || yarnBaseOf(l)));
        const newLines: BomLine[] = eff.lines
          .filter((l: any) => l.material_type === 'FABRIC' || cadSourcingPlan !== 'FABRIC_PURCHASE')
          .map((l: any) => ({
            _key: `b${++seq}`,
            material_type: l.material_type,
            source_type: l.material_type === 'YARN' ? 'PURCHASE' : cadSourcingPlan === 'YARN_PURCHASE' ? 'PRODUCTION' : 'PURCHASE',
            fabric_id: l.fabric_id ?? '',
            yarn_id: l.yarn_id ?? '',
            dia: l.dia ?? '',
            gsm: l.gsm ?? '',
            trim_id: '',
            item_description: '',
            specification: '',
            color_id: l.color_id ?? '',
            size_id: '',
            consumption_basis: 'PER_PIECE',
            applicability: l.color_id ? 'COLOUR_WISE' : 'ALL',
            consumption: l.consumption,
            additional_qty: 0,
            uom_id: l.uom === 'MTR' ? mtrUom : kgUom,
            wastage_pct: 0,
            remarks: l.remarks,
          }));
        setLines([...newLines, ...otherLines]);
        toast(`CAD Auto-Consumption applied [${cadSourcingPlan}]!`, 'success');
      }
      setCadModalOpen(false);
    } catch (e) {
      toast((e as any).message || 'Failed to sync CAD consumption', 'error');
    } finally {
      setSyncingCad(false);
    }
  };

  const handleApprove = async () => {
    if (!id || isNew) return;
    try {
      await http.post(`/boms/${id}/approve`);
      toast('BOM approved successfully! Version marked active.', 'success');
      void qc.invalidateQueries({ queryKey: ['boms'] });
    } catch (e) {
      toast((e as any).message || 'Failed to approve BOM', 'error');
    }
  };

  const handleCreateRevision = async () => {
    if (!id || isNew) return;
    try {
      const res = await http.post<{ data: any }>(`/boms/${id}/revision`);
      toast(`Created revision v${res.data.version} — previous version preserved!`, 'success');
      void qc.invalidateQueries({ queryKey: ['boms'] });
      nav(`/masters/boms/${res.data.id}`);
    } catch (e) {
      toast((e as any).message || 'Failed to create revision', 'error');
    }
  };

  // Rate lookup so builder can price the BOM live: the server's costing rate (standard rate → latest accepted
  // purchase quotation → latest PO), falling back to the master's standard rate while that loads
  const matKey = (l: BomLine) => (l.material_type === 'YARN' ? (l.yarn_id ? `YARN:${l.yarn_id}` : '')
    : l.material_type === 'FABRIC' ? (l.fabric_id ? `FABRIC:${l.fabric_id}` : '') : (l.trim_id ? `TRIM:${l.trim_id}` : ''));
  const rateIds = (t: string) => [...new Set(lines.map(matKey).filter((k) => k.startsWith(`${t}:`)).map((k) => k.split(':')[1]))].join(',');
  const rateQs = `yarn_ids=${rateIds('YARN')}&fabric_ids=${rateIds('FABRIC')}&trim_ids=${rateIds('TRIM')}`;
  const matRates = useQuery({
    queryKey: ['bom-material-rates', rateQs],
    queryFn: async () => (await http.get<{ data: Record<string, { rate: number; source: string; ref: string | null }> }>(`/boms/material-rates?${rateQs}`)).data ?? {},
    staleTime: 60_000,
  });
  const rateInfo = (l: BomLine) => matRates.data?.[matKey(l)];
  const rateOf = (l: BomLine): number => {
    const r = rateInfo(l);
    if (r && r.rate > 0) return Number(r.rate) || 0;
    const src = l.material_type === 'YARN' ? (yarns.data ?? yarnBases.data)
              : l.material_type === 'FABRIC' ? (fabrics.data ?? fabricBases.data) : trims.data;
    const mid = l.material_type === 'YARN' ? (l.yarn_id || l.yarn_base_id)
              : l.material_type === 'FABRIC' ? (l.fabric_id || (l as any).fabric_base_id) : l.trim_id;
    let found = (src ?? []).find((x: any) => x.id === Number(mid));
    if (!found && l.material_type === 'YARN' && l.yarn_base_id) {
      found = (yarnBases.data ?? []).find((x: any) => x.id === Number(l.yarn_base_id));
    }
    return Number(found?.std_rate ?? 0);
  };
  const rateTitle = (l: BomLine) => {
    const r = rateInfo(l); const rate = rateOf(l);
    if (!(rate > 0)) return l.material_type === 'YARN' && !l.yarn_id ? 'Save the BOM to resolve the yarn count, then it is priced'
      : `No rate for this ${l.material_type.toLowerCase()} — set its standard rate in the ${l.material_type === 'YARN' ? 'Yarns master (this count)' : l.material_type === 'FABRIC' ? 'Fabrics master' : 'Trims master'}, or accept a purchase quotation for it`;
    return `₹${fmtDecimal(rate, 4)} / unit — ${r?.source === 'QUOTATION' ? `latest accepted quotation ${r.ref}` : r?.source === 'PO' ? `latest PO ${r.ref}` : 'standard rate'}`;
  };

  /*
   * Material cost per garment — the same rules as the requirement grid / MRP:
   *   a line costs (requirement for the garments it covers) × rate, where the requirement follows its
   *   basis (per piece, ÷ 12 per dozen, a FIXED qty for the whole order) + wastage % + additional qty;
   *   a size / colour line covers only its share of the order (job: plan-cut PCS of its cells; master
   *   BOM: 1 ÷ the style's sizes / colours). Fixed / additional qty are spread over the order PCS.
   */
  const orderCells = orderInfo.data?.cells ?? null;
  const orderPcs = orderInfo.data?.totals?.plan_cut ?? 0;
  const costPcs = orderCells && orderPcs > 0 ? orderPcs : Math.max(1, Number(explodeQty) || 1);
  const lineShare = (l: BomLine) => {
    if (orderCells && orderPcs > 0) return cellsPlanCut(cellsFor(l, orderCells)) / orderPcs;
    let share = 1;
    if (l.size_id) share /= Math.max(1, scope.sizes.length);
    if (l.color_id) share /= Math.max(1, scope.colors.length);
    return share;
  };
  /** Cost of a line for `pcs` garments of the style. */
  const lineCostFor = (l: BomLine, pcs: number) => {
    // If Fabric is PRODUCTION (Knitted in-house from Yarn), its raw material purchase cost
    // is already captured by the YARN line! Omit fabric purchase rate to prevent double-costing.
    if (l.material_type === 'FABRIC' && (l.source_type || 'PRODUCTION') === 'PRODUCTION') {
      return 0;
    }
    return lineRequirement(l, pcs * lineShare(l)).required * rateOf(l);
  };
  const lineCostPerGmt = (l: BomLine) => lineCostFor(l, costPcs) / costPcs;
  const costPerGarment = useMemo(() => lines.reduce((sum, l) => sum + lineCostPerGmt(l), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, yarns.data, fabrics.data, trims.data, orderInfo.data, explodeQty, scope, matRates.data]);
  const explodeTotal = useMemo(() => lines.reduce((sum, l) => sum + lineCostFor(l, Math.max(0, Number(explodeQty) || 0)), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, yarns.data, fabrics.data, trims.data, orderInfo.data, explodeQty, scope, matRates.data]);
  // explode for the job's plan-cut quantity by default
  useEffect(() => {
    if (orderPcs > 0) {
      setExplodeQty(orderPcs);
    } else if (orderInfo.data?.totals?.qty && orderInfo.data.totals.qty > 0) {
      setExplodeQty(orderInfo.data.totals.qty);
    } else if ((orderInfo.data as any)?.so_order_qty && (orderInfo.data as any).so_order_qty > 0) {
      setExplodeQty((orderInfo.data as any).so_order_qty);
    }
  }, [orderPcs, orderInfo.data?.totals?.qty, (orderInfo.data as any)?.so_order_qty]);

  const setLine = (key: string, patch: Partial<BomLine>) =>
    setLines((s) => s.map((l) => (l._key === key ? { ...l, ...patch } : l)));

  const filteredLines = useMemo(() => {
    if (activeTab === 'ALL') return lines;
    return lines.filter((l) => l.material_type === activeTab);
  }, [lines, activeTab]);

  const counts = useMemo(() => ({
    all: lines.length,
    fabric: lines.filter((l) => l.material_type === 'FABRIC').length,
    yarn: lines.filter((l) => l.material_type === 'YARN').length,
    trim: lines.filter((l) => l.material_type === 'TRIM').length,
    accessory: lines.filter((l) => l.material_type === 'ACCESSORY').length,
    packing: lines.filter((l) => l.material_type === 'PACKING').length,
    general: lines.filter((l) => l.material_type === 'GENERAL').length,
  }), [lines]);

  const save = async (asDraft = false) => {
    setErrors({}); setSaving(true);
    try {
      const body = {
        style_id: head.style_id,
        so_id: head.so_id ? Number(head.so_id) : null,
        bom_no: head.bom_no || undefined,
        version: head.version || 1,
        effective_date: head.effective_date || null,
        status_id: head.status_id || null,
        approval_state: head.approval_state || (asDraft ? 'DRAFT' : 'SUBMITTED'),
        remarks: head.remarks || null,
        is_active: asDraft ? 0 : (head.is_active ?? 1),
        lines: lines.filter((l) => l.consumption && (l.yarn_id || yarnBaseOf(l) || l.fabric_id || l.trim_id || l.item_description)).map((l) => ({
          material_type: l.material_type,
          yarn_id: l.material_type === 'YARN' && l.yarn_id ? Number(l.yarn_id) : null,
          ...(l.material_type === 'YARN' && yarnBaseOf(l) && yarnCountOf(l)
            ? { yarn_base_id: Number(yarnBaseOf(l)), yarn_count_id: Number(yarnCountOf(l)) } : {}),
          dia: l.material_type === 'FABRIC' ? (l.dia || null) : null,
          gsm: l.material_type === 'FABRIC' && l.gsm ? Number(l.gsm) : null,
          dye_type: ['FABRIC', 'YARN'].includes(l.material_type) && l.dye_type ? l.dye_type : null,
          material_color_id: l.dye_type === 'DYED' && l.material_color_id ? Number(l.material_color_id) : null,
          fabric_id: l.material_type === 'FABRIC' ? Number(l.fabric_id) : null,
          trim_id: ['TRIM','ACCESSORY','PACKING','GENERAL'].includes(l.material_type) && l.trim_id ? Number(l.trim_id) : null,
          item_description: l.item_description || null,
          specification: l.specification.trim() || null,
          color_id: l.color_id ? Number(l.color_id) : null,
          size_id: l.size_id ? Number(l.size_id) : null,
          consumption_basis: l.consumption_basis || 'PER_PIECE',
          applicability: l.applicability || 'ALL',
          source_type: l.source_type || (l.material_type === 'FABRIC' ? 'PRODUCTION' : 'PURCHASE'),
          consumption: Number(l.consumption),
          additional_qty: Number(l.additional_qty) || 0,
          uom_id: Number(l.uom_id),
          wastage_pct: Number(l.wastage_pct) || 0,
          remarks: l.remarks || null,
        })),
      };
      if (!asDraft && !body.lines.length) { toast('Add at least one component line', 'error'); setSaving(false); return; }

      const res = isNew
        ? await http.post<{ data: any }>('/boms', body)
        : await http.put<{ data: any }>(`/boms/${id}`, body);
      toast(asDraft ? 'BOM saved as Draft — resume anytime' : `BOM ${isNew ? 'created' : 'updated'} successfully`);
      void qc.invalidateQueries({ queryKey: ['boms'] });
      if (isNew) nav(`/masters/boms/${res.data.id}`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError) { setErrors(e.fieldErrors); toast(e.message, 'error'); }
    } finally { setSaving(false); }
  };

  if (!isNew && detail.isLoading) return <div className="card"><LoadingBlock rows={8} /></div>;
  if (!isNew && detail.error) return <div className="card"><ErrorState error={detail.error} onRetry={() => void detail.refetch()} /></div>;

  return (
    <>
      <PageHeader
        breadcrumb={['Master Data', 'Bill of Materials']}
        title={isNew ? 'New BOM' : `${detail.data?.bom_no ?? 'BOM'} (v${head.version || 1})`}
        subtitle={isNew ? 'Define per-garment material consumption (Yarn, Fabric, Trims, Accessories, Packing, General)'
          : `${detail.data?.style_code ?? ''} — ${detail.data?.style_name ?? ''}${detail.data?.so_no ? ` (Order: ${detail.data.so_no})` : ' (Master)'}`}
        actions={<>
          <button className="btn-secondary" onClick={() => nav('/masters/boms')}>
            <ArrowLeft size={15} /> Back
          </button>
          {!isNew && id && (
            <button className="btn-secondary" onClick={() => nav(`/masters/boms/${id}/print`)}
              title="Print the saved BOM (save changes first)">
              <Printer size={15} /> Print
            </button>
          )}
          {!isNew && head.approval_state === 'APPROVED' && (
            <button className="btn-secondary text-indigo-700 bg-indigo-50 border-indigo-200 hover:bg-indigo-100" onClick={handleCreateRevision}>
              <Sparkles size={14} /> Create Revision v{(Number(head.version) || 1) + 1}
            </button>
          )}
          {!isNew && head.approval_state !== 'APPROVED' && (
            <button className="btn-secondary text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100" onClick={handleApprove}>
              <Zap size={14} /> Approve BOM
            </button>
          )}
          {editable && isNew && (
            <button className="btn-secondary" onClick={() => void save(true)} disabled={saving}>
              {saving ? <Spinner size={15} /> : <FileText size={15} />} Save as Draft
            </button>
          )}
          {editable && (
            <button className="btn-primary" onClick={() => void save()} disabled={saving}>
              {saving ? <Spinner size={15} /> : <Save size={15} />}
              {isNew ? 'Create BOM' : !head.is_active ? 'Activate BOM' : 'Save BOM'}
            </button>
          )}
        </>} />

      {/* CAD Auto-Consumption Banner (Clip 4 Requirement) */}
      {head.style_id && (
        <div className={`mb-4 rounded-xl border p-4 shadow-xs transition-all ${
          latestCad?.has_approved_cad
            ? 'border-emerald-200 bg-gradient-to-r from-emerald-50/90 via-white to-emerald-50/40 text-emerald-950'
            : 'border-surface-border bg-surface-muted/70 text-ink'
        }`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className={`p-2 rounded-lg mt-0.5 ${
                latestCad?.has_approved_cad ? 'bg-emerald-100 text-emerald-700' : 'bg-surface-border text-ink-secondary'
              }`}>
                <Zap size={17} />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider">
                    CAD Auto-Consumption Integration
                  </h4>
                  {latestCad?.has_approved_cad ? (
                    <span className="bg-emerald-100 text-emerald-800 text-caption font-bold px-2 py-0.5 rounded border border-emerald-300">
                      Approved Marker: {latestCad.marker_name || 'CAD-MKR'} ({latestCad.efficiency_pct}% Eff)
                    </span>
                  ) : (
                    <span className="bg-surface-border text-ink text-caption font-medium px-2 py-0.5 rounded">
                      No Approved CAD Requirement
                    </span>
                  )}
                </div>
                <p className="text-small mt-0.5 text-ink-secondary">
                  {latestCad?.has_approved_cad
                    ? `Per Garment Fabric: ${fmtDecimal(latestCad.fabric_consumption_per_pc, 4)} kg | Derived Yarn: ${fmtDecimal(latestCad.yarn_req_per_pc, 4)} kg.`
                    : 'Once CAD marker consumption is approved in CAD module, Yarn and Fabric will automatically link to this BOM.'}
                </p>
              </div>
            </div>

            {latestCad?.has_approved_cad && editable && (
              <button
                type="button"
                onClick={handleSyncCad}
                disabled={syncingCad}
                className="btn-primary text-xs py-1.5 px-3.5 flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 border-emerald-600 shadow-sm shrink-0"
              >
                {syncingCad ? <Spinner size={13} /> : <Sparkles size={13} />}
                <span>Sync CAD Auto-Consumption</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* BOM Header Card */}
      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-6">
          <Input label="BOM no" hint={isNew ? 'Blank to auto-generate' : undefined}
            value={head.bom_no ?? ''} disabled={!editable}
            onChange={(e) => setHead((s) => ({ ...s, bom_no: e.target.value }))} error={errors.bom_no} />
          <Input label="Version" type="number" value={head.version ?? 1} disabled={!editable}
            onChange={(e) => setHead((s) => ({ ...s, version: e.target.value }))} />
          <Select label="Style" required options={toOptions(styles.data)} placeholder="— Select style —"
            value={head.style_id ?? ''} disabled={!editable}
            onChange={(e) => setHead((s) => ({ ...s, style_id: e.target.value }))} error={errors.style_id} />
          <Select
            label="Sales order (optional)"
            options={toOptions(salesOrders.data)}
            placeholder="— Master (All Orders) —"
            value={head.so_id ?? ''}
            disabled={!editable}
            hint="Blank = Master for all orders · picking the job fills its style"
            onChange={(e) => {
              const so = (salesOrders.data ?? []).find((x: any) => String(x.id) === e.target.value);
              setHead((s) => ({ ...s, so_id: e.target.value, ...(so?.style_id && !s.style_id ? { style_id: String(so.style_id) } : {}) }));
            }}
          />
          <Input label="Effective date" type="date" value={head.effective_date ?? ''} disabled={!editable}
            onChange={(e) => setHead((s) => ({ ...s, effective_date: e.target.value }))} />
          <Select label="Status" options={toPlainOptions(statuses.data)} placeholder="— Select —"
            value={head.status_id ?? ''} disabled={!editable}
            onChange={(e) => setHead((s) => ({ ...s, status_id: e.target.value }))} />
        </div>
      </div>

      {orderInfo.data && <BomOrderStrip info={orderInfo.data} />}

      {/* Components Section with Tabs & Tech Pack Trim Support */}
      <div className="card mb-4 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-surface-border px-4 py-3 gap-2">
          <div className="flex items-center gap-2">
            <Layers size={15} className="text-brand-600" />
            <h3 className="text-body-lg font-semibold text-ink">Components & Tech Pack Materials</h3>
            <span className="text-small text-ink-secondary">· consumption per garment</span>
          </div>

          {/* Component Tabs */}
          <div className="flex flex-wrap items-center gap-1 bg-surface-header p-0.5 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('ALL')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'ALL' ? 'bg-white shadow-xs text-brand-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              All ({counts.all})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('FABRIC')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'FABRIC' ? 'bg-white shadow-xs text-emerald-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Fabric ({counts.fabric})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('YARN')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'YARN' ? 'bg-white shadow-xs text-amber-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Yarn ({counts.yarn})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('TRIM')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'TRIM' ? 'bg-white shadow-xs text-indigo-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Trims ({counts.trim})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ACCESSORY')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'ACCESSORY' ? 'bg-white shadow-xs text-purple-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Accessories ({counts.accessory})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('PACKING')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'PACKING' ? 'bg-white shadow-xs text-sky-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Packing ({counts.packing})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('GENERAL')}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                activeTab === 'GENERAL' ? 'bg-white shadow-xs text-teal-700 font-bold' : 'text-ink-secondary hover:text-ink'
              }`}
            >
              General ({counts.general})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1880px] text-xs">
            <thead><tr>
              <th className="th min-w-[95px]">Type</th>
              <th className="th min-w-[150px]">Source Plan</th>
              <th className="th min-w-[270px]">Material / Description</th>
              <th className="th min-w-[170px]">Specification</th>
              <th className="th min-w-[95px]">Dia / Count</th>
              <th className="th min-w-[90px]">GSM</th>
              <th className="th min-w-[115px]">Cora / Raw / Dyed</th>
              <th className="th min-w-[120px]">Dyed colour</th>
              <th className="th min-w-[110px]">Applicability</th>
              <th className="th min-w-[110px]">Colour</th>
              <th className="th min-w-[100px]">Size</th>
              <th className="th min-w-[105px]">Basis</th>
              <th className="th min-w-[90px] text-right">Cons/pc</th>
              <th className="th min-w-[80px] text-right">Addl Qty</th>
              <th className="th min-w-[75px]">UOM</th>
              <th className="th min-w-[75px] text-right">Waste %</th>
              <th className="th min-w-[95px] text-right">Cost/gmt</th>
              {editable && <th className="th w-10" />}
            </tr></thead>
            <tbody>
              {filteredLines.map((l) => {
                const rate = rateOf(l);
                const lineCost = lineCostPerGmt(l);
                const isGeneralOrPacking = ['ACCESSORY', 'PACKING', 'GENERAL'].includes(l.material_type);
                const isYarnLine = l.material_type === 'YARN';
                const matOptions = isYarnLine ? toOptions(yarnBases.data)
                                 : l.material_type === 'FABRIC' ? toOptions(fabrics.data)
                                 : toOptions(trims.data);
                // A saved yarn without a yarn base (old data) stays selectable as itself
                const orphanYarn = isYarnLine && l.yarn_id && !yarnBaseOf(l) ? yarnOf(l) : null;
                const matValue = isYarnLine ? (yarnBaseOf(l) || (orphanYarn ? `y:${l.yarn_id}` : ''))
                               : l.material_type === 'FABRIC' ? l.fabric_id : l.trim_id;
                const fabricOrYarn = l.material_type === 'FABRIC' || isYarnLine;
                const tone = TYPE_TONE[l.material_type] ?? TYPE_TONE.GENERAL;
                return (
                  <tr key={l._key} className={`${tone.row} hover:brightness-[0.98]`}>
                    <td className={`td border-l-4 p-1.5 ${tone.bar}`}>
                      <select className={`input py-1 text-caption font-bold ${tone.badge}`} value={l.material_type} disabled={!editable}
                        onChange={(e) => setLine(l._key, {
                          material_type: e.target.value as BomLine['material_type'],
                          source_type: e.target.value === 'FABRIC' ? 'PRODUCTION' : 'PURCHASE',
                          yarn_id: '', fabric_id: '', trim_id: '', item_description: '',
                          yarn_base_id: '', yarn_count_id: '', dia: '', gsm: '', dye_type: '', material_color_id: '',
                        })}>
                        {MATERIALS.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </td>
                    <td className="td p-1.5">
                      <select
                        className={`input py-1 text-caption font-bold ${
                          l.source_type === 'PRODUCTION' ? 'bg-indigo-100 text-indigo-850 border-indigo-300' :
                          l.source_type === 'STOCK' ? 'bg-amber-100 text-amber-850 border-amber-300' :
                          l.source_type === 'TRANSFER' ? 'bg-cyan-100 text-cyan-850 border-cyan-300' :
                          'bg-emerald-100 text-emerald-850 border-emerald-300'
                        }`}
                        value={l.source_type || (l.material_type === 'FABRIC' ? 'PRODUCTION' : 'PURCHASE')}
                        disabled={!editable}
                        onChange={(e) => setLine(l._key, { source_type: e.target.value as any })}
                      >
                        {l.material_type === 'FABRIC' ? (
                          <>
                            <option value="PRODUCTION">⚙️ Knitting / Production (In-House & Job Work DC)</option>
                            <option value="PURCHASE">🛒 Direct Purchase</option>
                            <option value="STOCK">📦 Stock Roll</option>
                          </>
                        ) : l.material_type === 'YARN' ? (
                          <>
                            <option value="PURCHASE">🛒 Purchase Yarn</option>
                            <option value="STOCK">📦 Stock Yarn</option>
                            <option value="TRANSFER">🔄 Transfer</option>
                          </>
                        ) : (
                          <>
                            <option value="PURCHASE">🛒 Purchase</option>
                            <option value="STOCK">📦 Stock</option>
                          </>
                        )}
                      </select>
                    </td>
                    <td className="td p-1.5">
                      {isGeneralOrPacking && !l.trim_id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            className="input py-1 text-small"
                            placeholder="e.g. Polybag, Carton, Tape..."
                            value={l.item_description || ''}
                            disabled={!editable}
                            onChange={(e) => setLine(l._key, { item_description: e.target.value })}
                          />
                          <select className="input py-1 text-caption w-28 shrink-0" value={l.trim_id} disabled={!editable}
                            onChange={(e) => setLine(l._key, { trim_id: e.target.value ? Number(e.target.value) : '' })}>
                            <option value="">(or Master)</option>
                            {(trims.data ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.label || t.trim_name}</option>)}
                          </select>
                        </div>
                      ) : (
                        <select className="input py-1 text-small" value={matValue} disabled={!editable}
                          onChange={(e) => {
                            if (isYarnLine) {
                              if (e.target.value.startsWith('y:')) return;
                              // Yarn base from the Yarn master; the count is picked next to it
                              const base: any = (yarnBases.data ?? []).find((x: any) => x.id === Number(e.target.value));
                              setLine(l._key, { yarn_base_id: base ? base.id : '', yarn_count_id: yarnCountOf(l), yarn_id: '',
                                uom_id: (base?.base_uom as number) ?? l.uom_id });
                              return;
                            }
                            const val = e.target.value ? Number(e.target.value) : '';
                            const src = l.material_type === 'FABRIC' ? fabrics.data : trims.data;
                            const picked: any = (src ?? []).find((x: any) => x.id === Number(val));
                            // Fabric: Dia / GSM default from the fabric master (the CAD / BOM value can override)
                            const fabDia = l.material_type === 'FABRIC' && picked?.dia_inch ? String(Number(picked.dia_inch)) : undefined;
                            const fabGsm = l.material_type === 'FABRIC' && picked?.gsm_id
                              ? Number((gsms.data ?? []).find((g: any) => g.id === Number(picked.gsm_id))?.code) || undefined : undefined;
                            setLine(l._key, {
                              ...(fabDia && !l.dia ? { dia: fabDia } : {}),
                              ...(fabGsm && !l.gsm ? { gsm: fabGsm } : {}),
                              yarn_id: l.material_type === 'YARN' ? val : '',
                              fabric_id: l.material_type === 'FABRIC' ? val : '',
                              trim_id: ['TRIM','ACCESSORY','PACKING','GENERAL'].includes(l.material_type) ? val : '',
                              uom_id: (picked?.base_uom as number) ?? l.uom_id,
                            });
                          }}>
                          <option value="">{isYarnLine ? '— Select Yarn —' : '— Select Material —'}</option>
                          {orphanYarn && <option value={`y:${l.yarn_id}`}>{orphanYarn.label}</option>}
                          {matOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      )}
                    </td>
                    {/* Specification — e.g. poly bag 12x16", care label "100% Cotton" */}
                    <td className="td p-1.5">
                      <input
                        type="text"
                        className="input py-1 text-small"
                        maxLength={255}
                        placeholder={l.material_type === 'FABRIC' || l.material_type === 'YARN' ? 'Spec (optional)' : 'e.g. 12 x 16 in / 100% Cotton'}
                        value={l.specification}
                        disabled={!editable}
                        onChange={(e) => setLine(l._key, { specification: e.target.value })}
                      />
                    </td>
                    {/* Dia (fabric) / Count (yarn) — from the Dia and Yarn Count masters */}
                    <td className="td p-1.5">
                      {l.material_type === 'FABRIC' ? (
                        <select className="input py-1 text-caption" value={l.dia || ''} disabled={!editable} title="Dia (Dia master)"
                          onChange={(e) => setLine(l._key, { dia: e.target.value })}>
                          <option value="">Dia —</option>
                          {l.dia && !(dias.data ?? []).some((d: any) => Number(d.code) === Number(l.dia)) && <option value={l.dia}>{l.dia}"</option>}
                          {(dias.data ?? []).map((d: any) => <option key={d.id} value={String(Number(d.code))}>{Number(d.code)}"</option>)}
                        </select>
                      ) : isYarnLine ? (
                        <select className="input py-1 text-caption" value={yarnCountOf(l)} disabled={!editable} title="Count (Yarn Count master)"
                          onChange={(e) => setLine(l._key, { yarn_count_id: e.target.value ? Number(e.target.value) : '', yarn_base_id: yarnBaseOf(l), yarn_id: '' })}>
                          <option value="">Count —</option>
                          {(yarnCounts.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      ) : <span className="text-ink-disabled">—</span>}
                    </td>
                    {/* GSM (fabric) — GSM master */}
                    <td className="td p-1.5">
                      {l.material_type === 'FABRIC' ? (
                        <select className="input py-1 text-caption" value={l.gsm || ''} disabled={!editable} title="GSM (GSM master)"
                          onChange={(e) => setLine(l._key, { gsm: e.target.value ? Number(e.target.value) : '' })}>
                          <option value="">GSM —</option>
                          {l.gsm && !(gsms.data ?? []).some((g: any) => Number(g.code) === Number(l.gsm)) && <option value={l.gsm}>{l.gsm}</option>}
                          {(gsms.data ?? []).map((g: any) => <option key={g.id} value={Number(g.code)}>{Number(g.code)}</option>)}
                        </select>
                      ) : <span className="text-ink-disabled">—</span>}
                    </td>
                    {/* Grey / Dyed (fabric + yarn) */}
                    <td className="td p-1.5">
                      {fabricOrYarn ? (
                        <select className={`input py-1 text-caption font-semibold ${l.dye_type === 'DYED' ? 'text-purple-700' : l.dye_type === 'GREY' ? 'text-ink-secondary' : ''}`}
                          value={l.dye_type || ''} disabled={!editable}
                          onChange={(e) => {
                            const v = e.target.value as BomLine['dye_type'];
                            setLine(l._key, { dye_type: v, material_color_id: v === 'DYED' ? (l.material_color_id || l.color_id || '') : '' });
                          }}>
                          <option value="">—</option>
                          <option value="GREY">Cora / Raw</option>
                          <option value="DYED">Dyed</option>
                        </select>
                      ) : <span className="text-ink-disabled">—</span>}
                    </td>
                    {/* Colour of the dyed fabric / yarn — only when Dyed */}
                    <td className="td p-1.5">
                      {fabricOrYarn && l.dye_type === 'DYED' ? (
                        <select className="input py-1 text-caption" value={l.material_color_id || ''} disabled={!editable}
                          onChange={(e) => setLine(l._key, { material_color_id: e.target.value ? Number(e.target.value) : '' })}>
                          <option value="">— Colour —</option>
                          {(allColors.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      ) : <span className="text-ink-disabled">{fabricOrYarn && l.dye_type === 'GREY' ? 'Cora / Raw — no colour' : '—'}</span>}
                    </td>
                    {/* Applicability */}
                    <td className="td p-1.5">
                      <div className="flex items-center gap-1">
                        <select
                          className="input py-1 text-caption"
                          value={l.applicability || 'ALL'}
                          disabled={!editable}
                          onChange={(e) => {
                            const newApp = e.target.value;
                            setLine(l._key, { applicability: newApp });
                            if (newApp !== 'ALL') {
                              const src = l.material_type === 'YARN' ? yarns.data
                                        : l.material_type === 'FABRIC' ? fabrics.data : trims.data;
                              const mid = l.material_type === 'YARN' ? l.yarn_id
                                        : l.material_type === 'FABRIC' ? l.fabric_id : l.trim_id;
                              const itemObj = (src ?? []).find((x: any) => x.id === Number(mid));
                              const mName = String(itemObj?.label || itemObj?.trim_name || l.item_description || l.material_type || 'Material');
                              setMatrixModal({
                                open: true,
                                line: l,
                                mode: newApp as any,
                                materialName: mName,
                              });
                            }
                          }}
                        >
                          <option value="ALL">All (Uniform)</option>
                          <option value="COLOUR_WISE">Colour-wise</option>
                          <option value="SIZE_WISE">Size-wise</option>
                          <option value="COLOUR_SIZE_WISE">Colour & Size</option>
                        </select>
                        {l.applicability && l.applicability !== 'ALL' && (
                          <button
                            type="button"
                            onClick={() => {
                              const src = l.material_type === 'YARN' ? yarns.data
                                        : l.material_type === 'FABRIC' ? fabrics.data : trims.data;
                              const mid = l.material_type === 'YARN' ? l.yarn_id
                                        : l.material_type === 'FABRIC' ? l.fabric_id : l.trim_id;
                              const itemObj = (src ?? []).find((x: any) => x.id === Number(mid));
                              const mName = String(itemObj?.label || itemObj?.trim_name || l.item_description || l.material_type || 'Material');
                              setMatrixModal({
                                open: true,
                                line: l,
                                mode: l.applicability as any,
                                materialName: mName,
                              });
                            }}
                            className="p-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 transition shrink-0"
                            title="Open Color / Size Matrix Breakdown"
                          >
                            <Grid size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                    {/* Colour */}
                    <td className="td p-1.5">
                      <select className="input py-1 text-caption" value={l.color_id} disabled={!editable}
                        onChange={(e) => setLine(l._key, { color_id: e.target.value ? Number(e.target.value) : '' })}>
                        <option value="">All Colours</option>
                        {scope.colors.map((c: any) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        {l.color_id !== '' && !scope.colors.some((c: any) => Number(c.id) === Number(l.color_id)) && (
                          <option value={l.color_id}>{savedLabels.colors.get(Number(l.color_id)) ?? `#${l.color_id}`} (not on order)</option>
                        )}
                      </select>
                    </td>
                    {/* Size */}
                    <td className="td p-1.5">
                      <select className="input py-1 text-caption" value={l.size_id} disabled={!editable}
                        onChange={(e) => setLine(l._key, { size_id: e.target.value ? Number(e.target.value) : '' })}>
                        <option value="">All Sizes</option>
                        {scope.sizes.map((s: any) => <option key={s.id} value={s.id}>{s.label}</option>)}
                        {l.size_id !== '' && !scope.sizes.some((s: any) => Number(s.id) === Number(l.size_id)) && (
                          <option value={l.size_id}>{savedLabels.sizes.get(Number(l.size_id)) ?? `#${l.size_id}`} (not on order)</option>
                        )}
                      </select>
                    </td>
                    {/* Consumption Basis */}
                    <td className="td p-1.5">
                      <select className="input py-1 text-caption" value={l.consumption_basis || 'PER_PIECE'} disabled={!editable}
                        onChange={(e) => setLine(l._key, { consumption_basis: e.target.value })}>
                        <option value="PER_PIECE">Per Piece</option>
                        <option value="PER_DOZEN">Per Dozen</option>
                        <option value="PER_CARTON">Per Carton</option>
                        <option value="PER_SET">Per Set</option>
                        <option value="FIXED_QTY">Fixed Qty</option>
                      </select>
                    </td>
                    {/* Consumption */}
                    <td className="td p-1.5">
                      <input type="number" step="0.00001" className="input py-1 text-right text-small tabular-nums font-semibold"
                        value={l.consumption} disabled={!editable}
                        placeholder="0.00"
                        onChange={(e) => setLine(l._key, { consumption: e.target.value === '' ? '' : Number(e.target.value) })} />
                    </td>
                    {/* Additional Qty */}
                    <td className="td p-1.5">
                      <input type="number" step="0.01" className="input py-1 text-right text-small tabular-nums"
                        value={l.additional_qty} disabled={!editable}
                        placeholder="0"
                        onChange={(e) => setLine(l._key, { additional_qty: e.target.value === '' ? '' : Number(e.target.value) })} />
                    </td>
                    {/* UOM */}
                    <td className="td p-1.5">
                      <select className="input py-1 text-caption" value={l.uom_id} disabled={!editable}
                        onChange={(e) => setLine(l._key, { uom_id: e.target.value ? Number(e.target.value) : '' })}>
                        <option value="">—</option>
                        {(uoms.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.code}</option>)}
                      </select>
                    </td>
                    {/* Wastage % */}
                    <td className="td p-1.5">
                      <input type="number" step="0.01" className="input py-1 text-right text-caption tabular-nums"
                        value={l.wastage_pct} disabled={!editable}
                        placeholder="0"
                        onChange={(e) => setLine(l._key, { wastage_pct: e.target.value === '' ? '' : Number(e.target.value) })} />
                    </td>
                    <td className="td text-right tabular-nums text-ink" title={rateTitle(l)}>
                      {l.material_type === 'FABRIC' && (l.source_type || 'PRODUCTION') === 'PRODUCTION' ? (
                        <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-micro font-bold text-indigo-800" title="Knitted from Yarn in-house — Raw material purchase cost is captured in Yarn line">
                          In-House Knit
                        </span>
                      ) : rate > 0 ? (
                        <>₹{fmtDecimal(lineCost, 3)}{rateInfo(l)?.source && !['STD', 'NONE'].includes(rateInfo(l)!.source)
                          ? <span className="ml-1 rounded bg-sky-100 px-1 text-micro font-bold text-sky-800">{rateInfo(l)!.source === 'QUOTATION' ? 'QTN' : 'PO'}</span> : null}</>
                      ) : (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-micro font-semibold text-amber-800">no rate</span>
                      )}
                    </td>
                    {editable && (
                      <td className="td p-1.5 text-right">
                        <button onClick={() => setLines((s) => s.filter((x) => x._key !== l._key))}
                          disabled={lines.length === 1}
                          className="rounded-md p-1.5 text-ink-muted hover:bg-red-50 hover:text-red-600 disabled:opacity-30">
                          <Trash2 size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {editable && (
          <div className="border-t border-surface-border p-2.5 flex flex-wrap items-center justify-between gap-2 bg-surface-muted/60">
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('FABRIC')])}>
                <Plus size={13} /> Add Fabric
              </button>
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('YARN')])}>
                <Plus size={13} /> Add Yarn
              </button>
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('TRIM')])}>
                <Plus size={13} /> Add Trim
              </button>
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('ACCESSORY')])}>
                <Plus size={13} /> Add Accessory
              </button>
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('PACKING')])}>
                <Plus size={13} /> Add Packing
              </button>
              <button className="btn-secondary btn-sm"
                onClick={() => setLines((s) => [...s, emptyLine('GENERAL')])}>
                <Plus size={13} /> Add General
              </button>
            </div>
            <span className="text-caption text-ink-muted">
              CAD feeds Fabric/Yarn; Merchandiser enters Trims, Accessories, Packing & General Materials
            </span>
          </div>
        )}
      </div>

      {orderInfo.data ? (
        <BomRequirementTable lines={lines} info={orderInfo.data} materialName={materialName} uomCode={(id: unknown) => String(uomCode(id) ?? "")} />
      ) : (
        <p className="mb-4 text-small text-ink-secondary">Select the sales order to see the size-wise order qty and the total requirement of every material.</p>
      )}

      {/* Cost roll-up */}
      <div className="card p-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="label">Material cost per garment</p>
            <p className="text-page font-semibold tabular-nums text-ink">₹{fmtDecimal(costPerGarment, 4)}</p>
            <p className="mt-0.5 text-small text-ink-secondary">Standard rates · wastage & additional qty included · fixed-qty items spread over {costPcs.toLocaleString('en-IN')} PCS{orderPcs > 0 ? ' (job plan cut)' : (orderInfo.data as any)?.so_order_qty ? ' (job order qty)' : ' (explode qty)'} · size / colour lines by their share</p>
          </div>
          <div className="flex items-end gap-3">
            <div>
              <label className="label">
                Explode for quantity
                {orderPcs > 0 ? ' (Job plan cut)' : (orderInfo.data as any)?.so_order_qty ? ' (Job order qty)' : ' (PCS)'}
              </label>
              <input type="number" min={1} className="input w-36 tabular-nums text-right font-bold" value={explodeQty}
                onChange={(e) => setExplodeQty(Math.max(1, Number(e.target.value) || 1))} />
            </div>
            <div className="text-right">
              <p className="label">Total material cost</p>
              <p className="text-page font-semibold tabular-nums text-brand-700">
                ₹{fmtDecimal(explodeTotal, 2)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* CAD Sourcing Plan Modal */}
      {cadModalOpen && (
        <Modal
          open={cadModalOpen}
          onClose={() => setCadModalOpen(false)}
          title="CAD material sourcing plan"
          subtitle="How will fabric and raw yarn requirements be fulfilled for this job? (job-wise source planning)"
          icon={<Sparkles size={16} />}
          size="md"
          footer={<>
            <button
              type="button"
              onClick={() => setCadModalOpen(false)}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={executeCadSync}
              disabled={syncingCad}
              className="btn-primary flex items-center gap-1.5"
            >
              {syncingCad ? <Spinner size={13} /> : <Check size={14} />}
              <span>Apply CAD Sourcing Plan</span>
            </button>
          </>}
        >
          <div className="space-y-3">
            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition ${
                cadSourcingPlan === 'YARN_PURCHASE'
                  ? 'border-emerald-500 bg-emerald-50/40 text-emerald-950 shadow-xs'
                  : 'border-surface-border hover:border-surface-input bg-white'
              }`}
            >
              <input
                type="radio"
                name="cadSourcingPlan"
                value="YARN_PURCHASE"
                checked={cadSourcingPlan === 'YARN_PURCHASE'}
                onChange={() => setCadSourcingPlan('YARN_PURCHASE')}
                className="mt-1"
              />
              <div className="text-xs">
                <div className="font-bold text-sm text-ink flex items-center gap-1.5">
                  🧶 Yarn Purchase + Knitting (In-House &amp; Job Work DC)
                  <span className="text-micro font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                    Standard / Recommended (95%+)
                  </span>
                </div>
                <p className="text-ink-secondary mt-1 leading-relaxed">
                  • <b>Yarn is Purchased (PO)</b>: {fmtDecimal(latestCad?.yarn_req_per_pc, 4)} kg/pc demand generated.<br/>
                  • <b>Fabric is Produced (Knitting)</b>: {fmtDecimal(latestCad?.fabric_consumption_per_pc, 4)} kg/pc routed to Knitting Program &amp; Delivery Challan (DC) for In-House or Outside Job Work, NOT direct purchase.<br/>
                  • <b>Zero Double-Costing</b>: Fabric purchase rate is excluded from garment material cost (captured via Yarn).
                </p>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition ${
                cadSourcingPlan === 'FABRIC_PURCHASE'
                  ? 'border-emerald-500 bg-emerald-50/40 text-emerald-950 shadow-xs'
                  : 'border-surface-border hover:border-surface-input bg-white'
              }`}
            >
              <input
                type="radio"
                name="cadSourcingPlan"
                value="FABRIC_PURCHASE"
                checked={cadSourcingPlan === 'FABRIC_PURCHASE'}
                onChange={() => setCadSourcingPlan('FABRIC_PURCHASE')}
                className="mt-1"
              />
              <div className="text-xs">
                <div className="font-bold text-sm text-ink">
                  🧵 Direct Fabric Purchase (Buy Finished Fabric)
                </div>
                <p className="text-ink-secondary mt-1 leading-relaxed">
                  • <b>Finished Fabric is Purchased (PO)</b>: {fmtDecimal(latestCad?.fabric_consumption_per_pc, 4)} kg/pc.<br/>
                  • <b>Raw Yarn is NOT Purchased</b>: Eliminates unused yarn purchase demand and mismatches.
                </p>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition ${
                cadSourcingPlan === 'BOTH'
                  ? 'border-emerald-500 bg-emerald-50/40 text-emerald-950 shadow-xs'
                  : 'border-surface-border hover:border-surface-input bg-white'
              }`}
            >
              <input
                type="radio"
                name="cadSourcingPlan"
                value="BOTH"
                checked={cadSourcingPlan === 'BOTH'}
                onChange={() => setCadSourcingPlan('BOTH')}
                className="mt-1"
              />
              <div className="text-xs">
                <div className="font-bold text-sm text-ink">
                  📦 Both Fabric & Yarn Purchase (Custom / Mixed)
                </div>
                <p className="text-ink-secondary mt-1 leading-relaxed">
                  • Both Fabric and Yarn purchase requirements are generated for procurement.
                </p>
              </div>
            </label>
          </div>
          {/* What the sync writes: one line per CAD fabric (+ yarn), CAD kg ÷ the job's plan-cut pcs, no extra wastage */}
          {(() => {
            const eff = buildEffectiveCad();
            if (!eff) return null;
            const { pv, fabGroups, lines: shown, problems, yarn_kg } = eff;
            return (
              <div className="mt-4 rounded-lg border border-surface-border p-3 text-xs" data-cad-preview>
                {cadSourcingPlan !== 'FABRIC_PURCHASE' && fabGroups.length > 0 && (
                  <div className="mb-3 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2" data-cad-yarn-mapping>
                    <div className="font-semibold text-indigo-950">
                      Job-wise Yarn Mapping (choose or override yarn per fabric for this job)
                    </div>
                    {fabGroups.map((f) => {
                      const val = cadYarnOverrides[f.fabric_id] ?? f.default_yarn_id ?? '';
                      return (
                        <div key={f.fabric_id} className="grid grid-cols-1 sm:grid-cols-12 items-center gap-2">
                          <div className="sm:col-span-6 text-ink font-medium truncate" title={f.name}>
                            {f.name} <span className="text-ink-secondary">({fmtDecimal(f.total_kg, 2)} KG)</span>
                          </div>
                          <div className="sm:col-span-6">
                            <select
                              className="input h-8 py-1 text-xs w-full"
                              value={val}
                              onChange={(e) => setCadYarnOverrides((prev) => ({
                                ...prev,
                                [f.fabric_id]: e.target.value ? Number(e.target.value) : '',
                              }))}
                            >
                              <option value="">— Select Yarn for this Job —</option>
                              {(yarns.data ?? []).map((y: any) => (
                                <option key={y.id} value={y.id}>{y.label}{y.code ? ` (${y.code})` : ''}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="mb-2 font-semibold text-ink">
                  From {pv.req_no} {pv.cad_version} — for {fmtNumber(pv.plan_cut_pcs)} pcs ({pv.pcs_source})
                </div>
                <table className="w-full">
                  <thead><tr className="text-left text-ink-secondary"><th className="py-1">Line</th><th className="py-1 text-right">CAD total</th><th className="py-1 text-right">Per pc</th></tr></thead>
                  <tbody>
                    {shown.map((l: any, i: number) => (
                      <tr key={i} className="border-t border-surface-divider">
                        <td className="py-1">{l.material_type === 'YARN' ? 'Yarn' : 'Fabric'} · {l.name}{l.gsm ? ` · ${l.gsm} GSM` : ''}{l.dia ? ` · ${l.dia}"` : ''}{l.color_name ? ` · ${l.color_name}` : ''}</td>
                        <td className="py-1 text-right tabular-nums">{fmtDecimal(l.total_kg, 2)} {l.uom}</td>
                        <td className="py-1 text-right tabular-nums">{fmtDecimal(l.consumption, 5)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-surface-input font-semibold">
                      <td className="py-1">Total fabric{cadSourcingPlan !== 'FABRIC_PURCHASE' ? ' / yarn' : ''}</td>
                      <td className="py-1 text-right tabular-nums" data-cad-preview-total>
                        {fmtDecimal(pv.fabric_kg, 2)} KG{pv.fabric_mtr ? ` + ${fmtDecimal(pv.fabric_mtr, 2)} MTR` : ''}{cadSourcingPlan !== 'FABRIC_PURCHASE' ? ` / ${fmtDecimal(yarn_kg, 2)} KG` : ''}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
                <p className="mt-2 text-ink-secondary">No wastage is added — the CAD total already has the cut excess, buffer and samples. Lines you added by hand are kept.</p>
                {problems.length > 0 && (
                  <ul className="mt-2 list-disc pl-4 text-red-600" data-cad-problems>{problems.map((x: string) => <li key={x}>{x}</li>)}</ul>
                )}
              </div>
            );
          })()}
        </Modal>
      )}

      {/* Trim / Accessory Matrix Modal */}
      {matrixModal.open && (
        <TrimMatrixModal
          open={matrixModal.open}
          line={matrixModal.line}
          mode={matrixModal.mode}
          materialName={matrixModal.materialName}
          sizes={scope.sizes}
          colors={scope.colors}
          scopeNote={scope.note}
          onClose={() => setMatrixModal({ open: false, line: null, mode: 'SIZE_WISE', materialName: '' })}
          onApply={(newLines) => {
            setLines((prev) => {
              const idx = prev.findIndex((l) => l._key === matrixModal.line?._key);
              if (idx !== -1) {
                const copy = [...prev];
                copy.splice(idx, 1, ...newLines);
                return copy;
              }
              return [...prev, ...newLines];
            });
            setMatrixModal({ open: false, line: null, mode: 'SIZE_WISE', materialName: '' });
            toast(`Matrix breakdown applied (${newLines.length} component lines generated)!`, 'success');
          }}
        />
      )}
    </>
  );
}
