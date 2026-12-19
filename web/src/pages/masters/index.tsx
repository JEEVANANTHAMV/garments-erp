import { CrudPage } from '../../components/CrudPage';
import { Badge } from '../../components/ui';
import { fmtDecimal, fmtDate, humanize } from '../../lib/format';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { TRIM_CERTIFICATIONS } from '../../lib/certifications';

const yesNo = [{ value: 1, label: 'Yes' }, { value: 0, label: 'No' }];
const activeField = { name: 'is_active', label: 'Active', type: 'checkbox' as const, defaultValue: 1 };

export { PartyDetailPage } from './PartyDetail';

/* ------------------------------------------------------------ Parties */
/** Role tabs of the partner list (client 21-Oct-2026: "a buyer list shows only buyers, a supplier list only suppliers…"). */
export const PARTY_ROLES = [
  { key: 'buyer', label: 'Buyers' }, { key: 'customer', label: 'Customers' }, { key: 'supplier', label: 'Suppliers' },
  { key: 'vendor', label: 'Job Workers' }, { key: 'contractor', label: 'In-house Contractors' }, { key: 'transporter', label: 'Transporters' },
  { key: 'agent', label: 'Buying Agents' }, { key: 'merchandiser', label: 'Merchandisers' },
] as const;

export function PartiesPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const role = PARTY_ROLES.find((r) => r.key === sp.get('role'))?.key ?? '';
  return <CrudPage key={role || 'all'}
    path="parties" title="Business Partners" permission="PARTY" singular="Partner"
    subtitle="Buyers, customers, suppliers, job workers, contractors, transporters, agents — each tab lists only that role"
    searchPlaceholder="Search by code, name, email or GSTIN…"
    defaultSort={{ key: 'party_name', dir: 'asc' }}
    baseParams={role ? { [`is_${role}`]: 1 } : undefined}
    toolbar={<div className="mb-3 flex flex-wrap gap-1.5" id="party-role-tabs">
      {[{ key: '', label: 'All' }, ...PARTY_ROLES].map((r) => (
        <button key={r.key || 'all'} type="button" data-role-tab={r.key || 'all'}
          onClick={() => setSp(r.key ? { role: r.key } : {})}
          className={`rounded-full border px-3 py-1 text-body font-medium ${role === r.key ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-surface-border bg-white text-ink-secondary hover:bg-surface-muted'}`}>
          {r.label}
        </button>
      ))}
    </div>}
    // a new partner from a role tab starts with only that role ticked
    onNew={() => nav(role ? `/masters/parties/new?role=${role}` : '/masters/parties/new')}
    onRowClick={(r) => nav(`/masters/parties/${r.id}`)}
    columns={[
      { key: 'party_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small font-medium text-brand-700">{r.party_code}</span> },
      { key: 'party_name', header: 'Name', sortable: true,
        render: (r: any) => <span className="font-medium text-ink">{r.party_name}</span> },
      { key: 'roles', header: 'Roles', render: (r: any) => (
        <div className="flex flex-wrap gap-1">
          {r.is_buyer ? <Badge tone="blue">Buyer</Badge> : null}
          {r.is_customer ? <Badge tone="indigo">Customer</Badge> : null}
          {r.is_supplier ? <Badge tone="green">Supplier</Badge> : null}
          {r.is_vendor ? <Badge tone="violet">Job Worker</Badge> : null}
          {r.is_contractor ? <Badge tone="amber">Contractor</Badge> : null}
          {r.is_transporter ? <Badge tone="slate">Transporter</Badge> : null}
          {r.is_agent ? <Badge tone="amber">Agent</Badge> : null}
          {r.is_merchandiser ? <Badge tone="sky">Merchandiser</Badge> : null}
        </div>) },
      { key: 'country_name', header: 'Country' },
      { key: 'payment_terms', header: 'Payment terms', render: (r: any) => {
        const isMerchandiserOnly = r.is_merchandiser && !r.is_buyer && !r.is_supplier && !r.is_vendor && !r.is_agent;
        if (isMerchandiserOnly || !r.payment_terms) {
          return <span className="text-ink-muted text-xs">—</span>;
        }
        return <span className="text-ink font-medium">{r.payment_terms}</span>;
      }},
      { key: 'credit_days', header: 'Credit days', align: 'right', render: (r: any) => {
        const isMerchandiserOnly = r.is_merchandiser && !r.is_buyer && !r.is_supplier && !r.is_vendor && !r.is_agent;
        if (isMerchandiserOnly || !r.credit_days) {
          return <span className="text-ink-muted text-xs">—</span>;
        }
        return <span className="text-ink">{r.credit_days} d</span>;
      }},
      { key: 'status', header: 'Status', render: (r: any) => (
        r.is_draft ? <Badge tone="amber">Draft</Badge> :
        r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>
      )},
    ]}
    filters={[
      { name: 'is_buyer', label: 'Buyer', options: yesNo },
      { name: 'is_customer', label: 'Customer', options: yesNo },
      { name: 'is_supplier', label: 'Supplier', options: yesNo },
      { name: 'is_vendor', label: 'Job worker', options: yesNo },
      { name: 'is_contractor', label: 'In-house contractor', options: yesNo },
      { name: 'is_transporter', label: 'Transporter', options: yesNo },
      { name: 'is_agent', label: 'Agent', options: yesNo },
      { name: 'is_merchandiser', label: 'Merchandiser', options: yesNo },
      { name: 'is_draft', label: 'Draft Status', options: [{ value: 1, label: 'Drafts' }, { value: 0, label: 'Finalized' }] },
      { name: 'country_id', label: 'Country', lookup: 'countries' },
    ]}
    modalSize="lg"
    fields={[
      { name: 'party_code', label: 'Partner code', required: true },
      { name: 'party_name', label: 'Partner name', required: true },
      { name: 'party_type', label: 'Type', options: [
        { value: 'EXPORT', label: 'Export' }, { value: 'DOMESTIC', label: 'Domestic' },
        { value: 'BOTH', label: 'Both' }], defaultValue: 'EXPORT' },
      { name: 'country_id', label: 'Country', lookup: 'countries' },
      { name: 'currency_id', label: 'Default currency', lookup: 'currencies' },
      { name: 'payment_terms', label: 'Payment terms', placeholder: 'e.g. LC 60 DAYS' },
      { name: 'credit_limit', label: 'Credit limit', type: 'number' },
      { name: 'credit_days', label: 'Credit days', type: 'number' },
      { name: 'gstin', label: 'GSTIN' },
      { name: 'pan', label: 'PAN' },
      { name: 'tax_id_foreign', label: 'Foreign tax ID', hint: 'VAT / EIN for overseas partners' },
      { name: 'email', label: 'Email', type: 'email' },
      { name: 'phone', label: 'Phone' },
      { name: 'website', label: 'Website' },
      { name: 'is_buyer', label: 'Is buyer', type: 'checkbox' },
      { name: 'is_customer', label: 'Is customer', type: 'checkbox' },
      { name: 'is_supplier', label: 'Is supplier', type: 'checkbox' },
      { name: 'is_vendor', label: 'Is job-work vendor', type: 'checkbox' },
      { name: 'is_agent', label: 'Is agent', type: 'checkbox' },
      { name: 'is_merchandiser', label: 'Is merchandiser', type: 'checkbox' },
      activeField,
    ]} />;
}

