import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, Save, Sparkles, CheckCircle2, Plus, Trash2, Cpu,
  Layers, Scissors, Disc, FileCheck,
  UploadCloud, Copy, Printer, FileSpreadsheet, GitBranch, Clock, Palette
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { http, ApiError } from '../../lib/api';
import { useLookup, toOptions } from '../../hooks/useLookup';
import { useToast } from '../../hooks/useToast';
import { Input, Select, Badge } from '../../components/ui';
import { fmtDecimal, fmtNumber, fmtDate, today } from '../../lib/format';
import {
  partKg, partKgWithExcess, partQtyWithExcess, partExcessPct, partQtyUnit, withPartWeight, readPartFactor, factorUnitLabel, isKgUom,
  type PartFactorUnit,
} from '../../lib/partWeight';
import { MasterValueSelect } from '../../components/MasterValueSelect';
import { MasterValueMultiSelect, MasterNumberSelect, DiaSpecSelect, splitParts, joinParts } from '../../components/MasterPickers';
import { useStyleColourMap, resolveColour, normPlacement, isBlocking, COLOUR_STATE_TEXT, type BuyerColourRef } from './cadColourMap';
import { createPortal } from 'react-dom';
import { MarkerFilesPanel, MarkerThumb, type MarkerFile } from './MarkerFilesPanel';

interface ColorwayRow {
  color_name: string;
  quantities: number[];
  cut_quantities?: number[];
  total_order_pcs?: number;
  total_cut_pcs?: number;
  required_qty?: number;
}

interface CadMarker {
  _key: string;
  id?: number;
  marker_ref: string;
  marker_name: string;
  length_mm: number;
  width_mm: number;
  fabric_dia_type: 'OPEN' | 'TUBE';
  dia_in?: number;
  dia_val?: string;
  dia_spec?: string;
  fabric_id?: number | string;
  fabric_type: string;
  gsm: number;
  direction: string;
  parts_in_lay: string;
  /** garment placement of the marker (FRONT / BACK …) — keys the buyer → internal colour mapping (client 19-Dec-2026) */
  placement?: string | null;
  lay_allowance_cm: number;
  width_allowance_in: number;
  rejection_pct?: number;
  fabric_allowance_pct?: number;
  lay_length_cm: number;
  table_width_in: number;
  fabric_wt_per_lay_g: number;
  no_of_pcs_lay: number;
  act_wt_per_pc_g?: number;
  avg_wt_per_pc_g: number;
  act_length_per_pc_cm?: number;
  req_length_per_pc_cm: number;
  total_req_qty: number;
  uom: 'KG' | 'MTR';
  sizes: string[];
  ratios: number[];
  colorways: ColorwayRow[];
}

interface FabricProgramRow {
  fabric_type: string;
  gsm: number;
  dia_spec: string;
  dia_val?: string;
  dia_type?: 'OPEN' | 'TUBE';
  color_name: string;
  order_qty_pcs: number;
  cut_qty_pcs?: number;   // F.PRGM: pieces incl. rejection / excess % — the net qty is for these
  net_qty: number;
  buffer_qty: number;
  sample_qty?: number;
  grand_total_qty: number;
  uom: string;
  /** internal colour the row is planned by (approved style colour mapping), e.g. WHITE AOP — client SRS 19-Dec-2026 */
  internal_colour_code?: string | null;
  internal_colour_name?: string | null;
  colour_process?: string | null;
  /** the buyer colours (exact name + code, placement) behind the row — printed on the cut sheet */
  buyer_colours?: BuyerColourRef[];
}

interface TrimItem {
  item_name: string;
  consumption_per_pc: number;
  uom: string;
  total_qty: number;
  remarks: string;
}

/** Flat-knit trim component kinds. Not every garment has a cuff, and extra add-on
 *  components (bottom rib, placket, tipping...) are added as OTHER. */
export type TrimComponentType = 'COLLAR' | 'CUFF' | 'OTHER';

export interface TrimComponent {
  key: string;
  type: TrimComponentType;
  label: string;
  /** Yarn weight per piece of this component, in grams. */
  weight_g: number;
}

export interface ComponentCell {
  dimension: string;
  pcs: number;
}

export interface CollarDimensionRow {
  size: string;
  /** Per-component dimension / piece count, keyed by TrimComponent.key. */
  values?: Record<string, ComponentCell>;
  // Legacy fixed columns — still written (mirrors the first Collar / Cuff component)
  // so older readers and saved sheets keep working.
  collar_dimension?: string;
  collar_pcs?: number;
  cuff_dimension?: string;
  cuff_pcs?: number;
}

export interface FlatKnitSpec {
  enabled: boolean;
  item_type: string;
  color: string;
  gsm: number;
  /** Sum of component weights (grams per garment set). Legacy sheets stored the whole set weight here. */
  weight_per_set_g: number;
  components?: TrimComponent[];
  component_totals?: Record<string, number>;
  size_rows: CollarDimensionRow[];
  total_collar_pcs: number;
  total_cuff_pcs: number;
  total_yarn_kg: number;
  remarks: string;
}

export interface SpecialPartRow {
  part_name: string;
  fabric_type: string;
  gsm?: number;
  dia_spec?: string;
  color: string;
  consumption_per_pc: number;
  uom: string;
  total_qty: number;
  /** Weight factor as entered for non-KG rows (MTRS / PCS); its meaning is set by kg_factor_unit. */
  kg_factor?: number;
  /** PER_KG = m (or pcs) per kg, e.g. draw cord 50 m/kg · G_PER = g per m (or per pc), e.g. 20 g/m. */
  kg_factor_unit?: PartFactorUnit;
  /** Per-kg equivalent (derived). Legacy rows carry only this and are read as PER_KG. */
  qty_per_kg?: number;
  /** Derived ACTUAL weight in KG (cutting sheet) — see lib/partWeight.ts (recomputed server-side). */
  total_kg?: number;
  /** Material picked from the fabric / trim master (client 19-Dec-2026); fabric_type keeps its name for older readers. */
  material_kind?: 'FABRIC' | 'TRIM';
  material_id?: number;
  /** Extra % on top of the actual requirement: in the fabric program / purchase, never on the cutting sheet. */
  excess_pct?: number;
  /** Derived: total_qty and total_kg including excess_pct. */
  total_qty_with_excess?: number;
  total_kg_with_excess?: number;
  remarks: string;
}

const COMPONENT_TYPE_LABEL: Record<TrimComponentType, string> = {
  COLLAR: 'Collar',
  CUFF: 'Cuff',
  OTHER: 'Other Component',
};

/** KG equivalent of a specialized part, or null when a non-KG row has no valid factor (shared calc). */
export const specialPartKg = (sp: SpecialPartRow): number | null => partKg(sp);

const withPartKg = (sp: SpecialPartRow): SpecialPartRow => withPartWeight(sp);

/** KG incl. the row's excess % — what the fabric program and purchase carry (client 19-Dec-2026). */
const specialPartKgWithExcess = (sp: SpecialPartRow): number | null => partKgWithExcess(sp);

/** "267.0 MTRS", "120.0 PCS", "6.00 KG" — a part quantity in its own unit. */
const partQtyText = (qty: number, uom: string): string =>
  isKgUom(uom) ? `${fmtDecimal(qty, 2)} KG` : `${fmtDecimal(qty, 1)} ${partQtyUnit(uom) === 'm' ? 'MTRS' : 'PCS'}`;
const isMtrPart = (sp: SpecialPartRow) => !isKgUom(sp.uom) && partQtyUnit(sp.uom) === 'm';

/** "50 m/kg", "20 g/m" ... for read-only displays; null when not set. */
const partFactorText = (sp: SpecialPartRow): string | null => {
  const { factor, unit } = readPartFactor(sp);
  if (!(factor > 0)) return null;
  return `${fmtDecimal(factor, 3)} ${factorUnitLabel(unit, sp.uom)}`;
};

const legacyWeightG = (w: number) => (w > 1 ? w : w * 1000);

/** Recompute component totals, yarn KG and the legacy collar/cuff mirror fields. */
export function recalculateFlatKnit(spec: FlatKnitSpec): FlatKnitSpec {
  const components = spec.components || [];
  const totals: Record<string, number> = {};
  components.forEach((c) => { totals[c.key] = 0; });
  const firstCollar = components.find((c) => c.type === 'COLLAR');
  const firstCuff = components.find((c) => c.type === 'CUFF');

  const size_rows = spec.size_rows.map((r) => {
    const values = { ...(r.values || {}) };
    components.forEach((c) => {
      totals[c.key] += Number(values[c.key]?.pcs) || 0;
    });
    return {
      ...r,
      values,
      collar_dimension: firstCollar ? values[firstCollar.key]?.dimension || '' : '',
      collar_pcs: firstCollar ? Number(values[firstCollar.key]?.pcs) || 0 : 0,
      cuff_dimension: firstCuff ? values[firstCuff.key]?.dimension || '' : '',
      cuff_pcs: firstCuff ? Number(values[firstCuff.key]?.pcs) || 0 : 0,
    };
  });

  const yarnKg = components.reduce((s, c) => s + (totals[c.key] || 0) * (Number(c.weight_g) || 0) / 1000, 0);
  const setWeight = components.reduce((s, c) => s + (Number(c.weight_g) || 0), 0);
  const hasPieces = Object.values(totals).some((cnt) => cnt > 0);
  const isEnabled = spec.enabled || yarnKg > 0 || hasPieces;

  return {
    ...spec,
    enabled: isEnabled,
    components,
    size_rows,
    component_totals: totals,
    weight_per_set_g: Math.round(setWeight * 1000) / 1000,
    total_collar_pcs: components.filter((c) => c.type === 'COLLAR').reduce((s, c) => s + (totals[c.key] || 0), 0),
    total_cuff_pcs: components.filter((c) => c.type === 'CUFF').reduce((s, c) => s + (totals[c.key] || 0), 0),
    total_yarn_kg: Math.round(yarnKg * 100) / 100,
  };
}

/**
 * Bring a saved / imported spec into the component structure. Legacy sheets had fixed
 * Collar + Cuff columns with yarn = collar pcs x set weight, so the collar component
 * inherits the whole set weight and cuff 0 g — totals stay exactly as before.
 */
export function normalizeFlatKnit(spec: FlatKnitSpec): FlatKnitSpec {
  if (spec.components && spec.components.length > 0) return recalculateFlatKnit(spec);
  const rows = spec.size_rows || [];
  const hasCuff = rows.some((r) => (Number(r.cuff_pcs) || 0) > 0 || (r.cuff_dimension || '').trim() !== '');
  const components: TrimComponent[] = [
    { key: 'collar', type: 'COLLAR', label: 'Collar', weight_g: legacyWeightG(Number(spec.weight_per_set_g) || 0) },
  ];
  if (hasCuff) components.push({ key: 'cuff', type: 'CUFF', label: 'Cuff', weight_g: 0 });
  const size_rows = rows.map((r) => {
    const values: Record<string, ComponentCell> = {
      collar: { dimension: r.collar_dimension || '', pcs: Number(r.collar_pcs) || 0 },
    };
    if (hasCuff) values.cuff = { dimension: r.cuff_dimension || '', pcs: Number(r.cuff_pcs) || 0 };
    return { ...r, values };
  });
  return recalculateFlatKnit({ ...spec, components, size_rows });
}

/** An empty marker for a new CAD sheet. */
function blankMarker(): CadMarker {
  return {
    _key: `m_${Date.now()}`, marker_ref: '1A', marker_name: '', length_mm: 0, width_mm: 0, fabric_dia_type: 'OPEN',
    fabric_type: '', gsm: 0, direction: 'ONEWAY', parts_in_lay: '', lay_allowance_cm: 10, width_allowance_in: 2,
    lay_length_cm: 0, table_width_in: 0, fabric_wt_per_lay_g: 0, no_of_pcs_lay: 1, avg_wt_per_pc_g: 0,
    req_length_per_pc_cm: 0, total_req_qty: 0, uom: 'KG', sizes: [], ratios: [], colorways: [],
  };
}

interface CadJob { id: number; job_no: string; buyer_id: number | null; buyer_name?: string; styles: { style_id: number; style_code: string; order_qty: number }[] }

