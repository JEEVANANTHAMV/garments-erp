import { useState, useMemo, useEffect } from 'react';
import { CERTIFICATIONS } from '../../lib/certifications';
import { MasterValueSelect, useMasterValues } from '../../components/MasterValueSelect';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, ArrowLeft, Save, Trash2, PieChart as PieIcon, Layers, CheckCircle2,
  SlidersHorizontal, Copy, Check, Sparkles, Tag, Scissors, RefreshCw, Image as ImageIcon, Ruler
} from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { http, ApiError } from '../../lib/api';
import { useList, useListState } from '../../hooks/useResource';
import { useLookup, toOptions } from '../../hooks/useLookup';
import { useToast } from '../../hooks/useToast';
import { DataTable } from '../../components/DataTable';
import {
  PageHeader, SearchInput, Input, Select, Spinner, Badge,
  LoadingBlock, ErrorState, useDebounced
} from '../../components/ui';
import { fmtDecimal } from '../../lib/format';

/* ────────────────────────────────────────────────────────────────────────── */
/* Types & Constants                                                          */
/* ────────────────────────────────────────────────────────────────────────── */
export interface FibreDetailLine {
  _key: string;
  id?: number;
  fibre_name: string;
  percentage: number | '';
}

export interface FabricVariantLine {
  _key: string;
  id?: number;
  fabric_code: string;
  fabric_name: string;
  gsm_id?: number | string;
  gsm_value?: number | string;
  min_gsm?: number | string;
  max_gsm?: number | string;
  width_cm?: number | string;
  grey_width?: number | string;
  finished_width?: number | string;
  usable_width?: number | string;
  width_uom?: string;
  width_form?: 'TUBULAR' | 'OPEN_WIDTH';
  dia_inch?: number | string;
  gauge?: string;
  std_rate: number | string;
  is_active: number;
}

let fibreLineSeq = 0;
let variantLineSeq = 0;

const FIBRE_COLOR_PALETTE = [
  '#0284c7', // Brand Sky
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#8b5cf6', // Violet
  '#ec4899', // Pink
  '#06b6d4', // Cyan
  '#84cc16', // Lime
  '#64748b', // Slate
];


const KNIT_STRUCTURES = [
  'Single Jersey',
  '1x1 Rib',
  '2x2 Rib',
  'Interlock',
  'Pique / Polo',
  'Honey Comb',
  'French Terry',
  'Fleece (2-Thread)',
  'Fleece (3-Thread Brushed)',
  'Waffle',
  'Pointelle',
  'Jacquard Knit',
  'Auto Stripe',
  'Velour',
  'Twill (Woven)',
  'Poplin (Woven)',
  'Canvas (Woven)',
  'Oxford (Woven)',
  'Other Construction',
];



export const FINISH_TYPES = [
  'Bio-wash + Silicon Softener',
  'Bio-wash (Enzyme)',
  'Silicon Softener Finish',
  'Mercerized + Bio-wash',
  'Mercerized Finish',
  'Peached / Sueded Finish',
  'Brushed Finish',
  'Inside Brushed',
  'Reverse Brushed',
  'Unbrushed',
  'Anti-Pilling Finish',
  'Moisture Wicking / Quick Dry',
  'Water Repellent (DWR)',
  'Anti-Microbial / Anti-Bacterial',
  'Carbonised Finish',
  'Greige / Unfinished',
  'Standard Soft Finish',
];

export const PRINTING_METHODS = [
  'None',
  'Reactive Print',
  'Pigment Print',
  'Discharge Print',
  'Digital Print',
  'Screen Print',
  'Rotary Print',
  'AOP Print',
];

export const DECORATIONS = [
  'None',
  'Embroidery',
  'Applique',
  'Sequin',
  'Foil',
  'Flock',
];

export function generateFabricAutoDescription(
  composition: string,
  effect: string,
  construction: string,
  structure: string,
  gsm?: number | string
): string {
  const parts: string[] = [];
  if (composition) parts.push(composition.toUpperCase());
  if (effect && effect !== 'None') parts.push(effect.toUpperCase());
  if (construction) parts.push(construction.toUpperCase());
  if (structure && structure !== 'None' && structure !== 'None / Standard' && structure !== construction) {
    parts.push(structure.toUpperCase());
  }
  if (gsm) parts.push(`${gsm} GSM`);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}


function parseCompositionToLines(desc?: string): FibreDetailLine[] {
  if (!desc) return [{ _key: `fl_${++fibreLineSeq}`, fibre_name: 'Cotton', percentage: 100 }];
  const parts = desc.split(/[\/,+]/).map((s) => s.trim()).filter(Boolean);
  const lines: FibreDetailLine[] = [];
  for (const part of parts) {
    const match = part.match(/^(\d+(?:\.\d+)?)\s*%\s*(.+)$/i);
    if (match) {
      lines.push({
        _key: `fl_${++fibreLineSeq}`,
        percentage: parseFloat(match[1]) || 0,
        fibre_name: match[2].trim(),
      });
    } else {
      lines.push({
        _key: `fl_${++fibreLineSeq}`,
        percentage: parts.length === 1 ? 100 : 0,
        fibre_name: part,
      });
    }
  }
  return lines.length > 0 ? lines : [{ _key: `fl_${++fibreLineSeq}`, fibre_name: 'Cotton', percentage: 100 }];
}

/* ==============================================================================
   1. FABRIC LIST VIEW (Base Masters & Count Variants Switcher)
   ============================================================================== */