/* ------------------------------------------------------------ Products */
export function ProductsPage() {
  return <CrudPage
    path="products" title="Products" permission="PRODUCT" singular="Product"
    subtitle="Garment type catalogue"
    defaultSort={{ key: 'product_name', dir: 'asc' }}
    columns={[
      { key: 'product_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.product_code}</span> },
      { key: 'product_name', header: 'Name', sortable: true },
      { key: 'product_type', header: 'Type', render: (r: any) => <Badge tone="blue">{humanize(r.product_type)}</Badge> },
      { key: 'gender', header: 'Gender', render: (r: any) => humanize(r.gender) },
      { key: 'hsn_code', header: 'HSN' },
      { key: 'uom_code', header: 'UOM' },
    ]}
    filters={[
      { name: 'product_type', label: 'Type', options: ['TSHIRT','POLO','SWEATSHIRT','HOODIE','SHORTS','TRACKPANT','LEGGING','INNERWEAR','NIGHTWEAR','KIDSWEAR','JACKET','OTHER'].map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'gender', label: 'Gender', options: ['MEN','WOMEN','UNISEX','BOYS','GIRLS','INFANT'].map((v) => ({ value: v, label: humanize(v) })) },
    ]}
    fields={[
      { name: 'product_code', label: 'Product code', required: true },
      { name: 'product_name', label: 'Product name', required: true },
      { name: 'product_type', label: 'Product type', required: true, options: ['TSHIRT','POLO','SWEATSHIRT','HOODIE','SHORTS','TRACKPANT','LEGGING','INNERWEAR','NIGHTWEAR','KIDSWEAR','JACKET','OTHER'].map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'gender', label: 'Gender', options: ['MEN','WOMEN','UNISEX','BOYS','GIRLS','INFANT'].map((v) => ({ value: v, label: humanize(v) })), defaultValue: 'UNISEX' },
      { name: 'hsn_code', label: 'HSN code' },
      { name: 'default_uom', label: 'Default UOM', required: true, lookup: 'uoms' },
      activeField,
    ]} />;
}

/* --------------------------------------------------------------- Yarns */
export { YarnsPage, YarnDetailPage } from './Yarns';

/* --------------------------------------------------------- Yarn Counts */
export function YarnCountsPage() {
  return <CrudPage
    path="yarn-counts" title="Yarn Counts" permission="MATERIAL" singular="Yarn Count"
    subtitle="Predefined standard Yarn Count Master (e.g. 30s, 40s, 2/50s, 75D) for Quotations, Purchases & Knitting"
    defaultSort={{ key: 'sort_order', dir: 'asc' }}
    searchPlaceholder="Search count value, system, description…"
    columns={[
      { key: 'count_value', header: 'Count Value', sortable: true,
        render: (r: any) => <span className="tabular-nums text-body font-bold text-brand-700">{r.count_value}</span> },
      { key: 'count_type', header: 'Count System', sortable: true,
        render: (r: any) => <Badge tone="blue">{r.count_type || 'Ne'}</Badge> },
      { key: 'description', header: 'Description / Use Case' },
      { key: 'sort_order', header: 'Sort Order', align: 'center' },
      { key: 'is_active', header: 'Status', render: (r: any) => (
        r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>
      )},
    ]}
    filters={[
      { name: 'count_type', label: 'System', options: ['Ne','Nm','Denier','Tex'].map((v) => ({ value: v, label: v })) },
      { name: 'is_active', label: 'Status', options: yesNo },
    ]}
    fields={[
      { name: 'count_value', label: 'Count Value (e.g. 30s, 2/40s, 75D)', required: true },
      { name: 'count_type', label: 'Count System', required: true, options: [
        { value: 'Ne', label: 'Ne (English Cotton Count)' },
        { value: 'Nm', label: 'Nm (Metric Count)' },
        { value: 'Denier', label: 'Denier (Filament / Poly)' },
        { value: 'Tex', label: 'Tex' },
      ], defaultValue: 'Ne' },
      { name: 'description', label: 'Description / Use Case', placeholder: 'e.g. Standard single jersey, 3-end fleece loop, etc.' },
      { name: 'sort_order', label: 'Sort Order', type: 'number', defaultValue: 10 },
      activeField,
    ]} />;
}

/* ----------------------------------------------------------------- GSM */
export function GsmPage() {
  return <CrudPage
    path="gsm" title="GSM Master" permission="MATERIAL" singular="GSM"
    subtitle="Predefined fabric weight (GSM) specifications for Quotations, POs & Knitting"
    defaultSort={{ key: 'gsm_value', dir: 'asc' }}
    searchPlaceholder="Search GSM value…"
    columns={[
      { key: 'gsm_value', header: 'GSM Value', sortable: true,
        render: (r: any) => <span className="tabular-nums text-body font-bold text-brand-700">{r.gsm_value} GSM</span> },
      { key: 'tolerance', header: 'Tolerance (± GSM)', align: 'center',
        render: (r: any) => <span className="tabular-nums text-ink-secondary">± {r.tolerance || 5}</span> },
      { key: 'is_active', header: 'Status', render: (r: any) => (
        r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>
      )},
    ]}
    filters={[
      { name: 'is_active', label: 'Status', options: yesNo },
    ]}
    fields={[
      { name: 'gsm_value', label: 'GSM Value (e.g. 160, 180, 240, 320)', type: 'number', required: true },
      { name: 'tolerance', label: 'Tolerance (± GSM)', type: 'number', defaultValue: 5 },
      activeField,
    ]} />;
}

/* ------------------------------------------------------------- Tube Dia */
export function DiasPage() {
  return <CrudPage
    path="dias" title="Fabric Tube Dia Master" permission="MATERIAL" singular="Tube Dia"
    subtitle={'Circular knitting machine diameters (e.g. 24", 30", 32", 34") for Fabric procurement & Knitting'}
    defaultSort={{ key: 'dia_value', dir: 'asc' }}
    searchPlaceholder="Search Tube Dia…"
    columns={[
      { key: 'dia_value', header: 'Tube Diameter', sortable: true,
        render: (r: any) => <span className="tabular-nums text-body font-bold text-brand-700">{r.dia_value}" Dia</span> },
      { key: 'uom', header: 'Unit of Measure', render: () => <Badge tone="blue">INCH</Badge> },
      { key: 'is_active', header: 'Status', render: (r: any) => (
        r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>
      )},
    ]}
    filters={[
      { name: 'is_active', label: 'Status', options: yesNo },
    ]}
    fields={[
      { name: 'dia_value', label: 'Diameter Value in Inches (e.g. 24, 30, 32, 34)', type: 'number', required: true },
      { name: 'uom', label: 'UOM', defaultValue: 'INCH', required: true },
      activeField,
    ]} />;
}

/* ------------------------------------------------------------- Fabrics */
export { FabricsPage, FabricDetailPage } from './Fabrics';

/* --------------------------------------------------------------- Trims */
export function TrimsPage() {
  const TYPES = ['BUTTON','ZIPPER','LABEL','THREAD','ELASTIC','DRAWCORD','HANGTAG','STICKER','POLYBAG','CARTON','HANGER','TAPE','RIVET','VELCRO','LACE','OTHER',
    // embroidery / printing consumables
    'BOBBIN_THREAD','BACKING','TOPPING','ADHESIVE','NEEDLE','DYE','PIGMENT','INK','BINDER','CHEMICAL'];
  return <CrudPage
    path="trims" title="Trims & Accessories" permission="MATERIAL" singular="Trim"
    subtitle="Labels, threads, buttons, packing materials"
    defaultSort={{ key: 'trim_name', dir: 'asc' }}
    columns={[
      { key: 'trim_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.trim_code}</span> },
      { key: 'trim_name', header: 'Name', sortable: true },
      { key: 'trim_type', header: 'Type', render: (r: any) => <Badge tone="violet">{humanize(r.trim_type)}</Badge> },
      { key: 'specification', header: 'Specification' },
      { key: 'certification', header: 'Certification',
        render: (r: any) => r.certification && r.certification !== 'NONE' ? <Badge tone="emerald">{r.certification}</Badge> : '—' },
      { key: 'uom_code', header: 'UOM' },
      { key: 'std_rate', header: 'Rate', align: 'right', render: (r: any) => fmtDecimal(r.std_rate, 2) },
    ]}
    filters={[{ name: 'trim_type', label: 'Trim type', options: TYPES.map((v) => ({ value: v, label: humanize(v) })) },
              { name: 'certification', label: 'Certification', options: TRIM_CERTIFICATIONS }]}
    fields={[
      { name: 'trim_code', label: 'Trim code', required: true },
      { name: 'trim_name', label: 'Trim name', required: true },
      { name: 'category_id', label: 'Category', lookup: 'material-categories' },
      { name: 'trim_type', label: 'Trim type', required: true, options: TYPES.map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'specification', label: 'Specification', span: 2 },
      { name: 'certification', label: 'Certification', options: TRIM_CERTIFICATIONS, defaultValue: 'NONE' },
      { name: 'hsn_code', label: 'HSN code' },
      { name: 'base_uom', label: 'Base UOM', required: true, lookup: 'uoms' },
      { name: 'std_rate', label: 'Standard rate', type: 'number' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------------- Colors */
export function ColorsPage() {
  return <CrudPage
    path="colors" title="Colors" permission="COLOR" singular="Color"
    subtitle="Colour master with Pantone references"
    defaultSort={{ key: 'color_name', dir: 'asc' }}
    columns={[
      { key: 'swatch', header: '', width: 'w-12', render: (r: any) => (
        <span className="inline-block h-6 w-6 rounded-md border border-surface-border"
          style={{ background: r.hex_value || '#f1f5f9' }} title={r.hex_value ?? ''} />) },
      { key: 'color_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.color_code}</span> },
      { key: 'color_name', header: 'Name', sortable: true },
      { key: 'pantone_ref', header: 'Pantone' },
      { key: 'hex_value', header: 'Hex', render: (r: any) => <span className="tabular-nums text-small">{r.hex_value}</span> },
    ]}
    fields={[
      { name: 'color_code', label: 'Colour code', required: true },
      { name: 'color_name', label: 'Colour name', required: true },
      { name: 'pantone_ref', label: 'Pantone reference' },
      { name: 'hex_value', label: 'Hex value', type: 'color', defaultValue: '#000000' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Internal colours */
/**
 * Internal colour reference (client SRS 19-Dec-2026): the colour CAD plans fabric by — e.g. WHITE AOP with process AOP —
 * kept apart from the buyer colour (Colors). Mapped per style + placement in Style Colour Mapping.
 */
export function InternalColoursPage() {
  return <CrudPage
    path="internal-colours" title="Internal Colours" permission="COLOR" singular="Internal colour"
    subtitle="Internal colour references CAD plans fabric by (e.g. WHITE AOP · AOP) — mapped to buyer colours in Style Colour Mapping"
    defaultSort={{ key: 'colour_name', dir: 'asc' }}
    columns={[
      { key: 'colour_code', header: 'Code', sortable: true, render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.colour_code}</span> },
      { key: 'colour_name', header: 'Internal colour', sortable: true },
      { key: 'process_type', header: 'Process', sortable: true },
      { key: 'colour_family', header: 'Family' },
      { key: 'description', header: 'Description' },
    ]}
    fields={[
      { name: 'colour_code', label: 'Internal colour code', required: true },
      { name: 'colour_name', label: 'Internal colour name', required: true },
      { name: 'process_type', label: 'Process (AOP / RFD / SOLID DYED / Y/D …)' },
      { name: 'colour_family', label: 'Colour family' },
      { name: 'description', label: 'Description' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Departments */
/** Departments (client 16-Oct-2026): created here, picked in the Bill Tracker (from / hand-over department). */
export function DepartmentsPage() {
  return <CrudPage
    path="departments" title="Departments" permission="UNIT" singular="Department"
    subtitle="Departments of the company — picked in the Bill Tracker (bill from a department / handed over to)"
    defaultSort={{ key: 'dept_name', dir: 'asc' }}
    columns={[
      { key: 'dept_name', header: 'Department', sortable: true },
      { key: 'dept_code', header: 'Code', sortable: true, render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.dept_code ?? '—'}</span> },
      { key: 'remarks', header: 'Remarks' },
    ]}
    fields={[
      { name: 'dept_name', label: 'Department name', required: true },
      { name: 'dept_code', label: 'Short code' },
      { name: 'remarks', label: 'Remarks' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Ports */
/** Ports of loading (client 24-Oct-2026): port + mode → ICEGATE code; the invoice / shipping bill pick port, then mode. */
export function PortsPage() {
  return <CrudPage
    path="ports" title="Ports" permission="EXPORT" singular="Port"
    subtitle="Ports of loading picked on the commercial invoice and shipping bill — one row per port and mode (sea / air / road) with its ICEGATE code"
    defaultSort={{ key: 'port_name', dir: 'asc' }}
    columns={[
      { key: 'port_name', header: 'Port', sortable: true, render: (r: any) => <span className="font-medium">{r.port_name}</span> },
      { key: 'mode', header: 'Mode', sortable: true, render: (r: any) => r.mode ? <Badge tone={r.mode === 'AIR' ? 'violet' : r.mode === 'ROAD' ? 'amber' : 'blue'}>{r.mode}</Badge> : <span className="text-ink-muted">any</span> },
      { key: 'port_code', header: 'Port code', sortable: true, render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.port_code ?? '—'}</span> },
      { key: 'country_name', header: 'Country', render: (r: any) => r.country_name ?? 'India' },
      { key: 'is_active', header: 'Status', render: (r: any) => r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge> },
    ]}
    filters={[{ name: 'mode', label: 'Mode', options: [{ value: 'SEA', label: 'Sea' }, { value: 'AIR', label: 'Air' }, { value: 'ROAD', label: 'Road' }] }]}
    fields={[
      { name: 'port_name', label: 'Port name', required: true, placeholder: 'CHENNAI' },
      { name: 'mode', label: 'Mode', type: 'select', options: [{ value: 'SEA', label: 'Sea' }, { value: 'AIR', label: 'Air' }, { value: 'ROAD', label: 'Road' }] },
      { name: 'port_code', label: 'Port code (ICEGATE)', placeholder: 'INMAA1', hint: 'e.g. INMAA1 Chennai sea, INMAA4 Chennai air' },
      { name: 'country_id', label: 'Country', type: 'select', lookup: 'countries', hint: 'Blank = India' },
      { name: 'remarks', label: 'Remarks', span: 2 },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Our bank accounts */
/** Our bank accounts (client 24-Oct-2026): the invoice's OUR BANK DETAILS block; export benefit receipts are booked to them. */
export function CompanyBankAccountsPage() {
  return <CrudPage
    path="company-bank-accounts" title="Our Bank Accounts" permission="FINANCE" singular="Bank account"
    subtitle="Printed on the commercial invoice (default account first) and used for export benefit receipts"
    defaultSort={{ key: 'account_label', dir: 'asc' }}
    columns={[
      { key: 'account_label', header: 'Account', sortable: true, render: (r: any) => <span className="font-medium">{r.account_label}{r.is_default ? <Badge tone="green" className="ml-1.5">default</Badge> : null}</span> },
      { key: 'bank_name', header: 'Bank / branch', sortable: true, render: (r: any) => <div><p>{r.bank_name}</p><p className="text-caption text-ink-secondary">{r.branch_name}</p></div> },
      { key: 'account_no', header: 'A/c no', render: (r: any) => <span className="tabular-nums text-small">{r.account_type} {r.account_no}</span> },
      { key: 'ifsc_code', header: 'IFSC / SWIFT', render: (r: any) => <span className="tabular-nums text-small">{[r.ifsc_code, r.swift_code].filter(Boolean).join(' · ') || '—'}</span> },
      { key: 'is_active', header: 'Status', render: (r: any) => r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge> },
    ]}
    fields={[
      { name: 'account_label', label: 'Short name', required: true, placeholder: 'CANARA CA 2133' },
      { name: 'bank_name', label: 'Bank', required: true, placeholder: 'CANARA BANK' },
      { name: 'branch_name', label: 'Branch', placeholder: 'MID CORPORATE BRANCH(2344)' },
      { name: 'account_type', label: 'Account type', type: 'select', required: true, defaultValue: 'CURRENT',
        options: ['CURRENT', 'EEFC', 'CC', 'OD', 'SAVINGS'].map((x) => ({ value: x, label: x })) },
      { name: 'branch_address', label: 'Branch address (printed under the bank, one line per line)', type: 'textarea', span: 2 },
      { name: 'account_no', label: 'Account no', required: true },
      { name: 'ifsc_code', label: 'IFSC' },
      { name: 'swift_code', label: 'SWIFT' },
      { name: 'ad_code', label: 'AD code' },
      { name: 'beneficiary', label: 'Beneficiary', placeholder: 'FASHION KNITS' },
      { name: 'currency_id', label: 'Currency', type: 'select', lookup: 'currencies' },
      { name: 'intermediary', label: 'Intermediary bank (optional)', span: 2 },
      { name: 'is_default', label: 'Default account (printed on new invoices)', type: 'checkbox' },
      { name: 'remarks', label: 'Remarks', span: 2 },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Warehouses */
export function WarehousesPage() {
  const TYPES = ['RAW_MATERIAL','WIP','FINISHED_GOODS','TRIMS','REJECTION','BONDED'];
  return <CrudPage
    path="warehouses" title="Warehouses" permission="WAREHOUSE" singular="Warehouse"
    subtitle="Stores and stock locations"
    defaultSort={{ key: 'warehouse_name', dir: 'asc' }}
    columns={[
      { key: 'warehouse_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.warehouse_code}</span> },
      { key: 'warehouse_name', header: 'Name', sortable: true },
      { key: 'warehouse_type', header: 'Type', render: (r: any) => <Badge tone="blue">{humanize(r.warehouse_type)}</Badge> },
      { key: 'unit_name', header: 'Unit' },
    ]}
    filters={[{ name: 'warehouse_type', label: 'Type', options: TYPES.map((v) => ({ value: v, label: humanize(v) })) }]}
    fields={[
      { name: 'warehouse_code', label: 'Warehouse code', required: true },
      { name: 'warehouse_name', label: 'Warehouse name', required: true },
      { name: 'warehouse_type', label: 'Type', required: true, options: TYPES.map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'unit_id', label: 'Unit', lookup: 'units' },
      activeField,
    ]} />;
}

/* ---------------------------------------------------- Warehouse Bins & Racks */
export function WarehouseBinsPage() {
  return <CrudPage
    path="warehouse-bins" title="Bins & Racks" permission="WAREHOUSE" singular="Bin Location"
    subtitle="Racks, shelves, and bin locations for fabric rolls and materials"
    defaultSort={{ key: 'bin_code', dir: 'asc' }}
    columns={[
      { key: 'warehouse_name', header: 'Warehouse', sortable: true },
      { key: 'rack', header: 'Rack / Zone', sortable: true,
        render: (r: any) => <span className="font-semibold text-ink">{r.rack ? `Rack ${r.rack}` : '—'}</span> },
      { key: 'bin_code', header: 'Bin Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small font-semibold text-brand-700">{r.bin_code}</span> },
      { key: 'is_active', header: 'Status',
        render: (r: any) => r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge> },
    ]}
    filters={[{ name: 'warehouse_id', label: 'Warehouse', lookup: 'warehouses' }]}
    fields={[
      { name: 'warehouse_id', label: 'Warehouse', required: true, lookup: 'warehouses' },
      { name: 'rack', label: 'Rack / Shelf / Zone', placeholder: 'e.g. Rack A, Shelf 01' },
      { name: 'bin_code', label: 'Bin Code', required: true, placeholder: 'e.g. A-01, BIN-102' },
      activeField,
    ]} />;
}

/* ----------------------------------------------------------- Branches */
export function BranchesPage() {
  return <CrudPage
    path="branches" title="Branches" permission="BRANCH" singular="Branch"
    subtitle="Company offices and locations"
    defaultSort={{ key: 'branch_name', dir: 'asc' }}
    columns={[
      { key: 'branch_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.branch_code}</span> },
      { key: 'branch_name', header: 'Name', sortable: true },
      { key: 'city', header: 'City' },
      { key: 'state', header: 'State' },
      { key: 'gstin', header: 'GSTIN' },
      { key: 'is_head_office', header: 'Head office',
        render: (r: any) => r.is_head_office ? <Badge tone="green">Head Office</Badge> : null },
    ]}
    fields={[
      { name: 'branch_code', label: 'Branch code', required: true },
      { name: 'branch_name', label: 'Branch name', required: true },
      { name: 'gstin', label: 'GSTIN' },
      { name: 'address_line1', label: 'Address', span: 2 },
      { name: 'city', label: 'City' }, { name: 'state', label: 'State' },
      { name: 'pincode', label: 'Pincode' }, { name: 'phone', label: 'Phone' },
      { name: 'is_head_office', label: 'Head office', type: 'checkbox' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------------- Units */
export function UnitsPage() {
  const TYPES = ['CUTTING','STITCHING','PRINTING','EMBROIDERY','WASHING','FINISHING','PACKING','INTEGRATED','WAREHOUSE'];
  return <CrudPage
    path="units" title="Production Units" permission="UNIT" singular="Unit"
    subtitle="Factory floors and warehouses"
    defaultSort={{ key: 'unit_name', dir: 'asc' }}
    columns={[
      { key: 'unit_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.unit_code}</span> },
      { key: 'unit_name', header: 'Name', sortable: true },
      { key: 'unit_type', header: 'Type', render: (r: any) => <Badge tone="violet">{humanize(r.unit_type)}</Badge> },
      { key: 'capacity_per_day', header: 'Capacity/day', align: 'right' },
      { key: 'branch_name', header: 'Branch' },
      { key: 'city', header: 'City' },
    ]}
    filters={[{ name: 'unit_type', label: 'Unit type', options: TYPES.map((v) => ({ value: v, label: humanize(v) })) }]}
    fields={[
      { name: 'unit_code', label: 'Unit code', required: true },
      { name: 'unit_name', label: 'Unit name', required: true },
      { name: 'unit_type', label: 'Unit type', required: true, options: TYPES.map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'branch_id', label: 'Branch', lookup: 'branches' },
      { name: 'capacity_per_day', label: 'Capacity per day', type: 'number' },
      { name: 'address_line1', label: 'Address', span: 2 },
      { name: 'city', label: 'City' },
      activeField,
    ]} />;
}

/* -------------------------------------------------------- Size groups */
export { SizeGroupsPage, SizeGroupDetailPage } from './SizeGroups';

/* -------------------------------------------------------- Individual Sizes */
export function SizesPage() {
  return <CrudPage
    path="sizes" title="Size Master" permission="SIZE" singular="Size"
    subtitle="Individual sizes — select per line on quotations and orders"
    defaultSort={{ key: 'sort_order', dir: 'asc' }}
    columns={[
      { key: 'size_code', header: 'Code', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.size_code}</span> },
      { key: 'size_label', header: 'Size Label', sortable: true },
      { key: 'sort_order', header: 'Sort', align: 'right' },
      { key: 'is_active', header: 'Active',
        render: (r: any) => r.is_active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge> },
    ]}
    filters={[{ name: 'size_group_id', label: 'Group', lookup: 'size-groups' }]}
    fields={[
      { name: 'size_group_id', label: 'Size Group', required: true, lookup: 'size-groups' },
      { name: 'size_code', label: 'Size code', required: true, placeholder: 'e.g. S, M, L, XL, 32, 34' },
      { name: 'size_label', label: 'Size label', required: true, placeholder: 'e.g. Small, Medium, Large' },
      { name: 'sort_order', label: 'Sort order', type: 'number', defaultValue: 0 },
      activeField,
    ]} />;
}

/* ------------------------------------------------------------ Batches */
export function BatchesPage() {
  return <CrudPage
    path="batches" title="Batches & Lots" permission="INVENTORY" singular="Batch"
    subtitle="Material traceability by lot and shade"
    defaultSort={{ key: 'id', dir: 'desc' }}
    columns={[
      { key: 'batch_no', header: 'Batch no', sortable: true,
        render: (r: any) => <span className="tabular-nums text-small text-brand-700">{r.batch_no}</span> },
      { key: 'material_type', header: 'Material', render: (r: any) => <Badge tone="blue">{humanize(r.material_type)}</Badge> },
      { key: 'shade_lot', header: 'Shade lot' },
      { key: 'mfg_date', header: 'Mfg date', render: (r: any) => fmtDate(r.mfg_date) },
      { key: 'received_date', header: 'Received', sortable: true, render: (r: any) => fmtDate(r.received_date) },
      { key: 'remarks', header: 'Remarks' },
    ]}
    filters={[
      { name: 'material_type', label: 'Material type', options: ['YARN','FABRIC','TRIM','FINISHED'].map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'supplier_id', label: 'Supplier', lookup: 'suppliers' },
    ]}
    fields={[
      { name: 'batch_no', label: 'Batch number', required: true },
      { name: 'material_type', label: 'Material type', required: true, options: ['YARN','FABRIC','TRIM','FINISHED'].map((v) => ({ value: v, label: humanize(v) })) },
      { name: 'yarn_id', label: 'Yarn', lookup: 'yarns' },
      { name: 'fabric_id', label: 'Fabric', lookup: 'fabrics' },
      { name: 'trim_id', label: 'Trim', lookup: 'trims' },
      { name: 'supplier_id', label: 'Supplier', lookup: 'suppliers' },
      { name: 'mfg_date', label: 'Manufacturing date', type: 'date' },
      { name: 'received_date', label: 'Received date', type: 'date' },
      { name: 'shade_lot', label: 'Shade / dye lot' },
      { name: 'remarks', label: 'Remarks', type: 'textarea' },
    ]} />;
}