export default function CadRequirementDetailPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const styles = useLookup('styles');
  const fabrics = useLookup('fabrics');
  // IO no is picked from the jobs (sales orders); the style list then narrows to the job's styles
  const jobs = useQuery({ queryKey: ['procurement-jobs'], queryFn: async () => (await http.get<{ data: CadJob[] }>('/procurement/jobs')).data ?? [], staleTime: 60_000 });

  const [activeTab, setActiveTab] = useState<'MARKERS' | 'F_PRGM' | 'CUT' | 'TRIMS' | 'OUTPUT' | 'RATIO_PATTI'>('MARKERS');
  const [activeMarkerIdx, setActiveMarkerIdx] = useState(0);
  // Fabric Dia box text while typing — the box can be cleared / retyped without the marker snapping back to the CAD width's dia
  const [diaDraft, setDiaDraft] = useState<string | null>(null);
  useEffect(() => setDiaDraft(null), [activeMarkerIdx]);
  const [saving, setSaving] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [importing, setImporting] = useState(false);

  // Header State
  const [header, setHeader] = useState({
    req_no: '',
    req_date: today(),
    style_id: '',
    buyer_id: '',
    internal_ir_no: '',
    order_qty: 0,
    cad_type: 'KNIT_SJ' as 'KNIT_SJ' | 'KNIT_FLEECE' | 'WOVEN' | 'MULTI_PART',
    uom: 'KG' as 'KG' | 'MTR',
    cad_version: 'V01',
    rejection_pct: 0,     // new CAD: header Rejection / Fabric Loss start at 0 — markers carry their own % (client 28-Oct-2026)
    fabric_allowance_pct: 0,
    marker_efficiency: 85,
    special_notes: '',
    status: 'DRAFT',
    remarks: '',
  });
  // marker report PDF / CAD file per marker, with the layout picture (client 05-Oct-2026)
  const [markerFiles, setMarkerFiles] = useState<MarkerFile[]>([]);

  // Markers State — a new CAD starts empty (one blank marker); a saved CAD loads its own markers
  const [markers, setMarkers] = useState<CadMarker[]>([blankMarker()]);

  // Consolidated Fabric Program & Cutting Lay
  const [fabricProgram, setFabricProgram] = useState<FabricProgramRow[]>([]);
  const [cuttingLay, setCuttingLay] = useState<FabricProgramRow[]>([]);

  // Trims, flat-knit collar / cuff and specialized parts — empty on a new CAD (no sample data)
  const [trims, setTrims] = useState<TrimItem[]>([]);
  const [flatKnitSpec, setFlatKnitSpec] = useState<FlatKnitSpec>(() => normalizeFlatKnit({
    enabled: false, item_type: '', color: '', gsm: 0, weight_per_set_g: 0, size_rows: [],
    total_collar_pcs: 0, total_cuff_pcs: 0, total_yarn_kg: 0, remarks: '',
  }));
  const [specialParts, setSpecialParts] = useState<SpecialPartRow[]>([]);
  const [foamKhadaItems, setFoamKhadaItems] = useState<{
    id?: string;
    item_name: string;
    material_spec?: string;
    color?: string;
    width_in?: number | string;
    consumption_per_pc?: number;
    total_mtrs: number;
    remarks?: string;
  }[]>([]);

  const syncSizesFromMarkers = () => {
    if (!markers.length) {
      toast('No markers found to sync sizes from', 'warning');
      return;
    }
    // Garments per size = colour-wise maximum across markers: body and rib markers of the
    // same garment are NOT added together (that doubled the collar / cuff pcs).
    const perColour: Record<string, Record<string, { order: number; cut: number }>> = {};
    markers.forEach((m) => {
      (m.sizes || []).forEach((sz, sIdx) => {
        if (!sz) return;
        (m.colorways || []).forEach((cw) => {
          const c = (cw.color_name || 'Solid').trim().toUpperCase();
          perColour[c] = perColour[c] || {};
          const cur = perColour[c][sz] || { order: 0, cut: 0 };
          const o = Number(cw.quantities?.[sIdx]) || 0;
          const k = Number(cw.cut_quantities?.[sIdx]) || o;
          perColour[c][sz] = { order: Math.max(cur.order, o), cut: Math.max(cur.cut, k) };
        });
      });
    });
    const sizeMap: Record<string, { order: number; cut: number }> = {};
    Object.values(perColour).forEach((sizes) => Object.entries(sizes).forEach(([sz, v]) => {
      if (!sizeMap[sz]) sizeMap[sz] = { order: 0, cut: 0 };
      sizeMap[sz].order += v.order;
      sizeMap[sz].cut += v.cut;
    }));

    const existingRowMap = new Map(flatKnitSpec.size_rows.map((r) => [r.size, r]));
    const comps = flatKnitSpec.components || [];
    const newRows: CollarDimensionRow[] = Object.entries(sizeMap).map(([sz, counts]) => {
      const existing = existingRowMap.get(sz);
      const values: Record<string, ComponentCell> = {};
      comps.forEach((c) => {
        values[c.key] = {
          dimension: existing?.values?.[c.key]?.dimension || `${sz} ${c.label}`,
          pcs: counts.cut || counts.order || 0,
        };
      });
      return { size: sz, values };
    });

    if (newRows.length === 0) {
      toast('No size breakdown found in markers', 'info');
      return;
    }

    const updated = recalculateFlatKnit({
      ...flatKnitSpec,
      size_rows: newRows,
    });
    setFlatKnitSpec(updated);
    toast(`Synced ${newRows.length} sizes with piece counts from CAD markers!`, 'success');
  };

  // Flat-knit components (Collar / Cuff / other add-ons) — selectable per section
  const [newComponentType, setNewComponentType] = useState<TrimComponentType>('CUFF');

  const addFlatKnitComponent = (type: TrimComponentType) => {
    const comps = flatKnitSpec.components || [];
    const sameType = comps.filter((c) => c.type === type).length;
    const base = type === 'OTHER' ? 'Component' : COMPONENT_TYPE_LABEL[type];
    const comp: TrimComponent = {
      key: `c_${Date.now()}`,
      type,
      label: sameType > 0 || type === 'OTHER' ? `${base} ${sameType + 1}` : base,
      weight_g: 0,
    };
    setFlatKnitSpec(recalculateFlatKnit({
      ...flatKnitSpec,
      components: [...comps, comp],
      size_rows: flatKnitSpec.size_rows.map((r) => ({
        ...r,
        values: { ...(r.values || {}), [comp.key]: { dimension: '', pcs: 0 } },
      })),
    }));
  };

  const updateFlatKnitComponent = (key: string, patch: Partial<TrimComponent>) => {
    setFlatKnitSpec(recalculateFlatKnit({
      ...flatKnitSpec,
      components: (flatKnitSpec.components || []).map((c) => {
        if (c.key !== key) return c;
        const next = { ...c, ...patch };
        // Changing the type renames an untouched default label
        if (patch.type && patch.label === undefined && c.label === COMPONENT_TYPE_LABEL[c.type]) {
          next.label = COMPONENT_TYPE_LABEL[patch.type];
        }
        return next;
      }),
    }));
  };

  const removeFlatKnitComponent = (key: string) => {
    setFlatKnitSpec(recalculateFlatKnit({
      ...flatKnitSpec,
      components: (flatKnitSpec.components || []).filter((c) => c.key !== key),
      size_rows: flatKnitSpec.size_rows.map((r) => {
        const values = { ...(r.values || {}) };
        delete values[key];
        return { ...r, values };
      }),
    }));
  };

  const setFlatKnitCell = (rowIdx: number, key: string, patch: Partial<ComponentCell>) => {
    const size_rows = flatKnitSpec.size_rows.map((r, i) => {
      if (i !== rowIdx) return r;
      const cur = r.values?.[key] || { dimension: '', pcs: 0 };
      return { ...r, values: { ...(r.values || {}), [key]: { ...cur, ...patch } } };
    });
    setFlatKnitSpec(recalculateFlatKnit({ ...flatKnitSpec, size_rows }));
  };

  /**
   * Mens / Boys presets — same meaning as before components existed: yarn = counted
   * collar pcs x set weight. The whole set weight goes on the primary counted component
   * (the first Collar, else the first component); other components keep their weights.
   */
  const applyFlatKnitPreset = (setWeightG: number, remarks: string) => {
    let comps = flatKnitSpec.components || [];
    let size_rows = flatKnitSpec.size_rows;
    if (comps.length === 0) {
      comps = [{ key: 'collar', type: 'COLLAR', label: 'Collar', weight_g: 0 }];
      size_rows = size_rows.map((r) => ({
        ...r,
        values: { ...(r.values || {}), collar: r.values?.collar || { dimension: '', pcs: 0 } },
      }));
    }
    const primary = comps.find((c) => c.type === 'COLLAR') || comps[0];
    const components = comps.map((c) => (c.key === primary.key ? { ...c, weight_g: setWeightG } : c));
    const updated = recalculateFlatKnit({ ...flatKnitSpec, components, size_rows, remarks });
    setFlatKnitSpec(updated);
    return { updated, primary };
  };

  const curJob = (jobs.data ?? []).find((j) => j.job_no === header.internal_ir_no);
  const jobStyles = curJob?.styles ?? [];
  const pickJob = (jobNo: string) => {
    const j = (jobs.data ?? []).find((x) => x.job_no === jobNo);
    setHeader((p) => {
      const keep = j?.styles.find((st) => String(st.style_id) === p.style_id);
      const st = keep ?? (j?.styles.length === 1 ? j.styles[0] : undefined);
      return {
        ...p, internal_ir_no: jobNo,
        buyer_id: j?.buyer_id ? String(j.buyer_id) : p.buyer_id,
        style_id: st ? String(st.style_id) : (j ? '' : p.style_id),
        order_qty: st?.order_qty || p.order_qty,
      };
    });
  };
  const pickStyle = (styleId: string) => {
    const st = jobStyles.find((x) => String(x.style_id) === styleId);
    setHeader((p) => ({ ...p, style_id: styleId, order_qty: st?.order_qty || p.order_qty }));
  };

  // Load existing requirement
  const { data: existingData, isLoading: loadingExisting } = useQuery({
    queryKey: ['cad-requirement-detail', id],
    queryFn: async () => {
      if (isNew) return null;
      const res = await http.get<{ data: any }>(`/cad-requirements/${id}`);
      return res.data;
    },
    enabled: !isNew,
  });

  useEffect(() => {
    if (existingData) {
      setHeader({
        req_no: existingData.req_no || '',
        req_date: existingData.req_date?.slice(0, 10) || today(),
        style_id: existingData.style_id ? String(existingData.style_id) : '',
        buyer_id: existingData.buyer_id ? String(existingData.buyer_id) : '',
        internal_ir_no: existingData.internal_ir_no || '',
        order_qty: Number(existingData.order_qty) || 1000,
        cad_type: existingData.cad_type || 'KNIT_SJ',
        uom: existingData.uom || (existingData.cad_type === 'WOVEN' ? 'MTR' : 'KG'),
        cad_version: existingData.cad_version || 'V01',
        rejection_pct: Number(existingData.rejection_pct ?? 3.0),
        fabric_allowance_pct: Number(existingData.fabric_allowance_pct ?? 10.0),
        marker_efficiency: Number(existingData.marker_efficiency) || 85,
        special_notes: existingData.special_notes || '',
        status: existingData.status || 'DRAFT',
        remarks: existingData.remarks || '',
      });
      setMarkerFiles(Array.isArray(existingData.marker_files) ? existingData.marker_files : []);

      if (existingData.markers?.length) {
        setMarkers(
          existingData.markers.map((m: any, idx: number) => ({
            _key: `m_${m.id || idx}`,
            id: m.id,
            marker_ref: m.marker_ref || `M${idx + 1}`,
            marker_name: m.marker_name || `Marker ${m.marker_ref || idx + 1}`,
            length_mm: Number(m.length_mm) || 0,
            width_mm: Number(m.width_mm) || 0,
            fabric_dia_type: m.fabric_dia_type || 'OPEN',
            fabric_type: m.fabric_type || 'Main Fabric',
            gsm: Number(m.gsm) || 160,
            direction: m.direction || 'ONEWAY',
            parts_in_lay: m.parts_in_lay || '',
            placement: m.placement || '',
            lay_allowance_cm: Number(m.lay_allowance_cm ?? 10.0),
            width_allowance_in: Number(m.width_allowance_in ?? (m.fabric_dia_type === 'TUBE' ? 1.0 : 2.0)),
            rejection_pct: m.rejection_pct != null ? Number(m.rejection_pct) : Number(existingData.rejection_pct ?? 3.0),
            fabric_allowance_pct: m.fabric_allowance_pct != null ? Number(m.fabric_allowance_pct) : Number(existingData.fabric_allowance_pct ?? 10.0),
            // dia_in = actual fabric dia (NOT table width). If never stored, derive from table_width_in - allowance.
            dia_in: m.dia_in != null ? (
              // saved before 09-Oct-2026 the dia was stored as round(table width) (60 for a 58" fabric) — take the allowance off
              Number(m.table_width_in) > 0 && Number(m.width_allowance_in ?? 2) > 0 && Number(m.dia_in) === Math.round(Number(m.table_width_in))
                ? Math.round(Number(m.table_width_in) - Number(m.width_allowance_in ?? (m.fabric_dia_type === 'TUBE' ? 1.0 : 2.0)))
                : Number(m.dia_in)
            ) : (
              m.table_width_in
                ? Math.max(0, Math.round(Number(m.table_width_in) - Number(m.width_allowance_in ?? (m.fabric_dia_type === 'TUBE' ? 1.0 : 2.0))))
                : (m.width_mm ? Math.round(Number(m.width_mm) / 25.4) : undefined)
            ),
            dia_val: m.dia_val || (m.dia_in ? `${m.dia_in}"` : undefined),
            dia_spec: m.dia_spec || (m.dia_in ? `${m.dia_in}" ${m.fabric_dia_type || 'OPEN'}` : undefined),
            lay_length_cm: Number(m.lay_length_cm) || 0,
            table_width_in: Number(m.table_width_in) || 0,
            fabric_wt_per_lay_g: Number(m.fabric_wt_per_lay_g) || 0,
            no_of_pcs_lay: Number(m.no_of_pcs_lay) || 1,
            act_wt_per_pc_g: Number(m.act_wt_per_pc_g) || 0,
            avg_wt_per_pc_g: Number(m.avg_wt_per_pc_g) || 0,
            act_length_per_pc_cm: Number(m.act_length_per_pc_cm) || 0,
            req_length_per_pc_cm: Number(m.req_length_per_pc_cm) || 0,
            total_req_qty: Number(m.total_req_qty) || 0,
            uom: m.uom || existingData.uom || 'KG',
            sizes: Array.isArray(m.sizes) ? m.sizes : ['S', 'M', 'L'],
            ratios: Array.isArray(m.ratios) ? m.ratios : [1, 2, 1],
            colorways: Array.isArray(m.colorways) ? m.colorways : [],
          }))
            // dia text always from the (corrected) actual dia
            .map((m: CadMarker) => (Number(m.dia_in) > 0 ? { ...m, dia_val: `${m.dia_in}"`, dia_spec: `${m.dia_in}" ${m.fabric_dia_type || 'OPEN'}` } : m))
        );
      }

      if (existingData.fabric_program?.length) {
        setFabricProgram(existingData.fabric_program);
      }
      if (existingData.cutting_lay?.length) {
        setCuttingLay(existingData.cutting_lay);
      }

      if (existingData.flat_knit_spec) {
        setFlatKnitSpec(normalizeFlatKnit(existingData.flat_knit_spec));
      } else if (existingData.dataJson?.flat_knit_spec) {
        setFlatKnitSpec(normalizeFlatKnit(existingData.dataJson.flat_knit_spec));
      }

      if (existingData.special_parts?.length) {
        setSpecialParts(existingData.special_parts.map(withPartKg));
      } else if (existingData.dataJson?.special_parts?.length) {
        setSpecialParts(existingData.dataJson.special_parts.map(withPartKg));
      }

      if (existingData.trims?.length) {
        setTrims(existingData.trims);
      } else if (existingData.dataJson?.trims?.length) {
        setTrims(existingData.dataJson.trims);
      }

      if (existingData.foam_khada_items?.length) {
        setFoamKhadaItems(existingData.foam_khada_items);
      } else if (existingData.dataJson?.foam_khada_items?.length) {
        setFoamKhadaItems(existingData.dataJson.foam_khada_items);
      }
    }
  }, [existingData, isNew]);

  // Active Marker shortcut
  const activeMarker = markers[activeMarkerIdx] || markers[0];

  // Mathematical Engine (Pure Reactive Client-side Calculation)
  const isWoven = header.cad_type === 'WOVEN' || header.uom === 'MTR';

  /**
   * Cutting lay sheet row from its fabric program row (client call 09-Oct-2026): the fabric program comes over ditto,
   * less the fabric (process) loss % — bulk = (grand − sample) × (1 − loss), sample = sample × (1 − loss).
   * The F.PRGM grand total already contains the sample, so the sample is split out, not added on top.
   */
  const lossPctFor = (fp?: { fabric_type?: string; gsm?: number | string; dia_val?: string }) => {
    if (fp?.fabric_type) {
      const matched = markers.filter((m) =>
        m.fabric_type === fp.fabric_type
        && (!fp.gsm || !m.gsm || Number(m.gsm) === Number(fp.gsm))
        && (!fp.dia_val || !m.dia_val || String(m.dia_val) === String(fp.dia_val))
      );
      const pool = matched.length ? matched : markers.filter((m) => m.fabric_type === fp.fabric_type);
      const withLoss = pool.filter((m) => m.fabric_allowance_pct != null && !isNaN(Number(m.fabric_allowance_pct)));
      if (withLoss.length) {
        const wSum = withLoss.reduce((s, m) => s + (Number(m.total_req_qty) || 0), 0);
        if (wSum > 0) return Math.round((withLoss.reduce((s, m) => s + (Number(m.total_req_qty) || 0) * Number(m.fabric_allowance_pct), 0) / wSum) * 100) / 100;
        return Math.round((withLoss.reduce((s, m) => s + Number(m.fabric_allowance_pct), 0) / withLoss.length) * 100) / 100;
      }
    }
    const allBase = markers.reduce((s, m) => s + (Number(m.total_req_qty) || 0), 0);
    if (allBase > 0) {
      return Math.round((markers.reduce((s, m) => s + (Number(m.total_req_qty) || 0) * (Number(m.fabric_allowance_pct ?? header.fabric_allowance_pct) || 0), 0) / allBase) * 100) / 100;
    }
    if (markers.length > 0 && markers[0].fabric_allowance_pct != null) return Number(markers[0].fabric_allowance_pct) || 0;
    return header.fabric_allowance_pct != null && !isNaN(Number(header.fabric_allowance_pct))
      ? Number(header.fabric_allowance_pct) : (isWoven ? 2.0 : 12.0);
  };
  const cutQtyFor = (fp: { fabric_type?: string; gsm?: number | string; dia_val?: string; grand_total_qty?: number | string; sample_qty?: number | string } | undefined, lossPct = lossPctFor(fp)) => {
    const grand = Number(fp?.grand_total_qty) || 0;
    const sample = Number(fp?.sample_qty) || 0;
    const k = 1 - lossPct / 100.0;
    const bulk = Math.round(Math.max(0, grand - sample) * k * 100) / 100;
    const smp = Math.round(sample * k * 100) / 100;
    return { net_qty: bulk, sample_qty: smp, grand_total_qty: Math.round((bulk + smp) * 100) / 100 };
  };
  const sameFabricRow = (a: { fabric_type?: string; color_name?: string; dia_val?: string }, b: { fabric_type?: string; color_name?: string; dia_val?: string }) =>
    a.fabric_type === b.fabric_type && a.color_name === b.color_name && (!a.dia_val || !b.dia_val || a.dia_val === b.dia_val);

  const runCalculation = () => {
    setCalculating(true);
    try {
      const updatedMarkers = markers.map((m) => {
        const lengthMm = Number(m.length_mm) || 0;
        const widthMm = Number(m.width_mm) || 0;
        const diaType = m.fabric_dia_type === 'TUBE' ? 'TUBE' : 'OPEN';
        const gsm = Number(m.gsm) || 160;

        const layAllowance = Number(m.lay_allowance_cm ?? 10.0);
        const widthAllowance = Number(m.width_allowance_in ?? (diaType === 'TUBE' ? 1.0 : 2.0));
        const markerIsWoven = (m.uom === 'MTR') || isWoven;
        const markerRejectionPct = m.rejection_pct != null ? Number(m.rejection_pct) : Number(header.rejection_pct ?? 0);
        const markerFabAllowancePct = m.fabric_allowance_pct != null ? Number(m.fabric_allowance_pct) : Number(header.fabric_allowance_pct ?? 0);

        // Lay length in cm: (Length mm / 10) + allowance
        const layLenCm = Math.round(((lengthMm / 10.0) + layAllowance) * 10) / 10;
        // Marker actual dia in inches:
        const actualDiaIn = Number(m.dia_in) > 0 ? Number(m.dia_in) : (widthMm > 0 ? Math.round(widthMm / 25.4) : 0);
        // Table width in inches: (actual dia or width mm / 25.4) + width allowance (+2")
        const tblWidthIn = Math.round(((actualDiaIn > 0 ? actualDiaIn : (widthMm / 25.4)) + widthAllowance) * 100) / 100;
        const diaIn = actualDiaIn > 0 ? actualDiaIn : (tblWidthIn > widthAllowance ? Math.round(tblWidthIn - widthAllowance) : 0);
        const diaVal = `${diaIn}"`;
        const diaSpec = `${diaVal} ${diaType}`;

        const sumRatios = m.ratios.reduce((a, b) => a + (Number(b) || 0), 0);

        let fabricWtLay = 0;
        let pcsLay = 1;
        let actWtPc = 0;
        let avgWtPc = 0;
        let actLenPc = 0;
        let reqLenPc = 0;

        if (!markerIsWoven) {
          const layerMult = diaType === 'TUBE' ? 2 : 1;
          fabricWtLay = Math.round(((layLenCm * (tblWidthIn * 2.54) * gsm / 10000.0) * layerMult) * 1000) / 1000;
          pcsLay = Math.max(1, sumRatios * layerMult);
          actWtPc = Math.round((fabricWtLay / pcsLay) * 10000) / 10000;
          avgWtPc = Math.round((actWtPc * (1 + (markerFabAllowancePct / 100.0))) * 10000) / 10000;
        } else {
          pcsLay = Math.max(1, sumRatios);
          actLenPc = Math.round((layLenCm / pcsLay) * 10000) / 10000;
          reqLenPc = Math.round((actLenPc * (1 + (markerFabAllowancePct / 100.0))) * 10000) / 10000;
        }

        let markerTotalReq = 0;
        const updatedColorways = m.colorways.map((cw) => {
          const qtys = (cw.quantities || []).map((q) => Number(q) || 0);
          const cutQtys = qtys.map((q) => Math.ceil(q * (1 + (markerRejectionPct / 100.0)) - 1e-9))   // − 1e-9: 100 × 1.1 = 110.00000000000001 must stay 110;
          const totOrder = qtys.reduce((a, b) => a + b, 0);
          const totCut = cutQtys.reduce((a, b) => a + b, 0);

          let reqQty = 0;
          if (!markerIsWoven) {
            reqQty = Math.round(((avgWtPc * totCut) / 1000.0) * 1000) / 1000;
          } else {
            reqQty = Math.round(((reqLenPc * totCut) / 100.0) * 1000) / 1000;
          }

          markerTotalReq += reqQty;

          return {
            ...cw,
            quantities: qtys,
            cut_quantities: cutQtys,
            total_order_pcs: totOrder,
            total_cut_pcs: totCut,
            required_qty: reqQty,
          };
        });

        const markerUom = markerIsWoven ? 'MTR' : (m.uom || 'KG');
        return {
          ...m,
          uom: markerUom,
          lay_length_cm: layLenCm,
          table_width_in: tblWidthIn,
          dia_in: diaIn,
          dia_val: diaVal,
          dia_spec: diaSpec,
          rejection_pct: markerRejectionPct,
          fabric_allowance_pct: markerFabAllowancePct,
          fabric_wt_per_lay_g: fabricWtLay,
          no_of_pcs_lay: pcsLay,
          act_wt_per_pc_g: actWtPc,
          avg_wt_per_pc_g: avgWtPc,
          act_length_per_pc_cm: actLenPc,
          req_length_per_pc_cm: reqLenPc,
          total_req_qty: Math.round(markerTotalReq * 100) / 100,
          colorways: updatedColorways,
        };
      });

      setMarkers(updatedMarkers);

      // Consolidate Fabric Program (F.PRGM) & Cutting Lay (CUT)
      const fabMap: Record<string, any> = {};
      updatedMarkers.forEach((m) => {
        const markerIsWoven = m.uom === 'MTR' || isWoven;
        const tableDiaIn = Math.round(m.table_width_in || ((m.dia_in || 0) + (m.width_allowance_in || 2)));
        const diaV = `${tableDiaIn}"`;
        const diaT = m.fabric_dia_type === 'TUBE' ? 'TUBE' : 'OPEN';
        const mUom = m.uom || (markerIsWoven ? 'MTR' : 'KG');
        const key = `${m.fabric_type || 'Main Fabric'}_${markerIsWoven ? 0 : (m.gsm || 0)}_${diaV}_${diaT}_${mUom}`;
        if (!fabMap[key]) {
          fabMap[key] = {
            fabric_type: m.fabric_type || 'Main Fabric',
            gsm: markerIsWoven ? 0 : (m.gsm || 160),
            dia_val: diaV,
            dia_type: diaT,
            dia_spec: `${diaV} ${diaT}`,
            uom: mUom,
            colorways: {},
          };
        }
        m.colorways.forEach((cw) => {
          // planned by the buyer colour, unless an approved mapping gives this placement × buyer colour an internal
          // colour (FRONT · PAGEANT BLUE → WHITE AOP); the buyer colours behind the row are kept for the cut sheet
          const res = resolveColour(colourMap.data, m.placement, cw.color_name || 'Solid', colourCodes);
          const internal = res.state === 'MAPPED' && res.map?.internal_colour_name ? res.map : null;
          const cName = internal?.internal_colour_name ?? (cw.color_name || 'Solid');
          if (!fabMap[key].colorways[cName]) {
            fabMap[key].colorways[cName] = { order_pcs: 0, cut_pcs: 0, net_qty: 0, internal: null, buyers: [] as BuyerColourRef[] };
          }
          if (internal) fabMap[key].colorways[cName].internal = internal;
          const buyers: BuyerColourRef[] = fabMap[key].colorways[cName].buyers;
          if (!buyers.some((b) => b.name === res.buyer_colour_name && (b.placement || '') === (res.placement || '') && (b.internal || '') === (internal?.internal_colour_name || ''))) {
            buyers.push({
              placement: res.placement, name: res.buyer_colour_name, code: res.buyer_colour_code, map_id: res.map?.id ?? null, revision: res.map?.revision_no ?? null,
              mode: res.mode, internal: internal?.internal_colour_name ?? null, process: internal?.process_type ?? null,
            });
          }
          fabMap[key].colorways[cName].order_pcs += Number(cw.total_order_pcs) || 0;
          fabMap[key].colorways[cName].cut_pcs += Number(cw.total_cut_pcs) || 0;
          fabMap[key].colorways[cName].net_qty += Number(cw.required_qty) || 0;
        });
      });

      const fpLines: FabricProgramRow[] = [];
      const cutLines: FabricProgramRow[] = [];

      Object.values(fabMap).forEach((fab: any) => {
        Object.entries(fab.colorways).forEach(([cName, d]: [string, any]) => {
          const existingFp = fabricProgram.find(
            (p) => p.fabric_type === fab.fabric_type && p.color_name === cName && p.dia_val === fab.dia_val
          );
          const sample = Number(existingFp?.sample_qty || 0);
          const net = Math.round(d.net_qty * 10) / 10;
          const roundedNet = Math.ceil(net);
          const buffer = Math.max(1, Math.round(roundedNet * 0.02));
          const grand = roundedNet + buffer + sample;

          fpLines.push({
            fabric_type: fab.fabric_type,
            gsm: fab.gsm,
            dia_val: fab.dia_val,
            dia_type: fab.dia_type,
            dia_spec: fab.dia_spec,
            color_name: cName,
            internal_colour_code: d.internal?.internal_colour_code ?? null,
            internal_colour_name: d.internal?.internal_colour_name ?? null,
            colour_process: d.internal?.process_type ?? null,
            buyer_colours: d.buyers,
            order_qty_pcs: d.order_pcs,
            cut_qty_pcs: d.cut_pcs,
            net_qty: net,
            buffer_qty: buffer,
            sample_qty: sample,
            grand_total_qty: grand,
            uom: fab.uom || (isWoven ? 'MTR' : 'KG'),
          });

          const cut = cutQtyFor({ fabric_type: fab.fabric_type, gsm: fab.gsm, dia_val: fab.dia_val, grand_total_qty: grand, sample_qty: sample });

          cutLines.push({
            fabric_type: fab.fabric_type,
            gsm: fab.gsm,
            dia_val: fab.dia_val,
            dia_type: fab.dia_type,
            dia_spec: fab.dia_spec,
            color_name: cName,
            internal_colour_code: d.internal?.internal_colour_code ?? null,
            internal_colour_name: d.internal?.internal_colour_name ?? null,
            colour_process: d.internal?.process_type ?? null,
            buyer_colours: d.buyers,
            order_qty_pcs: d.cut_pcs,
            net_qty: cut.net_qty,
            buffer_qty: 0,
            sample_qty: cut.sample_qty,
            grand_total_qty: cut.grand_total_qty,
            uom: fab.uom || (isWoven ? 'MTR' : 'KG'),
          });
        });
      });

      setFabricProgram(fpLines);
      setCuttingLay(cutLines);
      setHeader((p) => ({ ...p, status: 'CALCULATED' }));
      if (colourProblems.length) toast(`Calculated — but a special colour is not ready: ${colourProblems.slice(0, 3).join('; ')}${colourProblems.length > 3 ? ' …' : ''}`, 'warning');
      else toast('CAD consumption calculation completed successfully!', 'success');
    } catch {
      toast('Calculation failed', 'error');
    } finally {
      setCalculating(false);
    }
  };

  /**
   * Fabric meterage of a knitted F.PRGM row: processes such as compacting are
   * measured and charged in metres, so the KG indent is also shown in metres.
   * m = KG × 1000 ÷ (GSM × width in m); tubular fabric has two layers (width × 2).
   */
  const fabricMeterage = (fp: { grand_total_qty?: number | string; gsm?: number | string; dia_val?: string; dia_spec?: string; dia_type?: string }) => {
    if (isWoven) return null;
    const kg = Number(fp.grand_total_qty) || 0;
    const gsm = Number(fp.gsm) || 0;
    const dia = parseFloat(String(fp.dia_val || fp.dia_spec || '').replace(/[^0-9.]/g, '')) || 0;
    const tube = fp.dia_type === 'TUBE' || String(fp.dia_spec || '').includes('TUBE');
    const widthM = dia * 0.0254 * (tube ? 2 : 1);
    if (!(kg > 0 && gsm > 0 && widthM > 0)) return null;
    return Math.round((kg * 1000) / (gsm * widthM));
  };

  /**
   * Cut pieces (order + rejection / excess %) behind a F.PRGM row. Rows saved before 28-Oct-2026 have no
   * cut_qty_pcs, so it is worked out from the markers of the same fabric / table dia / colour.
   */
  const fpCutPcs = (fp: FabricProgramRow) => {
    if (Number(fp.cut_qty_pcs) > 0) return Number(fp.cut_qty_pcs);
    let pcs = 0;
    markers.forEach((m) => {
      const tableDia = `${Math.round(m.table_width_in || ((m.dia_in || 0) + (m.width_allowance_in || 2)))}"`;
      if ((m.fabric_type || 'Main Fabric') !== fp.fabric_type || (fp.dia_val && tableDia !== fp.dia_val)) return;
      const rej = m.rejection_pct != null ? Number(m.rejection_pct) : Number(header.rejection_pct) || 0;
      (m.colorways || []).filter((cw) => (cw.color_name || 'Solid') === fp.color_name).forEach((cw) => {
        (cw.quantities || []).forEach((q) => { pcs += Math.ceil((Number(q) || 0) * (1 + rej / 100.0) - 1e-9); });
      });
    });
    return pcs;
  };

  // Grand KPI Metrics
  const summaryKpis = useMemo(() => {
    // Order qty in garments, from the main fabric only (the first marker's fabric): per colour × size
    // the largest marker quantity, summed. Body + rib / collar markers of the same garment must not add
    // up (4900 + 4900 is not 9800) — a rib often carries its own colour name, so other fabrics are
    // accessories of the same order quantity (client call 29-Sep-2026). Body markers split by size add.
    const mainFabric = (markers[0]?.fabric_type || '').trim().toUpperCase();
    const cellPcs: Record<string, number> = {};
    markers.filter((m) => (m.fabric_type || '').trim().toUpperCase() === mainFabric).forEach((m) => (m.colorways || []).forEach((cw) => {
      const c = (cw.color_name || 'Solid').trim().toUpperCase();
      (cw.quantities || []).forEach((q, i) => {
        const k = `${c}|${String(m.sizes?.[i] ?? i).trim().toUpperCase()}`;
        cellPcs[k] = Math.max(cellPcs[k] || 0, Number(q) || 0);
      });
    }));
    const markerOrderPcs = Object.values(cellPcs).reduce((a, b) => a + b, 0);
    const totalOrderPcs = markerOrderPcs || header.order_qty;
    // Order qty with excess (cut pieces incl. rejection %), same main-fabric rule
    const cellCut: Record<string, number> = {};
    markers.filter((m) => (m.fabric_type || '').trim().toUpperCase() === mainFabric).forEach((m) => {
      const rej = m.rejection_pct != null ? Number(m.rejection_pct) : Number(header.rejection_pct) || 0;
      (m.colorways || []).forEach((cw) => {
        const c = (cw.color_name || 'Solid').trim().toUpperCase();
        (cw.quantities || []).forEach((q, i) => {
          const k = `${c}|${String(m.sizes?.[i] ?? i).trim().toUpperCase()}`;
          cellCut[k] = Math.max(cellCut[k] || 0, Math.ceil((Number(q) || 0) * (1 + rej / 100.0) - 1e-9));
        });
      });
    });
    const totalCutPcs = Object.values(cellCut).reduce((a, b) => a + b, 0) || totalOrderPcs;

    // Separate Knitted Fabric (KG) and Woven / Foam Interlinings (MTR)
    const grandFabricKg = fabricProgram.length > 0
      ? fabricProgram.filter((f) => f.uom !== 'MTR').reduce((sum, f) => sum + Number(f.grand_total_qty || 0), 0)
      : markers.filter((m) => m.uom !== 'MTR').reduce((sum, m) => sum + Number(m.total_req_qty || 0), 0);

    const grandFabricMtr = fabricProgram.length > 0
      ? fabricProgram.filter((f) => f.uom === 'MTR').reduce((sum, f) => sum + Number(f.grand_total_qty || 0), 0)
      : markers.filter((m) => m.uom === 'MTR').reduce((sum, m) => sum + Number(m.total_req_qty || 0), 0);

    const totalFoamKhadaMtrs = foamKhadaItems.reduce((sum, fk) => sum + (Number(fk.total_mtrs) || 0), 0);

    // Fabric loss % is taken OFF the knitted fabric to give the actual piece weight. It is the markers' own
    // Fabric Loss % (e.g. 12%), weighted by each marker's fabric — the header box is only a "set all markers"
    // helper and stays 0 when the markers carry their own % (client 28-Oct-2026)
    const lossBase = markers.reduce((s, m) => s + (Number(m.total_req_qty) || 0), 0);
    const markerLoss = lossBase > 0
      ? markers.reduce((s, m) => s + (Number(m.total_req_qty) || 0) * (Number(m.fabric_allowance_pct ?? header.fabric_allowance_pct) || 0), 0) / lossBase
      : (markers.length > 0 && markers[0].fabric_allowance_pct != null ? Number(markers[0].fabric_allowance_pct) : Number(header.fabric_allowance_pct) || 0);
    const lossPct = Math.round(markerLoss * 100) / 100;
    // For Knitted garments: piece weight is strictly based on Knitted Fabric (KG). MTR (Foam / Khada) is strictly excluded!
    const avgGarmentCons = totalOrderPcs > 0 ? ((isWoven ? grandFabricMtr : grandFabricKg) / totalOrderPcs) : 0;
    const actGarmentCons = avgGarmentCons * (1 - lossPct / 100.0);

    const collarYarnKg = (flatKnitSpec.enabled || Number(flatKnitSpec.total_yarn_kg || 0) > 0) ? Number(flatKnitSpec.total_yarn_kg || 0) : 0;
    // Foldings / tapes / cords: the ACTUAL figures go to the cutting sheet, the fabric program (and so the grand total,
    // purchase and BOM) carries each part's excess % on top (client 19-Dec-2026)
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const kgParts = specialParts.filter((p) => isKgUom(p.uom));
    const mtrParts = specialParts.filter(isMtrPart);
    // Tapes / cords / PCS items bought by weight: MTRS (or PCS) / qty-per-KG factor
    const nonKgParts = specialParts.filter((p) => !isKgUom(p.uom));
    const cutFoldingKg = r3(kgParts.reduce((sum, p) => sum + (Number(p.total_qty) || 0), 0));
    const foldingFabricKg = r3(kgParts.reduce((sum, p) => sum + (partKgWithExcess(p) || 0), 0));
    const cutTapesMtrs = r3(mtrParts.reduce((sum, p) => sum + (Number(p.total_qty) || 0), 0));
    const totalTapesMtrs = r3(mtrParts.reduce((sum, p) => sum + partQtyWithExcess(p), 0));
    const cutTapesKg = r3(nonKgParts.reduce((sum, p) => sum + (specialPartKg(p) || 0), 0));
    const tapesKg = r3(nonKgParts.reduce((sum, p) => sum + (partKgWithExcess(p) || 0), 0));
    const partsMissingKgFactor = nonKgParts.filter((p) => specialPartKg(p) == null && (Number(p.total_qty) || 0) > 0).length;
    const partsKg = r3(collarYarnKg + foldingFabricKg + tapesKg);
    const cutPartsKg = r3(collarYarnKg + cutFoldingKg + cutTapesKg);

    const grandTotalMaterial = isWoven
      ? Math.round(grandFabricMtr * 100) / 100
      : Math.round((grandFabricKg + partsKg) * 100) / 100;

    // Average per piece from the bottom totals — knitted fabric PLUS collar/cuff yarn, foldings, tapes & cords
    const partsKgPerPc = totalOrderPcs > 0 ? partsKg / totalOrderPcs : 0;
    const avgConsInclParts = totalOrderPcs > 0
      ? (isWoven ? avgGarmentCons : grandTotalMaterial / totalOrderPcs)
      : 0;
    // Actual piece weight = average piece weight less the fabric loss % on the fabric part only.
    // the parts count at their actual weight here — the excess % is a buying allowance, not in the garment
    const actualPieceWt = totalOrderPcs > 0
      ? (isWoven ? actGarmentCons : actGarmentCons + cutPartsKg / totalOrderPcs)
      : 0;

    return {
      totalOrderPcs,
      /** false = no marker quantities yet; the order qty is the header's (pieces) */
      orderFromMarkers: markerOrderPcs > 0,
      totalCutPcs,
      grandFabric: Math.round((isWoven ? grandFabricMtr : grandFabricKg) * 100) / 100,
      grandFabricKg: Math.round(grandFabricKg * 100) / 100,
      grandFabricMtr: Math.round((grandFabricMtr + totalFoamKhadaMtrs) * 100) / 100,
      totalFoamKhadaMtrs: Math.round(totalFoamKhadaMtrs * 100) / 100,
      avgGarmentCons: Math.round(avgGarmentCons * 10000) / 10000,
      actGarmentCons: Math.round(actGarmentCons * 10000) / 10000,
      collarYarnKg,
      foldingFabricKg,
      totalTapesMtrs,
      tapesKg,
      partsKg,
      /** actual (no excess) — cutting sheet */
      cutFoldingKg,
      cutTapesMtrs,
      cutTapesKg,
      cutPartsKg,
      partsExcessKg: r3(partsKg - cutPartsKg),
      partsMissingKgFactor,
      partsKgPerPc: Math.round(partsKgPerPc * 100000) / 100000,
      avgConsInclParts: Math.round(avgConsInclParts * 100000) / 100000,
      actualPieceWt: Math.round(actualPieceWt * 100000) / 100000,
      lossPct,
      grandTotalMaterial,
      uom: isWoven ? 'MTR' : 'KG',
    };
  }, [markers, fabricProgram, header.order_qty, header.rejection_pct, header.fabric_allowance_pct, isWoven, flatKnitSpec, specialParts, foamKhadaItems]);

  // Marker Operations
  const addMarker = () => {
    const nextRef = `${markers.length + 1}A`;
    const newM: CadMarker = {
      _key: `m_${Date.now()}`,
      marker_ref: nextRef,
      marker_name: `${header.req_no || 'CAD'} ${nextRef}`,
      length_mm: 2000,
      width_mm: 1500,
      fabric_dia_type: 'OPEN',
      fabric_type: markers[0]?.fabric_type || 'Single Jersey',
      gsm: markers[0]?.gsm || 160,
      direction: 'ONEWAY',
      parts_in_lay: '',
      lay_allowance_cm: 10,
      width_allowance_in: 2,
      lay_length_cm: 210,
      table_width_in: 61,
      fabric_wt_per_lay_g: 0,
      no_of_pcs_lay: 1,
      avg_wt_per_pc_g: 0,
      req_length_per_pc_cm: 0,
      total_req_qty: 0,
      uom: isWoven ? 'MTR' : 'KG',
      sizes: markers[0]?.sizes ? [...markers[0].sizes] : ['S', 'M', 'L'],
      ratios: markers[0]?.ratios ? [...markers[0].ratios] : [1, 1, 1],
      colorways: markers[0]?.colorways ? JSON.parse(JSON.stringify(markers[0].colorways)) : [
        { color_name: 'Color 1', quantities: [100, 200, 100] }
      ],
    };
    setMarkers([...markers, newM]);
    setActiveMarkerIdx(markers.length);
    toast(`Marker ${nextRef} added`, 'info');
  };

  const duplicateActiveMarker = () => {
    if (!activeMarker) return;
    const nextRef = `${activeMarker.marker_ref}_COPY`;
    const dup: CadMarker = {
      ...JSON.parse(JSON.stringify(activeMarker)),
      _key: `m_${Date.now()}`,
      marker_ref: nextRef,
      marker_name: `${activeMarker.marker_name} (Copy)`,
    };
    delete dup.id;
    setMarkers([...markers, dup]);
    setActiveMarkerIdx(markers.length);
    toast(`Marker duplicated as ${nextRef}`, 'info');
  };

  const removeActiveMarker = () => {
    if (markers.length <= 1) {
      toast('At least one marker is required', 'warning');
      return;
    }
    const copy = markers.filter((_, i) => i !== activeMarkerIdx);
    setMarkers(copy);
    setActiveMarkerIdx(Math.max(0, activeMarkerIdx - 1));
    toast('Marker removed', 'info');
  };

  // colourways are picked from the IO's sales order colours (client 05-Oct-2026: typed colours mismatch the order)
  const jobColours = useQuery({
    queryKey: ['cad-job-colours', header.internal_ir_no, header.style_id],
    queryFn: async () => (await http.get<{ data: any[] }>('/cad-requirements/job-colours', { io_no: header.internal_ir_no, style_id: header.style_id || undefined })).data ?? [],
    enabled: !!header.internal_ir_no,
    staleTime: 60_000,
  });

  // Buyer → internal colour mapping of the style (client SRS 19-Dec-2026): marker placement + buyer colour → the
  // internal colour the fabric program is planned by (FRONT + PAGEANT BLUE → WHITE AOP · AOP)
  const colourMap = useStyleColourMap(header.style_id);
  const colourCodes = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const c of (colourMap.data?.colours ?? []) as any[]) out[String(c.color_name).trim().toUpperCase()] = c.color_code ?? null;
    for (const c of (jobColours.data ?? []) as any[]) out[String(c.color_name).trim().toUpperCase()] = c.color_code ?? out[String(c.color_name).trim().toUpperCase()] ?? null;
    return out;
  }, [colourMap.data, jobColours.data]);
  /** special colours that stop the release: internal colour not approved yet, or the marker has no placement */
  const colourProblems = useMemo(() => {
    if (!colourMap.data?.in_use) return [] as string[];
    const out = new Set<string>();
    markers.forEach((m) => (m.colorways || []).forEach((cw) => {
      const pcs = (cw.quantities || []).reduce((a, q) => a + (Number(q) || 0), 0);
      if (!(pcs > 0) || !cw.color_name) return;
      const r = resolveColour(colourMap.data, m.placement, cw.color_name, colourCodes);
      if (isBlocking(r.state)) out.add(`Marker ${m.marker_ref}${r.placement ? ` (${r.placement})` : ''} · ${cw.color_name}: ${COLOUR_STATE_TEXT[r.state]}`);
    }));
    return [...out];
  }, [colourMap.data, markers, colourCodes]);
  const markerNeedsPlacement = !activeMarker?.placement && (activeMarker?.colorways || []).some((cw) => cw.color_name
    && resolveColour(colourMap.data, null, cw.color_name, colourCodes).state === 'NO_PLACEMENT');

  // sales order size breakdown & pure order quantities (without excess)
  const jobBreakdown = useQuery({
    queryKey: ['cad-job-breakdown', header.internal_ir_no, header.style_id],
    queryFn: async () => (await http.get<{ data: any }>('/cad-requirements/job-breakdown', { io_no: header.internal_ir_no, style_id: header.style_id || undefined })).data,
    enabled: !!header.internal_ir_no,
    staleTime: 60_000,
  });

  // SET order (one SO line per part, e.g. TOP + BOTTOM): the CAD is cut per set and the piece weight is per set
  // (client 28-Oct-2026). Display only — the header order qty and the BOM stay in pieces.
  const setInfo = jobBreakdown.data?.is_set
    ? {
        parts: ((jobBreakdown.data.parts ?? []) as { part_name: string | null }[]).map((p) => p.part_name).filter(Boolean).join(' + '),
        pcsPerSet: Number(jobBreakdown.data.pcs_per_set) || 2,
        orderPcs: Number(jobBreakdown.data.total_order_qty) || 0,
        setQty: Number(jobBreakdown.data.total_set_qty) || 0,
      }
    : null;
  // order qty shown in the CAD's unit: before any marker quantity, a set order shows its sets (the header is pieces)
  const shownOrderQty = !summaryKpis.orderFromMarkers && setInfo ? setInfo.setQty : summaryKpis.totalOrderPcs;
  const shownCutQty = !summaryKpis.orderFromMarkers && setInfo ? setInfo.setQty : summaryKpis.totalCutPcs;
  const unitLabel = setInfo ? 'Sets' : 'Pcs';

  // ---- Specialized parts are worked out colour-wise from the order's colours (client 19-Dec-2026: each garment colour
  // takes its own folding / tape colour, so CAD calculates every colour separately)
  const orderColours: string[] = useMemo(
    () => [...new Set(((jobColours.data ?? []) as any[]).map((c) => String(c.color_name || '').trim()).filter(Boolean))],
    [jobColours.data],
  );
  const upc = (v: unknown) => String(v ?? '').trim().toUpperCase();
  // order pcs of a colour: the main-fabric markers' order qty of the colour, else the sales order's
  const colourOrderPcs = useMemo(() => {
    const out: Record<string, number> = {};
    const mainFabric = upc(markers[0]?.fabric_type);
    const cell: Record<string, number> = {};
    markers.filter((m) => upc(m.fabric_type) === mainFabric).forEach((m) => (m.colorways || []).forEach((cw) => {
      const c = upc(cw.color_name);
      if (!c) return;
      (cw.quantities || []).forEach((q, i) => {
        const k = `${c}\u0001${upc(m.sizes?.[i] ?? i)}`;
        cell[k] = Math.max(cell[k] || 0, Number(q) || 0);
      });
    }));
    Object.entries(cell).forEach(([k, q]) => { const c = k.split('\u0001')[0]; out[c] = (out[c] || 0) + q; });
    for (const cw of (jobBreakdown.data?.colorways ?? []) as any[]) {
      const c = upc(cw.color_name);
      if (c && !(out[c] > 0)) out[c] = (cw.quantities || []).reduce((a: number, b: any) => a + (Number(b) || 0), 0);
    }
    return out;
  }, [markers, jobBreakdown.data]);
  /** pieces a part row is worked out on: its colour's order pcs, else the whole order */
  const partBasePcs = (colour: string | null | undefined) => colourOrderPcs[upc(colour)] || Number(header.order_qty) || 0;
  const partQtyFromCons = (sp: SpecialPartRow) => Math.round((Number(sp.consumption_per_pc) || 0) * partBasePcs(sp.color) * 100) / 100;

  /** Patch one part row; recalcQty = total qty again from consumption × the colour's pieces. */
  const updatePart = (idx: number, patch: Partial<SpecialPartRow>, recalcQty = false) =>
    setSpecialParts((rows) => rows.map((r, i) => {
      if (i !== idx) return r;
      const next = { ...r, ...patch };
      if (recalcQty && (Number(next.consumption_per_pc) || 0) > 0) next.total_qty = partQtyFromCons(next);
      return withPartKg(next);
    }));
  const blankPart = (color: string): SpecialPartRow => ({
    part_name: '', fabric_type: '', dia_spec: '', color, consumption_per_pc: 0, uom: 'KG', total_qty: 0, total_kg: 0, excess_pct: 0, remarks: '',
  });
  /** "+ Add Specialized Part" adds one row per order colour (one row when the IO has no colours yet). */
  const addPartRows = () => setSpecialParts((p) => [...p, ...(orderColours.length ? orderColours : ['']).map(blankPart)]);
  /** Copy a part to every order colour it is not on yet (same part + material); the copy's qty is worked out for its colour. */
  const splitPartByColour = (idx: number) => {
    const rows = specialParts;
    const r = rows[idx];
    if (!r) return;
    const key = (x: SpecialPartRow) => `${upc(x.part_name)}|${upc(x.fabric_type)}`;
    const taken = new Set(rows.filter((x, i) => i !== idx && key(x) === key(r)).map((x) => upc(x.color)));
    const colours = orderColours.filter((c) => !taken.has(upc(c)));
    if (!colours.length) { toast('This part already has a row for every order colour', 'info'); return; }
    const cons = Number(r.consumption_per_pc) || 0;
    // no consumption (a typed total): the total is shared over the colours by their pieces
    const pcsSum = colours.reduce((a, c) => a + (colourOrderPcs[upc(c)] || 0), 0);
    const made = colours.map((c) => withPartKg({
      ...r,
      color: c,
      total_qty: cons > 0
        ? Math.round(cons * partBasePcs(c) * 100) / 100
        : Math.round((Number(r.total_qty) || 0) * (pcsSum > 0 ? (colourOrderPcs[upc(c)] || 0) / pcsSum : 1 / colours.length) * 100) / 100,
    }));
    setSpecialParts([...rows.slice(0, idx), ...made, ...rows.slice(idx + 1)]);
    toast(`${r.part_name || 'Part'}: one row per order colour (${colours.join(', ')})`, 'success');
  };
  const trimsMaster = useLookup('trims');
  /** fabric / trim master pick for a part row */
  const pickPartMaterial = (idx: number, v: string) => {
    const [kind, rawId] = [v.slice(0, 1), Number(v.slice(2))];
    if (kind === 'F') {
      const f: any = (fabrics.data ?? []).find((x: any) => Number(x.id) === rawId);
      if (!f) return;
      const gsm = Number(f.gsm_value ?? f.min_gsm) || undefined;
      updatePart(idx, { fabric_type: String(f.label), material_kind: 'FABRIC', material_id: rawId, ...(gsm ? { gsm } : {}) });
    } else if (kind === 'T') {
      const t: any = (trimsMaster.data ?? []).find((x: any) => Number(x.id) === rawId);
      if (!t) return;
      const u = upc(t.uom_code);
      const row = specialParts[idx];
      // a tape / cord bought in metres becomes a MTRS row (50 m = 1 kg until the factor is set, client 29-Sep-2026)
      const uomPatch: Partial<SpecialPartRow> = u.startsWith('M') && !u.startsWith('MG')
        ? { uom: 'MTRS', ...(!(Number(row?.kg_factor) > 0) ? { kg_factor: 50, kg_factor_unit: 'PER_KG' as const } : {}) }
        : (u === 'PCS' || u === 'NOS' || u === 'PC') ? { uom: 'PCS' } : {};
      updatePart(idx, { fabric_type: String(t.label), material_kind: 'TRIM', material_id: rawId, gsm: undefined, ...uomPatch });
    }
  };
  /** the material <select> value of a row: the master record, else (an older typed name) the name itself */
  const partMaterialValue = (sp: SpecialPartRow): string => {
    if (sp.material_kind && sp.material_id) return `${sp.material_kind === 'TRIM' ? 'T' : 'F'}:${sp.material_id}`;
    const name = upc(sp.fabric_type);
    if (!name) return '';
    const f: any = (fabrics.data ?? []).find((x: any) => upc(x.label) === name);
    if (f) return `F:${f.id}`;
    const t: any = (trimsMaster.data ?? []).find((x: any) => upc(x.label) === name);
    if (t) return `T:${t.id}`;
    return 'L:';
  };

  const syncOrderBreakdownToMarker = () => {
    const b = jobBreakdown.data;
    if (!b?.sizes?.length) {
      toast('No sizes or lines found on this sales order', 'warning');
      return;
    }
    const sizes = b.sizes.map(String);
    const ratios = sizes.map(() => 1);
    const colorways = (b.colorways?.length ? b.colorways : [{ color_name: 'Solid', quantities: sizes.map(() => 0) }]).map((cw: any) => ({
      color_name: cw.color_name,
      quantities: (cw.quantities || []).map((q: any) => Number(q) || 0),
    }));
    updateActiveMarker({ sizes, ratios, colorways });
    if (b.total_order_qty > 0) {
      setHeader((p) => ({ ...p, order_qty: b.total_order_qty }));
    }
    toast(b.is_set
      ? `Loaded ${sizes.length} sizes — set order: quantities per set (${b.total_set_qty} sets = ${b.total_order_qty} pcs)`
      : `Loaded ${sizes.length} sizes and pure order quantities from Sales Order`, 'success');
  };

  /** Fill the active marker from its marker report (width, length, ratio, garments per marker) + the CAD efficiency. */
  const applyMarkerReport = (p: NonNullable<MarkerFile['parsed']>) => {
    if (!activeMarker) return;
    const patch: Partial<CadMarker> = {};
    if (p.marker_length_m) patch.length_mm = Math.round(p.marker_length_m * 1000);
    if (p.marker_width_in) patch.width_mm = Math.round(p.marker_width_in * 25.4 * 10) / 10;
    if (p.ratio_sizes?.length && p.ratios?.length) {
      const sizes = p.ratio_sizes.map(String);
      patch.sizes = sizes;
      patch.ratios = p.ratios.map(Number);
      // keep each colourway's quantities for the sizes that stay
      patch.colorways = (activeMarker.colorways || []).map((cw) => ({
        ...cw,
        quantities: sizes.map((sz) => { const i = (activeMarker.sizes || []).findIndex((x) => String(x).toUpperCase() === sz.toUpperCase()); return i >= 0 ? Number(cw.quantities?.[i]) || 0 : 0; }),
        cut_quantities: undefined as any,
      }));
    }
    if (p.garments_per_marker) patch.no_of_pcs_lay = p.garments_per_marker;
    updateActiveMarker(patch);
    if (p.efficiency_pct) setHeader((h) => ({ ...h, marker_efficiency: Number(p.efficiency_pct) }));
    toast(`Marker ${activeMarker.marker_ref} filled from the marker report — check the colour quantities and Save`, 'success');
  };

  const recomputeSingleMarker = (m: CadMarker) => {
    const lengthMm = Number(m.length_mm) || 0;
    const widthMm = Number(m.width_mm) || 0;
    const diaType = m.fabric_dia_type === 'TUBE' ? 'TUBE' : 'OPEN';
    const gsm = Number(m.gsm) || 160;

    const layAllowance = Number(m.lay_allowance_cm ?? 10.0);
    const widthAllowance = Number(m.width_allowance_in ?? (diaType === 'TUBE' ? 1.0 : 2.0));
    const markerIsWoven = (m.uom === 'MTR') || isWoven;
    const markerRejectionPct = m.rejection_pct != null ? Number(m.rejection_pct) : Number(header.rejection_pct ?? 0);
    const markerFabAllowancePct = m.fabric_allowance_pct != null ? Number(m.fabric_allowance_pct) : Number(header.fabric_allowance_pct ?? 0);

    const layLenCm = Math.round(((lengthMm / 10.0) + layAllowance) * 10) / 10;
    // dia_in = actual fabric dia (e.g. 58"). Table width = actual dia + allowance (e.g. 58 + 2 = 60").
    const actualDiaIn = Number(m.dia_in) > 0 ? Number(m.dia_in) : (widthMm > 0 ? Math.round(widthMm / 25.4) : 0);
    const tblWidthIn = Math.round(((actualDiaIn > 0 ? actualDiaIn : (widthMm / 25.4)) + widthAllowance) * 100) / 100;
    const diaIn = actualDiaIn > 0 ? actualDiaIn : (tblWidthIn > widthAllowance ? Math.round(tblWidthIn - widthAllowance) : 0);
    const diaVal = diaIn > 0 ? `${diaIn}"` : '';
    const diaSpec = diaVal ? `${diaVal} ${diaType}` : '';

    const sumRatios = (m.ratios || []).reduce((a, b) => a + (Number(b) || 0), 0);

    let fabricWtLay = 0;
    let pcsLay = 1;
    let actWtPc = 0;
    let avgWtPc = 0;
    let actLenPc = 0;
    let reqLenPc = 0;

    if (!markerIsWoven) {
      const layerMult = diaType === 'TUBE' ? 2 : 1;
      fabricWtLay = Math.round(((layLenCm * (tblWidthIn * 2.54) * gsm / 10000.0) * layerMult) * 1000) / 1000;
      pcsLay = Math.max(1, sumRatios * layerMult);
      actWtPc = Math.round((fabricWtLay / pcsLay) * 10000) / 10000;
      avgWtPc = Math.round((actWtPc * (1 + (markerFabAllowancePct / 100.0))) * 10000) / 10000;
    } else {
      pcsLay = Math.max(1, sumRatios);
      actLenPc = Math.round((layLenCm / pcsLay) * 10000) / 10000;
      reqLenPc = Math.round((actLenPc * (1 + (markerFabAllowancePct / 100.0))) * 10000) / 10000;
    }

    let markerTotalReq = 0;
    const updatedColorways = (m.colorways || []).map((cw) => {
      const qtys = (cw.quantities || []).map((q) => Number(q) || 0);
      const cutQtys = qtys.map((q) => Math.ceil(q * (1 + (markerRejectionPct / 100.0)) - 1e-9))   // − 1e-9: 100 × 1.1 = 110.00000000000001 must stay 110;
      const totOrder = qtys.reduce((a, b) => a + b, 0);
      const totCut = cutQtys.reduce((a, b) => a + b, 0);

      let reqQty = 0;
      if (!markerIsWoven) {
        reqQty = Math.round(((avgWtPc * totCut) / 1000.0) * 1000) / 1000;
      } else {
        reqQty = Math.round(((reqLenPc * totCut) / 100.0) * 1000) / 1000;
      }

      markerTotalReq += reqQty;

      return {
        ...cw,
        quantities: qtys,
        cut_quantities: cutQtys,
        total_order_pcs: totOrder,
        total_cut_pcs: totCut,
        required_qty: reqQty,
      };
    });

    const markerUom = markerIsWoven ? 'MTR' : (m.uom || 'KG');
    return {
      ...m,
      uom: markerUom,
      lay_length_cm: layLenCm,
      table_width_in: tblWidthIn,
      dia_in: diaIn,
      dia_val: diaVal,
      dia_spec: diaSpec,
      rejection_pct: markerRejectionPct,
      fabric_allowance_pct: markerFabAllowancePct,
      fabric_wt_per_lay_g: fabricWtLay,
      no_of_pcs_lay: pcsLay,
      act_wt_per_pc_g: actWtPc,
      avg_wt_per_pc_g: avgWtPc,
      act_length_per_pc_cm: actLenPc,
      req_length_per_pc_cm: reqLenPc,
      total_req_qty: Math.round(markerTotalReq * 100) / 100,
      colorways: updatedColorways,
    };
  };

  const updateActiveMarker = (updates: Partial<CadMarker>) => {
    setMarkers((prev) => {
      const copy = [...prev];
      const merged = { ...copy[activeMarkerIdx], ...updates };
      copy[activeMarkerIdx] = recomputeSingleMarker(merged);
      return copy;
    });
  };

  // Excel Direct File Import
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImporting(true);
    try {
      const reader = new FileReader();
      reader.onload = async (evt) => {
        const bstr = evt.target?.result;
        if (!bstr) return;

        const wb = XLSX.read(bstr, { type: 'binary', cellFormula: true, cellNF: true });
        const summarySheetName = wb.SheetNames.find((s) => s === 'F.PRGM' || s === 'FABRIC');
        const markerSheetNames = wb.SheetNames.filter((s) => s !== 'F.PRGM' && s !== 'FABRIC' && s !== 'CUT');

        if (markerSheetNames.length === 0) {
          toast('No marker sheets found in Excel file', 'error');
          setImporting(false);
          return;
        }

        const firstMarker = wb.Sheets[markerSheetNames[0]];
        const getV = (c: string) => firstMarker[c]?.v ?? '';

        const styleCode = String(getV('B1')).trim();
        const buyerName = String(getV('B3')).trim();
        const reqDate = String(getV('B4')).trim() || today();

        let rejPct = 0;
        let fabPct = 0;
        let specialNotes = '';
        let parsedCollarRows: CollarDimensionRow[] = [];
        let parsedFlatKnitWeight = 184;

        if (summarySheetName) {
          const s = wb.Sheets[summarySheetName];
          const getSumV = (c: string) => s[c]?.v ?? '';
          for (let r = 12; r <= 32; r++) {
            const lbl = String(getSumV('A' + r) || '').toUpperCase();
            if (lbl.includes('REJECTION')) {
              const v = Number(getSumV('B' + r));
              rejPct = v < 1 ? Math.round(v * 100) : v;
            }
            if (lbl.includes('FABRIC') && !lbl.includes('ALLOWANCE')) {
              const v = Number(getSumV('B' + r));
              fabPct = v < 1 ? Math.round(v * 100) : v;
            }
            for (const col of ['F', 'G', 'H']) {
              const noteVal = String(getSumV(col + r) || '').trim();
              if (noteVal && (noteVal.includes('NOTE') || noteVal.includes('WASH') || noteVal.includes('GRM') || noteVal.includes('TAPE') || noteVal.includes('CORD') || noteVal.includes('ZIP') || noteVal.includes('COLLAR'))) {
                specialNotes += (specialNotes ? '\n' : '') + noteVal;
                if (noteVal.includes('MENS') && noteVal.includes('0.184')) {
                  parsedFlatKnitWeight = 184;
                } else if (noteVal.includes('BOYS') && noteVal.includes('0.137')) {
                  parsedFlatKnitWeight = 137;
                }
              }
            }
          }

          // Parse Collar Dimensions and sizes (Columns L, N, P, R, T, V, X)
          for (let c = 11; c < 26; c += 2) {
            const col1 = XLSX.utils.encode_col(c);
            const sz = String(s[col1 + '7']?.v || '').trim();
            const dim = String(s[col1 + '8']?.v || '').trim();
            const pcs = Number(s[col1 + '12']?.v || s[col1 + '14']?.v) || 0;
            if (sz && sz !== '-' && dim) {
              parsedCollarRows.push({
                size: sz,
                values: { collar: { dimension: dim, pcs } },
              });
            }
          }
        }

        const fnUpper = file.name.toUpperCase();
        const isWovenFile = fnUpper.includes('WOVEN') || markerSheetNames.some((sn) => {
          const ms = wb.Sheets[sn];
          const fab = String(ms['B36']?.v || ms['D9']?.v || ms['B35']?.v || '').toUpperCase();
          return fab.includes('WOVEN') || fab.includes('SEER SUCKER') || fab.includes('VOILE');
        });

        const parsedMarkers: CadMarker[] = markerSheetNames.map((sn, idx) => {
          const ms = wb.Sheets[sn];
          const getMV = (c: string) => ms[c]?.v ?? '';

          const mRef = String(getMV('B2') || sn).trim();
          const lMm = Number(getMV('B5')) || 0;
          const wMm = Number(getMV('B6')) || 0;
          const dia = String(getMV('B35') || getMV('L4') || 'OPEN').toUpperCase().includes('TUBE') ? 'TUBE' : 'OPEN';
          const dir = String(getMV('B34') || getMV('D8') || 'ONEWAY').trim();
          const fType = String(getMV('B36') || getMV('D9') || getMV('B35') || 'Main Fabric').trim();
          const gsmVal = Number(getMV('B37') || getMV('K9') || getMV('J26')) || (isWovenFile ? 100 : 160);
          const parts = String(getMV('B38') || getMV('D10') || '').trim();

          const sizesList: string[] = [];
          const ratiosList: number[] = [];
          ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].forEach((col) => {
            const sz = getMV(col + '5');
            const rt = Number(getMV(col + '6')) || 0;
            if (sz && sz !== '.' && sz !== '') {
              sizesList.push(String(sz));
              ratiosList.push(rt);
            }
          });

          if (sizesList.length === 0) {
            ['B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'B13', 'B14', 'B15'].forEach((c, i) => {
              const sz = getMV(c);
              const rt = Number(getMV('B' + (16 + i))) || 0;
              if (sz && sz !== '.' && sz !== '') {
                sizesList.push(String(sz));
                ratiosList.push(rt);
              }
            });
          }

          const cws: ColorwayRow[] = [];
          for (let r = 39; r <= 120; r += 9) {
            const cName = String(getMV('A' + r) || '').trim();
            if (cName && cName !== '.' && cName !== '-' && isNaN(Number(cName))) {
              const qList: number[] = [];
              for (let sIdx = 0; sIdx < sizesList.length; sIdx++) {
                const q = Number(getMV('B' + (r + sIdx))) || 0;
                qList.push(q);
              }
              const totalO = qList.reduce((a, b) => a + b, 0);
              if (totalO > 0 || cws.length === 0) {
                cws.push({ color_name: cName, quantities: qList, total_order_pcs: totalO });
              }
            }
          }

          const layLen = Number(getMV('J24') || getMV('J23')) || (lMm / 10 + 10);
          const tblW = Number(getMV('J25') || getMV('J24')) || (wMm / 25.4 + (dia === 'TUBE' ? 1 : 2));
          const fWtLay = Number(getMV('J27')) || 0;
          const pcsLay = Number(getMV('J28') || getMV('J25')) || 1;
          const avgWt = Number(getMV('J29')) || 0;
          const reqLen = Number(getMV('J26')) || 0;
          const totReq = Number(getMV('J30') || getMV('J27')) || 0;

          return {
            _key: `m_imp_${idx}`,
            marker_ref: mRef,
            marker_name: `${styleCode} ${mRef}`,
            length_mm: lMm,
            width_mm: wMm,
            fabric_dia_type: dia,
            fabric_type: fType,
            gsm: gsmVal,
            direction: dir,
            parts_in_lay: joinParts(splitParts(parts)),
            lay_allowance_cm: 10,
            width_allowance_in: dia === 'TUBE' ? 1 : 2,
            rejection_pct: rejPct,
            fabric_allowance_pct: fabPct,
            // J25 is the table width (dia + allowance): actual dia = table width − allowance (60" − 2" = 58")
            dia_in: Math.round(tblW - (dia === 'TUBE' ? 1 : 2)),
            dia_val: `${Math.round(tblW - (dia === 'TUBE' ? 1 : 2))}"`,
            dia_spec: `${Math.round(tblW - (dia === 'TUBE' ? 1 : 2))}" ${dia}`,
            lay_length_cm: layLen,
            table_width_in: tblW,
            fabric_wt_per_lay_g: fWtLay,
            no_of_pcs_lay: pcsLay,
            act_wt_per_pc_g: pcsLay > 0 && fWtLay > 0 ? Math.round((fWtLay / pcsLay) * 10000) / 10000 : 0,
            avg_wt_per_pc_g: avgWt,
            req_length_per_pc_cm: reqLen,
            total_req_qty: totReq,
            uom: isWovenFile ? 'MTR' : 'KG',
            sizes: sizesList.length ? sizesList : ['S', 'M', 'L'],
            ratios: ratiosList.length ? ratiosList : [1, 1, 1],
            colorways: cws.length ? cws : [{ color_name: 'Solid', quantities: [1000, 1000, 1000] }],
          };
        });

        // Auto-match style if found in styles lookup
        const matchedStyle = styles.data?.find((st: any) =>
          st.style_code === styleCode || st.label?.includes(styleCode) || st.style_name?.includes(styleCode)
        );

        // Update Component State
        setHeader((prev) => ({
          ...prev,
          style_id: matchedStyle ? String(matchedStyle.id) : prev.style_id,
          req_date: reqDate || prev.req_date,
          cad_type: isWovenFile ? 'WOVEN' : (fnUpper.includes('ACNT') ? 'KNIT_FLEECE' : 'KNIT_SJ'),
          uom: isWovenFile ? 'MTR' : 'KG',
          rejection_pct: rejPct,
          fabric_allowance_pct: fabPct,
          special_notes: specialNotes,
          remarks: `Imported from ${file.name}${buyerName ? ` (Buyer: ${buyerName})` : ''}`,
        }));

        setMarkers(parsedMarkers);
        setActiveMarkerIdx(0);

        if (parsedCollarRows.length > 0) {
          // Sheet gives collar counts only; the set weight rides on the collar component (as before).
          setFlatKnitSpec(recalculateFlatKnit({
            enabled: true,
            item_type: '95% COTTON 5% ELASTANE 2X2 FLATKNIT',
            color: 'NAVY',
            gsm: 500,
            weight_per_set_g: parsedFlatKnitWeight,
            components: [{ key: 'collar', type: 'COLLAR', label: 'Collar', weight_g: parsedFlatKnitWeight }],
            size_rows: parsedCollarRows,
            total_collar_pcs: 0,
            total_cuff_pcs: 0,
            total_yarn_kg: 0,
            remarks: `Imported from ${file.name} FABRIC sheet (${parsedCollarRows.length} sizes, 500 GSM Flatknit)`,
          }));
        }

        toast(`Imported ${parsedMarkers.length} markers from ${file.name}!`, 'success');
        setImporting(false);
      };

      reader.readAsBinaryString(file);
    } catch {
      toast('Failed to parse Excel file', 'error');
      setImporting(false);
    }
  };

  // Save CAD Requirement
  const handleSave = async (): Promise<boolean> => {
    if (!header.internal_ir_no.trim()) {
      toast('Please select the IO No', 'error');
      return false;
    }
    if (!header.style_id) {
      toast('Please select a Style No', 'error');
      return false;
    }

    setSaving(true);
    try {
      const payload = {
        ...header,
        markers,
        fabric_program: fabricProgram,
        cutting_lay: cuttingLay.map((cl) => { const fp = fabricProgram.find((f) => sameFabricRow(f, cl)); return fp ? { ...cl, ...cutQtyFor(fp) } : cl; }),
        summary_metrics: summaryKpis,
        flat_knit_spec: flatKnitSpec,
        special_parts: specialParts.map(withPartKg),
        foam_khada_items: foamKhadaItems,
        trims,
        total_fabric_kg: isWoven ? 0 : summaryKpis.grandTotalMaterial,
        total_fabric_mtrs: isWoven ? summaryKpis.grandFabric : 0,
      };

      if (isNew) {
        const res = await http.post<{ data: { id: number; req_no: string } }>('/cad-requirements', payload);
        toast(`CAD Requirement ${res.data.req_no} saved!`, 'success');
        nav(`/production/cad-requirements/${res.data.id}`);
      } else {
        await http.put(`/cad-requirements/${id}`, { ...payload, id: Number(id) });
        toast('CAD Requirement saved successfully', 'success');
      }
      return true;
    } catch (err: any) {
      const msg = err instanceof ApiError ? err.message : 'Failed to save CAD requirement';
      toast(msg, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Approve CAD Requirement
  // fabric program rows older than the colour mapping: one button calculates, saves and approves (client 22-Dec-2026 —
  // the message asked for "Calculate", which no button was called)
  const [staleRows, setStaleRows] = useState<string[]>([]);
  const [finishing, setFinishing] = useState(false);
  const calculateSaveApprove = () => { setFinishing(true); runCalculation(); };
  useEffect(() => {
    if (!finishing) return;
    // runs after the calculated markers / fabric program are on the screen, so the save sends them
    setFinishing(false);
    void (async () => { if (await handleSave()) await handleApprove(); })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishing]);
  const handleApprove = async () => {
    try {
      type BomSync = { bom_no: string; lines: number; problems: string[] };
      let bomSync = null as BomSync | null;
      if (!isNew && id) {
        const res = await http.post<{ data: { bom_sync?: BomSync | null } }>(`/cad-requirements/${id}/approve`, {
          total_fabric_kg: isWoven ? 0 : summaryKpis.grandTotalMaterial,
          total_fabric_mtrs: isWoven ? summaryKpis.grandFabric : 0,
          total_yarn_kg: isWoven ? 0 : Math.round(summaryKpis.grandTotalMaterial * 1.05 * 10) / 10,
          // Purchase hand-off: specialized parts & flat-knit components, converted to KG server-side
          special_parts: specialParts.map(withPartKg),
          foam_khada_items: foamKhadaItems,
          flat_knit_spec: flatKnitSpec,
          summary_metrics: summaryKpis,
        });
        bomSync = res.data?.bom_sync ?? null;
      }
      setHeader((p) => ({ ...p, status: 'APPROVED' }));
      setStaleRows([]);
      // say what happened to the style's BOM: synced per fabric, not synced (why), or no BOM yet
      if (bomSync?.problems?.length) toast(`Approved. BOM ${bomSync.bom_no} NOT synced: ${bomSync.problems.join('; ')}`, 'warning');
      else if (bomSync) toast(`Approved. BOM ${bomSync.bom_no} synced from the CAD (${bomSync.lines} fabric / yarn lines).`, 'success');
      else toast('Approved. No BOM for this style yet — create it and use "Sync CAD" to bring the fabric and yarn over.', 'success');
      setActiveTab('OUTPUT');
    } catch (e: any) {
      const d = e instanceof ApiError ? (e.details as { needs_calculate?: boolean; colour_problems?: string[] } | undefined) : undefined;
      setStaleRows(d?.needs_calculate ? d.colour_problems ?? [] : []);
      toast(e.message || 'Approval failed', 'error');
    }
  };

  // Next revision label: V01 -> V02, V1 -> V2
  const nextRevisionLabel = useMemo(() => {
    const cur = String(header.cad_version || 'V01');
    const match = cur.match(/^([A-Za-z]*)(\d+)$/);
    if (match) {
      const prefix = match[1] || 'V';
      const num = parseInt(match[2], 10) + 1;
      return `${prefix}${String(num).padStart(match[2].length, '0')}`;
    }
    return `${cur}-R1`;
  }, [header.cad_version]);

  // Create editable revision for approved CAD
  const [revising, setRevising] = useState(false);
  const handleCreateRevision = async () => {
    if (!id || isNew) return;
    if (!confirm(`Create new revision (${nextRevisionLabel}) for CAD requirement ${header.req_no}? This will create an editable draft while preserving this approved version in history.`)) return;
    setRevising(true);
    try {
      const res = await http.post<{ success: boolean; data: any }>(`/cad-requirements/${id}/revision`);
      toast(`Created revision ${res.data?.cad_version || nextRevisionLabel}! Opening new editable draft...`, 'success');
      nav(`/production/cad-requirements/${res.data.id}`);
    } catch (e: any) {
      toast(e.message || 'Failed to create revision', 'error');
    } finally {
      setRevising(false);
    }
  };

  const cadStyleCode = existingData?.style_code
    || (styles.data?.find((st: any) => String(st.id) === String(header.style_id))?.code as string) || '';
  const cadStyleName = existingData?.style_name
    || (styles.data?.find((st: any) => String(st.id) === String(header.style_id))?.label as string) || '';

  /**
   * Colour identity of a program / cut-sheet row (client SRS 19-Dec-2026): the buyer colours behind it — placement,
   * exact buyer name + code — and the internal colour, only when it is planned by one (else "—" on the cut sheet).
   * Rows without buyer colours (calculated before the mapping existed) take the placement from the markers.
   */
  const rowColourIdentity = (row: FabricProgramRow) => {
    let buyers: BuyerColourRef[] = Array.isArray(row.buyer_colours) ? row.buyer_colours : [];
    if (!buyers.length) {
      const placements = [...new Set(markers
        .filter((m) => (m.fabric_type || 'Main Fabric') === row.fabric_type && (m.colorways || []).some((cw) => (cw.color_name || 'Solid') === row.color_name))
        .map((m) => normPlacement(m.placement)).filter(Boolean))];
      buyers = [{ placement: placements.join(', ') || null, name: row.color_name, code: colourCodes[String(row.color_name).trim().toUpperCase()] ?? null }];
    }
    return {
      planning: row.internal_colour_name || row.color_name, process: row.colour_process || null, mapped: !!row.internal_colour_name,
      buyers: buyers.map((b) => (b.mode ? b : { ...b, internal: row.internal_colour_name || null, process: row.colour_process || null })),
    };
  };
  /** the four colour columns every cut-sheet line prints: placement, buyer name, buyer code, internal reference */
  const cutColourCells = (row: FabricProgramRow, tone = 'text-ink') => {
    const id = rowColourIdentity(row);
    const cell = 'py-2.5 px-2 align-top whitespace-normal break-words';
    return (
      <>
        <td className={`${cell} text-ink-secondary`} data-col="placement">{id.buyers.map((b, i) => <div key={i}>{b.placement || '—'}</div>)}</td>
        <td className={`${cell} font-bold ${tone}`} data-col="buyer-name">{id.buyers.map((b, i) => <div key={i}>{b.name}</div>)}</td>
        <td className={`${cell} tabular-nums ${tone}`} data-col="buyer-code">{id.buyers.map((b, i) => <div key={i}>{b.code || '—'}</div>)}</td>
        <td className={`${cell} font-bold text-indigo-800`} data-col="internal-ref">
          {id.buyers.map((b, i) => (
            <div key={i}>{b.internal || '—'}{b.internal && b.process && <span className="ml-1 text-micro font-semibold px-1 py-0.5 rounded bg-indigo-100 text-indigo-800">{b.process}</span>}</div>
          ))}
        </td>
      </>
    );
  };

  // Cutting lay sheet tables — rendered on the CUT tab and again in the landscape print copy
  const cutSheetTables = (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
              <th className="py-2.5 px-3">Fabric Type</th>
              <th className="py-2.5 px-2">GSM</th>
              <th className="py-2.5 px-2">Diameter</th>
              <th className="py-2.5 px-2">Placement</th>
              <th className="py-2.5 px-2">Buyer Colour Name</th>
              <th className="py-2.5 px-2">Buyer Colour Code</th>
              <th className="py-2.5 px-2">Internal Colour Ref</th>
              <th className="py-2.5 px-2 text-right" title="Order qty; the cut qty incl. rejection / excess % below (as on the Fabric Program)">Order Qty ({unitLabel})</th>
              <th className="py-2.5 px-3 text-right text-emerald-700">Net Cutting Fabric ({header.uom})</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-divider text-ink">
            {cuttingLay.map((cl, idx) => {
              const matchingFp = fabricProgram.find((fp) => sameFabricRow(fp, cl));
              const fpGrand = Number(matchingFp?.grand_total_qty || 0);
              const sampleQty = Number(matchingFp?.sample_qty || 0);
              const lossPct = lossPctFor(matchingFp ?? cl);
              const cq = matchingFp ? cutQtyFor(matchingFp, lossPct) : { net_qty: Number(cl.net_qty) || 0, sample_qty: Number(cl.sample_qty) || 0 };
              const bulkNetCut = cq.net_qty;
              const sampleNetCut = cq.sample_qty;

              return (
                <React.Fragment key={idx}>
                  <tr className="hover:bg-surface-muted/70">
                    <td className="py-2.5 px-3 font-semibold text-ink flex items-center gap-1.5">
                      <span className="text-micro font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">BULK</span>
                      <span>{cl.fabric_type}</span>
                    </td>
                    <td className="py-2.5 px-2">{cl.gsm || '—'}</td>
                    <td className="py-2.5 px-2 tabular-nums text-ink-secondary">{cl.dia_spec}</td>
                    {cutColourCells(matchingFp ? { ...matchingFp, ...cl, buyer_colours: cl.buyer_colours ?? matchingFp.buyer_colours } : cl)}
                    {/* order qty on top, the cut qty with excess below — as on the Fabric Program (client 19-Dec-2026) */}
                    <td className="py-2.5 px-2 text-right font-medium" data-col="cut-order-qty">
                      <div>{fmtNumber(matchingFp ? matchingFp.order_qty_pcs : cl.order_qty_pcs)} {unitLabel}</div>
                      {matchingFp && Number(cl.order_qty_pcs) > Number(matchingFp.order_qty_pcs) && (
                        <div className="text-micro text-ink-secondary font-normal" title="Cut pieces = order qty + rejection / excess %">cut {fmtNumber(cl.order_qty_pcs)} incl. excess</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="font-bold text-emerald-700 text-sm">
                        {fmtDecimal(bulkNetCut)} {cl.uom}
                      </div>
                      <div className="text-micro text-ink-secondary font-normal">
                        ({fmtDecimal(fpGrand - sampleQty, 2)} {cl.uom} − {lossPct}% process loss)
                      </div>
                    </td>
                  </tr>

                  {sampleQty > 0 && (
                    <tr className="bg-purple-50/40 hover:bg-purple-50/70 border-b border-purple-100">
                      <td className="py-2.5 px-3 font-semibold text-purple-950 flex items-center gap-1.5 pl-6">
                        <span className="text-micro font-bold px-1.5 py-0.5 rounded bg-purple-200 text-purple-900">SAMPLE</span>
                        <span>{cl.fabric_type}</span>
                      </td>
                      <td className="py-2.5 px-2 text-purple-800">{cl.gsm || '—'}</td>
                      <td className="py-2.5 px-2 tabular-nums text-purple-700">{cl.dia_spec}</td>
                      {cutColourCells(matchingFp ? { ...matchingFp, ...cl, buyer_colours: cl.buyer_colours ?? matchingFp.buyer_colours } : cl, 'text-purple-900')}
                      <td className="py-2.5 px-2 text-right text-purple-700 font-medium italic">Fitting / Development</td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="font-bold text-purple-900 text-sm">{fmtDecimal(sampleNetCut)} {cl.uom}</div>
                        <div className="text-micro text-purple-600 font-normal">({fmtDecimal(sampleQty, 2)} kg − {lossPct}% process loss)</div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
          <tfoot>
            {(() => {
              const cqs = cuttingLay.map((cl) => { const mFp = fabricProgram.find((fp) => sameFabricRow(fp, cl)); return mFp ? cutQtyFor(mFp) : { net_qty: Number(cl.net_qty) || 0, sample_qty: Number(cl.sample_qty) || 0 }; });
              const totalBulkCut = Math.round(cqs.reduce((s, x) => s + x.net_qty, 0) * 100) / 100;
              const totalSampleCut = Math.round(cqs.reduce((s, x) => s + x.sample_qty, 0) * 100) / 100;

              return (
                <tr className="bg-emerald-50/60 font-bold text-emerald-900 border-t border-emerald-200">
                  <td colSpan={7} className="py-3 px-3">
                    TOTAL CUTTING DEPARTMENT REQUIREMENT
                    {totalSampleCut > 0 && (
                      <span className="text-xs font-normal text-emerald-700 ml-2">
                        (Bulk: {fmtDecimal(totalBulkCut)} {summaryKpis.uom} + Sample: {fmtDecimal(totalSampleCut)} {summaryKpis.uom})
                      </span>
                    )}
                  </td>
                  {/* garments with excess (main fabric) — body + rib rows of the same garment must not add up (3,990 for 1,995) */}
                  <td className="py-3 px-2 text-right" title="Order garments (main fabric) and, below, incl. excess; rib / collar rows are the same garments" data-col="cut-order-total">
                    <div>{fmtNumber(shownOrderQty)} {unitLabel}</div>
                    {shownCutQty > shownOrderQty && <div className="text-micro font-normal text-emerald-800">cut {fmtNumber(shownCutQty)} incl. excess</div>}
                  </td>
                  <td className="py-3 px-3 text-right text-base text-emerald-900">
                    {fmtDecimal(totalBulkCut + totalSampleCut)} {summaryKpis.uom}
                  </td>
                </tr>
              );
            })()}
          </tfoot>
        </table>
      </div>

      {/* Foldings / specialized parts are issued to cutting too (zip folding, BNT, tapes & cords) */}
      {specialParts.length > 0 && (
        <div className="space-y-2 pt-3 border-t border-surface-border">
          <h3 className="text-xs font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
            <Scissors size={14} className="text-amber-700" />
            <span>Foldings, Specialized Parts, Tapes & Cords — Cutting Issue</span>
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-amber-50/70 text-amber-950 font-bold border-b border-amber-200">
                  <th className="py-2.5 px-3">Part Name</th>
                  <th className="py-2.5 px-3">Fabric / Material Spec</th>
                  <th className="py-2.5 px-2">Dia / Form</th>
                  <th className="py-2.5 px-2">Colour</th>
                  <th className="py-2.5 px-2 text-right">Cons / Pc</th>
                  <th className="py-2.5 px-2 text-right">Total Qty</th>
                  <th className="py-2.5 px-2 text-right text-sky-900">Total Mtrs</th>
                  <th className="py-2.5 px-3 text-right text-amber-900">Total KG</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-divider text-ink">
                {/* the ACTUAL quantity — the excess % is for the fabric program / purchase only (client 19-Dec-2026) */}
                {specialParts.map((sp, idx) => {
                  const kg = specialPartKg(sp);
                  return (
                    <tr key={idx} className="hover:bg-surface-muted/70" data-cut-part={idx}>
                      <td className="py-2.5 px-3 font-semibold text-ink">{sp.part_name}</td>
                      <td className="py-2.5 px-3">{sp.fabric_type} {sp.gsm ? `(${sp.gsm} GSM)` : ''}</td>
                      <td className="py-2.5 px-2 tabular-nums text-ink-secondary">{sp.dia_spec || '—'}</td>
                      <td className="py-2.5 px-2 font-semibold text-ink">{sp.color}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums">{fmtDecimal(sp.consumption_per_pc, 3)} {sp.uom}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums font-bold">{fmtDecimal(sp.total_qty, 1)} {sp.uom}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-sky-900" data-col="cut-mtrs">
                        {isMtrPart(sp) ? `${fmtDecimal(sp.total_qty, 1)} MTRS` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-bold text-amber-900" data-col="cut-kg">
                        {kg != null ? `${fmtDecimal(kg, 2)} KG` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-amber-50/60 font-bold text-amber-950 border-t border-amber-200" id="cut-parts-total">
                  <td colSpan={6} className="py-3 px-3">TOTAL FOLDINGS & SPECIALIZED PARTS <span className="font-normal text-caption">(actual, without excess)</span></td>
                  <td className="py-3 px-2 text-right tabular-nums text-sky-900">
                    {summaryKpis.cutTapesMtrs > 0 ? `${fmtDecimal(summaryKpis.cutTapesMtrs, 1)} MTRS` : '—'}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums">
                    {fmtDecimal(summaryKpis.cutFoldingKg + summaryKpis.cutTapesKg, 2)} KG
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
      {/* Grand total of everything issued to cutting — main fabric + foldings / tapes (+ collar yarn) = the F.PRGM grand total (client 28-Oct-2026) */}
      {(() => {
        const cutFabric = Math.round(cuttingLay.reduce((s, cl) => {
          const mFp = fabricProgram.find((fp) => sameFabricRow(fp, cl));
          const cq = mFp ? cutQtyFor(mFp) : { net_qty: Number(cl.net_qty) || 0, sample_qty: Number(cl.sample_qty) || 0 };
          return s + cq.net_qty + cq.sample_qty;
        }, 0) * 100) / 100;
        // actual parts — the cutting sheet never carries the parts' excess % (client 19-Dec-2026)
        const parts = isWoven ? 0 : summaryKpis.cutPartsKg;
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 rounded-lg bg-indigo-600 text-white font-bold">
            <span className="uppercase tracking-wider text-xs">Grand Total</span>
            <span className="text-caption font-normal text-indigo-100">
              Main fabric {fmtDecimal(cutFabric)} {summaryKpis.uom}
              {parts > 0 && <> + Foldings / parts {fmtDecimal(parts)} KG</>}
              {summaryKpis.collarYarnKg > 0 && <> (incl. collar yarn {fmtDecimal(summaryKpis.collarYarnKg)} KG)</>}
            </span>
            <span className="text-base tabular-nums">{fmtDecimal(cutFabric + parts)} {summaryKpis.uom}</span>
          </div>
        );
      })()}
    </>
  );

  if (!isNew && loadingExisting) {
    return <div className="py-20 text-center text-ink-muted">Loading CAD Requirement #{id}...</div>;
  }

  return (
    <div className="space-y-4 pb-20">
      {/* Top Header & Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-surface-border pb-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => nav('/production/cad-requirements')}
            className="p-1.5 rounded-lg border border-surface-input hover:bg-surface-header text-ink-secondary transition"
            title="Back to CAD Requirements"
          >
            <ArrowLeft size={16} />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="p-1.5 rounded-md bg-indigo-100 text-indigo-700">
                <Cpu size={18} />
              </span>
              <h1 className="text-xl font-bold text-ink tracking-tight">
                {isNew ? 'New Garment CAD Requirement' : `CAD Sheet: ${header.req_no || id}`}
              </h1>
              {header.cad_version && (
                <span className="text-xs tabular-nums font-bold px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800">
                  {header.cad_version}
                </span>
              )}
              <Badge
                tone={
                  header.status === 'APPROVED'
                    ? 'green'
                    : header.status === 'SUPERSEDED'
                    ? 'amber'
                    : header.status === 'CALCULATED'
                    ? 'blue'
                    : 'slate'
                }
              >
                {header.status}
              </Badge>
              <Badge tone={isWoven ? 'amber' : 'indigo'}>
                {isWoven ? 'WOVEN (METERS)' : 'KNIT (KG)'}
              </Badge>
            </div>
            <p className="text-xs text-ink-secondary mt-0.5">
              Lay & marker sheets (1A, 1B, 2A), table allowances, tubular/open layers, CEILING cut rejection & F.PRGM consolidation
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* File Upload Input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            accept=".xls,.xlsx"
            className="hidden"
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 shadow-sm transition disabled:opacity-50"
            title="Upload and auto-populate from 05 SJ, 25 ESTOVIR, 37 NOTRE, or WOVEN Excel files"
          >
            <UploadCloud size={14} className={importing ? 'animate-spin' : ''} />
            <span>{importing ? 'Parsing Excel...' : 'Import CAD Excel (.xls)'}</span>
          </button>

          <button
            id="cad-calculate"
            onClick={runCalculation}
            disabled={calculating}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 shadow-sm transition disabled:opacity-50"
          >
            <Sparkles size={14} className={calculating ? 'animate-spin' : ''} />
            <span>{calculating ? 'Calculating...' : 'Calculate (Auto-Consumption)'}</span>
          </button>

          {header.status !== 'APPROVED' && (
            <button
              id="cad-approve"
              onClick={handleApprove}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition"
            >
              <CheckCircle2 size={14} />
              <span>Approve for BOM & PO</span>
            </button>
          )}

          {header.status === 'APPROVED' && (
            <button
              onClick={handleCreateRevision}
              disabled={revising}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-600 hover:bg-amber-700 text-white shadow-sm transition disabled:opacity-50"
              title="Create an editable revision (V2, V3...) while preserving approved V1"
            >
              <GitBranch size={14} className={revising ? 'animate-spin' : ''} />
              <span>{revising ? 'Creating Revision...' : `Create Revision (${nextRevisionLabel})`}</span>
            </button>
          )}

          <button
            onClick={handleSave}
            disabled={saving || header.status === 'APPROVED'}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition disabled:opacity-50"
          >
            <Save size={14} />
            <span>{saving ? 'Saving...' : 'Save CAD Req'}</span>
          </button>
        </div>
      </div>

      {/* Revision and Approval Status Notifications */}
      {header.status === 'APPROVED' && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-900 shadow-2xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>
              This CAD Requirement is <strong>Approved</strong> ({header.cad_version || 'V01'}). If changes are needed, click <strong>Create Revision</strong> to generate an editable revision ({nextRevisionLabel}) while preserving this approved version in history.
            </span>
          </div>
          <button
            onClick={handleCreateRevision}
            disabled={revising}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white shadow-2xs shrink-0 transition"
          >
            <GitBranch size={13} />
            <span>Create Revision ({nextRevisionLabel})</span>
          </button>
        </div>
      )}

      {header.status === 'SUPERSEDED' && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2 text-xs text-amber-900 shadow-2xs">
          <Clock size={16} className="text-amber-600 shrink-0" />
          <span>
            This CAD Requirement ({header.cad_version || 'V01'}) is <strong>SUPERSEDED</strong> by a newer revision and is preserved for historical audit.
          </span>
        </div>
      )}

      {/* KPI Overview Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="p-3 bg-white rounded-xl border border-surface-border/80 shadow-sm">
          <div className="text-caption font-semibold text-ink-secondary uppercase tracking-wider">Markers Planned</div>
          <div className="text-lg font-bold text-ink mt-0.5">{markers.length} Sheets</div>
          <div className="text-micro text-ink-muted">Tabs: {markers.map((m) => m.marker_ref).join(', ')}</div>
        </div>

        <div className="p-3 bg-white rounded-xl border border-surface-border/80 shadow-sm">
          <div className="text-caption font-semibold text-ink-secondary uppercase tracking-wider">Order Qty ({setInfo ? 'Sets' : 'Garments'})</div>
          <div className="text-lg font-bold text-indigo-600 mt-0.5">{fmtNumber(shownOrderQty)} {unitLabel}</div>
          {setInfo && (
            <div className="text-micro text-indigo-700 font-semibold">
              = {fmtNumber(setInfo.orderPcs)} Pcs ({setInfo.parts}) on the order
            </div>
          )}
          <div className="text-micro text-ink-muted">Main fabric colours · rib / collar not added · with excess {fmtNumber(shownCutQty)} {unitLabel}</div>
        </div>

        <div className="p-3 bg-indigo-50/60 rounded-xl border border-indigo-200 shadow-sm">
          <div className="text-caption font-semibold text-indigo-700 uppercase tracking-wider">Total Fabric Need</div>
          {/* the F.PRGM grand total material — fabric + collar yarn + foldings + tapes (client 28-Oct-2026) */}
          <div className="text-xl font-bold text-indigo-900 mt-0.5">
            {fmtDecimal(isWoven ? summaryKpis.grandFabricMtr : summaryKpis.grandTotalMaterial)} {summaryKpis.uom}
          </div>
          {!isWoven && summaryKpis.partsKg > 0 && (
            <div className="text-micro text-indigo-700 mt-0.5">
              Fabric {fmtDecimal(summaryKpis.grandFabricKg)} + Parts {fmtDecimal(summaryKpis.partsKg)} KG
            </div>
          )}
          {summaryKpis.grandFabricMtr > 0 && !isWoven && (
            <div className="text-micro text-purple-700 font-bold mt-0.5">
              + {fmtDecimal(summaryKpis.grandFabricMtr)} MTR Foam / Khada
            </div>
          )}
          <div className="text-micro text-indigo-600">F.PRGM grand total</div>
        </div>

        <div className="p-3 bg-emerald-50/60 rounded-xl border border-emerald-200 shadow-sm">
          <div className="text-caption font-semibold text-emerald-700 uppercase tracking-wider">Average Piece Weight{setInfo ? ' / Set' : ''}</div>
          <div className="text-lg font-bold text-emerald-900 mt-0.5">
            {fmtDecimal(summaryKpis.avgConsInclParts * (isWoven ? 1 : 1000), 2)} {isWoven ? 'Mtrs' : 'Gms'}
          </div>
          <div className="text-micro text-emerald-600">
            {isWoven
              ? `Fabric only · parts +${fmtDecimal(summaryKpis.partsKgPerPc * 1000, 2)} Gms`
              : `Fabric ${fmtDecimal(summaryKpis.avgGarmentCons * 1000, 2)} + Parts ${fmtDecimal(summaryKpis.partsKgPerPc * 1000, 2)} Gms`}
          </div>
        </div>

        <div className="p-3 bg-amber-50/60 rounded-xl border border-amber-200 shadow-sm">
          <div className="text-caption font-semibold text-amber-700 uppercase tracking-wider">Actual Piece Weight{setInfo ? ' / Set' : ''}</div>
          <div className="text-lg font-bold text-amber-900 mt-0.5">
            {fmtDecimal(summaryKpis.actualPieceWt * (isWoven ? 1 : 1000), 2)} {isWoven ? 'Mtrs' : 'Gms'}
          </div>
          <div className="text-micro text-amber-600">Average − marker fabric loss {summaryKpis.lossPct}% (collar / tapes not reduced)</div>
        </div>
      </div>

      {/* Header Parameters Card */}
      <div className="bg-white p-4 rounded-xl border border-surface-border/80 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
          <Input
            label="CAD Req No"
            value={header.req_no}
            onChange={(e) => setHeader((p) => ({ ...p, req_no: e.target.value }))}
            placeholder="CAD-XXXXX"
            disabled={!isNew}
          />

          <Input
            label="Date"
            type="date"
            value={header.req_date}
            onChange={(e) => setHeader((p) => ({ ...p, req_date: e.target.value }))}
          />

          <Select
            label="IO No *"
            id="cad-io"
            value={header.internal_ir_no}
            onChange={(e) => pickJob(e.target.value)}
            options={[
              ...(header.internal_ir_no && !(jobs.data ?? []).some((j) => j.job_no === header.internal_ir_no) ? [{ value: header.internal_ir_no, label: header.internal_ir_no }] : []),
              ...(jobs.data ?? []).map((j) => ({ value: j.job_no, label: `${j.job_no}${j.buyer_name ? ` · ${j.buyer_name}` : ''}` })),
            ]}
            placeholder="Select IO No"
          />

          <Select
            label="Style No *"
            id="cad-style"
            value={header.style_id}
            onChange={(e) => pickStyle(e.target.value)}
            options={jobStyles.length ? jobStyles.map((st) => ({ value: String(st.style_id), label: st.style_code })) : toOptions(styles.data)}
            placeholder="Select Style"
          />

          <Input
            label="Order Qty (Pcs)"
            type="number"
            value={header.order_qty}
            onChange={(e) => setHeader((p) => ({ ...p, order_qty: parseInt(e.target.value) || 0 }))}
          />

          <Input
            label="Rejection / Cut %"
            type="number"
            step="0.5"
            value={header.rejection_pct ?? 0}
            onChange={(e) => {
              const val = parseFloat(e.target.value) || 0;
              setHeader((p) => ({ ...p, rejection_pct: val }));
              // recalc at once — cut pieces / required qty must not stay on the old % until Calculate is pressed
              setMarkers((prev) => prev.map((m) => recomputeSingleMarker({ ...m, rejection_pct: val })));
            }}
            placeholder="e.g. 2, 3 or 5"
          />

          <Input
            label="Fabric Loss %"
            type="number"
            step="0.5"
            value={header.fabric_allowance_pct ?? 0}
            onChange={(e) => {
              const val = parseFloat(e.target.value) || 0;
              setHeader((p) => ({ ...p, fabric_allowance_pct: val }));
              setMarkers((prev) => prev.map((m) => recomputeSingleMarker({ ...m, fabric_allowance_pct: val })));
            }}
            placeholder="e.g. 10 or 12"
          />
        </div>

        {/* Special Instructions & Notes Bar */}
        <div className="pt-2 border-t border-surface-divider">
          <input
            type="text"
            placeholder="Special instructions / notes e.g. GREY FORM BIO WASH, 10MM TWILL TAPE - 60 CM..."
            value={header.special_notes}
            onChange={(e) => setHeader((p) => ({ ...p, special_notes: e.target.value }))}
            className="w-full text-xs border border-surface-input rounded px-2.5 py-1.5 tabular-nums text-ink bg-white"
          />
        </div>
      </div>

      {/* a colour given an internal colour is not ready; normal colours need no mapping (client SRS 22-Dec-2026) */}
      {colourProblems.length > 0 && !['APPROVED', 'SUPERSEDED'].includes(header.status) && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 flex flex-wrap items-start justify-between gap-2" id="cad-colour-map-banner">
          <div>
            <div className="font-bold">Special colour not ready — finish these before the CAD is approved (all other colours need no mapping)</div>
            <ul className="list-disc pl-4 mt-1 space-y-0.5">
              {colourProblems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}
              {colourProblems.length > 6 && <li>… {colourProblems.length - 6} more</li>}
            </ul>
          </div>
          <button type="button" className="px-2.5 py-1 rounded border border-amber-400 bg-white font-semibold hover:bg-amber-100"
            onClick={() => nav(`/masters/style-colour-maps?style=${header.style_id}`)}>Open colour mapping</button>
        </div>
      )}

      {staleRows.length > 0 && !['APPROVED', 'SUPERSEDED'].includes(header.status) && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-950 flex flex-wrap items-center justify-between gap-2" id="cad-stale-banner">
          <div>
            <div className="font-bold">The colour mapping was changed after the last calculation — the fabric program must be calculated again</div>
            <div className="mt-0.5">{staleRows.slice(0, 5).join('; ')}{staleRows.length > 5 ? ' …' : ''}</div>
          </div>
          <button type="button" id="cad-calc-approve" disabled={calculating || saving || finishing} onClick={calculateSaveApprove}
            className="px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50">Calculate, Save &amp; Approve</button>
        </div>
      )}

      {/* Main Navigation Tabs */}
      <div className="flex border-b border-surface-border space-x-1 overflow-x-auto">
        {[
          { id: 'MARKERS', label: `1. Markers Cockpit (${markers.length})`, icon: Scissors },
          { id: 'F_PRGM', label: '2. Fabric Program (F.PRGM)', icon: FileSpreadsheet },
          { id: 'CUT', label: '3. Cutting Lay Sheet (CUT)', icon: Layers },
          { id: 'TRIMS', label: '4. Trims & Accessories', icon: Disc },
          { id: 'OUTPUT', label: '5. BOM & Sourcing Hand-off', icon: FileCheck },
          { id: 'RATIO_PATTI', label: '6. Ratio Patti', icon: Printer },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`flex items-center gap-1.5 py-2.5 px-4 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
                active
                  ? 'border-indigo-600 text-indigo-700 bg-indigo-50/50'
                  : 'border-transparent text-ink-secondary hover:text-ink hover:border-surface-input'
              }`}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: MARKERS COCKPIT */}
      {activeTab === 'MARKERS' && activeMarker && (
        <div className="space-y-4">
          {/* Marker Tabs Strip */}
          <div className="flex items-center justify-between bg-surface-header p-1.5 rounded-xl border border-surface-border">
            <div className="flex items-center gap-1 overflow-x-auto">
              {markers.map((m, idx) => (
                <button
                  key={m._key || idx}
                  onClick={() => setActiveMarkerIdx(idx)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                    activeMarkerIdx === idx
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-ink-secondary hover:bg-white/60'
                  }`}
                >
                  <MarkerThumb url={markerFiles.find((f) => f.marker_ref === m.marker_ref && f.image_url)?.image_url} size={22} alt={`Marker ${m.marker_ref}`} />
                  <span>Sheet {m.marker_ref}</span>
                  <span className="text-micro px-1 py-0.5 rounded bg-surface-header font-normal">
                    {fmtDecimal(m.total_req_qty)} {isWoven ? 'MTR' : (m.uom || 'KG')}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={addMarker}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-700"
              >
                <Plus size={13} />
                <span>Add Marker</span>
              </button>
              <button
                onClick={duplicateActiveMarker}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink"
                title="Duplicate active marker"
              >
                <Copy size={13} />
                <span>Clone</span>
              </button>
              <button
                onClick={removeActiveMarker}
                className="p-1 text-ink-muted hover:text-red-600 rounded"
                title="Delete marker"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>

          {/* Active Marker Details & Lay Geometry */}
          <div className="bg-white p-4 rounded-xl border border-surface-border/80 shadow-sm space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-surface-divider">
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm text-ink">
                  Marker [{activeMarker.marker_ref}] Specifications
                </span>
                <Badge tone={activeMarker.fabric_dia_type === 'TUBE' ? 'purple' : 'blue'}>
                  {activeMarker.fabric_dia_type === 'TUBE' ? 'TUBE (2 LAYERS/PLY)' : 'OPEN (1 LAYER/PLY)'}
                </Badge>
              </div>
              <span className="text-xs text-ink-secondary tabular-nums [overflow-wrap:anywhere]">
                {activeMarker.parts_in_lay || 'Body / Sleeve'}
              </span>
            </div>

            <MarkerFilesPanel cadId={isNew ? null : Number(id)} markerRef={activeMarker.marker_ref} files={markerFiles} onFiles={setMarkerFiles} onApply={applyMarkerReport} />

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 xl:grid-cols-9 gap-2.5 text-xs">
              <div>
                <label className="block text-caption font-semibold text-ink-secondary">Marker Ref</label>
                <input
                  type="text"
                  value={activeMarker.marker_ref}
                  onChange={(e) => updateActiveMarker({ marker_ref: e.target.value })}
                  className="w-full font-bold border border-surface-input rounded px-2 py-1 mt-0.5"
                />
              </div>

              <div className="lg:col-span-2">
                <div className="flex items-center justify-between">
                  <label className="block text-caption font-semibold text-ink-secondary">Fabric Type / Description</label>
                  <span className="text-micro text-indigo-600 font-semibold">Fabric Master Linked</span>
                </div>
                <input
                  type="text"
                  list="cad-fabrics-master-list"
                  value={activeMarker.fabric_type}
                  onChange={(e) => {
                    const val = e.target.value;
                    const matched = (fabrics.data ?? []).find(
                      (f: any) => f.label === val || f.code === val || `${f.code} — ${f.label}` === val
                    );
                    updateActiveMarker({
                      fabric_type: matched ? matched.label : val,
                      ...(matched ? {
                        fabric_id: matched.id,
                        ...((!activeMarker.gsm || activeMarker.gsm === 0) && (matched.min_gsm || matched.gsm) ? { gsm: Number(matched.min_gsm || matched.gsm) } : {}),
                        ...((!activeMarker.dia_in || activeMarker.dia_in === 0) && matched.dia_inch ? { dia_in: Number(matched.dia_inch) } : {}),
                      } : {}),
                    });
                  }}
                  placeholder="Select from Fabric Master or type..."
                  className="w-full font-semibold border border-indigo-200 rounded px-2 py-1 mt-0.5 bg-indigo-50/20 focus:bg-white"
                />
                <datalist id="cad-fabrics-master-list">
                  {(fabrics.data ?? []).map((f: any) => (
                    <option key={f.id} value={f.label}>
                      {f.code ? `[${f.code}] ` : ''}{f.label} {f.min_gsm ? `(${f.min_gsm} GSM)` : ''}
                    </option>
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink-secondary">CAD Length (mm)</label>
                <input
                  type="number"
                  value={activeMarker.length_mm}
                  onChange={(e) => updateActiveMarker({ length_mm: parseFloat(e.target.value) || 0 })}
                  className="w-full font-bold text-indigo-700 border border-surface-input rounded px-2 py-1 mt-0.5"
                />
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink-secondary">CAD Width (mm)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={activeMarker.width_mm || ''}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const wMm = raw === '' ? 0 : parseFloat(raw) || 0;
                    const dIn = wMm > 0 ? Math.round(wMm / 25.4) : undefined;
                    const allowance = Number(activeMarker.width_allowance_in ?? (activeMarker.fabric_dia_type === 'TUBE' ? 1.0 : 2.0));
                    updateActiveMarker({ 
                      width_mm: wMm,
                      dia_in: dIn,
                      dia_val: dIn ? `${dIn}"` : undefined,
                      dia_spec: dIn ? `${dIn}" ${activeMarker.fabric_dia_type || 'OPEN'}` : undefined,
                      table_width_in: dIn ? Math.round((dIn + allowance) * 100) / 100 : 0,
                    });
                  }}
                  className="w-full font-bold text-indigo-700 border border-surface-input rounded px-2 py-1 mt-0.5"
                />
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink-secondary">Dia Form</label>
                <select
                  value={activeMarker.fabric_dia_type}
                  onChange={(e) => {
                    const diaType = e.target.value as 'OPEN' | 'TUBE';
                    const allowance = diaType === 'TUBE' ? 1.0 : 2.0;
                    const dIn = Number(activeMarker.dia_in) > 0 ? Number(activeMarker.dia_in) : (activeMarker.width_mm ? Math.round(activeMarker.width_mm / 25.4) : 0);
                    updateActiveMarker({ 
                      fabric_dia_type: diaType,
                      width_allowance_in: allowance,
                      table_width_in: dIn > 0 ? Math.round((dIn + allowance) * 100) / 100 : activeMarker.table_width_in,
                    });
                  }}
                  className="w-full border border-surface-input rounded px-2 py-1 mt-0.5 font-semibold"
                >
                  <option value="OPEN">OPEN (Flat)</option>
                  <option value="TUBE">TUBE (Circular)</option>
                </select>
              </div>

              <div>
                <label className="block text-caption font-semibold text-indigo-700">Fabric Dia (Inches)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={diaDraft ?? (Number(activeMarker.dia_in) > 0 ? activeMarker.dia_in : (activeMarker.width_mm ? Math.round(activeMarker.width_mm / 25.4) : ''))}
                  onBlur={() => setDiaDraft(null)}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDiaDraft(raw);
                    const dIn = parseFloat(raw);
                    if (!(dIn > 0)) return;   // empty / partial entry: keep the last dia until a number is typed
                    const allowance = Number(activeMarker.width_allowance_in ?? (activeMarker.fabric_dia_type === 'TUBE' ? 1.0 : 2.0));
                    updateActiveMarker({ 
                      dia_in: dIn,
                      dia_val: `${dIn}"`,
                      dia_spec: `${dIn}" ${activeMarker.fabric_dia_type || 'OPEN'}`,
                      width_mm: Math.round(dIn * 25.4),
                      table_width_in: Math.round((dIn + allowance) * 100) / 100,
                    });
                  }}
                  className="w-full font-bold text-indigo-800 border border-indigo-300 bg-indigo-50/50 rounded px-2 py-1 mt-0.5"
                  placeholder='e.g. 58"'
                />
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink-secondary">Unit / Mode</label>
                <select
                  value={activeMarker.uom || 'KG'}
                  onChange={(e) => {
                    const newUom = e.target.value as 'KG' | 'MTR';
                    updateActiveMarker({
                      uom: newUom,
                      ...(newUom === 'MTR' ? { gsm: 0 } : { gsm: activeMarker.gsm || 160 }),
                    });
                  }}
                  className="w-full border border-surface-input rounded px-2 py-1 mt-0.5 font-bold text-indigo-700 bg-white"
                >
                  <option value="KG">KG (Knitted)</option>
                  <option value="MTR">MTR (Woven / Foam)</option>
                </select>
              </div>

              {activeMarker.uom !== 'MTR' ? (
                <div>
                  <label className="block text-caption font-semibold text-ink-secondary">GSM</label>
                  <input
                    type="number"
                    value={activeMarker.gsm}
                    onChange={(e) => updateActiveMarker({ gsm: parseInt(e.target.value) || 0 })}
                    className="w-full border border-surface-input rounded px-2 py-1 mt-0.5 font-medium"
                    placeholder="e.g. 180"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-caption font-semibold text-ink-muted">GSM (N/A for MTR)</label>
                  <div className="w-full border border-surface-border bg-surface-header text-ink-muted rounded px-2 py-1 mt-0.5 text-xs font-semibold flex items-center h-[30px]">
                    — Not Applicable
                  </div>
                </div>
              )}

              <div>
                <label className="block text-caption font-semibold text-ink-secondary">Direction</label>
                <select
                  value={activeMarker.direction}
                  onChange={(e) => updateActiveMarker({ direction: e.target.value })}
                  className="w-full border border-surface-input rounded px-2 py-1 mt-0.5"
                >
                  <option value="ONEWAY">ONEWAY</option>
                  <option value="TWOWAY">TWOWAY</option>
                </select>
              </div>
            </div>

            {/* Marker-Level Individual Variables (Rejection %, Fabric Loss %, Buffers) */}
            <div className="p-3 bg-amber-50/30 rounded-xl border border-amber-200/80 grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 text-xs">
              <div>
                <label className="block text-caption font-bold text-amber-800">
                  Marker Rejection %
                </label>
                <div className="flex items-center gap-1 mt-0.5">
                  <input
                    type="number"
                    step="0.5"
                    value={activeMarker.rejection_pct ?? header.rejection_pct ?? 0}
                    onChange={(e) => updateActiveMarker({ rejection_pct: parseFloat(e.target.value) || 0 })}
                    className="w-full font-bold text-amber-900 border border-amber-300 bg-white rounded px-2 py-1"
                  />
                  <span className="text-amber-800 font-bold">%</span>
                </div>
                <span className="text-micro text-amber-700">Per-marker CEIL cut buffer</span>
              </div>

              <div>
                <label className="block text-caption font-bold text-indigo-800">
                  Marker Fabric Loss %
                </label>
                <div className="flex items-center gap-1 mt-0.5">
                  <input
                    type="number"
                    step="0.5"
                    value={activeMarker.fabric_allowance_pct ?? header.fabric_allowance_pct ?? 0}
                    onChange={(e) => updateActiveMarker({ fabric_allowance_pct: parseFloat(e.target.value) || 0 })}
                    className="w-full font-bold text-indigo-900 border border-indigo-300 bg-white rounded px-2 py-1"
                  />
                  <span className="text-indigo-800 font-bold">%</span>
                </div>
                <span className="text-micro text-indigo-700">For gross avg consumption</span>
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink">
                  Lay Add (cm)
                </label>
                <div className="flex items-center gap-1 mt-0.5">
                  <input
                    type="number"
                    step="1"
                    value={activeMarker.lay_allowance_cm ?? 10.0}
                    onChange={(e) => updateActiveMarker({ lay_allowance_cm: parseFloat(e.target.value) || 0 })}
                    className="w-full font-bold text-ink border border-surface-input bg-white rounded px-2 py-1"
                  />
                  <span className="text-ink-secondary font-medium">cm</span>
                </div>
                <span className="text-micro text-ink-secondary">End bits allowance</span>
              </div>

              <div>
                <label className="block text-caption font-semibold text-ink">
                  Width Add (in)
                </label>
                <div className="flex items-center gap-1 mt-0.5">
                  <input
                    type="number"
                    step="0.5"
                    value={activeMarker.width_allowance_in ?? (activeMarker.fabric_dia_type === 'TUBE' ? 1.0 : 2.0)}
                    onChange={(e) => {
                      const allowance = parseFloat(e.target.value) || 0;
                      const dIn = Number(activeMarker.dia_in) > 0 ? Number(activeMarker.dia_in) : (activeMarker.width_mm ? Math.round(activeMarker.width_mm / 25.4) : 0);
                      const newTableW = dIn > 0 ? Math.round((dIn + allowance) * 100) / 100 : activeMarker.table_width_in;
                      updateActiveMarker({ width_allowance_in: allowance, table_width_in: newTableW });
                    }}
                    className="w-full font-bold text-ink border border-surface-input bg-white rounded px-2 py-1"
                  />
                  <span className="text-ink-secondary font-medium">in</span>
                </div>
                <span className="text-micro text-ink-secondary">Selvedge & edge trim</span>
              </div>

              <div className="col-span-2 sm:col-span-4 md:col-span-1">
                <label className="block text-caption font-semibold text-ink">Parts Included</label>
                <MasterValueMultiSelect type="PLACEMENT" id="cad-marker-parts" value={activeMarker.parts_in_lay}
                  onChange={(text, parts) => {
                    // a marker of one part has that part as its placement, unless the user chose another one
                    const before = splitParts(activeMarker.parts_in_lay);
                    const auto = !activeMarker.placement || (before.length === 1 && normPlacement(activeMarker.placement) === before[0]);
                    updateActiveMarker({ parts_in_lay: text, ...(auto && parts.length === 1 ? { placement: parts[0] } : auto && before.length === 1 ? { placement: '' } : {}) });
                  }} />
                <span className="text-micro text-ink-secondary">Tick the parts from the master</span>
              </div>

              {/* placement keys the buyer → internal colour mapping: FRONT · PAGEANT BLUE → WHITE AOP (client 19-Dec-2026) */}
              <div className="col-span-2 sm:col-span-4 md:col-span-1">
                <MasterValueSelect type="PLACEMENT" compact label="Placement" id="cad-marker-placement"
                  value={activeMarker.placement || ''} onChange={(v) => updateActiveMarker({ placement: v })} />
                <span className={`text-micro ${markerNeedsPlacement ? 'text-red-600' : 'text-ink-secondary'}`}>
                  {markerNeedsPlacement ? 'Needed: a colour here has an internal colour' : 'Front / back … (for special colours)'}
                </span>
              </div>
            </div>

            {/* Computed Lay Geometry & Piece Weights (Net Actual vs Gross Average) */}
            <div className="p-3 bg-surface-muted rounded-xl border border-surface-border grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-3 text-xs">
              <div>
                <span className="text-ink-secondary text-caption">Lay Length:</span>
                <div className="font-bold text-ink mt-0.5 text-sm">
                  {fmtDecimal(activeMarker.lay_length_cm, 1)} cm
                </div>
                <span className="text-micro text-ink-muted">
                  {((activeMarker.length_mm || 0) / 10).toFixed(1)} + {activeMarker.lay_allowance_cm}cm
                </span>
              </div>

              <div>
                <span className="text-ink-secondary text-caption">Table Width / Dia (+{activeMarker.width_allowance_in ?? 2}"):</span>
                <div className="font-bold text-indigo-700 mt-0.5 text-sm">
                  {fmtDecimal(activeMarker.table_width_in, 1)}" (Table Dia: {Math.round(activeMarker.table_width_in || ((activeMarker.dia_in || 0) + (activeMarker.width_allowance_in ?? 2)))}")
                </div>
                <span className="text-micro text-ink-muted">
                  Actual Dia: {activeMarker.dia_in || (activeMarker.width_mm ? Math.round(activeMarker.width_mm / 25.4) : 0)}" + {activeMarker.width_allowance_in ?? 2}"
                </span>
              </div>

              {!isWoven ? (
                <>
                  <div>
                    <span className="text-ink-secondary text-caption">Fabric Wt / Lay:</span>
                    <div className="font-bold text-indigo-700 mt-0.5 text-sm">
                      {fmtDecimal(activeMarker.fabric_wt_per_lay_g, 1)} g
                    </div>
                    <span className="text-micro text-ink-muted">
                      {activeMarker.fabric_dia_type === 'TUBE' ? 'x2 Tubular layers' : 'Single layer'}
                    </span>
                  </div>

                  <div>
                    <span className="text-ink-secondary text-caption">No of Pcs / Lay:</span>
                    <div className="font-bold text-ink mt-0.5 text-sm">
                      {activeMarker.no_of_pcs_lay} pcs
                    </div>
                    <span className="text-micro text-ink-muted">Ratios {activeMarker.fabric_dia_type === 'TUBE' ? 'x2' : ''}</span>
                  </div>

                  {/* Net Actual Piece Weight */}
                  <div className="p-2 bg-amber-50 rounded-lg border border-amber-200">
                    <span className="text-amber-800 text-micro font-bold uppercase tracking-wider">Actual Wt / Pc (Net):</span>
                    <div className="font-bold text-amber-900 mt-0.5 text-sm">
                      {fmtDecimal(activeMarker.act_wt_per_pc_g || (activeMarker.fabric_wt_per_lay_g / (activeMarker.no_of_pcs_lay || 1)), 2)} g/pc
                    </div>
                    <span className="text-micro text-amber-700">Pure net lay weight</span>
                  </div>

                  {/* Gross Average Piece Weight */}
                  <div className="p-2 bg-emerald-50 rounded-lg border border-emerald-200">
                    <span className="text-emerald-800 text-micro font-bold uppercase tracking-wider">Average Wt / Pc (Gross):</span>
                    <div className="font-bold text-emerald-900 mt-0.5 text-sm">
                      {fmtDecimal(activeMarker.avg_wt_per_pc_g, 2)} g/pc
                    </div>
                    <span className="text-micro text-emerald-700">
                      +{activeMarker.fabric_allowance_pct ?? header.fabric_allowance_pct}% fabric allowance
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span className="text-ink-secondary text-caption">No of Pcs / Lay:</span>
                    <div className="font-bold text-ink mt-0.5 text-sm">
                      {activeMarker.no_of_pcs_lay} pcs
                    </div>
                    <span className="text-micro text-ink-muted">Sum of ratios</span>
                  </div>

                  <div className="p-2 bg-amber-50 rounded-lg border border-amber-200">
                    <span className="text-amber-800 text-micro font-bold uppercase tracking-wider">Actual Length / Pc (Net):</span>
                    <div className="font-bold text-amber-900 mt-0.5 text-sm">
                      {fmtDecimal(activeMarker.act_length_per_pc_cm || (activeMarker.lay_length_cm / (activeMarker.no_of_pcs_lay || 1)), 2)} cm/pc
                    </div>
                    <span className="text-micro text-amber-700">Pure net lay length</span>
                  </div>

                  <div className="p-2 bg-emerald-50 rounded-lg border border-emerald-200">
                    <span className="text-emerald-800 text-micro font-bold uppercase tracking-wider">Req Length / Pc (Gross):</span>
                    <div className="font-bold text-emerald-900 mt-0.5 text-sm">
                      {fmtDecimal(activeMarker.req_length_per_pc_cm, 2)} cm/pc
                    </div>
                    <span className="text-micro text-emerald-700">
                      +{activeMarker.fabric_allowance_pct ?? header.fabric_allowance_pct}% fabric allowance
                    </span>
                  </div>
                </>
              )}

              <div className="p-2 bg-indigo-50 rounded-lg border border-indigo-200">
                <span className="text-indigo-800 text-micro font-bold uppercase tracking-wider">Marker Total Req:</span>
                <div className="text-base font-bold text-indigo-950 mt-0.5">
                  {fmtDecimal(activeMarker.total_req_qty)} {isWoven ? 'MTR' : (activeMarker.uom || 'KG')}
                </div>
                <span className="text-micro text-indigo-700">Fabric required</span>
              </div>
            </div>
          </div>

          {/* Sizes & Lay Ratio Distribution */}
          <div className="bg-white p-4 rounded-xl border border-surface-border/80 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-ink uppercase tracking-wider">
                  Sizes & Lay Ratio (Pcs/Lay)
                </h3>
                <p className="text-caption text-ink-secondary">
                  Defines garment sizes in the marker and how many pieces cut per table ply
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={syncOrderBreakdownToMarker}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 transition"
                  title="Load all sizes and pure order quantities from the Sales Order (Audio 2)"
                >
                  <Sparkles size={13} />
                  <span>Sync Sizes from Order</span>
                </button>
                <button
                  onClick={() => {
                    const newSizes = [...activeMarker.sizes, `S${activeMarker.sizes.length + 1}`];
                    const newRatios = [...activeMarker.ratios, 1];
                    const newColorways = activeMarker.colorways.map((cw) => ({
                      ...cw,
                      quantities: [...cw.quantities, 0],
                    }));
                    updateActiveMarker({ sizes: newSizes, ratios: newRatios, colorways: newColorways });
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink"
                >
                  <Plus size={13} />
                  <span>Add Size Column</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-muted text-ink-secondary font-semibold border-b border-surface-border">
                    <th className="py-2 px-3 w-40">Parameter</th>
                    {activeMarker.sizes.map((s, sIdx) => (
                      <th key={sIdx} className="py-2 px-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <input
                            type="text"
                            value={s}
                            onChange={(e) => {
                              const copy = [...activeMarker.sizes];
                              copy[sIdx] = e.target.value;
                              updateActiveMarker({ sizes: copy });
                            }}
                            className="w-16 text-center text-xs font-bold border border-surface-input rounded px-1.5 py-0.5"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (activeMarker.sizes.length <= 1) {
                                toast('Marker must have at least one size', 'warning');
                                return;
                              }
                              const newSizes = activeMarker.sizes.filter((_, idx) => idx !== sIdx);
                              const newRatios = activeMarker.ratios.filter((_, idx) => idx !== sIdx);
                              const newColorways = activeMarker.colorways.map((cw) => ({
                                ...cw,
                                quantities: cw.quantities.filter((_, idx) => idx !== sIdx),
                              }));
                              updateActiveMarker({ sizes: newSizes, ratios: newRatios, colorways: newColorways });
                              toast(`Removed size ${s} from marker`, 'info');
                            }}
                            className="text-ink-muted hover:text-red-600 transition p-0.5 rounded hover:bg-red-50"
                            title={`Remove size ${s} from this marker`}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </th>
                    ))}
                    <th className="py-2 px-2 text-center w-20">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  <tr>
                    <td className="py-2 px-3 font-semibold text-ink">Lay Ratio / Pcs</td>
                    {activeMarker.ratios.map((rt, sIdx) => (
                      <td key={sIdx} className="py-2 px-2 text-center">
                        <input
                          type="number"
                          value={rt}
                          onChange={(e) => {
                            const copy = [...activeMarker.ratios];
                            copy[sIdx] = parseInt(e.target.value) || 0;
                            updateActiveMarker({ ratios: copy });
                          }}
                          className="w-16 text-center text-xs font-bold text-indigo-700 border border-surface-input rounded px-1.5 py-0.5"
                        />
                      </td>
                    ))}
                    <td className="py-2 px-2 text-center font-bold text-ink">
                      {activeMarker.ratios.reduce((a, b) => a + (Number(b) || 0), 0)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Colorways & Order Quantities Spreadsheet Grid */}
          <div className="bg-white p-4 rounded-xl border border-surface-border/80 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-ink uppercase tracking-wider">
                  Colorways & Order Matrix (with Rejection CEIL)
                </h3>
                <p className="text-caption text-ink-secondary">
                  Formula: <strong>Cut Pieces = CEILING(Order Qty × (1 + {activeMarker.rejection_pct ?? header.rejection_pct}%), 1)</strong> per size
                  {' '}· Req = {isWoven ? 'req length' : 'avg weight'} / pc × <strong>cut pieces</strong> (top row: order pcs only)
                </p>
              </div>
              <button
                onClick={() => {
                  const newCw: ColorwayRow = {
                    color_name: `Colorway ${activeMarker.colorways.length + 1}`,
                    quantities: activeMarker.sizes.map(() => 0),
                  };
                  updateActiveMarker({ colorways: [...activeMarker.colorways, newCw] });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink"
              >
                <Plus size={13} />
                <span>Add Colorway</span>
              </button>
              {markers.length > 1 && (
                <button
                  type="button"
                  title="Copy this marker's colours and size quantities to the other markers (rib / collar fabric follows the body order qty)"
                  onClick={() => {
                    const src = activeMarker;
                    const key = (c?: string) => (c || '').trim().toUpperCase();
                    setMarkers((ms) => ms.map((m, i) => {
                      if (i === activeMarkerIdx) return m;
                      const sizes = m.sizes?.length ? m.sizes : [...src.sizes];
                      const cws = [...(m.colorways || [])];
                      src.colorways.forEach((cw) => {
                        const qtys = sizes.map((sz) => {
                          const k = src.sizes.indexOf(sz);
                          return k >= 0 ? Number(cw.quantities?.[k]) || 0 : 0;
                        });
                        const j = cws.findIndex((x) => key(x.color_name) === key(cw.color_name));
                        if (j >= 0) cws[j] = { ...cws[j], quantities: qtys };
                        else cws.push({ color_name: cw.color_name, quantities: qtys });
                      });
                      return recomputeSingleMarker({ ...m, sizes, colorways: cws });
                    }));
                    toast(`${src.colorways.length} colour(s) copied from ${src.marker_ref} to the other markers — run Auto-Consumption to refresh F.PRGM`, 'success');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-700"
                >
                  <span>Copy colours to all markers</span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-muted text-ink-secondary font-semibold border-b border-surface-border">
                    <th className="py-2 px-3 w-48">Colorway / Shade</th>
                    <th className="py-2 px-2 text-center w-28">Metric</th>
                    {activeMarker.sizes.map((s, sIdx) => (
                      <th key={sIdx} className="py-2 px-2 text-right min-w-[70px]">
                        {s}
                      </th>
                    ))}
                    <th className="py-2 px-2 text-right font-bold w-24">Total Pcs</th>
                    <th className="py-2 px-2 text-right font-bold text-indigo-700 w-28">Req ({isWoven ? 'MTR' : (activeMarker.uom || 'KG')})</th>
                    <th className="py-2 px-2 text-center w-10">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {activeMarker.colorways.map((cw, cwIdx) => {
                    const effRej = activeMarker.rejection_pct != null ? Number(activeMarker.rejection_pct) : Number(header.rejection_pct ?? 0);
                    const rawQtys = activeMarker.sizes.map((_, sIdx) => Number(cw.quantities?.[sIdx]) || 0);
                    const cutQtys = rawQtys.map((q) =>
                      Math.ceil(q * (1 + (effRej / 100.0)) - 1e-9)
                    );
                    const totOrder = rawQtys.reduce((a, b) => a + b, 0);
                    const totCut = cutQtys.reduce((a, b) => a + b, 0);

                    // Req qty is for the CUT pieces (order + rejection / excess %); the order-qty weight is shown
                    // on the first row so both are visible (client 28-Oct-2026)
                    const qtyFor = (pcs: number) => isWoven
                      ? Math.round(((activeMarker.req_length_per_pc_cm * pcs) / 100.0) * 100) / 100
                      : Math.round(((activeMarker.avg_wt_per_pc_g * pcs) / 1000.0) * 100) / 100;
                    const reqVal = qtyFor(totCut);
                    const orderReqVal = qtyFor(totOrder);

                    return (
                      <React.Fragment key={cwIdx}>
                        {/* Row 1: Raw Order Quantity Input */}
                        <tr className="hover:bg-surface-muted/50">
                          <td rowSpan={2} className="py-2 px-3 align-middle border-r border-surface-divider bg-white">
                            {(jobColours.data ?? []).length > 0 ? (
                              <select
                                value={cw.color_name}
                                id={`cad-cw-colour-${cwIdx}`}
                                onChange={(e) => {
                                  const copy = [...activeMarker.colorways];
                                  copy[cwIdx].color_name = e.target.value;
                                  updateActiveMarker({ colorways: copy });
                                }}
                                className={`w-44 text-xs font-semibold border rounded px-2 py-1 ${(jobColours.data ?? []).some((c: any) => String(c.color_name).toUpperCase() === String(cw.color_name).toUpperCase()) ? 'border-surface-input' : 'border-red-400 bg-red-50'}`}
                                title="Colours of this IO's sales order"
                              >
                                {!(jobColours.data ?? []).some((c: any) => String(c.color_name).toUpperCase() === String(cw.color_name).toUpperCase()) && (
                                  <option value={cw.color_name}>{cw.color_name ? `${cw.color_name} (not on the order)` : '— Colour of the order —'}</option>
                                )}
                                {(jobColours.data ?? []).map((c: any) => <option key={c.color_id} value={c.color_name}>{c.color_name}</option>)}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={cw.color_name}
                                onChange={(e) => {
                                  const copy = [...activeMarker.colorways];
                                  copy[cwIdx].color_name = e.target.value;
                                  updateActiveMarker({ colorways: copy });
                                }}
                                title={header.internal_ir_no ? 'This IO has no colours on its sales order' : 'Pick the IO first — its order colours become a list'}
                                className="w-44 text-xs font-semibold border border-surface-input rounded px-2 py-1"
                              />
                            )}
                            {(() => {
                              // the colour this placement × buyer colour is planned by; an approved CAD shows its frozen snapshot
                              if (!cw.color_name) return null;
                              if (['APPROVED', 'SUPERSEDED'].includes(header.status)) {
                                const f = ((existingData?.dataJson?.colour_map_snapshot?.lines ?? []) as any[]).find((l) => l.internal_colour_name
                                  && l.marker_ref === String(activeMarker.marker_ref ?? '') && String(l.buyer_colour_name).toUpperCase() === cw.color_name.trim().toUpperCase());
                                return f ? <div className="text-micro font-semibold text-indigo-700 mt-1" data-cw-internal={cwIdx}>→ {f.internal_colour_name}{f.process_type ? ` · ${f.process_type}` : ''}</div> : null;
                              }
                              if (!colourMap.data?.in_use) return null;
                              const r = resolveColour(colourMap.data, activeMarker.placement, cw.color_name, colourCodes);
                              return r.state === 'MAPPED' && r.map ? (
                                <div className="text-micro font-semibold text-indigo-700 mt-1" data-cw-internal={cwIdx}>
                                  → {r.map.internal_colour_name}{r.map.process_type ? ` · ${r.map.process_type}` : ''}
                                </div>
                              ) : (
                                <div className={`text-micro mt-1 ${isBlocking(r.state) ? 'text-red-600' : 'text-ink-secondary'}`} data-cw-internal={cwIdx}>{COLOUR_STATE_TEXT[r.state]}</div>
                              );
                            })()}
                          </td>
                          <td className="py-1 px-2 text-center font-medium text-ink-secondary bg-surface-muted/50">Order Qty</td>
                          {activeMarker.sizes.map((_, sIdx) => {
                            const q = Number(cw.quantities?.[sIdx]) || 0;
                            return (
                              <td key={sIdx} className="py-1 px-2 text-right">
                                <input
                                  type="number"
                                  value={q}
                                  onChange={(e) => {
                                    const copy = [...activeMarker.colorways];
                                    const qCopy = [...(copy[cwIdx].quantities || [])];
                                    qCopy[sIdx] = parseInt(e.target.value) || 0;
                                    copy[cwIdx].quantities = qCopy;
                                    updateActiveMarker({ colorways: copy });
                                  }}
                                  className="w-20 text-xs text-right font-medium border border-surface-input rounded px-1.5 py-1"
                                />
                              </td>
                            );
                          })}
                          <td className="py-1 px-2 text-right font-bold text-ink">
                            {fmtNumber(totOrder)}
                          </td>
                          <td className="py-1 px-2 text-right font-medium text-ink-secondary" title={`Fabric for the ${fmtNumber(totOrder)} order pcs (without excess)`}>
                            {fmtDecimal(orderReqVal)} {isWoven ? 'MTR' : (activeMarker.uom || 'KG')}
                          </td>
                          <td className="py-1 px-2 text-center">
                            <button
                              onClick={() => {
                                const copy = activeMarker.colorways.filter((_, i) => i !== cwIdx);
                                updateActiveMarker({ colorways: copy });
                              }}
                              className="p-1 text-ink-muted hover:text-red-600 rounded"
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>

                        {/* Row 2: Computed Cut Pieces with Rejection CEIL */}
                        <tr className="bg-amber-50/30 text-caption text-amber-900">
                          <td className="py-1 px-2 text-center font-semibold text-amber-800 bg-amber-50/60">Cut Pieces (Ceil)</td>
                          {activeMarker.sizes.map((_, sIdx) => (
                            <td key={sIdx} className="py-1 px-2 text-right tabular-nums font-medium">
                              {cutQtys[sIdx] ?? 0}
                            </td>
                          ))}
                          <td className="py-1 px-2 text-right font-bold tabular-nums">
                            {fmtNumber(totCut)}
                          </td>
                          <td className="py-1 px-2 text-right" title={`Fabric for the ${fmtNumber(totCut)} cut pcs — this is the qty taken to the fabric program`}>
                            <div className="font-bold text-indigo-700 text-xs">{fmtDecimal(reqVal)} {isWoven ? 'MTR' : (activeMarker.uom || 'KG')}</div>
                            <div className="text-micro text-amber-700 font-medium">incl. +{effRej}% excess</div>
                          </td>
                          <td></td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FABRIC PROGRAM (F.PRGM) */}
      {activeTab === 'F_PRGM' && (
        <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm p-4 space-y-6">
          <div className="flex items-center justify-between pb-3 border-b border-surface-divider">
            <div>
              <h2 className="text-sm font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                <FileSpreadsheet size={16} className="text-indigo-600" />
                <span>Fabric Request & Indent Program (F.PRGM)</span>
              </h2>
              <p className="text-xs text-ink-secondary">
                Official consolidated fabric procurement indent with explicit Dia, safety buffers and process allowances
              </p>
            </div>
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink shadow-sm"
            >
              <Printer size={14} />
              <span>Print F.PRGM</span>
            </button>
          </div>

          {/* Section A: Main Body & Rib Knitted Fabric Indent */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-indigo-600 inline-block"></span>
                <span>Part A: Main Body & Knitted Fabric Indent</span>
              </h3>
              <span className="text-caption text-ink-secondary font-medium">
                Calculated from Marker Width & Lay Length
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                    <th className="py-2.5 px-3">Fabric Type</th>
                    <th className="py-2.5 px-2">GSM</th>
                    <th className="py-2.5 px-2">Dia (Inches)</th>
                    <th className="py-2.5 px-2">Dia Form</th>
                    <th className="py-2.5 px-3">Colour / Shade</th>
                    <th className="py-2.5 px-2 text-right">Order Qty</th>
                    <th className="py-2.5 px-2 text-right">Net Req ({header.uom})</th>
                    <th className="py-2.5 px-2 text-right" title="Fixed 2% of the net qty (rounded up to whole KG), min 1 — a quantity, not a %">Buffer 2% ({header.uom})</th>
                    <th className="py-2.5 px-2 text-right text-purple-700 font-bold">Sample ({header.uom})</th>
                    <th className="py-2.5 px-3 text-right text-indigo-700">Grand Total ({header.uom})</th>
                    {!isWoven && <th className="py-2.5 px-3 text-right text-sky-700" title="KG × 1000 ÷ (GSM × width m); tube = 2 layers">Meterage (MTR)</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {fabricProgram.map((fp, idx) => (
                    <tr key={idx} className="hover:bg-surface-muted/70">
                      <td className="py-2.5 px-3 font-semibold text-ink">{fp.fabric_type}</td>
                      <td className="py-2.5 px-2">{fp.gsm || '—'}</td>
                      <td className="py-2.5 px-2 font-bold text-indigo-700">
                        {fp.dia_val || fp.dia_spec?.split(' ')?.[0] || '—'}
                      </td>
                      <td className="py-2.5 px-2">
                        <Badge tone={fp.dia_type === 'TUBE' || fp.dia_spec?.includes('TUBE') ? 'purple' : 'blue'}>
                          {fp.dia_type === 'TUBE' || fp.dia_spec?.includes('TUBE') ? 'TUBE' : 'OPEN'}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-ink align-top whitespace-normal break-words" data-fprgm-colour={idx}>
                        {(() => {
                          // planned by the internal colour; buyer colour(s) as cross-reference (client SRS 19-Dec-2026)
                          const cid = rowColourIdentity(fp);
                          return (
                            <>
                              <div className="font-bold">{cid.planning}{cid.process && <span className="ml-1 text-micro font-semibold px-1 py-0.5 rounded bg-indigo-100 text-indigo-800">{cid.process}</span>}</div>
                              {cid.mapped && cid.buyers.map((b, i) => (
                                <div key={i} className="text-micro text-ink-secondary">{b.placement ? `${b.placement} · ` : ''}{b.name}{b.code ? ` (${b.code})` : ''}</div>
                              ))}
                            </>
                          );
                        })()}
                      </td>
                      <td className="py-2.5 px-2 text-right">
                        <div>{fmtNumber(fp.order_qty_pcs)} {unitLabel}</div>
                        {fpCutPcs(fp) > Number(fp.order_qty_pcs) && (
                          <div className="text-micro text-ink-secondary" title="Net qty is for the cut pieces (order qty + rejection / excess %)">
                            cut {fmtNumber(fpCutPcs(fp))} incl. excess
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right font-medium">{fmtDecimal(fp.net_qty)}</td>
                      <td className="py-2.5 px-2 text-right text-amber-700 font-medium" title={`2% of ${fmtNumber(Math.ceil(Number(fp.net_qty) || 0))} ${fp.uom}, rounded`}>+{fmtDecimal(fp.buffer_qty)}</td>
                      <td className="py-2.5 px-2 text-right text-purple-700 font-medium">
                        <div className="flex items-center justify-end gap-1">
                          <span className="text-micro text-purple-500 font-bold">+</span>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            value={fp.sample_qty ?? ''}
                            placeholder="0"
                            onChange={(e) => {
                              const sQty = Math.max(0, parseFloat(e.target.value) || 0);
                              setFabricProgram((prev) => {
                                const next = [...prev];
                                const row = { ...next[idx] };
                                row.sample_qty = sQty;
                                const net = Number(row.net_qty) || 0;
                                const buf = Number(row.buffer_qty) || 0;
                                row.grand_total_qty = Math.round((Math.ceil(net) + buf + sQty) * 100) / 100;
                                next[idx] = row;
                                setCuttingLay((cl) => cl.map((c) => (sameFabricRow(c, row) ? { ...c, ...cutQtyFor(row) } : c)));
                                return next;
                              });
                            }}
                            className="w-14 text-right font-bold text-purple-900 border border-purple-300 rounded px-1.5 py-0.5 bg-purple-50/50 focus:bg-white text-xs"
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-indigo-700 text-sm">
                        {fmtDecimal(fp.grand_total_qty)} {fp.uom}
                      </td>
                      {!isWoven && (
                        <td className="py-2.5 px-3 text-right font-semibold text-sky-800">
                          {fabricMeterage(fp) != null ? `${fmtNumber(fabricMeterage(fp))} MTR` : '—'}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-indigo-50/60 font-bold text-indigo-900 border-t border-indigo-200">
                    {/* Avg cons / pc moved to the consolidated summary below (includes Part B items) */}
                    <td colSpan={5} className="py-3 px-3">TOTAL CONSOLIDATED FABRIC INDENT</td>
                    <td className="py-3 px-2 text-right">{fmtNumber(summaryKpis.totalOrderPcs)} {unitLabel}</td>
                    <td className="py-3 px-2 text-right">
                      {fmtDecimal(fabricProgram.reduce((s, x) => s + Number(x.net_qty || 0), 0))}
                    </td>
                    <td className="py-3 px-2 text-right text-amber-800">
                      +{fmtDecimal(fabricProgram.reduce((s, x) => s + Number(x.buffer_qty || 0), 0))}
                    </td>
                    <td className="py-3 px-2 text-right text-purple-800">
                      +{fmtDecimal(fabricProgram.reduce((s, x) => s + Number(x.sample_qty || 0), 0))}
                    </td>
                    <td className="py-3 px-3 text-right text-base text-indigo-900">
                      {fmtDecimal(summaryKpis.grandFabric)} {summaryKpis.uom}
                    </td>
                    {!isWoven && (
                      <td className="py-3 px-3 text-right text-sky-900">
                        {fmtNumber(fabricProgram.reduce((a, fp) => a + (fabricMeterage(fp) || 0), 0))} MTR
                      </td>
                    )}
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Section B: Specialized Parts, Tapes & Flat Knit Collar Indent */}
          <div className="space-y-2 pt-2 border-t border-surface-border">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-600 inline-block"></span>
                <span>Part B: Specialized Parts, Tapes & Flat Knit Collar Indent</span>
              </h3>
              <span className="text-caption text-amber-800 font-medium">
                Foldings, Neck Binding Tapes, Drawcords & Collar Yarn
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-amber-50/70 text-amber-950 font-bold border-b border-amber-200">
                    <th className="py-2.5 px-3">Item / Part Name</th>
                    <th className="py-2.5 px-3">Fabric / Specification</th>
                    <th className="py-2.5 px-2">Dia / Width</th>
                    <th className="py-2.5 px-2">Colour</th>
                    <th className="py-2.5 px-2 text-right">Pieces / Breakdown</th>
                    <th className="py-2.5 px-2">Unit</th>
                    <th className="py-2.5 px-2 text-right" title="Actual requirement + excess % (client 19-Dec-2026)">Excess %</th>
                    <th className="py-2.5 px-3 text-right text-amber-900 font-bold">Total Requirement (incl. excess)</th>
                    <th className="py-2.5 px-3">Procurement Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {/* Flat Knit Collar Row if configured */}
                  {(flatKnitSpec.enabled || Number(flatKnitSpec.total_yarn_kg || 0) > 0) && (
                    <tr className="hover:bg-amber-50/40 bg-amber-50/20 font-medium">
                      <td className="py-2.5 px-3 font-bold text-ink flex items-center gap-1.5">
                        <Disc size={13} className="text-amber-700" />
                        <span>Flat Knit {(flatKnitSpec.components || []).map((c) => c.label).join(' & ') || 'Components'}</span>
                      </td>
                      <td className="py-2.5 px-3">{flatKnitSpec.item_type} ({flatKnitSpec.gsm} GSM)</td>
                      <td className="py-2.5 px-2 tabular-nums text-ink-secondary">
                        {flatKnitSpec.size_rows.length > 0 ? `${flatKnitSpec.size_rows[0]?.size} to ${flatKnitSpec.size_rows[flatKnitSpec.size_rows.length - 1]?.size}` : 'All Sizes'}
                      </td>
                      <td className="py-2.5 px-2 font-semibold text-ink">{flatKnitSpec.color}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums font-bold text-ink">
                        {(flatKnitSpec.components || []).map((c) => (
                          <div key={c.key}>{fmtNumber(flatKnitSpec.component_totals?.[c.key] || 0)} {c.label}</div>
                        ))}
                      </td>
                      <td className="py-2.5 px-2 font-bold text-amber-900">KG</td>
                      <td className="py-2.5 px-2 text-right text-ink-muted">—</td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-bold text-amber-900 text-sm">
                        {fmtDecimal(flatKnitSpec.total_yarn_kg, 2)} KG
                      </td>
                      <td className="py-2.5 px-3 text-xs text-ink-secondary">{flatKnitSpec.remarks}</td>
                    </tr>
                  )}

                  {/* Specialized Parts Rows — the fabric program carries the excess %; the CUT sheet the actual (client 19-Dec-2026) */}
                  {specialParts.map((sp, idx) => (
                    <tr key={idx} className="hover:bg-surface-muted/70" data-fprgm-part={idx}>
                      <td className="py-2.5 px-3 font-semibold text-ink flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
                        <span>{sp.part_name}</span>
                      </td>
                      <td className="py-2.5 px-3">{sp.fabric_type} {sp.gsm ? `(${sp.gsm} GSM)` : ''}</td>
                      <td className="py-2.5 px-2 tabular-nums text-indigo-700 font-semibold">{sp.dia_spec || '—'}</td>
                      <td className="py-2.5 px-2 font-semibold text-ink">{sp.color}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-ink-secondary">
                        {fmtDecimal(sp.consumption_per_pc, 3)} / pc
                      </td>
                      <td className="py-2.5 px-2 font-bold text-ink">{sp.uom}</td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-ink-secondary">{partExcessPct(sp) > 0 ? `${fmtDecimal(partExcessPct(sp), 1)}%` : '—'}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-bold text-indigo-900 text-sm">
                        <div>{partQtyText(partQtyWithExcess(sp), sp.uom)}</div>
                        {!isKgUom(sp.uom) && (
                          specialPartKgWithExcess(sp) != null ? (
                            <div className="text-amber-900 text-xs">= {fmtDecimal(specialPartKgWithExcess(sp), 2)} KG <span className="font-normal text-ink-secondary">@ {partFactorText(sp)}</span></div>
                          ) : (
                            <div className="text-micro font-normal text-red-600">KG factor not set</div>
                          )
                        )}
                        {partExcessPct(sp) > 0 && (
                          <div className="text-micro font-normal text-ink-muted">actual {partQtyText(Number(sp.total_qty) || 0, sp.uom)}{!isKgUom(sp.uom) && specialPartKg(sp) != null ? ` / ${fmtDecimal(specialPartKg(sp), 2)} KG` : ''}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-ink-secondary">{sp.remarks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Section C: Foam & Khada Roll Indent (MTR — Non-Piece Weight) */}
          {foamKhadaItems.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-surface-border">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-purple-950 uppercase tracking-wider flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-purple-600 inline-block"></span>
                  <span>Part C: Foam & Khada Roll Indent (MTR — Non-Piece Weight)</span>
                </h3>
                <span className="text-caption text-purple-800 font-bold bg-purple-100 border border-purple-200 px-2 py-0.5 rounded">
                  Excluded from Knitted Piece Weight (Trims Procurement Only)
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-purple-50/70 text-purple-950 font-bold border-b border-purple-200">
                      <th className="py-2.5 px-3">Item / Roll Name</th>
                      <th className="py-2.5 px-3">Material Specification</th>
                      <th className="py-2.5 px-2">Width (Inches)</th>
                      <th className="py-2.5 px-2">Colour</th>
                      <th className="py-2.5 px-2 text-right">Cons / Pc (Mtr)</th>
                      <th className="py-2.5 px-2">Unit</th>
                      <th className="py-2.5 px-3 text-right text-purple-900 font-bold">Total Requirement</th>
                      <th className="py-2.5 px-3">Procurement Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-divider text-ink">
                    {foamKhadaItems.map((fk, idx) => (
                      <tr key={fk.id || idx} className="hover:bg-purple-50/30">
                        <td className="py-2.5 px-3 font-semibold text-ink flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>
                          <span>{fk.item_name}</span>
                        </td>
                        <td className="py-2.5 px-3">{fk.material_spec || '—'}</td>
                        <td className="py-2.5 px-2 tabular-nums text-purple-700 font-semibold">{fk.width_in ? `${fk.width_in}"` : '—'}</td>
                        <td className="py-2.5 px-2 font-semibold text-ink">{fk.color || '—'}</td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-ink-secondary">
                          {fk.consumption_per_pc ? `${fmtDecimal(fk.consumption_per_pc, 3)} / pc` : '—'}
                        </td>
                        <td className="py-2.5 px-2 font-bold text-purple-900">MTR</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-purple-900 text-sm">
                          {fmtDecimal(fk.total_mtrs, 1)} MTR
                        </td>
                        <td className="py-2.5 px-3 text-xs text-ink-secondary">{fk.remarks || 'Interlining roll indent'}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-purple-50/60 font-bold text-purple-900 border-t border-purple-200">
                      <td colSpan={6} className="py-2.5 px-3">TOTAL FOAM & KHADA ROLL REQUIREMENT</td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-sm">
                        {fmtDecimal(foamKhadaItems.reduce((s, x) => s + (Number(x.total_mtrs) || 0), 0))} MTR
                      </td>
                      <td className="py-2.5 px-3 text-xs text-purple-700 font-medium">Purchased via Trims / Sourcing in Meters</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* Section D: Consolidated Material & Yarn Procurement Summary Cockpit */}
          <div className="p-4 bg-gradient-to-br from-indigo-50/80 via-slate-50 to-amber-50/60 rounded-xl border border-indigo-200/80 space-y-3">
            <div className="flex items-center justify-between border-b border-indigo-200/60 pb-2">
              <h3 className="text-xs font-bold text-indigo-950 uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles size={15} className="text-indigo-600" />
                <span>Consolidated Yarn & Material Procurement Summary</span>
              </h3>
              <span className="text-xs font-semibold text-indigo-700">
                Ready for Yarn & Fabric PO Creation
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 bg-white/90 rounded-lg border border-surface-border/80">
                <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Main & Rib Fabric</span>
                <div className="text-base font-bold text-ink tabular-nums mt-1">
                  {fmtDecimal(summaryKpis.grandFabric, 2)} <span className="text-xs font-normal text-ink-secondary">{summaryKpis.uom}</span>
                </div>
                <div className="text-micro text-ink-muted mt-0.5">Body + Rib Knitting</div>
              </div>

              <div className="p-3 bg-white/90 rounded-lg border border-surface-border/80">
                <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Folding Fabric (S/J)</span>
                <div className="text-base font-bold text-indigo-900 tabular-nums mt-1">
                  {fmtDecimal(summaryKpis.foldingFabricKg, 2)} <span className="text-xs font-normal text-ink-secondary">KG</span>
                </div>
                <div className="text-micro text-ink-muted mt-0.5">DIA-ANY TUBE / Plackets</div>
              </div>

              <div className="p-3 bg-white/90 rounded-lg border border-amber-200/80 bg-amber-50/40">
                <span className="text-micro text-amber-800 font-bold uppercase tracking-wider">Flat Knit Collar Yarn</span>
                <div className="text-base font-bold text-amber-900 tabular-nums mt-1">
                  {fmtDecimal(summaryKpis.collarYarnKg, 2)} <span className="text-xs font-normal text-amber-700">KG</span>
                </div>
                <div className="text-micro text-amber-700/80 mt-0.5">
                  {(flatKnitSpec.components || []).map((c) => `${fmtNumber(flatKnitSpec.component_totals?.[c.key] || 0)} ${c.label}`).join(' + ')}
                </div>
              </div>

              <div className="p-3 bg-white/90 rounded-lg border border-surface-border/80">
                <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Tapes & Cords</span>
                <div className="text-base font-bold text-indigo-900 tabular-nums mt-1">
                  {fmtDecimal(summaryKpis.tapesKg, 2)} <span className="text-xs font-normal text-ink-secondary">KG</span>
                </div>
                <div className="text-micro text-ink-muted mt-0.5">{fmtDecimal(summaryKpis.totalTapesMtrs, 1)} MTRS converted{summaryKpis.partsExcessKg > 0 ? ' · incl. excess' : ''}</div>
              </div>

              <div className="p-3 bg-indigo-600 text-white rounded-lg shadow-sm">
                <span className="text-micro text-indigo-200 font-bold uppercase tracking-wider">Grand Total Material</span>
                <div className="text-lg font-bold tabular-nums mt-0.5">
                  {fmtDecimal(summaryKpis.grandTotalMaterial, 2)} <span className="text-xs font-normal text-indigo-200">{summaryKpis.uom}</span>
                </div>
                <div className="text-micro text-indigo-200/90 mt-0.5">{isWoven ? 'Total Woven Fabric (MTR)' : 'Fabric + Collar + Fold + Tapes'}</div>
              </div>
            </div>

            {summaryKpis.totalTapesMtrs > 0 && (
              <div className="text-xs text-ink-secondary flex items-center justify-between pt-1">
                <span>Total Tapes & Drawcords Requirement{summaryKpis.partsExcessKg > 0 ? ' (incl. excess %)' : ''}:</span>
                <span className="font-bold text-ink tabular-nums" id="fprgm-tapes-total">
                  {fmtDecimal(summaryKpis.totalTapesMtrs, 1)} MTRS = {fmtDecimal(summaryKpis.tapesKg, 2)} KG (Twill Tape & Tube Rope)
                </span>
              </div>
            )}
            {summaryKpis.partsMissingKgFactor > 0 && (
              <div className="text-caption text-red-600">
                {summaryKpis.partsMissingKgFactor} non-KG part(s) have no weight factor — set it in Trims & Accessories so the KG purchase requirement is complete.
              </div>
            )}

            {/* Piece Weights: Actual Piece Weight & Average Piece Weight side-by-side */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2.5 border-t border-indigo-200/60 text-xs">
              <span className="font-bold text-indigo-950 uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles size={14} className="text-indigo-600" />
                <span>Piece Weight Analysis (incl. collar, foldings, tapes & cords)</span>
              </span>
              <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
                {/* 1. Actual Piece Weight (before Average Piece Weight) */}
                <div className="flex items-center gap-1.5 bg-amber-50 border border-amber-300 text-amber-950 px-2.5 py-1 rounded-lg shadow-2xs">
                  <span className="text-micro font-sans font-bold uppercase tracking-wider text-amber-800">Actual Piece Weight{setInfo ? ' / Set' : ''}:</span>
                  <span className="font-bold text-sm text-amber-950">
                    {fmtDecimal(summaryKpis.actualPieceWt * (isWoven ? 1 : 1000), 2)} {isWoven ? 'Mtrs' : 'Gms'}
                  </span>
                  <span className="text-micro font-sans text-amber-700 font-medium">(-{summaryKpis.lossPct}% loss)</span>
                </div>

                {/* 2. Average Piece Weight (Gross) */}
                <div className="flex items-center gap-1.5 bg-emerald-50 border border-emerald-300 text-emerald-950 px-2.5 py-1 rounded-lg shadow-2xs">
                  <span className="text-micro font-sans font-bold uppercase tracking-wider text-emerald-800">Average Piece Weight{setInfo ? ' / Set' : ''}:</span>
                  <span className="font-bold text-sm text-emerald-950">
                    {fmtDecimal(summaryKpis.avgConsInclParts * (isWoven ? 1 : 1000), 2)} {isWoven ? 'Mtrs' : 'Gms'}
                  </span>
                </div>

                <span className="text-ink-muted font-sans text-caption">
                  ({fmtDecimal(summaryKpis.grandTotalMaterial, 2)} {summaryKpis.uom} ÷ {fmtNumber(summaryKpis.totalOrderPcs)} {setInfo ? `sets of ${setInfo.parts}` : 'pcs'})
                </span>
              </div>
            </div>
          </div>

          {/* Signoff / Approval Signature Grid */}
          <div className="pt-4 border-t border-surface-border grid grid-cols-2 sm:grid-cols-4 gap-4 text-center">
            <div className="p-3 bg-surface-muted rounded-xl border border-surface-border">
              <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Prepared By</span>
              <div className="font-semibold text-xs text-ink mt-2">FAB.PGMR (CAD Dept)</div>
            </div>
            <div className="p-3 bg-surface-muted rounded-xl border border-surface-border">
              <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Approved By</span>
              <div className="font-semibold text-xs text-ink mt-2">M.D / Production Head</div>
            </div>
            <div className="p-3 bg-surface-muted rounded-xl border border-surface-border">
              <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Approved By</span>
              <div className="font-semibold text-xs text-ink mt-2">MERCH (Merchandiser)</div>
            </div>
            <div className="p-3 bg-surface-muted rounded-xl border border-surface-border">
              <span className="text-micro text-ink-secondary font-bold uppercase tracking-wider">Received By</span>
              <div className="font-semibold text-xs text-ink mt-2">FABRIC Sourcing / Mill</div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: CUTTING LAY SHEET (CUT) */}
      {activeTab === 'CUT' && (
        <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm p-4 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-surface-divider">
            <div>
              <h2 className="text-sm font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                <Layers size={16} className="text-emerald-600" />
                <span>Cutting Department Lay & Issue Plan (CUT)</span>
              </h2>
              <p className="text-xs text-ink-secondary">
                Exact net lay cutting schedule and roll allocation without procurement buffers
              </p>
            </div>
            <button
              onClick={printPortal}
              disabled={!cuttingLay.length && !specialParts.length}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink shadow-sm disabled:opacity-50"
            >
              <Printer size={14} />
              <span>Print Cutting Sheet</span>
            </button>
          </div>

          {cutSheetTables}

          {/* Print-only copy (A4 landscape): IO, style, fabric, order qty with excess, then the requirement with grand total */}
          <style>{RP_PRINT_CSS}</style>
          {createPortal(
            <div className="rp-print-root">
              <div className="border-b-2 border-black pb-2 mb-3">
                <div className="flex items-baseline justify-between">
                  <h1 className="text-lg font-bold">CUTTING LAY SHEET</h1>
                  <span className="text-caption">Printed {new Date().toLocaleString('en-GB')}</span>
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-x-6 gap-y-1 text-small">
                  <div><span className="text-ink-secondary">IO No:</span> <strong>{header.internal_ir_no || '—'}</strong></div>
                  <div><span className="text-ink-secondary">Style No:</span> <strong>{cadStyleCode || '—'}</strong>{cadStyleName ? ` — ${cadStyleName}` : ''}</div>
                  <div><span className="text-ink-secondary">CAD No:</span> <strong>{header.req_no || 'Unsaved'} {header.cad_version}</strong></div>
                  <div><span className="text-ink-secondary">Date:</span> <strong>{header.req_date ? fmtDate(header.req_date) : '—'}</strong></div>
                  <div><span className="text-ink-secondary">Order Qty:</span> <strong>{fmtNumber(shownOrderQty)} {unitLabel}</strong>{setInfo ? ` (${fmtNumber(setInfo.orderPcs)} Pcs ${setInfo.parts})` : ''}</div>
                  <div><span className="text-ink-secondary">Order Qty with Excess:</span> <strong>{fmtNumber(shownCutQty)} {unitLabel}</strong></div>
                  <div className="col-span-2"><span className="text-ink-secondary">Buyer:</span> <strong>{existingData?.buyer_name || curJob?.buyer_name || '—'}</strong></div>
                  <div className="col-span-4"><span className="text-ink-secondary">Fabric Type:</span> <strong>{[...new Set(cuttingLay.map((cl) => `${cl.fabric_type}${cl.gsm ? ` ${cl.gsm} GSM` : ''}`))].join(', ') || '—'}</strong></div>
                </div>
              </div>
              <div className="space-y-3">{cutSheetTables}</div>
              <div className="grid grid-cols-4 gap-6 mt-10 text-center text-caption">
                {['Prepared By (CAD)', 'Cutting In-charge', 'Production Head', 'Received By'].map((t) => (
                  <div key={t} className="border-t border-black pt-1">{t}</div>
                ))}
              </div>
            </div>,
            document.body,
          )}
        </div>
      )}

      {/* TAB 4: TRIMS & ACCESSORIES */}
      {activeTab === 'TRIMS' && (
        <div className="space-y-6">
          {/* Card 1: Flat Knit Component Size-Dimension Matrix (Collar / Cuff / other add-on components) */}
          <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-surface-divider">
              <div>
                <div className="flex items-center gap-2">
                  <span className="p-1 rounded-lg bg-amber-100 text-amber-800">
                    <Disc size={16} />
                  </span>
                  <h2 className="text-sm font-bold text-ink uppercase tracking-wider">
                    Flat Knit Components Size-Dimension Matrix
                  </h2>
                  <Badge tone={flatKnitSpec.enabled ? 'emerald' : 'slate'}>
                    {flatKnitSpec.enabled ? 'Active / Indented' : 'Optional / Disabled'}
                  </Badge>
                </div>
                <p className="text-xs text-ink-secondary mt-0.5">
                  Select the components this garment needs (Collar, Cuff, or other add-ons) — size-wise dimensions, piece counts, weight per piece and yarn indent
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextEnabled = !flatKnitSpec.enabled;
                    const updated = recalculateFlatKnit({
                      ...flatKnitSpec,
                      enabled: nextEnabled,
                    });
                    setFlatKnitSpec(updated);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition ${
                    flatKnitSpec.enabled
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-surface-input bg-white text-ink hover:bg-surface-muted'
                  }`}
                  title="Toggle Flat Knit calculation in F.PRGM and procurement summary"
                >
                  <Disc size={13} />
                  <span>{flatKnitSpec.enabled ? 'Flat Knit Active' : 'Enable Flat Knit'}</span>
                </button>
                <button
                  type="button"
                  onClick={syncSizesFromMarkers}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 transition"
                  title="Pull sizes and cut piece counts from active markers"
                >
                  <Sparkles size={13} />
                  <span>Sync Sizes from Markers</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const values: Record<string, ComponentCell> = {};
                    (flatKnitSpec.components || []).forEach((c) => { values[c.key] = { dimension: '', pcs: 50 }; });
                    const newRow: CollarDimensionRow = {
                      size: `Size ${flatKnitSpec.size_rows.length + 1}`,
                      values,
                    };
                    const updated = recalculateFlatKnit({
                      ...flatKnitSpec,
                      size_rows: [...flatKnitSpec.size_rows, newRow],
                    });
                    setFlatKnitSpec(updated);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink transition"
                >
                  <Plus size={13} />
                  <span>Add Size Row</span>
                </button>
              </div>
            </div>

            {/* Flat Knit Specification Header Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 bg-surface-muted/80 p-3 rounded-lg border border-surface-border/60">
              <div>
                <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-1">
                  Item Description / Type
                </label>
                <input
                  type="text"
                  value={flatKnitSpec.item_type}
                  onChange={(e) => setFlatKnitSpec({ ...flatKnitSpec, item_type: e.target.value })}
                  placeholder="95% COTTON 5% ELASTANE 2X2 FLATKNIT"
                  className="w-full text-xs font-semibold text-ink border border-surface-input rounded px-2 py-1.5 bg-white"
                />
              </div>

              <div>
                <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-1">
                  Colour / Yarn Shade
                </label>
                <input
                  type="text"
                  value={flatKnitSpec.color}
                  onChange={(e) => setFlatKnitSpec({ ...flatKnitSpec, color: e.target.value })}
                  placeholder="NAVY / MOTTLED GREY MELANGE"
                  className="w-full text-xs font-semibold text-ink border border-surface-input rounded px-2 py-1.5 bg-white"
                />
              </div>

              <div>
                <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-1">
                  Weight / Set (sum of components)
                </label>
                <div className="flex items-center gap-1">
                  <div className="w-full text-xs tabular-nums font-bold text-amber-900 border border-surface-border rounded px-2 py-1.5 bg-surface-header">
                    {fmtDecimal(flatKnitSpec.weight_per_set_g, 1)}
                  </div>
                  <span className="text-caption text-ink-secondary font-medium whitespace-nowrap">Gms</span>
                </div>
              </div>

              <div>
                <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-1">
                  Industry Presets
                </label>
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      const { updated, primary } = applyFlatKnitPreset(
                        184,
                        'Mens: 0.040+0.052+0.092 = 0.184 GRM (Collar, Cuff, Bottom) | 500 GSM',
                      );
                      toast(`Applied Mens preset — ${primary.label} 184g / set (Weight / Set ${updated.weight_per_set_g}g)`, 'info');
                    }}
                    className="px-2 py-1 text-caption font-semibold rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 transition"
                  >
                    Mens (184g)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const { updated, primary } = applyFlatKnitPreset(
                        137,
                        'Boys: 0.031+0.040+0.066 = 0.137 GRM (Collar, Cuff, Bottom) | 500 GSM',
                      );
                      toast(`Applied Boys preset — ${primary.label} 137g / set (Weight / Set ${updated.weight_per_set_g}g)`, 'info');
                    }}
                    className="px-2 py-1 text-caption font-semibold rounded border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 transition"
                  >
                    Boys (137g)
                  </button>
                </div>
              </div>
            </div>

            {/* Component selector: choose which components this garment has */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-end gap-2">
                {(flatKnitSpec.components || []).map((c) => (
                  <div key={c.key} className="flex items-end gap-1.5 p-2 rounded-lg border border-amber-200 bg-amber-50/40">
                    <div>
                      <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-0.5">Component</label>
                      <select
                        value={c.type}
                        onChange={(e) => updateFlatKnitComponent(c.key, { type: e.target.value as TrimComponentType })}
                        className="text-xs font-semibold border border-surface-input rounded px-1 py-1 bg-white"
                      >
                        <option value="COLLAR">Collar</option>
                        <option value="CUFF">Cuff</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-0.5">Name</label>
                      <input
                        type="text"
                        value={c.label}
                        onChange={(e) => updateFlatKnitComponent(c.key, { label: e.target.value })}
                        className="w-28 text-xs font-semibold border border-surface-input rounded px-1.5 py-1 bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-micro font-bold text-ink-secondary uppercase tracking-wider mb-0.5">Wt / Pc (g)</label>
                      <input
                        type="number"
                        step="0.1"
                        value={c.weight_g}
                        onChange={(e) => updateFlatKnitComponent(c.key, { weight_g: parseFloat(e.target.value) || 0 })}
                        className="w-16 text-xs text-right tabular-nums font-bold text-amber-900 border border-surface-input rounded px-1 py-1 bg-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFlatKnitComponent(c.key)}
                      className="p-1 mb-0.5 text-ink-muted hover:text-red-600 rounded"
                      title={`Remove ${c.label}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <div className="flex items-end gap-1.5 p-2 rounded-lg border border-dashed border-surface-input">
                  <select
                    value={newComponentType}
                    onChange={(e) => setNewComponentType(e.target.value as TrimComponentType)}
                    className="text-xs font-medium border border-surface-input rounded px-1 py-1 bg-white"
                  >
                    <option value="COLLAR">Collar</option>
                    <option value="CUFF">Cuff</option>
                    <option value="OTHER">Other Component</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => addFlatKnitComponent(newComponentType)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded border border-surface-input bg-white hover:bg-surface-muted text-ink"
                  >
                    <Plus size={12} />
                    <span>Add Component</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Size Breakdown Dimension Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-header/90 text-ink font-bold border-b border-surface-border">
                    <th className="py-2.5 px-3 w-28">Size Label</th>
                    {(flatKnitSpec.components || []).map((c) => (
                      <React.Fragment key={c.key}>
                        <th className="py-2.5 px-3">{c.label} Dimension</th>
                        <th className="py-2.5 px-2 text-right w-24">{c.label} (Nos)</th>
                      </React.Fragment>
                    ))}
                    <th className="py-2.5 px-3 text-right w-28 text-amber-900">Yarn Wt (Kg)</th>
                    <th className="py-2.5 px-2 text-center w-12">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {flatKnitSpec.size_rows.map((row, idx) => {
                    const rowKg = Math.round((flatKnitSpec.components || []).reduce(
                      (s, c) => s + (Number(row.values?.[c.key]?.pcs) || 0) * (Number(c.weight_g) || 0) / 1000, 0,
                    ) * 100) / 100;
                    return (
                      <tr key={idx} className="hover:bg-surface-muted/70">
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={row.size}
                            onChange={(e) => {
                              const copy = [...flatKnitSpec.size_rows];
                              copy[idx] = { ...copy[idx], size: e.target.value };
                              setFlatKnitSpec(recalculateFlatKnit({ ...flatKnitSpec, size_rows: copy }));
                            }}
                            className="w-24 text-xs font-bold text-ink border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        {(flatKnitSpec.components || []).map((c) => (
                          <React.Fragment key={c.key}>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={row.values?.[c.key]?.dimension || ''}
                                onChange={(e) => setFlatKnitCell(idx, c.key, { dimension: e.target.value })}
                                placeholder='e.g. 15.25" X 5.50"'
                                className="w-full min-w-[7rem] text-xs tabular-nums font-medium text-ink border border-surface-input rounded px-2 py-1 bg-white"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                value={row.values?.[c.key]?.pcs || 0}
                                onChange={(e) => setFlatKnitCell(idx, c.key, { pcs: parseInt(e.target.value) || 0 })}
                                className="w-20 text-xs text-right tabular-nums font-bold text-ink border border-surface-input rounded px-1.5 py-1 bg-white"
                              />
                            </td>
                          </React.Fragment>
                        ))}
                        <td className="py-2 px-3 text-right tabular-nums font-bold text-amber-900">
                          {fmtDecimal(rowKg, 2)} kg
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              const copy = flatKnitSpec.size_rows.filter((_, i) => i !== idx);
                              setFlatKnitSpec(recalculateFlatKnit({ ...flatKnitSpec, size_rows: copy }));
                            }}
                            className="p-1 text-ink-muted hover:text-red-600 rounded"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-amber-50/70 font-bold text-amber-950 border-t-2 border-amber-200">
                    <td className="py-2.5 px-3">
                      TOTALS
                      <div className="text-micro text-ink-secondary font-normal">{flatKnitSpec.size_rows.length} Sizes Defined</div>
                    </td>
                    {(flatKnitSpec.components || []).map((c) => (
                      <React.Fragment key={c.key}>
                        <td className="py-2.5 px-3"></td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-sm">
                          {fmtNumber(flatKnitSpec.component_totals?.[c.key] || 0)} Nos
                        </td>
                      </React.Fragment>
                    ))}
                    <td className="py-2.5 px-3 text-right tabular-nums text-sm text-amber-900 font-bold">
                      {fmtDecimal(flatKnitSpec.total_yarn_kg, 2)} KG
                    </td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 p-3 bg-amber-50/40 rounded-lg border border-amber-200/60 text-xs text-amber-950">
              <span className="font-semibold">
                Formula: {(flatKnitSpec.components || [])
                  .map((c) => `${c.label} ${fmtNumber(flatKnitSpec.component_totals?.[c.key] || 0)} Nos × ${c.weight_g}g`)
                  .join(' + ') || 'No components'} = {flatKnitSpec.total_yarn_kg} KG Flat Knit Yarn
              </span>
              <span className="text-caption text-amber-800">
                Auto-synced into Fabric Program (F.PRGM) & Yarn Indent
              </span>
            </div>
          </div>

          {/* Card 2: Specialized Parts, Tapes, Foldings & Accessories — part name & material from the masters, colour from
              the order, colour-wise rows, excess % on top of the actual (client 19-Dec-2026) */}
          <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm p-4 space-y-4" id="cad-special-parts">
            <div className="flex items-center justify-between pb-3 border-b border-surface-divider">
              <div>
                <h2 className="text-sm font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                  <Scissors size={16} className="text-indigo-600" />
                  <span>Specialized Parts, Foldings, Tapes & Cords Indent</span>
                </h2>
                <p className="text-xs text-ink-secondary">
                  Part name and material come from the masters, colours from the order (one row per colour). MTRS / PCS items convert to KG through the weight factor.
                  Excess % is added for the Fabric Program and purchase only; the cutting sheet issues the actual quantity.
                </p>
              </div>
              <button
                type="button"
                id="cad-add-special-part"
                onClick={addPartRows}
                title={orderColours.length ? `Adds one row for each order colour: ${orderColours.join(', ')}` : 'Pick the IO number to get the order colours'}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-surface-input bg-white hover:bg-surface-muted text-ink"
              >
                <Plus size={13} />
                <span>Add Specialized Part{orderColours.length > 1 ? ` (${orderColours.length} colours)` : ''}</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                    <th className="py-2.5 px-2">Part Name</th>
                    <th className="py-2.5 px-2">Fabric / Material</th>
                    <th className="py-2.5 px-2">GSM</th>
                    <th className="py-2.5 px-2">Dia / Form</th>
                    <th className="py-2.5 px-2">Colour</th>
                    <th className="py-2.5 px-2 text-right">Cons / Pc</th>
                    <th className="py-2.5 px-2">Unit</th>
                    <th className="py-2.5 px-2 text-right" title="Actual requirement in the row's unit = consumption × the colour's order pieces">Total Qty</th>
                    <th className="py-2.5 px-2 text-right" title="Weight factor for MTRS / PCS rows: m (or pcs) per kg, e.g. draw cord 290 m ÷ 50 m/kg = 5.8 kg — or g per m (or per pc) from the supplier spec, e.g. 290 m × 20 g/m = 5.8 kg">Weight Factor</th>
                    <th className="py-2.5 px-2 text-right" title="Actual weight — what the cutting sheet issues">Actual KG</th>
                    <th className="py-2.5 px-2 text-right" title="Extra % for the Fabric Program and purchase (not on the cutting sheet)">Excess %</th>
                    <th className="py-2.5 px-2 text-right text-sky-900" title="Metres incl. excess (MTRS rows)">Total Mtrs</th>
                    <th className="py-2.5 px-2 text-right text-amber-900" title="KG incl. excess — goes to the Fabric Program">Total KG</th>
                    <th className="py-2.5 px-2">Remarks</th>
                    <th className="py-2.5 px-2 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {specialParts.map((sp, idx) => {
                    const actualKg = specialPartKg(sp);
                    const kgX = specialPartKgWithExcess(sp);
                    const ex = partExcessPct(sp);
                    const matVal = partMaterialValue(sp);
                    const colourOnOrder = !sp.color || orderColours.some((c) => upc(c) === upc(sp.color));
                    return (
                    <tr key={idx} className="hover:bg-surface-muted/70 align-top" data-part-row={idx}>
                      <td className="py-2 px-2">
                        <MasterValueSelect type="CAD_PART" also={{ type: 'PLACEMENT', label: 'Garment parts', own: 'Foldings, tapes & cords' }} compact id={`sp-part-${idx}`} className="w-40"
                          value={sp.part_name} onChange={(v) => updatePart(idx, { part_name: v })} />
                      </td>
                      <td className="py-2 px-2">
                        <select
                          id={`sp-material-${idx}`}
                          value={matVal}
                          onChange={(e) => pickPartMaterial(idx, e.target.value)}
                          className={`w-52 text-xs border rounded px-1.5 py-1 bg-white ${matVal === 'L:' ? 'border-amber-400' : 'border-indigo-200'}`}
                          title={matVal === 'L:' ? 'Typed earlier and not in the fabric / trim master — pick the master item' : undefined}
                        >
                          <option value="">— Select fabric / trim —</option>
                          {matVal === 'L:' && <option value="L:">{sp.fabric_type} (not in master)</option>}
                          <optgroup label="Fabrics">
                            {(fabrics.data ?? []).map((f: any) => (
                              <option key={`F${f.id}`} value={`F:${f.id}`}>{f.label}{f.gsm_value ? ` · ${f.gsm_value} GSM` : ''}</option>
                            ))}
                          </optgroup>
                          <optgroup label="Trims">
                            {(trimsMaster.data ?? []).map((t: any) => (
                              <option key={`T${t.id}`} value={`T:${t.id}`}>{t.label}{t.uom_code ? ` · ${t.uom_code}` : ''}</option>
                            ))}
                          </optgroup>
                        </select>
                      </td>
                      <td className="py-2 px-2">
                        {/* filled from the fabric master when the fabric is picked; GSM / dia masters (client 22-Dec-2026) */}
                        <MasterNumberSelect master="gsm" id={`sp-gsm-${idx}`} className="w-20" value={Number(sp.gsm) > 0 ? String(Number(sp.gsm)) : ''}
                          onChange={(v) => updatePart(idx, { gsm: Number(v) || undefined })} />
                      </td>
                      <td className="py-2 px-2">
                        <DiaSpecSelect id={`sp-dia-${idx}`} value={sp.dia_spec} onChange={(v) => updatePart(idx, { dia_spec: v })} />
                      </td>
                      <td className="py-2 px-2">
                        {orderColours.length ? (
                          <select
                            id={`sp-colour-${idx}`}
                            value={colourOnOrder ? (orderColours.find((c) => upc(c) === upc(sp.color)) ?? '') : `__legacy__`}
                            onChange={(e) => updatePart(idx, { color: e.target.value }, true)}
                            className={`w-32 text-xs border rounded px-1 py-1 bg-white ${colourOnOrder ? 'border-surface-input' : 'border-amber-400'}`}
                          >
                            <option value="">— Colour —</option>
                            {!colourOnOrder && <option value="__legacy__" disabled>{sp.color} (not on order)</option>}
                            {orderColours.map((c) => <option key={c} value={c}>{c}</option>)}
                          </select>
                        ) : (
                          <input
                            type="text"
                            id={`sp-colour-${idx}`}
                            value={sp.color}
                            placeholder="pick IO for colours"
                            onChange={(e) => updatePart(idx, { color: e.target.value })}
                            className="w-28 text-xs border border-surface-input rounded px-1.5 py-1 bg-white"
                          />
                        )}
                        {orderColours.length > 0 && (
                          <div className="text-micro text-ink-muted mt-0.5 tabular-nums">{fmtNumber(partBasePcs(sp.color))} {unitLabel.toLowerCase()}</div>
                        )}
                      </td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          step="0.001"
                          id={`sp-cons-${idx}`}
                          value={sp.consumption_per_pc}
                          onChange={(e) => updatePart(idx, { consumption_per_pc: parseFloat(e.target.value) || 0 }, true)}
                          className="w-20 text-xs text-right tabular-nums border border-surface-input rounded px-1.5 py-1 bg-white"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <select
                          id={`sp-uom-${idx}`}
                          value={sp.uom}
                          onChange={(e) => updatePart(idx, {
                            uom: e.target.value,
                            // Tapes / cords: 50 m = 1 kg unless a factor is already set (client call 29-Sep-2026)
                            ...(e.target.value === 'MTRS' && !(Number(sp.kg_factor) > 0) ? { kg_factor: 50, kg_factor_unit: 'PER_KG' as const } : {}),
                          })}
                          className="text-xs font-medium border border-surface-input rounded px-1 py-1 bg-white"
                        >
                          <option value="KG">KG</option>
                          <option value="MTRS">MTRS</option>
                          <option value="PCS">PCS</option>
                        </select>
                      </td>
                      <td className="py-2 px-2 text-right font-bold text-indigo-900 tabular-nums">
                        <input
                          type="number"
                          step="0.1"
                          id={`sp-qty-${idx}`}
                          value={sp.total_qty}
                          onChange={(e) => updatePart(idx, { total_qty: parseFloat(e.target.value) || 0 })}
                          className="w-20 text-xs text-right tabular-nums font-bold text-indigo-900 border border-surface-input rounded px-1 py-1 bg-white"
                        />
                        <div className="text-micro font-normal text-ink-muted mt-0.5">{isKgUom(sp.uom) ? 'kg' : partQtyUnit(sp.uom) === 'm' ? 'mtrs' : 'pcs'}</div>
                      </td>
                      <td className="py-2 px-2 text-right">
                        {isKgUom(sp.uom) ? (
                          <span className="text-ink-muted">—</span>
                        ) : (() => {
                          const { factor, unit } = readPartFactor(sp);
                          // stacked: side by side the theme's in-cell dropdown width (100% of the box) spilled over Total Qty
                          return (
                            <div className="flex flex-col items-end gap-1">
                              <input
                                type="number"
                                step="0.001"
                                min="0"
                                id={`sp-factor-${idx}`}
                                value={factor > 0 ? factor : ''}
                                placeholder={unit === 'G_PER' ? 'g' : 'qty'}
                                onChange={(e) => updatePart(idx, { kg_factor: parseFloat(e.target.value) || 0, kg_factor_unit: unit })}
                                className={`w-16 text-xs text-right tabular-nums border rounded px-1 py-1 bg-white ${factor > 0 ? 'border-surface-input' : 'border-red-300'}`}
                              />
                              <select
                                value={unit}
                                title="Factor unit"
                                // Only the meaning of the entered number changes; nothing is auto-converted
                                onChange={(e) => updatePart(idx, { kg_factor: factor, kg_factor_unit: e.target.value as PartFactorUnit })}
                                className="text-caption border border-surface-input rounded px-0.5 py-1 bg-white"
                              >
                                <option value="PER_KG">{factorUnitLabel('PER_KG', sp.uom)}</option>
                                <option value="G_PER">{factorUnitLabel('G_PER', sp.uom)}</option>
                              </select>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums text-ink whitespace-nowrap" data-col="actual-kg">
                        {actualKg != null ? `${fmtDecimal(actualKg, 2)} KG` : <span className="text-red-500">set factor</span>}
                      </td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max="100"
                          id={`sp-excess-${idx}`}
                          value={sp.excess_pct ? sp.excess_pct : ''}
                          placeholder="0"
                          onChange={(e) => updatePart(idx, { excess_pct: Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)) })}
                          className="w-14 text-xs text-right tabular-nums border border-surface-input rounded px-1 py-1 bg-white"
                        />
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums font-semibold text-sky-900 whitespace-nowrap" data-col="total-mtrs">
                        {isMtrPart(sp) ? `${fmtDecimal(partQtyWithExcess(sp), 1)} MTRS`
                          : !isKgUom(sp.uom) ? `${fmtDecimal(partQtyWithExcess(sp), 1)} PCS` : <span className="text-ink-muted font-normal">—</span>}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums font-bold text-amber-900 whitespace-nowrap" data-col="total-kg">
                        {kgX != null ? `${fmtDecimal(kgX, 2)} KG` : <span className="text-red-500 font-normal">set factor</span>}
                        {ex > 0 && actualKg != null && <div className="text-micro font-normal text-ink-muted">+{fmtDecimal(ex, 1)}%</div>}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={sp.remarks}
                          onChange={(e) => updatePart(idx, { remarks: e.target.value })}
                          className="w-32 text-xs text-ink-secondary border border-surface-input rounded px-2 py-1 bg-white"
                        />
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {orderColours.length > 1 && (
                          <button
                            type="button"
                            id={`sp-split-${idx}`}
                            title="Colour-wise: copy this part to every order colour it is not on yet"
                            onClick={() => splitPartByColour(idx)}
                            className="p-1 text-ink-muted hover:text-indigo-700 rounded"
                          >
                            <Palette size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          title="Delete row"
                          onClick={() => setSpecialParts((p) => p.filter((_, i) => i !== idx))}
                          className="p-1 text-ink-muted hover:text-red-600 rounded"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-amber-50/60 font-bold text-amber-950 border-t border-amber-200" id="sp-totals">
                    <td colSpan={9} className="py-2.5 px-2">TOTALS</td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap" data-col="actual-kg">
                      {fmtDecimal(summaryKpis.cutFoldingKg + summaryKpis.cutTapesKg, 2)} KG
                    </td>
                    <td className="py-2.5 px-2"></td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap text-sky-900" data-col="total-mtrs">
                      {summaryKpis.totalTapesMtrs > 0 ? `${fmtDecimal(summaryKpis.totalTapesMtrs, 1)} MTRS` : '—'}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap" data-col="total-kg">
                      {fmtDecimal(summaryKpis.foldingFabricKg + summaryKpis.tapesKg, 2)} KG
                    </td>
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Card 3: Foam & Khada Roll Indent (MTR) - Non-Piece Weight Interlinings */}
          <div className="bg-white rounded-xl border border-purple-200/90 shadow-sm p-4 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-purple-100">
              <div>
                <h2 className="text-sm font-bold text-purple-950 uppercase tracking-wider flex items-center gap-1.5">
                  <Scissors size={16} className="text-purple-600" />
                  <span>Foam & Khada Roll Indent (MTR) — Specialized Interlinings</span>
                </h2>
                <p className="text-xs text-ink-secondary">
                  Interlining Foam rolls, Khada fabric, and chest canvases purchased in <strong>Meters (MTR)</strong>. These quantities are strictly excluded from the Garment Piece Weight (Gms) calculation and Knitted Fabric (KG) sum.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setFoamKhadaItems((p) => [
                    ...p,
                    {
                      id: `fk-${Date.now()}`,
                      item_name: 'Foam Sheet Roll',
                      material_spec: '10mm High-Density Foam',
                      color: 'White',
                      width_in: 44,
                      consumption_per_pc: 0.15,
                      total_mtrs: Math.round(0.15 * (header.order_qty || 0) * 100) / 100,
                      remarks: 'Chest interlining',
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-800"
              >
                <Plus size={13} />
                <span>Add Foam / Khada Item</span>
              </button>
            </div>

            {foamKhadaItems.length === 0 ? (
              <div className="py-6 text-center text-xs text-ink-muted bg-surface-muted/50 rounded-lg border border-dashed border-surface-border">
                No Foam or Khada roll items defined for this style. Click "+ Add Foam / Khada Item" if this order requires foam or khada interlinings.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-purple-50/70 text-purple-950 font-bold border-b border-purple-200">
                      <th className="py-2.5 px-3">Item / Roll Name</th>
                      <th className="py-2.5 px-3">Material Specification</th>
                      <th className="py-2.5 px-2">Width (Inches)</th>
                      <th className="py-2.5 px-2">Colour</th>
                      <th className="py-2.5 px-2 text-right">Cons / Pc (Mtr)</th>
                      <th className="py-2.5 px-2 text-right text-purple-900 font-bold">Total Requirement (MTR)</th>
                      <th className="py-2.5 px-3">Remarks / Usage</th>
                      <th className="py-2.5 px-2 text-center">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-divider text-ink">
                    {foamKhadaItems.map((fk, idx) => (
                      <tr key={fk.id || idx} className="hover:bg-purple-50/30">
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={fk.item_name}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              copy[idx].item_name = e.target.value;
                              setFoamKhadaItems(copy);
                            }}
                            className="w-40 text-xs font-semibold border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={fk.material_spec || ''}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              copy[idx].material_spec = e.target.value;
                              setFoamKhadaItems(copy);
                            }}
                            className="w-44 text-xs border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            value={fk.width_in || ''}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              copy[idx].width_in = parseFloat(e.target.value) || '';
                              setFoamKhadaItems(copy);
                            }}
                            className="w-20 text-xs border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="text"
                            value={fk.color || ''}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              copy[idx].color = e.target.value;
                              setFoamKhadaItems(copy);
                            }}
                            className="w-24 text-xs border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-2 text-right">
                          <input
                            type="number"
                            step="0.001"
                            value={fk.consumption_per_pc || ''}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              const cons = parseFloat(e.target.value) || 0;
                              copy[idx].consumption_per_pc = cons;
                              copy[idx].total_mtrs = Math.round(cons * (header.order_qty || 0) * 100) / 100;
                              setFoamKhadaItems(copy);
                            }}
                            className="w-20 text-xs text-right tabular-nums border border-surface-input rounded px-1.5 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-2 text-right font-bold text-purple-900 tabular-nums">
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              step="0.1"
                              value={fk.total_mtrs || ''}
                              onChange={(e) => {
                                const copy = [...foamKhadaItems];
                                copy[idx].total_mtrs = parseFloat(e.target.value) || 0;
                                setFoamKhadaItems(copy);
                              }}
                              className="w-24 text-xs text-right tabular-nums font-bold text-purple-900 border border-purple-300 rounded px-1.5 py-1 bg-purple-50/50"
                            />
                            <span className="text-micro text-purple-700 font-semibold">MTR</span>
                          </div>
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={fk.remarks || ''}
                            onChange={(e) => {
                              const copy = [...foamKhadaItems];
                              copy[idx].remarks = e.target.value;
                              setFoamKhadaItems(copy);
                            }}
                            className="w-full text-xs text-ink-secondary border border-surface-input rounded px-2 py-1 bg-white"
                          />
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => setFoamKhadaItems((p) => p.filter((_, i) => i !== idx))}
                            className="p-1 text-ink-muted hover:text-red-600 rounded"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-purple-50/60 font-bold text-purple-900 border-t border-purple-200">
                      <td colSpan={5} className="py-2.5 px-3">TOTAL FOAM & KHADA ROLL INDENT (EXCLUDED FROM PIECE WT)</td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-sm">
                        {fmtDecimal(foamKhadaItems.reduce((s, x) => s + (Number(x.total_mtrs) || 0), 0))} MTR
                      </td>
                      <td colSpan={2} className="py-2.5 px-3 text-right text-xs text-purple-700 font-medium">
                        Procured in Meters via Trims/Sourcing
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: BOM & SOURCING HAND-OFF */}
      {activeTab === 'OUTPUT' && (
        <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm p-4 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-surface-divider">
            <div>
              <h2 className="text-sm font-bold text-ink uppercase tracking-wider flex items-center gap-1.5">
                <FileCheck size={16} className="text-emerald-600" />
                <span>Production Bill of Materials (BOM) & PO Hand-off</span>
              </h2>
              <p className="text-xs text-ink-secondary">
                Generated per-piece consumption approved and ready for purchase order creation
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => nav('/procurement/fabric/orders/new')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition"
              >
                <Layers size={14} />
                <span>Create Fabric PO</span>
              </button>
              <button
                onClick={() => nav('/procurement/yarn/orders/new')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-600 hover:bg-amber-700 text-white shadow-sm transition"
              >
                <Disc size={14} />
                <span>Create Yarn PO</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 bg-sky-50/50 rounded-xl border border-sky-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sky-900 text-xs uppercase tracking-wider flex items-center gap-1">
                  <Layers size={14} className="text-sky-700" />
                  <span>Fabric Commitment & BOM Line</span>
                </h3>
                <span className="font-bold text-sky-800 text-sm">
                  {fmtDecimal(summaryKpis.grandFabric)} {summaryKpis.uom}
                </span>
              </div>
              <ul className="text-xs space-y-2 text-ink">
                <li className="flex justify-between border-b border-sky-100 pb-1">
                  <span>Per-Garment BOM Consumption:</span>
                  <span className="font-semibold text-ink">
                    {fmtDecimal(summaryKpis.avgGarmentCons, 5)} {summaryKpis.uom}/pc
                  </span>
                </li>
                <li className="flex justify-between border-b border-sky-100 pb-1">
                  <span>Net Garment Weight:</span>
                  <span className="font-semibold text-ink">
                    {fmtDecimal(summaryKpis.actGarmentCons, 5)} {summaryKpis.uom}/pc
                  </span>
                </li>
                <li className="flex justify-between border-b border-sky-100 pb-1">
                  <span>Avg / Pc incl. Collar, Foldings, Tapes & Cords:</span>
                  <span className="font-semibold text-ink">
                    {isWoven
                      ? `${fmtDecimal(summaryKpis.avgGarmentCons, 5)} MTR + ${fmtDecimal(summaryKpis.partsKgPerPc, 5)} KG/pc`
                      : `${fmtDecimal(summaryKpis.avgConsInclParts, 5)} KG/pc`}
                  </span>
                </li>
              </ul>
            </div>

            <div className="p-4 bg-amber-50/50 rounded-xl border border-amber-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-amber-900 text-xs uppercase tracking-wider flex items-center gap-1">
                  <Disc size={14} className="text-amber-700" />
                  <span>Yarn Indent / Spinning Conversion</span>
                </h3>
                <span className="font-bold text-amber-800 text-sm">
                  {!isWoven ? `${fmtDecimal(summaryKpis.grandFabric * 1.05)} KG` : 'Woven (N/A)'}
                </span>
              </div>
              <ul className="text-xs space-y-2 text-ink">
                <li className="flex justify-between border-b border-amber-100 pb-1">
                  <span>Estimated 50 KG Bags:</span>
                  <span className="font-semibold text-ink">
                    {!isWoven ? `${Math.ceil((summaryKpis.grandFabric * 1.05) / 50)} Bags` : '—'}
                  </span>
                </li>
                <li className="flex justify-between border-b border-amber-100 pb-1">
                  <span>Yarn Spinning / Knitting Allowance:</span>
                  <span className="font-semibold text-ink">+5.0%</span>
                </li>
                {summaryKpis.tapesKg > 0 && (
                  <li className="flex justify-between border-b border-amber-100 pb-1" title="Grey yarn to issue for knitting the twill tape / tube rope (tape metres ÷ m per kg)">
                    <span>Yarn for Tapes & Cords ({fmtDecimal(summaryKpis.totalTapesMtrs, 0)} MTRS):</span>
                    <span className="font-semibold text-ink">{fmtDecimal(summaryKpis.tapesKg, 2)} KG</span>
                  </li>
                )}
              </ul>
            </div>
          </div>

          {/* Purchase requirement for trims / specialized parts — tapes & cords bought by weight (KG) */}
          <div className="p-4 bg-white rounded-xl border border-surface-border space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-ink text-xs uppercase tracking-wider flex items-center gap-1">
                <Scissors size={14} className="text-indigo-600" />
                <span>Specialized Parts & Flat Knit — Purchase Requirement (KG)</span>
              </h3>
              <span className="font-bold text-indigo-900 text-sm">{fmtDecimal(summaryKpis.partsKg, 2)} KG</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-muted text-ink font-bold border-b border-surface-border">
                    <th className="py-2 px-3">Item</th>
                    <th className="py-2 px-3">Spec</th>
                    <th className="py-2 px-2">Colour</th>
                    <th className="py-2 px-2 text-right">Requirement</th>
                    <th className="py-2 px-2 text-right">Conversion</th>
                    <th className="py-2 px-3 text-right text-indigo-800">Purchase Qty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-divider text-ink">
                  {flatKnitSpec.enabled && (flatKnitSpec.components || []).map((c) => {
                    const pcs = flatKnitSpec.component_totals?.[c.key] || 0;
                    return (
                      <tr key={c.key}>
                        <td className="py-2 px-3 font-semibold text-ink">Flat Knit {c.label}</td>
                        <td className="py-2 px-3">{flatKnitSpec.item_type}</td>
                        <td className="py-2 px-2">{flatKnitSpec.color}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{fmtNumber(pcs)} Nos</td>
                        <td className="py-2 px-2 text-right tabular-nums text-ink-secondary">{c.weight_g} g/pc</td>
                        <td className="py-2 px-3 text-right tabular-nums font-bold text-indigo-900">
                          {fmtDecimal((pcs * (Number(c.weight_g) || 0)) / 1000, 2)} KG
                        </td>
                      </tr>
                    );
                  })}
                  {specialParts.map((sp, idx) => {
                    // purchase = actual + the part's excess % (client 19-Dec-2026), as the server's purchase requirement
                    const kg = specialPartKgWithExcess(sp);
                    const qtyX = partQtyWithExcess(sp);
                    return (
                      <tr key={`sp_${idx}`}>
                        <td className="py-2 px-3 font-semibold text-ink">{sp.part_name}</td>
                        <td className="py-2 px-3">{[sp.fabric_type, Number(sp.gsm) > 0 ? `${sp.gsm} GSM` : '', sp.dia_spec].filter(Boolean).join(' · ')}</td>
                        <td className="py-2 px-2">{sp.color}</td>
                        <td className="py-2 px-2 text-right tabular-nums">
                          {partQtyText(qtyX, sp.uom)}
                          {partExcessPct(sp) > 0 && <div className="text-micro text-ink-muted">incl. {fmtDecimal(partExcessPct(sp), 1)}% excess</div>}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums text-ink-secondary">
                          {isKgUom(sp.uom) ? '—' : partFactorText(sp) ?? 'set factor'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums font-bold text-indigo-900">
                          {kg != null ? `${fmtDecimal(kg, 2)} KG` : partQtyText(qtyX, sp.uom)}
                        </td>
                      </tr>
                    );
                  })}
                  {foamKhadaItems.map((fk, idx) => (
                    <tr key={`fk_${idx}`} className="bg-purple-50/20">
                      <td className="py-2 px-3 font-semibold text-purple-950 flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>
                        <span>{fk.item_name} (Foam/Khada)</span>
                      </td>
                      <td className="py-2 px-3">{fk.material_spec || '—'} {fk.width_in ? `(${fk.width_in}")` : ''}</td>
                      <td className="py-2 px-2">{fk.color || '—'}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{fmtDecimal(fk.total_mtrs, 1)} MTR</td>
                      <td className="py-2 px-2 text-right tabular-nums text-purple-600">Trims / Roll</td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-purple-900">
                        {fmtDecimal(fk.total_mtrs, 1)} MTR
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {summaryKpis.partsMissingKgFactor > 0 && (
              <div className="text-caption text-red-600">
                {summaryKpis.partsMissingKgFactor} item(s) still purchased in their own unit — set the weight factor in Trims & Accessories to buy them in KG.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: RATIO PATTI */}
      {activeTab === 'RATIO_PATTI' && (
        <RatioPattiTab
          markers={markers}
          forceWoven={isWoven}
          refData={(existingData?.ratio_patti_ref as RatioPattiRef) ?? EMPTY_RP_REF}
          header={{
            req_no: header.req_no,
            req_date: header.req_date,
            internal_ir_no: header.internal_ir_no,
            style_code: existingData?.style_code
              || (styles.data?.find((st: any) => String(st.id) === String(header.style_id))?.code as string)
              || '',
            style_name: existingData?.style_name
              || (styles.data?.find((st: any) => String(st.id) === String(header.style_id))?.label as string)
              || '',
            buyer_name: existingData?.buyer_name || '',
            order_qty: Number(header.order_qty) || 0,
            rejection_pct: Number(header.rejection_pct) || 0,
            fabric_allowance_pct: Number(header.fabric_allowance_pct) || 0,
          }}
        />
      )}

    </div>
  );
}

/* ==============================================================================
   RATIO PATTI (cutting-floor ratio sheet)
   ============================================================================== */

const EMPTY_RP_REF: RatioPattiRef = { marker_versions: [], lay_summary: [] };

interface RatioPattiRef {
  marker_versions?: { marker_no: string; version: number; size_consumption: Record<string, number> | null;
    cad_kg_per_pc: number | null; marker_kg_per_ply: number | null; uom: string; approved: boolean }[];
  lay_summary?: { marker_no: string; lays: number; plies: number; expected_pieces: number; actual_cut_qty: number }[];
}

interface RatioPattiHeader {
  req_no: string;
  req_date: string;
  internal_ir_no: string;
  style_code: string;
  style_name: string;
  buyer_name: string;
  order_qty: number;
  rejection_pct: number;
  fabric_allowance_pct: number;
}

interface RatioPattiSizeRow {
  size: string;
  ratio: number;
  pcsPerPly: number;
  orderQty: number;
  cutQty: number;
  pcsFromLays: number;
  netPerPc: number;       // g (knit) or cm (woven)
  grossPerPc: number;
  netQty: number;         // KG / MTR
  rejectionQty: number;
  allowanceQty: number;
  grossQty: number;
}

interface RatioPattiCalc {
  woven: boolean;
  unit: 'KG' | 'MTR';
  perPcUnit: 'g' | 'cm';
  layerMult: number;
  rows: RatioPattiSizeRow[];
  totals: Omit<RatioPattiSizeRow, 'size' | 'netPerPc' | 'grossPerPc'>;
  pcsPerLay: number;
  pliesRequired: number;
  pliesPlanned: number | null;
  laysPlanned: number | null;
  plies: number;
  pliesSource: 'LAY_PLAN' | 'CALCULATED';
  weightSource: 'SIZE_WISE' | 'MARKER_AVG';
  markerVersion: number | null;
  rejectionPct: number;
  allowancePct: number;
  layAllowanceCm: number;
  widthAllowanceIn: number;
  fabricPerLayQty: number;   // KG or MTR for one ply
  layFabricQty: number;      // plies × fabric per lay
  layEndAllowanceQty: number;
  widthAllowanceQty: number;
  warnings: string[];
}

const n0 = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

function computeRatioPatti(m: CadMarker, hdr: RatioPattiHeader, forceWoven: boolean, ref: RatioPattiRef): RatioPattiCalc {
  const woven = forceWoven || m.uom === 'MTR';
  const unit: 'KG' | 'MTR' = woven ? 'MTR' : 'KG';
  const perPcUnit: 'g' | 'cm' = woven ? 'cm' : 'g';
  const div = woven ? 100 : 1000; // cm→m, g→kg
  const tube = !woven && m.fabric_dia_type === 'TUBE';
  const layerMult = tube ? 2 : 1;
  const gsm = n0(m.gsm);
  const rejectionPct = m.rejection_pct != null ? n0(m.rejection_pct) : n0(hdr.rejection_pct);
  const allowancePct = m.fabric_allowance_pct != null ? n0(m.fabric_allowance_pct) : n0(hdr.fabric_allowance_pct);
  const layAllowanceCm = n0(m.lay_allowance_cm);
  const widthAllowanceIn = n0(m.width_allowance_in);
  const warnings: string[] = [];

  const sizes: string[] = Array.isArray(m.sizes) ? m.sizes.map(String) : [];
  const ratios: number[] = (Array.isArray(m.ratios) ? m.ratios : []).map(n0);
  const colorways = Array.isArray(m.colorways) ? m.colorways : [];

  // Per size / colour order and cut quantities. Cut qty = order + rejection %,
  // exactly as the Markers tab computes it (reuse its figures when present).
  const orderBy: number[][] = colorways.map((cw) => sizes.map((_, si) => n0(cw.quantities?.[si])));
  const cutBy: number[][] = colorways.map((cw, ci) => sizes.map((_, si) => {
    const stored = cw.cut_quantities?.[si];
    return stored != null && stored !== ('' as any) ? n0(stored) : Math.ceil(orderBy[ci][si] * (1 + rejectionPct / 100) - 1e-9);
  }));

  // Plies needed per colour = the size that needs the most plies decides the lay.
  let pliesRequired = 0;
  colorways.forEach((_, ci) => {
    let need = 0;
    sizes.forEach((sz, si) => {
      const perPly = ratios[si] * layerMult;
      const cut = cutBy[ci][si];
      if (cut > 0 && perPly <= 0) {
        const msg = `Size ${sz} has cut quantity but ratio 0 — it cannot be cut from this marker`;
        if (!warnings.includes(msg)) warnings.push(msg);
        return;
      }
      if (perPly > 0) need = Math.max(need, Math.ceil(cut / perPly));
    });
    pliesRequired += need;
  });

  const layRef = ref.lay_summary?.find((l) => l.marker_no === m.marker_ref);
  const pliesPlanned = layRef ? layRef.plies : null;
  const laysPlanned = layRef ? layRef.lays : null;
  const plies = pliesPlanned && pliesPlanned > 0 ? pliesPlanned : pliesRequired;
  const pliesSource: RatioPattiCalc['pliesSource'] = pliesPlanned && pliesPlanned > 0 ? 'LAY_PLAN' : 'CALCULATED';

  // Piece weight: marker average (lay weight ÷ pieces per lay). When a CAD
  // marker version carries size-wise consumption, that is used per size.
  const mv = ref.marker_versions?.find((v) => v.marker_no === m.marker_ref);
  const sizeCons = !woven && mv?.size_consumption ? mv.size_consumption : null;
  const markerAvgNet = woven
    ? (n0(m.act_length_per_pc_cm) || (n0(m.req_length_per_pc_cm) / (1 + allowancePct / 100)))
    : (n0(m.act_wt_per_pc_g) || (n0(m.avg_wt_per_pc_g) / (1 + allowancePct / 100)));
  let usedSizeWise = false;

  const rows: RatioPattiSizeRow[] = sizes.map((sz, si) => {
    const ratio = ratios[si] || 0;
    const pcsPerPly = ratio * layerMult;
    const orderQty = orderBy.reduce((s, r) => s + r[si], 0);
    const cutQty = cutBy.reduce((s, r) => s + r[si], 0);
    let netPerPc = markerAvgNet;
    if (sizeCons && sizeCons[sz] != null) {
      netPerPc = n0(sizeCons[sz]) * 1000; // KG/pc → g/pc
      usedSizeWise = true;
    }
    const grossPerPc = netPerPc * (1 + allowancePct / 100);
    const netQty = (orderQty * netPerPc) / div;
    const rejectionQty = ((cutQty - orderQty) * netPerPc) / div;
    const allowanceQty = (cutQty * (grossPerPc - netPerPc)) / div;
    return {
      size: sz,
      ratio,
      pcsPerPly,
      orderQty,
      cutQty,
      pcsFromLays: plies * pcsPerPly,
      netPerPc,
      grossPerPc,
      netQty,
      rejectionQty,
      allowanceQty,
      grossQty: netQty + rejectionQty + allowanceQty,
    };
  });

  const totals = rows.reduce(
    (t, r) => ({
      ratio: t.ratio + r.ratio,
      pcsPerPly: t.pcsPerPly + r.pcsPerPly,
      orderQty: t.orderQty + r.orderQty,
      cutQty: t.cutQty + r.cutQty,
      pcsFromLays: t.pcsFromLays + r.pcsFromLays,
      netQty: t.netQty + r.netQty,
      rejectionQty: t.rejectionQty + r.rejectionQty,
      allowanceQty: t.allowanceQty + r.allowanceQty,
      grossQty: t.grossQty + r.grossQty,
    }),
    { ratio: 0, pcsPerPly: 0, orderQty: 0, cutQty: 0, pcsFromLays: 0, netQty: 0, rejectionQty: 0, allowanceQty: 0, grossQty: 0 },
  );

  // Lay-level figures. The lay-end and width allowances are already inside
  // the lay length / table width and therefore inside the piece weight — they
  // are broken out here so the cutting floor can see where the fabric goes.
  const layLenCm = n0(m.lay_length_cm) || (n0(m.length_mm) / 10 + layAllowanceCm);
  const tblWidthIn = n0(m.table_width_in) || (n0(m.width_mm) / 25.4 + widthAllowanceIn);
  let fabricPerLayQty: number;
  let layEndPerPly: number;
  let widthPerPly: number;
  if (woven) {
    fabricPerLayQty = layLenCm / 100;
    layEndPerPly = layAllowanceCm / 100;
    widthPerPly = 0;
  } else {
    fabricPerLayQty = n0(m.fabric_wt_per_lay_g) / 1000
      || (layLenCm * tblWidthIn * 2.54 * gsm / 10000 * layerMult) / 1000;
    layEndPerPly = (layAllowanceCm * tblWidthIn * 2.54 * gsm / 10000 * layerMult) / 1000;
    widthPerPly = ((layLenCm - layAllowanceCm) * widthAllowanceIn * 2.54 * gsm / 10000 * layerMult) / 1000;
  }

  const extraPcs = totals.pcsFromLays - totals.cutQty;
  if (totals.cutQty > 0 && extraPcs > totals.cutQty * 0.05) {
    warnings.push(
      `Ratio does not follow the order size mix — ${fmtNumber(plies)} plies give ${fmtNumber(extraPcs)} pcs more than the cut quantity `
      + `(${fmtNumber(plies * fabricPerLayQty, 0)} ${unit} laid vs ${fmtNumber(totals.grossQty, 0)} ${unit} gross requirement)`,
    );
  }
  if (!sizes.length) warnings.push('No sizes / ratios on this marker — set them in the Markers Cockpit tab');
  if (!colorways.length) warnings.push('No colour-wise order quantities on this marker — plies and fabric cannot be calculated');
  if (!markerAvgNet && !usedSizeWise) warnings.push('Piece weight is 0 — run "Calculate" on the Markers tab');

  return {
    woven, unit, perPcUnit, layerMult, rows, totals,
    pcsPerLay: totals.pcsPerPly,
    pliesRequired, pliesPlanned, laysPlanned, plies, pliesSource,
    weightSource: usedSizeWise ? 'SIZE_WISE' : 'MARKER_AVG',
    markerVersion: mv?.version ?? null,
    rejectionPct, allowancePct, layAllowanceCm, widthAllowanceIn,
    fabricPerLayQty,
    layFabricQty: plies * fabricPerLayQty,
    layEndAllowanceQty: plies * layEndPerPly,
    widthAllowanceQty: plies * widthPerPly,
    warnings,
  };
}

const q3 = (v: number) => fmtDecimal(v, 3);

function RatioPattiMarkerSheet({ m, idx, calc, print }: {
  m: CadMarker; idx: number; calc: RatioPattiCalc; print?: boolean;
}) {
  const u = calc.unit;
  const pu = calc.perPcUnit;
  const dia = m.dia_val || (m.dia_in ? `${m.dia_in}"` : m.table_width_in ? `${fmtDecimal(m.table_width_in, 1)}"` : '—');
  const th = 'py-2 px-2 border border-surface-input text-caption font-semibold text-ink bg-surface-header';
  const td = 'py-1.5 px-2 border border-surface-border text-small tabular-nums';

  return (
    <div className={`rp-marker bg-white ${print ? 'border border-slate-400 mb-4' : 'rounded-xl border border-surface-border/80 shadow-sm overflow-hidden'}`}>
      {/* Marker header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-indigo-50 border-b border-indigo-100">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center justify-center min-w-8 h-8 px-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold">
            {m.marker_ref || `M${idx + 1}`}
          </span>
          <div>
            <div className="text-sm font-bold text-indigo-900">{m.marker_name || `Marker ${m.marker_ref || idx + 1}`}</div>
            <div className="text-caption text-indigo-700">
              {m.fabric_type || 'Fabric'} · {m.gsm ? `${m.gsm} GSM` : 'GSM —'} · Dia {dia} {m.fabric_dia_type || ''}
              {m.parts_in_lay ? ` · Parts: ${m.parts_in_lay}` : ''}
            </div>
          </div>
        </div>
        <div className="flex gap-4 text-right">
          <div>
            <div className="text-micro uppercase tracking-wide text-ink-secondary">Pcs / Ply</div>
            <div className="text-base font-bold text-indigo-800">{fmtNumber(calc.pcsPerLay)}</div>
          </div>
          <div>
            <div className="text-micro uppercase tracking-wide text-ink-secondary">
              Plies {calc.pliesSource === 'LAY_PLAN' ? '(lay plan)' : '(required)'}
            </div>
            <div className="text-base font-bold text-indigo-800">{fmtNumber(calc.plies)}</div>
          </div>
        </div>
      </div>

      {/* Marker parameters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-px bg-surface-border text-caption">
        {[
          ['Marker Length', m.length_mm ? `${fmtNumber(m.length_mm)} mm` : '—'],
          ['Marker Width', m.width_mm ? `${fmtNumber(m.width_mm)} mm` : '—'],
          ['Lay Length', m.lay_length_cm ? `${fmtDecimal(m.lay_length_cm, 1)} cm` : '—'],
          ['Table Width', m.table_width_in ? `${fmtDecimal(m.table_width_in, 2)}"` : '—'],
          ['Dia / GSM', `${dia} / ${m.gsm || '—'}`],
          [calc.woven ? 'Fabric / Ply' : 'Fabric Wt / Lay', `${q3(calc.fabricPerLayQty)} ${u}`],
          ['Pcs / Lay', fmtNumber(calc.pcsPerLay)],
          ['Direction', m.direction || '—'],
        ].map(([k, v]) => (
          <div key={k} className="bg-white px-2.5 py-1.5">
            <div className="text-micro text-ink-secondary">{k}</div>
            <div className="font-semibold text-ink">{v}</div>
          </div>
        ))}
      </div>

      {/* Size-wise ratio sheet */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={`${th} text-left`}>Size</th>
              <th className={`${th} text-center`}>Ratio</th>
              <th className={`${th} text-center`}>Pcs / Ply</th>
              <th className={`${th} text-right`}>Order Pcs</th>
              <th className={`${th} text-right`}>Cut Pcs (+{fmtDecimal(calc.rejectionPct, 1)}%)</th>
              <th className={`${th} text-right`}>Pcs from {fmtNumber(calc.plies)} Plies</th>
              <th className={`${th} text-right`}>
                Net {calc.woven ? 'Length' : 'Wt'} / Pc ({pu})
                <div className="font-normal text-micro text-ink-secondary">
                  {calc.weightSource === 'SIZE_WISE' ? `CAD size-wise (v${calc.markerVersion})` : 'Marker average'}
                </div>
              </th>
              <th className={`${th} text-right`}>Gross / Pc ({pu})<div className="font-normal text-micro text-ink-secondary">+{fmtDecimal(calc.allowancePct, 1)}% allowance</div></th>
              <th className={`${th} text-right`}>Net Fabric ({u})</th>
              <th className={`${th} text-right`}>Rejection Wastage ({u})</th>
              <th className={`${th} text-right`}>Allowance Wastage ({u})</th>
              <th className={`${th} text-right`}>Gross Req. ({u})</th>
            </tr>
          </thead>
          <tbody>
            {calc.rows.length ? calc.rows.map((r) => (
              <tr key={r.size}>
                <td className={`${td} font-semibold text-ink`}>{r.size}</td>
                <td className={`${td} text-center font-bold text-indigo-700`}>{r.ratio}</td>
                <td className={`${td} text-center`}>{fmtNumber(r.pcsPerPly)}</td>
                <td className={`${td} text-right`}>{fmtNumber(r.orderQty)}</td>
                <td className={`${td} text-right font-medium`}>{fmtNumber(r.cutQty)}</td>
                <td className={`${td} text-right ${r.pcsFromLays < r.cutQty ? 'text-red-600 font-semibold' : ''}`}>{fmtNumber(r.pcsFromLays)}</td>
                <td className={`${td} text-right`}>{fmtDecimal(r.netPerPc, 2)}</td>
                <td className={`${td} text-right`}>{fmtDecimal(r.grossPerPc, 2)}</td>
                <td className={`${td} text-right`}>{q3(r.netQty)}</td>
                <td className={`${td} text-right text-amber-700`}>{q3(r.rejectionQty)}</td>
                <td className={`${td} text-right text-amber-700`}>{q3(r.allowanceQty)}</td>
                <td className={`${td} text-right font-bold text-emerald-700`}>{q3(r.grossQty)}</td>
              </tr>
            )) : (
              <tr>
                <td colSpan={12} className="py-4 text-center text-ink-muted text-caption border border-surface-border">
                  No size ratios defined — set ratios in the Markers Cockpit tab
                </td>
              </tr>
            )}
          </tbody>
          {calc.rows.length > 0 && (
            <tfoot>
              <tr className="bg-indigo-50 font-bold text-ink">
                <td className={td}>TOTAL</td>
                <td className={`${td} text-center text-indigo-700`}>{calc.totals.ratio}</td>
                <td className={`${td} text-center`}>{fmtNumber(calc.totals.pcsPerPly)}</td>
                <td className={`${td} text-right`}>{fmtNumber(calc.totals.orderQty)}</td>
                <td className={`${td} text-right`}>{fmtNumber(calc.totals.cutQty)}</td>
                <td className={`${td} text-right`}>{fmtNumber(calc.totals.pcsFromLays)}</td>
                <td className={`${td} text-right text-ink-secondary font-normal`}>
                  {calc.totals.cutQty ? fmtDecimal((calc.totals.netQty + calc.totals.rejectionQty) * (calc.woven ? 100 : 1000) / calc.totals.cutQty, 2) : '—'}
                  <div className="text-micro">wtd. avg</div>
                </td>
                <td className={`${td} text-right text-ink-secondary font-normal`}>
                  {calc.totals.cutQty ? fmtDecimal(calc.totals.grossQty * (calc.woven ? 100 : 1000) / calc.totals.cutQty, 2) : '—'}
                  <div className="text-micro">wtd. avg</div>
                </td>
                <td className={`${td} text-right`}>{q3(calc.totals.netQty)}</td>
                <td className={`${td} text-right text-amber-800`}>{q3(calc.totals.rejectionQty)}</td>
                <td className={`${td} text-right text-amber-800`}>{q3(calc.totals.allowanceQty)}</td>
                <td className={`${td} text-right text-emerald-800`}>{q3(calc.totals.grossQty)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Wastage summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 px-4 py-3 bg-surface-muted border-t border-surface-border text-caption text-ink">
        <div className="space-y-0.5">
          <div className="font-semibold text-ink mb-1">Wastage allowances</div>
          <div>Rejection: <strong>{fmtDecimal(calc.rejectionPct, 2)}%</strong> → {q3(calc.totals.rejectionQty)} {u}</div>
          <div>Fabric allowance: <strong>{fmtDecimal(calc.allowancePct, 2)}%</strong> → {q3(calc.totals.allowanceQty)} {u}</div>
          <div className="font-semibold">Total wastage: {q3(calc.totals.rejectionQty + calc.totals.allowanceQty)} {u}
            {calc.totals.grossQty > 0 && <> ({fmtDecimal(((calc.totals.rejectionQty + calc.totals.allowanceQty) / calc.totals.grossQty) * 100, 2)}% of gross)</>}
          </div>
        </div>
        <div className="space-y-0.5">
          <div className="font-semibold text-ink mb-1">Lay allowances (inside piece {calc.woven ? 'length' : 'weight'})</div>
          <div>Lay-end allowance: <strong>{fmtDecimal(calc.layAllowanceCm, 1)} cm</strong> / ply → {q3(calc.layEndAllowanceQty)} {u}</div>
          <div>Width allowance: <strong>{fmtDecimal(calc.widthAllowanceIn, 2)}"</strong>
            {calc.woven ? ' (not applicable to metre consumption)' : <> → {q3(calc.widthAllowanceQty)} {u}</>}
          </div>
          <div>Fabric for {fmtNumber(calc.plies)} plies × {q3(calc.fabricPerLayQty)} {u}: <strong>{q3(calc.layFabricQty)} {u}</strong></div>
        </div>
        <div className="space-y-0.5">
          <div className="font-semibold text-ink mb-1">Plies</div>
          <div>Required for cut qty: <strong>{fmtNumber(calc.pliesRequired)}</strong></div>
          <div>Lay plans: {calc.pliesPlanned != null ? <><strong>{fmtNumber(calc.pliesPlanned)}</strong> plies in {calc.laysPlanned} lay(s)</> : <span className="text-ink-muted">none yet</span>}</div>
          <div className="text-emerald-800 font-semibold">Gross requirement: {q3(calc.totals.grossQty)} {u}</div>
        </div>
      </div>

      {calc.warnings.length > 0 && (
        <div className="px-4 py-2 bg-amber-50 border-t border-amber-200 text-caption text-amber-800 space-y-0.5">
          {calc.warnings.map((w) => <div key={w}>⚠ {w}</div>)}
        </div>
      )}
    </div>
  );
}

/** Prints only the .rp-print-root portal (A4 landscape, see RP_PRINT_CSS) instead of the whole app shell. */
function printPortal() {
  document.body.classList.add('rp-printing');
  const done = () => {
    document.body.classList.remove('rp-printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  // Give React a frame to flush the portal before the print dialog snapshots.
  requestAnimationFrame(() => {
    window.print();
    setTimeout(done, 500);
  });
}

const RP_PRINT_CSS = `
.rp-print-root { display: none; }
@media print {
  body.rp-printing > *:not(.rp-print-root) { display: none !important; }
  body.rp-printing > .rp-print-root { display: block !important; }
  body.rp-printing { background: #fff !important; }
  .rp-print-root { font-size: 11px; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .rp-print-root .rp-marker { break-inside: avoid; page-break-inside: avoid; }
  .rp-print-root table { width: 100%; }
  .rp-print-root tfoot { display: table-row-group; } /* total row once, at the end — not repeated on every page */
  @page { size: A4 landscape; margin: 10mm; }
}
`;

function RatioPattiTab({ markers, header, forceWoven, refData }: {
  markers: CadMarker[]; header: RatioPattiHeader; forceWoven: boolean; refData: RatioPattiRef;
}) {
  const calcs = useMemo(
    () => markers.map((m) => computeRatioPatti(m, header, forceWoven, refData)),
    [markers, header, forceWoven, refData],
  );

  const grand = calcs.reduce(
    (t, c) => {
      const k = c.unit;
      t[k] = t[k] ?? { net: 0, rej: 0, allow: 0, gross: 0 };
      t[k].net += c.totals.netQty; t[k].rej += c.totals.rejectionQty;
      t[k].allow += c.totals.allowanceQty; t[k].gross += c.totals.grossQty;
      return t;
    },
    {} as Record<string, { net: number; rej: number; allow: number; gross: number }>,
  );

  const doPrint = printPortal;

  const headerBlock = (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-1 text-small">
      <div><span className="text-ink-secondary">CAD No:</span> <strong>{header.req_no || 'Unsaved'}</strong></div>
      <div><span className="text-ink-secondary">Date:</span> <strong>{header.req_date ? fmtDate(header.req_date) : '—'}</strong></div>
      <div><span className="text-ink-secondary">IO No:</span> <strong>{header.internal_ir_no || '—'}</strong></div>
      <div><span className="text-ink-secondary">Order Qty:</span> <strong>{fmtNumber(header.order_qty)} pcs</strong></div>
      <div className="col-span-2"><span className="text-ink-secondary">Style:</span> <strong>{header.style_code || '—'}</strong>{header.style_name ? ` — ${header.style_name}` : ''}</div>
      <div className="col-span-2"><span className="text-ink-secondary">Buyer:</span> <strong>{header.buyer_name || '—'}</strong></div>
    </div>
  );

  const grandBlock = Object.entries(grand).map(([unit, g]) => (
    <div key={unit} className="flex flex-wrap gap-x-6 gap-y-1 text-small">
      <span>All markers ({unit}) —</span>
      <span>Net: <strong>{q3(g.net)}</strong></span>
      <span>Rejection: <strong>{q3(g.rej)}</strong></span>
      <span>Allowance: <strong>{q3(g.allow)}</strong></span>
      <span className="text-emerald-800">Gross requirement: <strong>{q3(g.gross)} {unit}</strong></span>
    </div>
  ));

  const signatures = (
    <div className="grid grid-cols-3 gap-10 pt-12 text-small text-center">
      {['Prepared by (CAD)', 'Cutting Supervisor', 'Checked / Approved'].map((s) => (
        <div key={s}><div className="border-t border-slate-500 pt-1">{s}</div></div>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      <style>{RP_PRINT_CSS}</style>

      {/* On-screen header bar */}
      <div className="flex flex-wrap items-start justify-between gap-3 bg-white rounded-xl border border-surface-border/80 shadow-sm p-4">
        <div className="space-y-2">
          <div>
            <h3 className="text-sm font-bold text-ink">Ratio Patti — Cutting Floor Ratio Sheet</h3>
            <p className="text-xs text-ink-secondary mt-0.5">
              Size ratio, plies, pieces, piece weight and wastage per marker. Figures follow the last
              "Calculate" on the Markers tab{header.req_no ? '' : ' — save the CAD sheet to get a CAD No on the print'}.
            </p>
          </div>
          {headerBlock}
        </div>
        <button
          onClick={doPrint}
          disabled={!markers.length}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow transition disabled:opacity-50"
        >
          <Printer size={14} />
          <span>Print Ratio Patti</span>
        </button>
      </div>

      {markers.map((m, idx) => (
        <RatioPattiMarkerSheet key={m._key || idx} m={m} idx={idx} calc={calcs[idx]} />
      ))}

      {markers.length > 1 && (
        <div className="bg-white rounded-xl border border-surface-border/80 shadow-sm px-4 py-3 space-y-1">{grandBlock}</div>
      )}

      {markers.length === 0 && (
        <div className="bg-white rounded-xl border border-surface-border p-10 text-center text-ink-muted">
          <Scissors size={32} className="mx-auto text-ink-disabled mb-2" />
          <p className="text-sm font-medium text-ink-secondary">No markers defined yet</p>
          <p className="text-xs mt-1">Add markers in the Markers Cockpit tab, then return here to view the Ratio Patti.</p>
        </div>
      )}

      {/* Print-only copy, rendered outside the app shell so nothing else prints */}
      {markers.length > 0 && createPortal(
        <div className="rp-print-root">
          <div className="border-b-2 border-black pb-2 mb-3">
            <div className="flex items-baseline justify-between">
              <h1 className="text-lg font-bold">RATIO PATTI — CUTTING RATIO SHEET</h1>
              <span className="text-caption">Printed {new Date().toLocaleString('en-GB')}</span>
            </div>
            <div className="mt-1.5">{headerBlock}</div>
          </div>
          {markers.map((m, idx) => (
            <RatioPattiMarkerSheet key={m._key || idx} m={m} idx={idx} calc={calcs[idx]} print />
          ))}
          {markers.length > 1 && <div className="border border-slate-400 px-3 py-2 space-y-1">{grandBlock}</div>}
          {signatures}
        </div>,
        document.body,
      )}
    </div>
  );
}