export function FabricsPage() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [view, setView] = useState<'bases' | 'variants'>('bases');

  const { page, setPage, search, setSearch, sort, onSort } = useListState({
    key: view === 'bases' ? 'base_name' : 'fabric_name',
    dir: 'asc',
  });
  const debounced = useDebounced(search);
  const [fabricType, setFabricType] = useState('');
  const [certFilter, setCertFilter] = useState('');
  const [structureFilter, setStructureFilter] = useState('');

  // List of Fabric Bases
  const basesList = useList<any>('fabric-bases', {
    page,
    pageSize: 25,
    q: debounced || undefined,
    fabric_type: fabricType || undefined,
    certification: certFilter || undefined,
  });

  // List of All SKU Variants
  const variantsList = useList<any>('fabrics', {
    page,
    pageSize: 25,
    q: debounced || undefined,
    fabric_type: fabricType || undefined,
    knit_structure: structureFilter || undefined,
  });

  return (
    <>
      <PageHeader
        title="Fabric Masters"
        subtitle="2-Tier Architecture: Base structures (Fibre, Weave, Finish, Cert) &amp; GSM/Width Inventory SKUs"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => nav('/masters/gsm')}
              className="btn-secondary flex items-center gap-1.5 text-xs py-1.5 px-3 shadow-xs"
            >
              <SlidersHorizontal size={14} /> GSM Master
            </button>
            <button
              type="button"
              onClick={() => nav('/masters/dias')}
              className="btn-secondary flex items-center gap-1.5 text-xs py-1.5 px-3 shadow-xs"
            >
              <Ruler size={14} /> Tube Dia Master
            </button>
            {can('MATERIAL.CREATE') && (
              <button className="btn-primary flex items-center gap-1.5 text-xs py-1.5 px-3 shadow-xs" onClick={() => nav('/masters/fabrics/new')}>
                <Plus size={15} /> New Fabric Base
              </button>
            )}
          </div>
        }
      />

      {/* View Switcher Tabs & Filters */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-surface-border pb-3">
        <div className="inline-flex rounded-lg bg-surface-header p-1">
          <button
            type="button"
            onClick={() => { setView('bases'); setPage(1); }}
            className={`flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-bold transition-all ${
              view === 'bases'
                ? 'bg-white text-brand-700 shadow-sm'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            <Layers size={14} />
            Fabric Base Masters
          </button>
          <button
            type="button"
            onClick={() => { setView('variants'); setPage(1); }}
            className={`flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-bold transition-all ${
              view === 'variants'
                ? 'bg-white text-brand-700 shadow-sm'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            <SlidersHorizontal size={14} />
            All GSM Variants / SKUs
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-64">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={view === 'bases' ? "Search base code, structure, cert…" : "Search item code, GSM, fabric…"}
            />
          </div>
          <div className="w-36">
            <Select
              placeholder="All Types"
              options={[
                { value: 'KNIT', label: 'Knit' },
                { value: 'WOVEN', label: 'Woven' },
                { value: 'NONWOVEN', label: 'Non-Woven' },
              ]}
              value={fabricType}
              onChange={(e) => {
                setFabricType(e.target.value);
                setPage(1);
              }}
            />
          </div>
          {view === 'bases' ? (
            <div className="w-40">
              <Select
                placeholder="All Certifications"
                options={[
                  { value: 'GOTS', label: 'GOTS' },
                  { value: 'OEKO-TEX', label: 'OEKO-TEX' },
                  { value: 'BCI', label: 'BCI' },
                  { value: 'GRS', label: 'GRS' },
                  { value: 'OCS', label: 'OCS' },
                  { value: 'NONE', label: 'None / Standard' },
                ]}
                value={certFilter}
                onChange={(e) => {
                  setCertFilter(e.target.value);
                  setPage(1);
                }}
              />
            </div>
          ) : (
            <div className="w-44">
              <Select
                placeholder="All Structures"
                options={KNIT_STRUCTURES.map(s => ({ value: s, label: s }))}
                value={structureFilter}
                onChange={(e) => {
                  setStructureFilter(e.target.value);
                  setPage(1);
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* VIEW 1: FABRIC BASES TABLE */}
      {view === 'bases' ? (
        <DataTable
          columns={[
            {
              key: 'base_code',
              header: 'Base Code',
              sortable: true,
              render: (r: any) => (
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-bold text-brand-700">{r.base_code}</span>
                  {r.image_url && (
                    <span className="flex h-5 w-5 items-center justify-center rounded bg-surface-header text-ink-secondary" title="Has swatch image">
                      <ImageIcon size={12} />
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'base_name',
              header: 'Fabric Base Name',
              sortable: true,
              render: (r: any) => (
                <div>
                  <div className="font-bold text-ink">{r.base_name}</div>
                  <div className="text-caption text-ink-secondary font-medium">
                    {r.composition_desc || r.composition || '100% Cotton'}
                  </div>
                </div>
              ),
            },
            {
              key: 'knit_structure',
              header: 'Structure / Weave',
              render: (r: any) => (
                <div className="inline-flex items-center gap-1.5 rounded-md bg-surface-header px-2 py-0.5 text-xs font-semibold text-ink">
                  <Scissors size={12} className="text-ink-secondary" />
                  {r.knit_structure || 'Single Jersey'}
                </div>
              ),
            },
            {
              key: 'fabric_type',
              header: 'Type',
              render: (r: any) => (
                <span className={`inline-flex rounded px-2 py-0.5 text-caption font-bold ${
                  r.fabric_type === 'KNIT' ? 'bg-indigo-50 text-indigo-700' :
                  r.fabric_type === 'WOVEN' ? 'bg-amber-50 text-amber-700' : 'bg-surface-header text-ink'
                }`}>
                  {r.fabric_type}
                </span>
              ),
            },
            {
              key: 'effect',
              header: 'Effect / Design',
              render: (r: any) => (
                <span className="text-xs text-ink-secondary font-medium">
                  {r.effect || 'None'}
                </span>
              ),
            },
            {
              key: 'certification',
              header: 'Certification',
              render: (r: any) => (
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-caption font-bold ${
                  r.certification === 'GOTS' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                  r.certification === 'OEKO-TEX' ? 'bg-blue-100 text-blue-800 border border-blue-300' :
                  r.certification === 'BCI' ? 'bg-teal-100 text-teal-800 border border-teal-300' :
                  r.certification === 'GRS' ? 'bg-purple-100 text-purple-800 border border-purple-300' :
                  'bg-surface-header text-ink-secondary'
                }`}>
                  {r.certification || 'NONE'}
                </span>
              ),
            },
            {
              key: 'variant_count',
              header: 'GSM Variants',
              render: (r: any) => {
                const count = Number(r.variant_count) || 0;
                return (
                  <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    count > 0 ? 'bg-brand-50 text-brand-700 border border-brand-200' : 'bg-rose-50 text-rose-700'
                  }`}>
                    {count} {count === 1 ? 'GSM SKU' : 'GSM SKUs'}
                  </span>
                );
              },
            },
            {
              key: 'is_active',
              header: 'Status',
              render: (r: any) => (
                <Badge tone={r.is_active ? 'green' : 'slate'}>
                  {r.is_active ? 'Active' : 'Inactive'}
                </Badge>
              ),
            },
          ]}
          rows={basesList.data?.data ?? []}
          loading={basesList.isLoading}
          error={basesList.error}
          onRetry={() => void basesList.refetch()}
          rowKey={(r: any) => r.id}
          onRowClick={(r: any) => nav(`/masters/fabrics/${r.id}`)}
          sort={sort}
          onSort={onSort}
          pagination={basesList.data?.pagination}
          onPage={setPage}
        />
      ) : (
        /* VIEW 2: ALL SKU VARIANTS TABLE */
        <DataTable
          columns={[
            {
              key: 'fabric_code',
              header: 'Item SKU Code',
              sortable: true,
              render: (r: any) => (
                <span className="tabular-nums font-bold text-brand-700">{r.fabric_code}</span>
              ),
            },
            {
              key: 'fabric_name',
              header: 'Fabric Item Name',
              sortable: true,
              render: (r: any) => (
                <div>
                  <div className="font-bold text-ink">{r.fabric_name}</div>
                  {r.base_name && (
                    <div className="text-caption text-ink-secondary font-medium">
                      Base: {r.base_name} ({r.base_code})
                    </div>
                  )}
                </div>
              ),
            },
            {
              key: 'gsm_value',
              header: 'GSM',
              render: (r: any) => (
                <span className="inline-flex rounded bg-blue-50 px-2 py-0.5 tabular-nums text-xs font-bold text-blue-700">
                  {r.gsm_value ? `${r.gsm_value} GSM` : '—'}
                </span>
              ),
            },
            {
              key: 'dia_inch',
              header: 'Width / Dia',
              render: (r: any) => (
                <span className="text-xs font-medium text-ink">
                  {r.dia_inch ? `${r.dia_inch}" Dia` : ''} {r.width_cm ? `(${r.width_cm} cm)` : ''}
                </span>
              ),
            },
            {
              key: 'gauge',
              header: 'Gauge',
              render: (r: any) => (
                <span className="tabular-nums text-xs font-semibold text-ink-secondary">
                  {r.gauge || '24 GG'}
                </span>
              ),
            },
            {
              key: 'knit_structure',
              header: 'Structure',
              render: (r: any) => (
                <span className="text-xs text-ink font-medium">
                  {r.knit_structure || 'Single Jersey'}
                </span>
              ),
            },
            {
              key: 'std_rate',
              header: 'Std Rate (₹/Kg)',
              render: (r: any) => (
                <span className="tabular-nums text-xs font-bold text-ink">
                  ₹{fmtDecimal(r.std_rate, 2)}
                </span>
              ),
            },
            {
              key: 'is_active',
              header: 'Status',
              render: (r: any) => (
                <Badge tone={r.is_active ? 'green' : 'slate'}>
                  {r.is_active ? 'Active' : 'Draft'}
                </Badge>
              ),
            },
          ]}
          rows={variantsList.data?.data ?? []}
          loading={variantsList.isLoading}
          error={variantsList.error}
          onRetry={() => void variantsList.refetch()}
          rowKey={(r: any) => r.id}
          onRowClick={(r: any) => r.fabric_base_id ? nav(`/masters/fabrics/${r.fabric_base_id}`) : undefined}
          sort={sort}
          onSort={onSort}
          pagination={variantsList.data?.pagination}
          onPage={setPage}
        />
      )}
    </>
  );
}

/* ==============================================================================
   2. 2-TIER FABRIC BASE COCKPIT & GSM VARIANTS GENERATOR
   ============================================================================== */
export function FabricDetailPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { can } = useAuth();

  const [saving, setSaving] = useState(false);

  // Lookups
  const categories = useLookup('material-categories');
  const uoms = useLookup('uoms');
  const gsmList = useLookup('gsm');
  const diaList = useLookup('dias');
  const yarns = useLookup('yarns');

  // Base Form State
  const [head, setHead] = useState<Record<string, any>>({
    base_code: '',
    base_name: '',
    category_id: '',
    fabric_type: 'KNIT',
    knit_structure: 'Single Jersey',
    structure: 'None / Standard',
    effect: 'None',
    yarn_id: '',
    finish_type: 'Bio-wash + Silicon Softener',
    printing: 'None',
    decoration: 'None',
    certification: 'GOTS',
    hsn_code: '6006',
    loss_percent: 0,
    base_uom: '',
    std_rate: '',
    image_url: '',
    description: '',
    generated_description: '',
    legacy_description: '',
    is_active: 1,
    composition_id: '',
  });

  // Fibre Composition Lines
  const [fibreLines, setFibreLines] = useState<FibreDetailLine[]>([
    { _key: 'fl_init_1', fibre_name: 'Cotton', percentage: 100 },
  ]);

  // GSM Variants List
  // GSM / Dia variants — GSM from the GSM master, Dia from the Dia master (chosen per row)
  const [variants, setVariants] = useState<FabricVariantLine[]>(isNew ? [] : [
    {
      _key: 'var_1',
      fabric_code: '',
      fabric_name: '',
      gsm_id: '',
      gsm_value: '',
      min_gsm: '',
      max_gsm: '',
      width_cm: '',
      width_uom: 'INCH',
      width_form: 'TUBULAR',
      dia_inch: '',
      gauge: '24 GG',
      std_rate: '',
      is_active: 1,
    } as FabricVariantLine,
  ]);

  // Load existing Base & Variants
  const qBase = useQuery({
    queryKey: ['fabric-base-detail', id],
    queryFn: async () => {
      const res = await http.get<any>(`/fabric-bases/${id}`);
      return res.data;
    },
    enabled: !isNew,
  });

  const qVariants = useQuery({
    queryKey: ['fabric-variants-by-base', id],
    queryFn: async () => {
      const res = await http.get<any>(`/fabrics?fabric_base_id=${id}&pageSize=100`);
      return Array.isArray(res.data) ? res.data : (res.data?.items || res.data?.rows || []);
    },
    enabled: !isNew,
  });

  // Populate data when loaded
  useEffect(() => {
    if (qBase.data) {
      const b = qBase.data;
      setHead({
        base_code: b.base_code || '',
        base_name: b.base_name || '',
        category_id: b.category_id || '',
        fabric_type: b.fabric_type || 'KNIT',
        knit_structure: b.knit_structure || 'Single Jersey',
        structure: b.structure || 'None / Standard',
        effect: b.effect || 'None',
        yarn_id: b.yarn_id || '',
        finish_type: b.finish_type || 'Bio-wash + Silicon Softener',
        printing: b.printing || 'None',
        decoration: b.decoration || 'None',
        certification: b.certification || 'GOTS',
        hsn_code: b.hsn_code || '6006',
        loss_percent: b.loss_percent || 0,
        base_uom: b.base_uom || '',
        std_rate: b.std_rate != null ? String(b.std_rate) : '',
        image_url: b.image_url || '',
        description: b.description || '',
        generated_description: b.generated_description || '',
        legacy_description: b.legacy_description || '',
        is_active: b.is_active ?? 1,
        composition_id: b.composition_id || '',
      });

      // Populate fibre composition
      if (b.composition_desc) {
        setFibreLines(parseCompositionToLines(b.composition_desc));
      }
    }
  }, [qBase.data]);

  useEffect(() => {
    if (qVariants.data && qVariants.data.length > 0) {
      setVariants(
        qVariants.data.map((v: any) => ({
          _key: `var_${v.id}`,
          id: v.id,
          fabric_code: v.fabric_code || '',
          fabric_name: v.fabric_name || '',
          gsm_id: v.gsm_id || '',
          gsm_value: v.gsm_value || '',
          min_gsm: v.min_gsm || '',
          max_gsm: v.max_gsm || '',
          width_cm: v.width_cm || '',
          grey_width: v.grey_width || '',
          finished_width: v.finished_width || '',
          usable_width: v.usable_width || '',
          width_uom: v.width_uom || 'INCH',
          width_form: v.width_form || 'TUBULAR',
          dia_inch: v.dia_inch || '',
          gauge: v.gauge || '24 GG',
          std_rate: v.std_rate ?? 0,
          is_active: v.is_active ?? 1,
        }))
      );
    }
  }, [qVariants.data]);

  // Defaults on new form
  useEffect(() => {
    if (isNew) {
      if (categories.data?.length && !head.category_id) {
        const cat = categories.data.find((c: any) => c.material_type === 'FABRIC' || c.code === 'CAT-FAB');
        if (cat) setHead((h) => ({ ...h, category_id: cat.id }));
      }
      if (uoms.data?.length && !head.base_uom) {
        const kg = uoms.data.find((u: any) => u.code === 'KG');
        if (kg) setHead((h) => ({ ...h, base_uom: kg.id }));
      }
      if (!head.base_code) {
        const rnd = Math.floor(1000 + Math.random() * 9000);
        setHead((h) => ({ ...h, base_code: `FB-${rnd}` }));
      }
    }
  }, [isNew, categories.data, uoms.data]);

  const fibreMaster = useMasterValues('FIBRE');

  // Base name follows the composition + construction ("100% Cotton Single Jersey") until the user types their own;
  // GSM / Dia are not part of the master (client 05-Oct-2026: they are picked in each transaction).
  const autoBaseName = useMemo(() => [fibreLines.filter((l) => Number(l.percentage) > 0 && l.fibre_name).map((l) => `${l.percentage}% ${l.fibre_name}`).join(' '),
    head.knit_structure, head.structure && head.structure !== 'None / Standard' ? head.structure : '', head.effect && head.effect !== 'None' ? head.effect : '']
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(), [fibreLines, head.knit_structure, head.structure, head.effect]);
  const [lastAuto, setLastAuto] = useState('');
  useEffect(() => {
    if (!isNew) return;
    if (!head.base_name || head.base_name === lastAuto) setHead((h) => ({ ...h, base_name: autoBaseName }));
    setLastAuto(autoBaseName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBaseName]);

  // Total Percentage Validator
  const totalPercentage = useMemo(() => {
    return fibreLines.reduce((acc, curr) => acc + (Number(curr.percentage) || 0), 0);
  }, [fibreLines]);

  const isValid100 = Math.abs(totalPercentage - 100) < 0.001;

  // Auto-derived Composition summary string
  const autoCompositionString = useMemo(() => {
    return fibreLines
      .filter((l) => Number(l.percentage) > 0 && l.fibre_name)
      .map((l) => `${l.percentage}% ${l.fibre_name}`)
      .join(' / ');
  }, [fibreLines]);

  const liveAutoDescription = useMemo(() => {
    return generateFabricAutoDescription(
      String(autoCompositionString || ''),
      String(head.effect || ''),
      String(head.knit_structure || ''),
      String(head.structure || '')
    );
  }, [autoCompositionString, head.effect, head.knit_structure, head.structure]);

  // Fibre Line handlers
  const handleAddFibreLine = () => {
    const used = new Set(fibreLines.map((l) => l.fibre_name));
    const nextFibre = fibreMaster.data?.map((x) => x.attr_value).find((p) => !used.has(p)) || '';
    const remaining = Math.max(0, 100 - totalPercentage);
    setFibreLines((s) => [...s, { _key: `fl_${++fibreLineSeq}`, fibre_name: nextFibre, percentage: remaining || 0 }]);
  };

  const handleUpdateFibreLine = (key: string, patch: Partial<FibreDetailLine>) => {
    setFibreLines((s) => s.map((line) => (line._key === key ? { ...line, ...patch } : line)));
  };

  const handleRemoveFibreLine = (key: string) => {
    if (fibreLines.length <= 1) {
      toast('At least one fibre is required', 'info');
      return;
    }
    setFibreLines((s) => s.filter((l) => l._key !== key));
  };

  // Variant handlers
  const handleAddVariant = (presetGsm?: number, dia?: number, rate?: number) => {
    const gsmMatch = presetGsm ? (gsmList.data || []).find((g: any) => Number(g.code) === presetGsm) : null;
    setVariants((s) => [
      ...s,
      {
        _key: `var_${++variantLineSeq}`,
        fabric_code: '',
        fabric_name: '',
        gsm_id: gsmMatch?.id || '',
        gsm_value: gsmMatch ? Number(gsmMatch.code) : '',
        min_gsm: gsmMatch ? Math.max(0, Number(gsmMatch.code) - 5) : '',
        max_gsm: gsmMatch ? Number(gsmMatch.code) + 5 : '',
        width_cm: dia ? Math.round(dia * 5) : '',
        dia_inch: dia || '',
        gauge: '24 GG',
        std_rate: rate || '',
        is_active: 1,
      } as FabricVariantLine,
    ]);
  };

  const handleUpdateVariant = (key: string, field: keyof FabricVariantLine, val: any) => {
    setVariants((s) =>
      s.map((v) => {
        if (v._key !== key) return v;
        const updated = { ...v, [field]: val };
        // If GSM dropdown changed, update gsm_value
        if (field === 'gsm_id') {
          const matchedGsm = (gsmList.data || []).find((g: any) => String(g.id) === String(val));
          if (matchedGsm) {
            updated.gsm_value = Number(matchedGsm.code) || matchedGsm.code;
            updated.min_gsm = Math.max(0, Number(matchedGsm.code) - 5);
            updated.max_gsm = Number(matchedGsm.code) + 5;
            updated.fabric_name = `${head.base_name || 'Fabric'} ${matchedGsm.code} GSM ${v.dia_inch ? `${v.dia_inch}" Dia` : ''}`;
          }
        }
        return updated;
      })
    );
  };

  const handleDuplicateVariant = (key: string) => {
    const target = variants.find((v) => v._key === key);
    if (!target) return;
    setVariants((s) => [
      ...s,
      {
        ...target,
        _key: `var_${++variantLineSeq}`,
        id: undefined,
        fabric_code: target.fabric_code ? `${target.fabric_code}-COPY` : '',
      },
    ]);
  };

  const handleRemoveVariant = (key: string) => {
    setVariants((s) => s.filter((v) => v._key !== key));
  };

  const editable = can(isNew ? 'MATERIAL.CREATE' : 'MATERIAL.UPDATE');

  // Auto-fill codes if empty
  const handleAutoGenerateCodes = () => {
    const baseCode = (head.base_code || 'FB01').toUpperCase().replace(/[^A-Z0-9]/g, '');
    setVariants((s) =>
      s.map((v) => {
        const gsm = v.gsm_value || 180;
        const dia = v.dia_inch ? `${v.dia_inch}D` : 'OW';
        return {
          ...v,
          fabric_code: `FAB-${baseCode}-${gsm}-${dia}`,
          fabric_name: `${head.base_name || 'Fabric'} ${gsm} GSM ${v.dia_inch ? `${v.dia_inch}" Dia` : ''}`,
        };
      })
    );
    toast('Generated standard Fabric Variant Item Codes', 'success');
  };

  // SAVE BATCH
  const handleSaveAll = async () => {
    if (!head.base_code?.trim()) {
      toast('Fabric Base Code is required', 'info');
      return;
    }
    if (!head.base_name?.trim()) {
      toast('Fabric Base Name is required', 'info');
      return;
    }
    if (!head.base_uom) {
      toast('Base UOM is required', 'info');
      return;
    }
    if (!isValid100) {
      toast(`Fibre composition must total exactly 100% (currently ${totalPercentage.toFixed(1)}%)`, 'info');
      return;
    }
    if (fibreLines.some((l) => !String(l.fibre_name || '').trim())) {
      toast('Choose the fibre on every composition row', 'info');
      return;
    }
    // GSM / Dia rows are optional (client 05-Oct-2026): GSM and Dia come from their masters in each PO / BOM line.
    // A fabric with no row still gets one plain item (no GSM / Dia) so it can be bought and planned.
    const baseSlug = head.base_code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const src = variants.length ? variants : [{ _key: `var_${++variantLineSeq}`, fabric_code: '', fabric_name: '', gsm_id: '', gsm_value: '', min_gsm: '', max_gsm: '',
      width_cm: '', width_uom: 'INCH', width_form: 'TUBULAR', dia_inch: '', gauge: '', std_rate: '', is_active: 1 } as FabricVariantLine];
    const rows = src.map((v) => {
      const gsm = v.gsm_id ? v.gsm_value : '';
      const dia = Number(v.dia_inch) > 0 ? Number(v.dia_inch) : 0;
      return {
        ...v,
        fabric_code: (v.fabric_code || '').trim() || ['FAB', baseSlug, gsm, dia ? `${dia}D` : ''].filter(Boolean).join('-'),
        fabric_name: (v.fabric_name || '').trim() || [head.base_name.trim(), gsm ? `${gsm} GSM` : '', dia ? `${dia}" Dia` : ''].filter(Boolean).join(' '),
      };
    });
    const dup = rows.find((v, i) => rows.findIndex((x) => x.fabric_code.toUpperCase() === v.fabric_code.toUpperCase()) !== i);
    if (dup) {
      toast(`Two rows have the same item code ${dup.fabric_code} — change the GSM / Dia or the code`, 'info');
      return;
    }
    setVariants(rows);

    setSaving(true);
    try {
      // 1. Create or Find Composition Record
      // the same composition is reused (one record per "95% Cotton / 5% Elastane"), with its fibre rows
      let compositionId = head.composition_id;
      if (autoCompositionString) {
        const found = await http.get<any>('/compositions', { q: autoCompositionString, pageSize: 50 }).catch(() => null);
        const same = (found?.data?.items ?? found?.data ?? []).find((c: any) => String(c.description || '').trim().toUpperCase() === autoCompositionString.toUpperCase());
        if (same) compositionId = same.id;
        else {
          const compRes = await http.post<any>('/compositions', {
            composition_code: `COMP-${Date.now().toString().slice(-6)}`,
            description: autoCompositionString,
            is_active: 1,
            details: fibreLines.filter((l) => Number(l.percentage) > 0 && l.fibre_name).map((l) => ({ fibre_name: l.fibre_name, percentage: Number(l.percentage) })),
          }).catch(() => null);
          compositionId = compRes?.data?.id ?? compositionId;
        }
      }

      // 2. Save Fabric Base Master
      const basePayload = {
        base_code: head.base_code.trim().toUpperCase(),
        base_name: head.base_name.trim(),
        category_id: head.category_id || null,
        fabric_type: head.fabric_type,
        knit_structure: head.knit_structure || null,
        structure: head.structure && head.structure !== 'None / Standard' ? head.structure : null,
        effect: head.effect && head.effect !== 'None' ? head.effect : null,
        yarn_id: head.yarn_id || null,
        finish_type: head.finish_type || null,
        printing: head.printing && head.printing !== 'None' ? head.printing : null,
        decoration: head.decoration && head.decoration !== 'None' ? head.decoration : null,
        certification: head.certification || 'NONE',
        hsn_code: head.hsn_code || '6006',
        loss_percent: Number(head.loss_percent) || 0,
        base_uom: head.base_uom,
        std_rate: Number(head.std_rate) || 0,
        image_url: head.image_url || null,
        description: head.description || autoCompositionString,
        generated_description: liveAutoDescription,
        legacy_description: head.legacy_description || null,
        composition_id: compositionId || null,
        is_active: head.is_active ? 1 : 0,
      };

      let baseId = id;
      if (isNew) {
        const created = await http.post<any>('/fabric-bases', basePayload);
        baseId = created.data?.id;
      } else {
        await http.put(`/fabric-bases/${id}`, basePayload);
      }

      // 3. Save / Synchronize Child Variants
      for (const v of rows) {
        const vPayload = {
          fabric_base_id: baseId,
          fabric_code: v.fabric_code.trim().toUpperCase(),
          fabric_name: v.fabric_name.trim(),
          category_id: head.category_id || null,
          fabric_type: head.fabric_type,
          knit_structure: head.knit_structure || null,
          composition_id: compositionId || null,
          gsm_id: v.gsm_id || null,
          min_gsm: v.min_gsm ? Number(v.min_gsm) : null,
          max_gsm: v.max_gsm ? Number(v.max_gsm) : null,
          width_cm: Number(v.width_cm) || 0,
          grey_width: v.grey_width ? Number(v.grey_width) : null,
          finished_width: v.finished_width ? Number(v.finished_width) : null,
          usable_width: v.usable_width ? Number(v.usable_width) : null,
          width_uom: v.width_uom || 'INCH',
          width_form: v.width_form || 'TUBULAR',
          dia_inch: Number(v.dia_inch) || 0,
          gauge: v.gauge || null,
          yarn_id: head.yarn_id || null,
          finish_type: head.finish_type || null,
          hsn_code: head.hsn_code || '6006',
          base_uom: head.base_uom,
          std_rate: Number(v.std_rate) || Number(head.std_rate) || 0,
          is_active: v.is_active ? 1 : 0,
        };

        if (v.id) {
          await http.put(`/fabrics/${v.id}`, vPayload);
        } else {
          await http.post('/fabrics', vPayload);
        }
      }

      toast('Fabric Base and All Variants saved successfully!', 'success');
      qc.invalidateQueries({ queryKey: ['fabric-bases'] });
      qc.invalidateQueries({ queryKey: ['fabrics'] });
      qc.invalidateQueries({ queryKey: ['fabric-base-detail', String(baseId)] });
      qc.invalidateQueries({ queryKey: ['fabric-variants-by-base', String(baseId)] });

      if (isNew) {
        nav(`/masters/fabrics/${baseId}`);
      }
    } catch (err: any) {
      // Name the failing fields ("fabric_code: This field is required") instead of only "data is invalid"
      const det = err instanceof ApiError && Array.isArray(err.details)
        ? (err.details as any[]).map((d) => `${d.field}: ${d.message}`).join('; ') : '';
      toast(err instanceof ApiError ? `${err.message}${det ? ` — ${det}` : ''}` : (err?.message || 'Failed to save fabric base'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm('Are you sure you want to delete this Fabric Base and its variants?')) return;
    try {
      await http.del(`/fabric-bases/${id}`);
      toast('Fabric Base deleted', 'success');
      qc.invalidateQueries({ queryKey: ['fabric-bases'] });
      qc.invalidateQueries({ queryKey: ['fabrics'] });
      nav('/masters/fabrics');
    } catch (err: any) {
      toast(err?.message || 'Failed to delete fabric base', 'info');
    }
  };

  if (!isNew && qBase.isLoading) return <LoadingBlock />;
  if (!isNew && qBase.isError) return <ErrorState error={qBase.error} />;

  return (
    <div className="space-y-6 pb-20">
      {/* Top Header */}
      <PageHeader
        title={isNew ? 'New Fabric Base Master' : `${head.base_name || 'Fabric Base'} (${head.base_code})`}
        subtitle="2-Tier Parent Master: Base Construction, Finish, Certification &amp; Linked GSM Variants"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-secondary" onClick={() => nav('/masters/fabrics')}>
              <ArrowLeft size={15} /> Back to List
            </button>
            {!isNew && can('MATERIAL.DELETE') && (
              <button type="button" className="btn-danger" onClick={handleDelete}>
                <Trash2 size={15} /> Delete
              </button>
            )}
            {editable && (
              <button
                type="button"
                className="btn-primary flex items-center gap-1.5 shadow-md hover:shadow-lg"
                onClick={handleSaveAll}
                disabled={saving}
              >
                {saving ? <Spinner size={15} /> : <Save size={15} />}
                {isNew ? 'Create Fabric Base & Variants' : 'Save All Changes'}
              </button>
            )}
          </div>
        }
      />

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 1: FABRIC BASE SPECIFICATIONS                                     */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      <div className="card p-5 border border-surface-border shadow-sm bg-white">
        <div className="flex items-center justify-between border-b border-surface-border pb-3 mb-4">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Layers size={16} />
            </span>
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-ink">
                1. Fabric Base Identity &amp; Construction
              </h2>
              <p className="text-xs text-ink-secondary">
                Universal identity (Weave, Finish, Certification) applied across all GSM variants
              </p>
            </div>
          </div>
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
            head.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-surface-header text-ink-secondary'
          }`}>
            <span className={`h-2 w-2 rounded-full ${head.is_active ? 'bg-emerald-500' : 'bg-slate-400'}`} />
            {head.is_active ? 'Active Master' : 'Draft Master'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label">Fabric Base Code *</label>
            <div className="flex gap-1">
              <Input
                value={head.base_code}
                disabled={!editable}
                onChange={(e) => setHead({ ...head, base_code: e.target.value.toUpperCase() })}
                placeholder="e.g. FB-00001"
                className="tabular-nums font-bold text-brand-700"
              />
              <button
                type="button"
                className="btn-secondary px-2 text-xs tabular-nums font-bold"
                title="Auto Generate Code"
                onClick={() => setHead({ ...head, base_code: `FB-${Math.floor(1000 + Math.random() * 9000)}` })}
              >
                Auto
              </button>
            </div>
          </div>

          <div className="lg:col-span-2">
            <label className="label">Fabric Base Name *</label>
            <Input
              value={head.base_name}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, base_name: e.target.value })}
              placeholder="e.g. Single Jersey (100% Combed Cotton)"
              className="font-semibold text-ink"
            />
          </div>

          <div>
            <label className="label">Material Category *</label>
            <Select
              value={head.category_id}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, category_id: e.target.value })}
              options={toOptions(categories.data)}
            />
          </div>

          <div>
            <label className="label">Fabric Type *</label>
            <MasterValueSelect type="FABRIC_TYPE" id="fab-type" value={head.fabric_type} disabled={!editable} onChange={(v) => setHead({ ...head, fabric_type: v })} />
          </div>

          <div>
            <label className="label">Construction / Fabric Type *</label>
            <MasterValueSelect type="KNIT_STRUCTURE" id="fab-construction" value={head.knit_structure} disabled={!editable} onChange={(v) => setHead({ ...head, knit_structure: v })} />
          </div>

          <div>
            <label className="label">Structure (Rib / Double Layer)</label>
            <MasterValueSelect type="STRUCTURE" id="fab-structure" value={head.structure} disabled={!editable} onChange={(v) => setHead({ ...head, structure: v })} />
          </div>

          <div>
            <label className="label">Effect / Design</label>
            <MasterValueSelect type="EFFECT" id="fab-effect" value={head.effect} disabled={!editable} onChange={(v) => setHead({ ...head, effect: v })} />
          </div>


          <div>
            <label className="label">Environmental Certification</label>
            <Select
              value={head.certification}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, certification: e.target.value })}
              options={CERTIFICATIONS}
            />
          </div>

          <div>
            <label className="label">Loss % (Wastage / Process)</label>
            <Input
              type="number"
              min="0"
              max="100"
              step="0.1"
              value={head.loss_percent}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, loss_percent: e.target.value })}
              placeholder="0.00"
              className="tabular-nums text-xs"
            />
          </div>

          <div>
            <label className="label">HSN Code</label>
            <Input
              value={head.hsn_code}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, hsn_code: e.target.value })}
              placeholder="6006"
              className="tabular-nums text-xs"
            />
          </div>

          <div>
            <label className="label">Base Inventory UOM *</label>
            <Select
              value={head.base_uom}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, base_uom: e.target.value })}
              options={toOptions(uoms.data)}
            />
          </div>

          <div>
            <label className="label">Standard Rate (₹ / UOM)</label>
            <Input
              type="number"
              min="0"
              step="0.01"
              placeholder="e.g. 260.00"
              value={head.std_rate}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, std_rate: e.target.value })}
              hint="Base costing rate auto-pulled into BOM &amp; estimation"
            />
          </div>

          <div>
            <label className="label">Master Status</label>
            <Select
              value={head.is_active}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, is_active: Number(e.target.value) })}
              options={[
                { value: 1, label: 'Active (Available for BOM / PO / Cutting)' },
                { value: 0, label: 'Inactive / Draft' },
              ]}
            />
          </div>

          <div className="lg:col-span-2">
            <label className="label">Yarn (for Knitting / BOM)</label>
            <Select
              value={head.yarn_id}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, yarn_id: e.target.value ? Number(e.target.value) : '' })}
              placeholder="— Select Yarn —"
              options={toOptions(yarns.data)}
              hint="Links this fabric to its raw yarn for CAD → BOM yarn calculation"
            />
          </div>

          {/* Auto-Generated Standard Fabric Description Card */}
          <div className="lg:col-span-4 rounded-lg border border-brand-200 bg-brand-50/50 p-3.5">
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-bold uppercase tracking-wider text-brand-800 flex items-center gap-1.5">
                <Sparkles size={14} className="text-brand-600" />
                Standard Auto-Generated Description (ERP Formula)
              </span>
              <span className="text-micro text-brand-600 font-medium bg-brand-100 px-2 py-0.5 rounded-full">
                Formula: Composition + Effect + Construction / Structure
              </span>
            </div>
            <div className="tabular-nums text-xs font-bold text-ink bg-white border border-brand-200 rounded p-2 shadow-xs">
              {liveAutoDescription || '(Select attributes to generate standardized description)'}
            </div>
          </div>

          <div className="lg:col-span-2">
            <label className="label">Fabric Description &amp; Technical Notes</label>
            <Input
              value={head.description}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, description: e.target.value })}
              placeholder="e.g. 100% Organic Combed Cotton Single Jersey with Bio-wash and silicon finish for ultra-soft handfeel."
            />
          </div>

          <div className="lg:col-span-2">
            <label className="label">Legacy Fabric Description (Migration Audit)</label>
            <Input
              value={head.legacy_description}
              disabled={!editable}
              onChange={(e) => setHead({ ...head, legacy_description: e.target.value })}
              placeholder="e.g. 100% COTTON Y/D SLUB JERSEY GSM:160 (Raw text from old ERP)"
              className="tabular-nums text-xs text-ink-secondary bg-surface-muted"
            />
          </div>
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 2: FIBRE COMPOSITION BREAKDOWN & DONUT VISUALIZER                 */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 7 Cols: Fibre Composition Table */}
        <div className="lg:col-span-7 space-y-4">
          <div className="card p-5 border border-surface-border">
            <div className="flex items-center justify-between border-b border-surface-border pb-3 mb-4">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-50 text-sky-600">
                  <Sparkles size={16} />
                </span>
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-ink">
                    2. Fibre Composition Breakdown
                  </h3>
                  <p className="text-xs text-ink-secondary">
                    Must total exactly <span className="font-bold text-ink">100%</span>
                  </p>
                </div>
              </div>
              {editable && (
                <button
                  type="button"
                  onClick={handleAddFibreLine}
                  className="btn-secondary flex items-center gap-1 text-xs"
                >
                  <Plus size={13} /> Add Fibre
                </button>
              )}
            </div>

            {/* Interactive Fibre Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-surface-border bg-surface-muted/75 text-caption font-bold uppercase text-ink-secondary">
                    <th className="py-2 px-2 w-8">#</th>
                    <th className="py-2 px-2">Fibre Name</th>
                    <th className="py-2 px-2 w-32 text-right">Ratio (%)</th>
                    {editable && <th className="py-2 px-2 w-12 text-center">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider">
                  {fibreLines.map((line, idx) => {
                    const color = FIBRE_COLOR_PALETTE[idx % FIBRE_COLOR_PALETTE.length];
                    return (
                      <tr key={line._key} className="hover:bg-surface-muted/50">
                        <td className="py-2 px-2">
                          <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: color }} />
                        </td>
                        <td className="py-1 px-2">
                          <MasterValueSelect type="FIBRE" compact id={`fab-fibre-${idx}`} value={line.fibre_name} disabled={!editable}
                            onChange={(v) => handleUpdateFibreLine(line._key, { fibre_name: v })} />
                        </td>
                        <td className="py-1 px-2 text-right">
                          <div className="relative inline-block w-24">
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="0.1"
                              value={line.percentage}
                              disabled={!editable}
                              onChange={(e) =>
                                handleUpdateFibreLine(line._key, {
                                  percentage: e.target.value === '' ? '' : parseFloat(e.target.value) || 0,
                                })
                              }
                              className="input py-1 px-2 text-right tabular-nums font-bold text-xs w-full pr-6"
                            />
                            <span className="absolute right-2 top-1.5 text-xs text-ink-muted font-bold">%</span>
                          </div>
                        </td>
                        {editable && (
                          <td className="py-1 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveFibreLine(line._key)}
                              className="rounded p-1 text-ink-muted hover:bg-rose-50 hover:text-rose-600 transition-colors"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-surface-border bg-surface-muted font-bold">
                    <td colSpan={2} className="py-2.5 px-2 text-right text-xs uppercase text-ink-secondary">
                      Total Percentage:
                    </td>
                    <td className={`py-2.5 px-2 text-right tabular-nums font-bold text-sm ${isValid100 ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {totalPercentage.toFixed(1)}%
                    </td>
                    {editable && <td />}
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        {/* Right 5 Cols: Live Composition Donut Chart */}
        <div className="lg:col-span-5 space-y-4">
          <div className="card p-4 overflow-hidden border border-surface-border">
            <div className="flex items-center justify-between border-b border-surface-border pb-2.5 mb-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-ink flex items-center gap-1.5">
                <PieIcon size={14} className="text-brand-600" /> Live Composition Visualizer
              </h3>
              {isValid100 ? (
                <span className="flex items-center gap-1 text-caption font-bold text-emerald-700">
                  <CheckCircle2 size={13} /> 100% Balanced
                </span>
              ) : (
                <span className="text-caption font-bold text-rose-600">
                  {totalPercentage > 100 ? `Over by ${(totalPercentage - 100).toFixed(1)}%` : `Under by ${(100 - totalPercentage).toFixed(1)}%`}
                </span>
              )}
            </div>

            {/* Dynamic SVG Donut Chart */}
            <div className="flex flex-col items-center justify-center my-2">
              <div className="relative w-40 h-40">
                <svg className="w-full h-full transform -rotate-90" viewBox="0 0 100 100">
                  <circle cx="50" cy="50" r="38" fill="transparent" stroke="#e2e8f0" strokeWidth="14" />
                  {(() => {
                    let accumulatedPct = 0;
                    const circumference = 2 * Math.PI * 38;
                    return fibreLines.map((item, idx) => {
                      const pct = Number(item.percentage) || 0;
                      if (pct <= 0) return null;
                      const strokeLength = (pct / 100) * circumference;
                      const strokeOffset = ((100 - accumulatedPct) / 100) * circumference;
                      accumulatedPct += pct;
                      const color = FIBRE_COLOR_PALETTE[idx % FIBRE_COLOR_PALETTE.length];
                      return (
                        <circle
                          key={item._key}
                          cx="50"
                          cy="50"
                          r="38"
                          fill="transparent"
                          stroke={color}
                          strokeWidth="14"
                          strokeDasharray={`${strokeLength} ${circumference - strokeLength}`}
                          strokeDashoffset={strokeOffset}
                          className="transition-all duration-500 ease-out"
                        />
                      );
                    });
                  })()}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
                  <span className={`text-xl font-bold tabular-nums ${isValid100 ? 'text-ink' : 'text-rose-600'}`}>
                    {totalPercentage.toFixed(0)}%
                  </span>
                  <span className="text-micro uppercase font-bold text-ink-muted">Composition</span>
                </div>
              </div>

              {/* Legend Badges */}
              <div className="mt-3 flex flex-wrap justify-center gap-1.5 w-full">
                {fibreLines.map((item, idx) => {
                  const color = FIBRE_COLOR_PALETTE[idx % FIBRE_COLOR_PALETTE.length];
                  const pct = Number(item.percentage) || 0;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={item._key}
                      className="flex items-center gap-1.5 rounded-full bg-surface-muted border border-surface-border px-2.5 py-0.5 text-caption font-medium text-ink"
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                      <span className="truncate max-w-[110px]">{item.fibre_name || 'Fibre'}</span>
                      <span className="tabular-nums font-bold text-ink">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Generated String */}
            <div className="mt-3 rounded bg-surface-muted p-2 text-center text-xs font-semibold text-ink border border-surface-border">
              <span className="text-ink-muted font-normal">Spec: </span>
              {autoCompositionString || '100% Organic Cotton'}
            </div>
          </div>
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SECTION 3: FABRIC GSM & WIDTH VARIANTS GENERATOR TABLE                    */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      <div className="card p-5 border border-surface-border shadow-sm bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-border pb-3 mb-4">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <SlidersHorizontal size={16} />
            </span>
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-ink">
                3. Fabric Variants / GSM &amp; Width Specifications
              </h2>
              <p className="text-xs text-ink-secondary">
                Individual inventory items (SKUs) with specific GSM, Tube Dia / Width, and Rates for Cutting &amp; Purchase
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {editable && (
              <>
                <button
                  type="button"
                  onClick={handleAutoGenerateCodes}
                  className="btn-secondary flex items-center gap-1 text-xs"
                  title="Auto-format Item Codes based on Base Code + GSM + Dia"
                >
                  <RefreshCw size={13} /> Auto-format Codes
                </button>
                <button
                  type="button"
                  onClick={() => handleAddVariant()}
                  className="btn-primary flex items-center gap-1 text-xs"
                >
                  <Plus size={13} /> Add GSM Variant
                </button>
              </>
            )}
          </div>
        </div>

        {/* Quick Add Presets Toolbar */}
        <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-lg bg-surface-muted p-2.5 border border-surface-border">
          <span className="text-xs font-bold text-ink flex items-center gap-1 mr-2">
            <Tag size={13} className="text-brand-600" /> Optional — add GSM / Dia items:
          </span>
          {(gsmList.data || []).slice(0, 10).map((g: any) => ({ gsm: Number(g.code), defaultDia: undefined as number | undefined, rate: undefined as number | undefined })).map((p) => {
            const added = variants.some((v) => Number(v.gsm_value) === p.gsm);
            return (
              <button
                key={p.gsm}
                type="button"
                onClick={() => handleAddVariant(p.gsm, p.defaultDia, p.rate)}
                disabled={!editable}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold transition-all ${
                  added
                    ? 'bg-surface-border text-ink hover:bg-surface-input'
                    : 'bg-white text-ink border border-surface-input hover:border-brand-500 hover:text-brand-700 hover:shadow-sm'
                }`}
              >
                {added && <Check size={12} className="text-brand-600" />}
                <span>+ {p.gsm} GSM</span>
              </button>
            );
          })}
        </div>

        {/* Variants Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-surface-border bg-surface-header/60 text-caption font-bold uppercase text-ink-secondary">
                <th className="py-2.5 px-3 w-8">#</th>
                <th className="py-2.5 px-2 min-w-[150px]">Item SKU Code *</th>
                <th className="py-2.5 px-2 min-w-[180px]">Fabric Item Name *</th>
                <th className="py-2.5 px-2 w-28">Target GSM</th>
                <th className="py-2.5 px-2 w-28">Min / Max GSM</th>
                <th className="py-2.5 px-2 w-32">Grey / Fin / Use Width (")</th>
                <th className="py-2.5 px-2 w-24">Form</th>
                <th className="py-2.5 px-2 w-20">Dia (")</th>
                <th className="py-2.5 px-2 w-20">Gauge</th>
                <th className="py-2.5 px-2 w-24 text-right">Std Rate (₹/Kg)</th>
                <th className="py-2.5 px-2 w-16 text-center">Status</th>
                {editable && <th className="py-2.5 px-2 w-14 text-center">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-divider">
              {variants.map((v, idx) => (
                <tr key={v._key} className="hover:bg-surface-muted/70">
                  <td className="py-2 px-3 font-bold text-ink-muted">{idx + 1}</td>
                  <td className="py-1 px-1">
                    <input
                      type="text"
                      placeholder="e.g. FAB-SJ-160-32D"
                      value={v.fabric_code}
                      disabled={!editable}
                      onChange={(e) => handleUpdateVariant(v._key, 'fabric_code', e.target.value)}
                      className="input py-1 px-2 tabular-nums font-bold text-brand-700 text-xs w-full"
                    />
                  </td>
                  <td className="py-1 px-1">
                    <input
                      type="text"
                      placeholder="e.g. Single Jersey 160 GSM 32 Dia"
                      value={v.fabric_name}
                      disabled={!editable}
                      onChange={(e) => handleUpdateVariant(v._key, 'fabric_name', e.target.value)}
                      className="input py-1 px-2 font-medium text-ink text-xs w-full"
                    />
                  </td>
                  <td className="py-1 px-1">
                    <select
                      value={v.gsm_id || ''}
                      disabled={!editable}
                      title="GSM (GSM master)"
                      onChange={(e) => handleUpdateVariant(v._key, 'gsm_id', e.target.value ? Number(e.target.value) : '')}
                      className="input py-1 px-1 tabular-nums font-bold text-xs w-full min-w-[72px]"
                    >
                      <option value="">GSM</option>
                      {(gsmList.data || []).map((g: any) => <option key={g.id} value={g.id}>{Number(g.code)}</option>)}
                    </select>
                  </td>
                  <td className="py-1 px-1">
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        placeholder="Min"
                        title="Min GSM"
                        value={v.min_gsm}
                        disabled={!editable}
                        onChange={(e) => handleUpdateVariant(v._key, 'min_gsm', e.target.value)}
                        className="input py-1 px-1 tabular-nums text-center text-xs w-1/2"
                      />
                      <span className="text-ink-muted">-</span>
                      <input
                        type="number"
                        placeholder="Max"
                        title="Max GSM"
                        value={v.max_gsm}
                        disabled={!editable}
                        onChange={(e) => handleUpdateVariant(v._key, 'max_gsm', e.target.value)}
                        className="input py-1 px-1 tabular-nums text-center text-xs w-1/2"
                      />
                    </div>
                  </td>
                  <td className="py-1 px-1">
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        placeholder="Grey"
                        title="Grey Width (inch)"
                        value={v.grey_width}
                        disabled={!editable}
                        onChange={(e) => handleUpdateVariant(v._key, 'grey_width', e.target.value)}
                        className="input py-1 px-1 tabular-nums text-center text-xs w-1/3"
                      />
                      <input
                        type="number"
                        placeholder="Fin"
                        title="Finished Width (inch)"
                        value={v.finished_width}
                        disabled={!editable}
                        onChange={(e) => handleUpdateVariant(v._key, 'finished_width', e.target.value)}
                        className="input py-1 px-1 tabular-nums text-center text-xs w-1/3"
                      />
                      <input
                        type="number"
                        placeholder="Use"
                        title="Usable Width (inch)"
                        value={v.usable_width}
                        disabled={!editable}
                        onChange={(e) => handleUpdateVariant(v._key, 'usable_width', e.target.value)}
                        className="input py-1 px-1 tabular-nums text-center text-xs w-1/3"
                      />
                    </div>
                  </td>
                  <td className="py-1 px-1">
                    <select
                      value={v.width_form || 'TUBULAR'}
                      disabled={!editable}
                      onChange={(e) => handleUpdateVariant(v._key, 'width_form', e.target.value)}
                      className="select py-1 px-1 text-caption font-semibold text-ink w-full"
                    >
                      <option value="TUBULAR">Tubular</option>
                      <option value="OPEN_WIDTH">Open Width</option>
                    </select>
                  </td>
                  <td className="py-1 px-1">
                    <select
                      value={Number(v.dia_inch) > 0 ? String(Number(v.dia_inch)) : ''}
                      disabled={!editable}
                      title="Dia (Dia master)"
                      onChange={(e) => handleUpdateVariant(v._key, 'dia_inch', e.target.value ? Number(e.target.value) : '')}
                      className="input py-1 px-1 tabular-nums text-xs w-full min-w-[64px]"
                    >
                      <option value="">Dia</option>
                      {Number(v.dia_inch) > 0 && !(diaList.data || []).some((d: any) => Number(d.code) === Number(v.dia_inch)) && (
                        <option value={String(Number(v.dia_inch))}>{Number(v.dia_inch)}"</option>
                      )}
                      {(diaList.data || []).map((d: any) => <option key={d.id} value={String(Number(d.code))}>{Number(d.code)}"</option>)}
                    </select>
                  </td>
                  <td className="py-1 px-1">
                    <input
                      type="text"
                      placeholder="24 GG"
                      value={v.gauge}
                      disabled={!editable}
                      onChange={(e) => handleUpdateVariant(v._key, 'gauge', e.target.value)}
                      className="input py-1 px-1 tabular-nums text-center text-xs w-full"
                    />
                  </td>
                  <td className="py-1 px-1 text-right">
                    <input
                      type="number"
                      step="0.5"
                      placeholder="420"
                      value={v.std_rate}
                      disabled={!editable}
                      onChange={(e) => handleUpdateVariant(v._key, 'std_rate', e.target.value)}
                      className="input py-1 px-2 tabular-nums font-bold text-right text-xs w-full"
                    />
                  </td>
                  <td className="py-1 px-1 text-center">
                    <button
                      type="button"
                      disabled={!editable}
                      onClick={() => handleUpdateVariant(v._key, 'is_active', v.is_active ? 0 : 1)}
                      className={`inline-flex rounded px-2 py-0.5 text-micro font-bold ${
                        v.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-surface-border text-ink-secondary'
                      }`}
                    >
                      {v.is_active ? 'Active' : 'Draft'}
                    </button>
                  </td>
                  {editable && (
                    <td className="py-1 px-1 text-center">
                      <div className="flex items-center justify-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDuplicateVariant(v._key)}
                          className="rounded p-1 text-ink-muted hover:bg-surface-header hover:text-ink"
                          title="Duplicate GSM Variant"
                        >
                          <Copy size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveVariant(v._key)}
                          className="rounded p-1 text-ink-muted hover:bg-rose-50 hover:text-rose-600"
                          title="Remove Variant"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Bottom Summary KPI Cards */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 pt-3 border-t border-surface-divider">
          <div className="rounded-lg bg-blue-50/60 border border-blue-200 p-3 text-center">
            <span className="text-caption font-bold uppercase tracking-wider text-blue-700">Total Variants</span>
            <div className="text-xl font-bold text-blue-900 mt-0.5">{variants.length}</div>
          </div>
          <div className="rounded-lg bg-emerald-50/60 border border-emerald-200 p-3 text-center">
            <span className="text-caption font-bold uppercase tracking-wider text-emerald-700">Active SKUs</span>
            <div className="text-xl font-bold text-emerald-900 mt-0.5">
              {variants.filter((v) => v.is_active).length}
            </div>
          </div>
          <div className="rounded-lg bg-amber-50/60 border border-amber-200 p-3 text-center">
            <span className="text-caption font-bold uppercase tracking-wider text-amber-700">Inactive / Drafts</span>
            <div className="text-xl font-bold text-amber-900 mt-0.5">
              {variants.filter((v) => !v.is_active).length}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
