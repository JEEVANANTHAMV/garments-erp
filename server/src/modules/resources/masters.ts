import type { ResourceConfig } from '../../core/crud.js';
import { z } from 'zod';
import { s, f } from './schemas.js';
import { BadRequest } from '../../core/errors.js';
import { queryOne, txExecute } from '../../config/db.js';

/**
 * Declarative registry of master-data resources.
 * Each entry becomes a full REST resource: list/get/create/update/delete
 * with RBAC, tenant scoping, soft delete, search, filters and audit.
 */
/** Indian bank IFSC: 4 letters, a zero, then 6 letters / digits. */
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export const masterResources: ResourceConfig[] = [
  // ------------------------------------------------ Organisation
  {
    path: 'branches', table: 'mst_branch', permission: 'BRANCH', label: 'Branch',
    searchable: ['branch_code', 'branch_name', 'city'],
    sortable: ['branch_code', 'branch_name', 'city', 'created_at'],
    defaultSort: 't.branch_name', filters: ['is_head_office'],
    fields: [
      f('branch_code', s.strReq(20)), f('branch_name', s.strReq(150)),
      f('gstin', s.nullableStr(15)), f('address_line1', s.nullableStr(200)),
      f('city', s.nullableStr(80)), f('state', s.nullableStr(80)),
      f('pincode', s.nullableStr(12)), f('phone', s.nullableStr(40)),
      f('is_head_office', s.bool()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'units', table: 'mst_unit', permission: 'UNIT', label: 'Unit',
    searchable: ['unit_code', 'unit_name', 'city'],
    sortable: ['unit_code', 'unit_name', 'unit_type'],
    defaultSort: 't.unit_name', filters: ['unit_type', 'branch_id'],
    selectExtra: 'b.branch_name', joins: 'LEFT JOIN mst_branch b ON b.id = t.branch_id',
    fields: [
      f('branch_id', s.id()), f('unit_code', s.strReq(20)), f('unit_name', s.strReq(150)),
      f('unit_type', s.enumReq(['CUTTING','STITCHING','PRINTING','EMBROIDERY','WASHING','FINISHING','PACKING','INTEGRATED','WAREHOUSE'])),
      f('capacity_per_day', s.int()), f('address_line1', s.nullableStr(200)),
      f('city', s.nullableStr(80)), f('is_active', s.bool()),
    ],
  },
  {
    // Printing / Embroidery divisions that bill customer job work (db/63).
    path: 'divisions', table: 'mst_division', permission: 'UNIT', label: 'Division',
    searchable: ['division_code', 'division_name', 'billing_name'],
    sortable: ['division_code', 'division_name', 'process_type'],
    defaultSort: 't.division_name', filters: ['process_type'],
    fields: [
      f('division_code', s.strReq(20)), f('division_name', s.strReq(120)),
      f('billing_name', s.strReq(200)),
      f('process_type', s.enumReq(['PRINTING','EMBROIDERY'])),
      f('invoice_prefix', s.nullableStr(20)),
      f('gstin', s.nullableStr(15)), f('address_line1', s.nullableStr(200)),
      f('address_line2', s.nullableStr(200)), f('city', s.nullableStr(80)),
      f('state', s.nullableStr(80)), f('pincode', s.nullableStr(12)),
      f('phone', s.nullableStr(40)), f('email', s.email()),
      f('bank_name', s.nullableStr(120)), f('bank_account_no', s.nullableStr(40)),
      f('bank_ifsc', s.nullableStr(20)), f('bank_branch', s.nullableStr(120)),
      f('remarks', s.nullableStr(255)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'financial-years', table: 'mst_financial_year', permission: 'FINYEAR', label: 'Financial Year',
    searchable: ['fy_code'], sortable: ['fy_code', 'start_date'], defaultSort: 't.start_date',
    softDelete: false, hasIsActive: false, hasAuditCols: false,
    fields: [
      f('fy_code', s.strReq(12)), f('start_date', s.date()), f('end_date', s.date()),
      f('is_current', s.bool()), f('is_closed', s.bool()),
    ],
  },
  {
    path: 'number-series', table: 'cfg_number_series', permission: 'SETTINGS', label: 'Number Series',
    searchable: ['doc_type', 'prefix'], sortable: ['doc_type'], defaultSort: 't.doc_type',
    softDelete: false, hasIsActive: false, hasAuditCols: false, filters: ['doc_type', 'branch_id'],
    fields: [
      f('branch_id', s.id()), f('doc_type', s.strReq(40)), f('fy_id', s.id()),
      f('prefix', s.nullableStr(20)), f('suffix', s.nullableStr(20)),
      f('next_number', s.int()), f('padding', s.int()),
    ],
  },

  // ------------------------------------------------ Business partners
  {
    path: 'parties', table: 'mst_party', permission: 'PARTY', label: 'Business Partner',
    searchable: ['party_code', 'party_name', 'legal_name', 'email', 'gstin', 'pan', 'udyam_no'],
    sortable: ['party_code', 'party_name', 'created_at'], defaultSort: 't.party_name',
    filters: ['is_customer', 'is_buyer', 'is_supplier', 'is_vendor', 'is_agent', 'is_contractor', 'is_transporter', 'is_merchandiser', 'is_draft', 'party_type', 'country_id'],
    selectExtra: 'c.name AS country_name, cur.code AS currency_code',
    joins: 'LEFT JOIN cfg_country c ON c.id = t.country_id LEFT JOIN cfg_currency cur ON cur.id = t.currency_id',
    // Every address of a completed (non-draft) partner must name its country —
    // buyers abroad have no Indian state/pincode, so country is what identifies it.
    beforeWrite: (req, data, before) => {
      // Bank IFSC: 4 letters, 0, then 6 letters / digits (e.g. HDFC0001234) — checked on drafts too.
      const banks = req.body?.banks;
      if (Array.isArray(banks)) {
        banks.forEach((b: any, i: number) => {
          const ifsc = String(b?.ifsc_code ?? '').trim().toUpperCase();
          if (ifsc && !IFSC_RE.test(ifsc)) {
            throw BadRequest(`Bank ${i + 1}${b?.bank_name ? ` (${b.bank_name})` : ''}: IFSC "${ifsc}" is not valid — 11 characters, e.g. HDFC0001234`,
              [{ field: 'ifsc_code', message: 'IFSC must be 4 letters, 0, then 6 letters / digits' }]);
          }
          if (ifsc) b.ifsc_code = ifsc;
        });
      }
      if (data.short_code !== undefined && data.short_code !== null) {
        const sc = String(data.short_code).trim().toUpperCase();
        if (sc && !/^[A-Z0-9]{3}$/.test(sc)) throw BadRequest('Short code must be exactly 3 letters / digits, e.g. ACT', [{ field: 'short_code', message: 'Use 3 letters, e.g. ACT' }]);
        data.short_code = sc || null;
      }
      // MSME: category, number and valid-from are required only when MSME applies.
      const msme = data.msme_applicable !== undefined ? Number(data.msme_applicable) : Number(before?.msme_applicable ?? 0);
      if (msme === 1 && !data.is_draft) {
        const v = (k: string) => (data[k] !== undefined ? data[k] : before?.[k]);
        const miss: string[] = [];
        if (!v('msme_type') || v('msme_type') === 'NA') miss.push('MSME category');
        if (!String(v('udyam_no') ?? '').trim()) miss.push('MSME (Udyam) number');
        if (!v('udyam_date')) miss.push('MSME valid from');
        if (miss.length) throw BadRequest(`MSME is applicable — enter ${miss.join(', ')}`,
          miss.map((m) => ({ field: m === 'MSME category' ? 'msme_type' : m.startsWith('MSME (') ? 'udyam_no' : 'udyam_date', message: `${m} is required` })));
      } else if (data.msme_applicable !== undefined && msme === 0) {
        data.msme_type = 'NA';
      }
      if (data.is_draft) return;
      const addrs = req.body?.addresses;
      if (!Array.isArray(addrs)) return;
      addrs.forEach((a: any, i: number) => {
        if (!a || !(Number(a.country_id) > 0)) {
          throw BadRequest(`Address ${i + 1}${a?.address_name ? ` (${a.address_name})` : ''}: country is required`);
        }
      });
    },
    children: [
      { key: 'addresses', table: 'mst_party_address', fk: 'party_id', fields: [
        f('address_name', s.nullableStr(100)),
        f('address_type', s.enumReq(['REGISTERED','BILLING','SHIPPING','FACTORY','WAREHOUSE'])),
        f('address_line1', s.strReq(200)), f('address_line2', s.nullableStr(200)),
        f('address_line3', s.nullableStr(200)),
        f('city', s.nullableStr(80)), f('district', s.nullableStr(80)),
        f('state', s.nullableStr(80)), f('country_id', s.id()),
        f('pincode', s.nullableStr(12)), f('phone', s.nullableStr(40)),
        f('mobile', s.nullableStr(20)), f('email', s.email()),
        f('remarks', s.nullableStr(255)),
        f('is_default', s.bool()), f('is_active', s.bool()),
      ]},
      { key: 'contacts', table: 'mst_party_contact', fk: 'party_id', fields: [
        f('contact_name', s.strReq(120)), f('designation', s.nullableStr(80)),
        f('department', s.nullableStr(80)),
        f('email', s.email()), f('phone', s.nullableStr(40)), f('mobile', s.nullableStr(20)),
        f('whatsapp_no', s.nullableStr(20)),
        f('is_primary', s.bool()),
        f('is_accounts_contact', s.bool()), f('is_purchase_contact', s.bool()),
        f('is_merchandising_contact', s.bool()),
        f('remarks', s.nullableStr(255)), f('is_active', s.bool()),
      ]},
      { key: 'banks', table: 'mst_party_bank', fk: 'party_id', fields: [
        f('bank_name', s.strReq(150)), f('branch_name', s.nullableStr(150)),
        f('account_name', s.nullableStr(150)),
        f('account_type', s.enum(['CURRENT','SAVINGS','EEFC','OD'])),
        f('account_no', s.nullableStr(40)), f('ifsc_code', s.nullableStr(15)),
        f('swift_code', s.nullableStr(15)), f('iban', s.nullableStr(40)),
        f('micr_code', s.nullableStr(20)),
        f('currency_id', s.id()),
        f('branch_address', s.nullableStr(255)), f('remarks', s.nullableStr(255)),
        f('is_default', s.bool()),
      ]},
    ],
    fields: [
      f('party_code', s.strReq(30)), f('io_prefix', s.nullableStr(30)), f('party_name', s.strReq(200)),
      // 3-letter buyer code — the buyer block of the SO number (SO_NUMBER_FORMAT = TEAM_TYPE_FY_BUYER_JOB)
      f('short_code', s.nullableStr(3)),
      f('legal_name', s.nullableStr(200)), f('short_name', s.nullableStr(80)),
      f('is_customer', s.bool()), f('is_buyer', s.bool()), f('is_supplier', s.bool()),
      f('is_vendor', s.bool()), f('is_agent', s.bool()), f('is_contractor', s.bool()), f('is_transporter', s.bool()),
      f('jw_bill_basis', s.nullableStr(12)),
      f('party_type', s.enum(['DOMESTIC','EXPORT','BOTH'])),
      f('country_id', s.id()), f('currency_id', s.id()),
      f('gstin', s.nullableStr(15)), f('pan', s.nullableStr(10)),
      f('tan', s.nullableStr(15)), f('cin', s.nullableStr(30)),
      f('tax_id_foreign', s.nullableStr(40)),
      // MSME applicability (Yes / No); category = msme_type, number = udyam_no, valid from = udyam_date
      f('msme_applicable', s.bool()),
      f('msme_type', s.enum(['MICRO','SMALL','MEDIUM','NA'])),
      f('udyam_no', s.nullableStr(30)), f('udyam_date', s.date()),
      f('iec_no', s.nullableStr(20)),
      f('tds_applicable', s.bool()), f('tds_section', s.nullableStr(30)), f('tds_rate', s.dec()),
      // TDS deductee category: COMPANY / INDIVIDUAL_HUF / FIRM / OTHERS
      f('tds_category', s.nullableStr(30)),
      f('tcs_applicable', s.bool()), f('tcs_section', s.nullableStr(30)), f('tcs_rate', s.dec()),
      f('payment_terms', s.nullableStr(120)),
      f('default_incoterm', s.enum(['FOB','CIF','CFR','EXW','DDP','DAP','FCA'])),
      f('default_pol', s.nullableStr(80)), f('default_pod', s.nullableStr(80)),
      f('default_aql', s.nullableStr(10)),
      f('brand_name', s.nullableStr(100)), f('buyer_category', s.nullableStr(50)),
      f('season', s.nullableStr(40)), f('quality_standard', s.nullableStr(80)),
      f('lab_testing_required', s.bool()),
      f('compliance_certifications', s.nullableStr(255)),
      f('packing_instructions', s.text()), f('special_instructions', s.text()),
      // Supplier-specific
      f('supplier_category', s.nullableStr(50)), f('lead_time_days', s.int()),
      f('min_order_qty', s.dec()),
      f('supplier_rating', s.enum(['A','B','C','D','UNRATED'])),
      f('delivery_terms', s.nullableStr(120)), f('quality_agreement', s.bool()),
      f('supplier_remarks', s.nullableStr(500)),
      // Job worker / CMT-specific
      f('jobwork_process', s.nullableStr(120)), f('jobwork_capacity_day', s.int()),
      f('jobwork_rate_basis', s.enum(['PER_PIECE','PER_KG','PER_HOUR','PER_DOZEN','LUMPSUM'])),
      f('jobwork_rate', s.dec()), f('jobwork_gate_terms', s.nullableStr(120)),
      f('jobwork_remarks', s.nullableStr(500)),
      // Buying agent-specific
      f('commission_pct', s.dec()),
      f('commission_basis', s.enum(['FOB','ORDER_VALUE','QTY','INVOICE_VALUE'])),
      f('commission_payout', s.nullableStr(120)), f('agent_territory', s.nullableStr(120)),
      f('agent_remarks', s.nullableStr(500)),
      // Merchandiser-specific
      f('is_merchandiser', s.bool()),
      // Merchandiser group (G01..G99) — the first block of the SO number.
      f('group_code', z.union([z.string().trim().toUpperCase().regex(/^G\d{2}$/, 'Use G + 2 digits, e.g. G11'), z.literal(''), z.null()])
        .transform((v) => (v === '' ? null : v)).nullish()),
      f('merchandiser_type', s.nullableStr(50)),
      f('merchandiser_division', s.nullableStr(100)),
      f('merchandiser_brands', s.nullableStr(255)),
      f('merchandiser_target', s.dec()),
      f('merchandiser_commission', s.dec()),
      f('merchandiser_remarks', s.nullableStr(500)),
      f('credit_limit', s.dec()), f('credit_days', s.int()),
      f('email', s.email()), f('phone', s.nullableStr(40)), f('website', s.nullableStr(120)),
      f('remarks', s.text()),
      f('is_draft', s.bool()),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'buyer-requirements', table: 'mst_buyer_requirement', permission: 'PARTY', label: 'Buyer Requirement',
    searchable: ['requirement_name'], sortable: ['requirement_type'], defaultSort: 't.id',
    companyScoped: false, softDelete: false, hasAuditCols: false, filters: ['party_id', 'requirement_type'],
    fields: [
      f('party_id', s.idReq()),
      f('requirement_type', s.enumReq(['COMPLIANCE_AUDIT','SOCIAL_AUDIT','LAB_TEST','PACKAGING','LABELLING','CARTON_MARK','CERTIFICATION'])),
      f('requirement_name', s.strReq(150)), f('description', s.text()),
      f('is_mandatory', s.bool()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'agent-commissions', table: 'mst_agent_commission', permission: 'PARTY', label: 'Agent Commission',
    sortable: ['effective_from'], defaultSort: 't.id',
    companyScoped: false, softDelete: false, hasAuditCols: false, filters: ['party_id'],
    fields: [
      f('party_id', s.idReq()), f('commission_pct', s.decReq()),
      f('applies_to', s.enum(['ORDER_VALUE','FOB','QTY'])), f('currency_id', s.id()),
      f('effective_from', s.date()), f('effective_to', s.date()), f('is_active', s.bool()),
    ],
  },

  // ------------------------------------------------ Product masters
  {
    // internal colour reference CAD plans fabric by, e.g. WHITE AOP (client colour-mapping SRS, 19-Dec-2026) —
    // separate from the buyer colour (mst_color); picked in Style Colour Mapping
    path: 'internal-colours', table: 'mst_internal_colour', permission: 'COLOR', label: 'Internal colour',
    searchable: ['colour_code', 'colour_name', 'colour_family', 'process_type'],
    sortable: ['colour_code', 'colour_name', 'process_type'], defaultSort: 't.colour_name',
    softDelete: false, hasIsActive: true, hasAuditCols: true, filters: ['process_type'],
    fields: [
      f('colour_code', s.strReq(40)), f('colour_name', s.strReq(120)), f('colour_family', s.nullableStr(60)),
      f('process_type', s.nullableStr(40)), f('description', s.nullableStr(255)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'colors', table: 'mst_color', permission: 'COLOR', label: 'Color',
    searchable: ['color_code', 'color_name', 'pantone_ref'],
    sortable: ['color_code', 'color_name'], defaultSort: 't.color_name',
    softDelete: false, hasAuditCols: false,
    fields: [
      f('color_code', s.strReq(30)), f('color_name', s.strReq(80)),
      f('pantone_ref', s.nullableStr(40)), f('hex_value', s.nullableStr(7)), f('is_active', s.bool()),
    ],
  },
  {
    // Departments (client 16-Oct-2026): created here, picked in the Bill Tracker
    path: 'departments', table: 'mst_department', permission: 'UNIT', label: 'Department',
    searchable: ['dept_code', 'dept_name'], sortable: ['dept_code', 'dept_name'], defaultSort: 't.dept_name',
    softDelete: false, hasAuditCols: false,
    fields: [
      f('dept_code', s.nullableStr(30)), f('dept_name', s.strReq(80)), f('remarks', s.nullableStr(255)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'size-groups', table: 'mst_size_group', permission: 'SIZE', label: 'Size Group',
    searchable: ['group_code', 'group_name', 'category', 'gender', 'description'],
    sortable: ['group_code', 'group_name'], defaultSort: 't.group_name',
    softDelete: false, hasIsActive: true, hasAuditCols: false,
    selectExtra: 'p.party_name AS buyer_name, (SELECT COUNT(*) FROM mst_size s WHERE s.size_group_id = t.id AND s.is_active=1) AS size_count, (SELECT GROUP_CONCAT(s.size_code ORDER BY s.sort_order SEPARATOR " ➔ ") FROM mst_size s WHERE s.size_group_id = t.id AND s.is_active=1) AS size_scale_preview',
    joins: `LEFT JOIN mst_party p ON p.id = t.buyer_id`,
    children: [
      // sizes keep their ids (SKUs, cutting, bundles point at them); a removed size still in use is deactivated
      { key: 'sizes', table: 'mst_size', fk: 'size_group_id', orderBy: 'sort_order, id', upsert: { deactivateCol: 'is_active' }, fields: [
        f('size_code', s.strReq(20)), f('size_label', s.strReq(40)),
        f('body_measurement', s.nullableStr(80)), f('barcode_suffix', s.nullableStr(40)),
        f('sort_order', s.int()), f('is_active', s.bool()),
      ]},
    ],
    fields: [
      f('group_code', s.strReq(30)), f('group_name', s.strReq(80)),
      f('category', s.nullableStr(40)), f('gender', s.nullableStr(40)),
      f('buyer_id', s.id()), f('description', s.nullableStr(255)),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'sizes', table: 'mst_size', permission: 'SIZE', label: 'Size',
    searchable: ['size_code', 'size_label', 'body_measurement'], sortable: ['sort_order', 'size_code'],
    defaultSort: 't.sort_order', companyScoped: false, softDelete: false, hasAuditCols: false,
    filters: ['size_group_id'],
    fields: [
      f('size_group_id', s.idReq()), f('size_code', s.strReq(20)),
      f('size_label', s.strReq(40)), f('body_measurement', s.nullableStr(80)),
      f('barcode_suffix', s.nullableStr(40)), f('sort_order', s.int()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'compositions', table: 'mst_composition', permission: 'MATERIAL', label: 'Composition',
    searchable: ['composition_code', 'description'], sortable: ['composition_code'],
    defaultSort: 't.composition_code', softDelete: false, hasAuditCols: false,
    children: [
      { key: 'details', table: 'mst_composition_detail', fk: 'composition_id', fields: [
        f('fibre_name', s.strReq(60)), f('percentage', s.decReq()),
      ]},
    ],
    fields: [
      f('composition_code', s.strReq(30)), f('description', s.strReq(150)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'gsm', table: 'mst_gsm', permission: 'MATERIAL', label: 'GSM',
    sortable: ['gsm_value'], defaultSort: 't.gsm_value', softDelete: false, hasAuditCols: false,
    fields: [f('gsm_value', s.intReq()), f('tolerance', s.int()), f('is_active', s.bool())],
  },
  {
    path: 'dias', table: 'mst_dia', permission: 'MATERIAL', label: 'Tube Dia',
    sortable: ['dia_value'], defaultSort: 't.dia_value', softDelete: false, hasAuditCols: false,
    fields: [f('dia_value', s.decReq()), f('uom', s.str(20)), f('is_active', s.bool())],
  },
  {
    path: 'material-categories', table: 'mst_material_category', permission: 'MATERIAL', label: 'Material Category',
    searchable: ['category_code', 'category_name'], sortable: ['category_code'],
    defaultSort: 't.category_name', softDelete: false, hasAuditCols: false,
    filters: ['material_type', 'parent_id'],
    fields: [
      f('parent_id', s.id()), f('category_code', s.strReq(30)), f('category_name', s.strReq(100)),
      f('material_type', s.enumReq(['YARN','FABRIC','TRIM','ACCESSORY','PACKING','CONSUMABLE'])),
      f('is_active', s.bool()),
    ],
  },
  {
    // user-maintained lists for the fabric / yarn masters (client 05-Oct-2026: fibre, fabric type, structure … are created, not fixed)
    // + CAD_PART: CAD specialized part names — zip folding, BNT, twill tape … (client 19-Dec-2026)
    path: 'material-attrs', table: 'mst_material_attr', permission: 'MATERIAL', label: 'Master value',
    searchable: ['attr_value'], sortable: ['sort_order', 'attr_value'], defaultSort: 't.sort_order',
    softDelete: false, hasIsActive: true, hasAuditCols: false, filters: ['attr_type'],
    fields: [
      f('attr_type', s.enumReq(['FIBRE', 'FABRIC_TYPE', 'KNIT_STRUCTURE', 'STRUCTURE', 'EFFECT', 'YARN_TYPE', 'YARN_CONSTRUCTION', 'CAD_PART', 'PLACEMENT', 'COLOUR_PROCESS'])),
      f('attr_value', s.strReq(80)), f('sort_order', s.int()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'yarn-counts', table: 'mst_yarn_count', permission: 'MATERIAL', label: 'Yarn Count',
    searchable: ['count_value', 'description'], sortable: ['sort_order', 'count_value'],
    defaultSort: 't.sort_order ASC, t.count_value ASC', filters: ['count_type'],
    fields: [
      f('count_value', s.strReq(30)), f('count_type', s.enumReq(['Ne','Nm','Denier','Tex'])),
      f('description', s.nullableStr(120)), f('sort_order', s.int()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'yarn-bases', table: 'mst_yarn_base', permission: 'MATERIAL', label: 'Yarn Base',
    searchable: ['base_code', 'base_name', 'certification', 'spinning_system', 'yarn_construction', 'effect', 'dye_status'], sortable: ['base_code', 'base_name'],
    defaultSort: 't.base_name', filters: ['category_id', 'yarn_type', 'composition_id', 'dye_status'],
    selectExtra: 'u.code AS uom_code, comp.description AS composition_desc, cat.category_name, col.color_name, (SELECT COUNT(*) FROM mst_yarn y WHERE y.yarn_base_id = t.id AND y.is_deleted=0) AS variant_count',
    joins: `LEFT JOIN cfg_uom u ON u.id = t.base_uom
            LEFT JOIN mst_composition comp ON comp.id = t.composition_id
            LEFT JOIN mst_material_category cat ON cat.id = t.category_id
            LEFT JOIN mst_color col ON col.id = t.colour_id`,
    fields: [
      f('base_code', s.strReq(40)), f('base_name', s.strReq(150)), f('category_id', s.id()),
      f('composition_id', s.id()),
      f('yarn_type', s.nullableStr(40)),
      f('spinning_system', s.nullableStr(60)), f('yarn_construction', s.nullableStr(60)),
      f('effect', s.nullableStr(80)), f('dye_status', s.nullableStr(60)), f('dyeing_method', s.nullableStr(60)),
      f('colour_id', s.id()), f('twist_direction', s.enum(['S','Z'])),
      f('tpi', s.dec()), f('tpm', s.dec()), f('strength', s.nullableStr(40)),
      f('elongation_pct', s.dec()), f('hairiness', s.dec()), f('cv_pct', s.dec()), f('moisture_pct', s.dec()),
      f('certification', s.nullableStr(80)), f('hsn_code', s.nullableStr(10)),
      f('base_uom', s.idReq()), f('std_rate', s.dec()), f('description', s.nullableStr(255)),
      f('generated_description', s.nullableStr(500)), f('legacy_description', s.nullableStr(500)),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'yarns', table: 'mst_yarn', permission: 'MATERIAL', label: 'Yarn',
    searchable: ['yarn_code', 'yarn_name', 'count_value'], sortable: ['yarn_code', 'yarn_name'],
    defaultSort: 't.yarn_name', filters: ['category_id', 'yarn_type', 'composition_id', 'yarn_base_id', 'count_id'],
    selectExtra: 'u.code AS uom_code, comp.description AS composition_desc, cat.category_name, yb.base_code, yb.base_name, yc.count_value AS count_master_value, yc.count_type AS count_master_type',
    joins: `LEFT JOIN cfg_uom u ON u.id = t.base_uom
            LEFT JOIN mst_composition comp ON comp.id = t.composition_id
            LEFT JOIN mst_material_category cat ON cat.id = t.category_id
            LEFT JOIN mst_yarn_base yb ON yb.id = t.yarn_base_id
            LEFT JOIN mst_yarn_count yc ON yc.id = t.count_id`,
    children: [
      { key: 'components', table: 'mst_yarn_component', fk: 'yarn_id', fields: [
        f('seq_no', s.int()), f('component_count', s.strReq(30)), f('count_system', s.nullableStr(20)),
        f('component_fibre', s.nullableStr(80)), f('component_role', s.nullableStr(50)), f('component_ply', s.int()),
      ]},
    ],
    fields: [
      f('yarn_code', s.strReq(40)), f('yarn_name', s.strReq(150)), f('category_id', s.id()),
      f('yarn_base_id', s.id()), f('count_id', s.id()),
      f('count_value', s.nullableStr(20)), f('count_type', s.enum(['Ne','Nm','Denier','Tex'])),
      f('composition_id', s.id()), f('ply', s.int()), f('twist', s.nullableStr(10)),
      f('yarn_type', s.nullableStr(40)),
      f('hsn_code', s.nullableStr(10)), f('base_uom', s.idReq()),
      f('std_rate', s.dec()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'fabric-bases', table: 'mst_fabric_base', permission: 'MATERIAL', label: 'Fabric Base',
    searchable: ['base_code', 'base_name', 'knit_structure', 'structure', 'effect', 'finish_type', 'certification'],
    sortable: ['base_code', 'base_name'], defaultSort: 't.base_name',
    filters: ['category_id', 'fabric_type', 'composition_id'],
    selectExtra: 'u.code AS uom_code, comp.description AS composition_desc, cat.category_name, y.yarn_name, (SELECT COUNT(*) FROM mst_fabric f WHERE f.fabric_base_id = t.id AND f.is_deleted=0) AS variant_count',
    joins: `LEFT JOIN cfg_uom u ON u.id = t.base_uom
            LEFT JOIN mst_composition comp ON comp.id = t.composition_id
            LEFT JOIN mst_material_category cat ON cat.id = t.category_id
            LEFT JOIN mst_yarn y ON y.id = t.yarn_id`,
    fields: [
      f('base_code', s.strReq(40)), f('base_name', s.strReq(150)), f('category_id', s.id()),
      f('fabric_type', s.strReq(40)), f('knit_structure', s.nullableStr(60)),
      f('structure', s.nullableStr(80)), f('effect', s.nullableStr(80)),
      f('composition_id', s.id()), f('yarn_id', s.id()), f('finish_type', s.nullableStr(80)),
      f('printing', s.nullableStr(80)), f('decoration', s.nullableStr(80)),
      f('certification', s.nullableStr(80)), f('hsn_code', s.nullableStr(10)),
      f('loss_percent', s.dec()), f('base_uom', s.idReq()), f('std_rate', s.dec()), f('image_url', s.nullableStr(500)),
      f('description', s.nullableStr(255)),
      f('generated_description', s.nullableStr(500)), f('legacy_description', s.nullableStr(500)),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'fabrics', table: 'mst_fabric', permission: 'MATERIAL', label: 'Fabric',
    searchable: ['fabric_code', 'fabric_name', 'knit_structure'],
    sortable: ['fabric_code', 'fabric_name'], defaultSort: 't.fabric_name',
    filters: ['category_id', 'fabric_type', 'gsm_id', 'composition_id', 'fabric_base_id'],
    selectExtra: 'u.code AS uom_code, g.gsm_value, comp.description AS composition_desc, y.yarn_name, fb.base_code, fb.base_name, fb.finish_type AS base_finish',
    joins: `LEFT JOIN cfg_uom u ON u.id = t.base_uom
            LEFT JOIN mst_gsm g ON g.id = t.gsm_id
            LEFT JOIN mst_composition comp ON comp.id = t.composition_id
            LEFT JOIN mst_yarn y ON y.id = t.yarn_id
            LEFT JOIN mst_fabric_base fb ON fb.id = t.fabric_base_id`,
    fields: [
      f('fabric_code', s.strReq(40)), f('fabric_name', s.strReq(150)), f('category_id', s.id()),
      f('fabric_base_id', s.id()), f('gauge', s.nullableStr(20)),
      f('fabric_type', s.strReq(40)), f('knit_structure', s.nullableStr(60)),
      f('composition_id', s.id()), f('gsm_id', s.id()),
      f('min_gsm', s.int()), f('max_gsm', s.int()),
      f('width_cm', s.dec()), f('grey_width', s.dec()), f('finished_width', s.dec()), f('usable_width', s.dec()),
      f('width_uom', s.nullableStr(20)), f('width_form', s.enum(['TUBULAR','OPEN_WIDTH'])),
      f('dia_inch', s.dec()), f('yarn_id', s.id()), f('finish_type', s.nullableStr(80)),
      f('hsn_code', s.nullableStr(10)), f('base_uom', s.idReq()), f('std_rate', s.dec()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'trims', table: 'mst_trim', permission: 'MATERIAL', label: 'Trim',
    searchable: ['trim_code', 'trim_name', 'specification'], sortable: ['trim_code', 'trim_name'],
    defaultSort: 't.trim_name', filters: ['category_id', 'trim_type', 'certification'],
    selectExtra: 'u.code AS uom_code, cat.category_name',
    joins: `LEFT JOIN cfg_uom u ON u.id = t.base_uom
            LEFT JOIN mst_material_category cat ON cat.id = t.category_id`,
    fields: [
      f('trim_code', s.strReq(40)), f('trim_name', s.strReq(150)), f('category_id', s.id()),
      f('trim_type', s.enumReq(['BUTTON','ZIPPER','LABEL','THREAD','ELASTIC','DRAWCORD','HANGTAG','STICKER','POLYBAG','CARTON','HANGER','TAPE','RIVET','VELCRO','LACE','OTHER',
        // embroidery / printing consumables (migration 112)
        'BOBBIN_THREAD','BACKING','TOPPING','ADHESIVE','NEEDLE','DYE','PIGMENT','INK','BINDER','CHEMICAL'])),
      f('specification', s.nullableStr(200)), f('certification', s.nullableStr(150)), f('hsn_code', s.nullableStr(10)),
      f('base_uom', s.idReq()), f('std_rate', s.dec()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'products', table: 'mst_product', permission: 'PRODUCT', label: 'Product',
    searchable: ['product_code', 'product_name'], sortable: ['product_code', 'product_name'],
    defaultSort: 't.product_name', filters: ['product_type', 'gender'],
    selectExtra: 'u.code AS uom_code', joins: 'LEFT JOIN cfg_uom u ON u.id = t.default_uom',
    fields: [
      f('product_code', s.strReq(40)), f('product_name', s.strReq(150)),
      f('product_type', s.enumReq(['TSHIRT','POLO','SWEATSHIRT','HOODIE','SHORTS','TRACKPANT','LEGGING','INNERWEAR','NIGHTWEAR','KIDSWEAR','JACKET','OTHER'])),
      f('gender', s.enum(['MEN','WOMEN','UNISEX','BOYS','GIRLS','INFANT'])),
      f('hsn_code', s.nullableStr(10)), f('default_uom', s.idReq()), f('is_active', s.bool()),
    ],
  },

  // ------------------------------------------------ Warehouse
  {
    path: 'warehouses', table: 'mst_warehouse', permission: 'WAREHOUSE', label: 'Warehouse',
    searchable: ['warehouse_code', 'warehouse_name'], sortable: ['warehouse_code', 'warehouse_name'],
    defaultSort: 't.warehouse_name', softDelete: false, hasAuditCols: false,
    filters: ['warehouse_type', 'unit_id'],
    selectExtra: 'un.unit_name', joins: 'LEFT JOIN mst_unit un ON un.id = t.unit_id',
    children: [
      { key: 'bins', table: 'mst_warehouse_bin', fk: 'warehouse_id', fields: [
        f('bin_code', s.strReq(30)), f('rack', s.nullableStr(20)), f('is_active', s.bool()),
      ]},
    ],
    fields: [
      f('unit_id', s.id()), f('warehouse_code', s.strReq(20)), f('warehouse_name', s.strReq(120)),
      f('warehouse_type', s.enumReq(['RAW_MATERIAL','WIP','FINISHED_GOODS','TRIMS','REJECTION','BONDED'])),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'warehouse-bins', table: 'mst_warehouse_bin', permission: 'WAREHOUSE', label: 'Bin',
    searchable: ['bin_code', 'rack'], sortable: ['bin_code'], defaultSort: 't.bin_code',
    companyScoped: false, softDelete: false, hasAuditCols: false, filters: ['warehouse_id'],
    selectExtra: 'w.warehouse_name', joins: 'LEFT JOIN mst_warehouse w ON w.id = t.warehouse_id',
    fields: [
      f('warehouse_id', s.idReq()), f('bin_code', s.strReq(30)),
      f('rack', s.nullableStr(20)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'batches', table: 'mst_batch', permission: 'INVENTORY', label: 'Batch',
    searchable: ['batch_no', 'shade_lot'], sortable: ['batch_no', 'received_date'],
    defaultSort: 't.id', softDelete: false, hasIsActive: false, hasAuditCols: false,
    filters: ['material_type', 'supplier_id', 'yarn_id', 'fabric_id', 'trim_id'],
    fields: [
      f('batch_no', s.strReq(50)),
      f('material_type', s.enumReq(['YARN','FABRIC','TRIM','FINISHED'])),
      f('yarn_id', s.id()), f('fabric_id', s.id()), f('trim_id', s.id()), f('supplier_id', s.id()),
      f('mfg_date', s.date()), f('received_date', s.date()),
      f('shade_lot', s.nullableStr(40)), f('remarks', s.nullableStr(255)),
    ],
  },

  // ------------------------------------------------ Quality / process config
  {
    path: 'defects', table: 'mst_defect', permission: 'QC', label: 'Defect',
    searchable: ['defect_code', 'defect_name'], sortable: ['defect_code', 'defect_type'],
    defaultSort: 't.defect_name', softDelete: false, hasAuditCols: false,
    filters: ['defect_type', 'stage'],
    fields: [
      f('defect_code', s.strReq(30)), f('defect_name', s.strReq(120)),
      f('defect_type', s.enumReq(['CRITICAL','MAJOR','MINOR'])),
      f('stage', s.nullableStr(40)), f('is_active', s.bool()),
    ],
  },
  {
    path: 'process-stages', table: 'cfg_process_stage', permission: 'PRODUCTION', label: 'Process Stage',
    searchable: ['stage_code', 'stage_name'], sortable: ['sort_order', 'stage_code'],
    defaultSort: 't.sort_order', softDelete: false, hasAuditCols: false,
    fields: [
      f('stage_code', s.strReq(30)), f('stage_name', s.strReq(80)), f('sort_order', s.int()),
      f('is_outsourceable', s.bool()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'certificate-types', table: 'mst_certificate_type', permission: 'EXPORT', label: 'Certificate Type',
    searchable: ['cert_code', 'cert_name'], sortable: ['cert_code'], defaultSort: 't.cert_name',
    softDelete: false, hasAuditCols: false,
    fields: [
      f('cert_code', s.strReq(30)), f('cert_name', s.strReq(120)),
      f('issuing_body', s.nullableStr(120)), f('is_active', s.bool()),
    ],
  },
  {
    // Ports of loading (client 24-Oct-2026: "ports we use in a dropdown; add more later"): port + mode → ICEGATE code
    path: 'ports', table: 'mst_port', permission: 'EXPORT', label: 'Port',
    searchable: ['port_name', 'port_code'], sortable: ['port_name', 'mode', 'port_code'], defaultSort: 't.port_name, t.mode',
    softDelete: false, hasAuditCols: false, filters: ['mode'],
    selectExtra: 'co.name AS country_name', joins: 'LEFT JOIN cfg_country co ON co.id = t.country_id',
    fields: [
      f('port_name', s.strReq(80)), f('mode', z.union([z.enum(['SEA', 'AIR', 'ROAD']), z.literal(''), z.null()]).transform((v) => v || null).nullish()),
      f('port_code', z.union([z.string().trim().toUpperCase().regex(/^[A-Z]{2}[A-Z0-9]{3,8}$/, 'Port code: e.g. INMAA1'), z.literal(''), z.null()]).transform((v) => v || null).nullish()),
      f('country_id', s.id()), f('remarks', s.nullableStr(255)), f('is_active', s.bool()),
    ],
    beforeWrite: (_req, data) => { if (typeof data.port_name === 'string') data.port_name = data.port_name.trim().toUpperCase(); },
  },
  {
    // Our bank accounts (client 24-Oct-2026: "bank details on the invoice come from the master") — one default
    path: 'company-bank-accounts', table: 'mst_company_bank_account', permission: 'FINANCE', label: 'Bank account',
    searchable: ['account_label', 'bank_name', 'account_no'], sortable: ['account_label', 'bank_name'], defaultSort: 't.is_default DESC, t.account_label',
    softDelete: false,
    fields: [
      f('account_label', s.strReq(80)), f('bank_name', s.strReq(150)), f('branch_name', s.nullableStr(150)), f('branch_address', s.nullableStr(300)),
      f('account_type', s.enumReq(['CURRENT', 'EEFC', 'CC', 'OD', 'SAVINGS'])), f('account_no', s.strReq(40)),
      f('ifsc_code', z.union([z.string().trim().toUpperCase().regex(IFSC_RE, 'IFSC: 4 letters, 0, then 6 letters / digits'), z.literal(''), z.null()]).transform((v) => v || null).nullish()),
      f('swift_code', z.union([z.string().trim().toUpperCase().regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, 'SWIFT: 8 or 11 characters'), z.literal(''), z.null()]).transform((v) => v || null).nullish()),
      f('ad_code', s.nullableStr(20)), f('beneficiary', s.nullableStr(150)), f('intermediary', s.nullableStr(300)),
      f('currency_id', s.id()), f('is_default', s.bool()), f('remarks', s.nullableStr(255)), f('is_active', s.bool()),
    ],
    // one default account per company
    afterCreateTx: async (req, row, tx) => { if (Number(row.is_default)) await txExecute(tx, `UPDATE mst_company_bank_account SET is_default = 0 WHERE company_id = ? AND id <> ?`, [req.user!.companyId, row.id]); },
    afterUpdateTx: async (req, row, tx) => { if (Number(row.is_default)) await txExecute(tx, `UPDATE mst_company_bank_account SET is_default = 0 WHERE company_id = ? AND id <> ?`, [req.user!.companyId, row.id]); },
    beforeDelete: async (req, id) => {
      const used = await queryOne<any>(`SELECT invoice_no FROM trx_commercial_invoice WHERE company_id = ? AND bank_account_id = ? LIMIT 1`, [req.user!.companyId, id]);
      if (used) throw BadRequest(`The account is printed on invoice ${used.invoice_no} — deactivate it instead`);
    },
  },

  // ------------------------------------------------ Finance masters
  {
    path: 'ledger-accounts', table: 'mst_ledger_account', permission: 'FINANCE', label: 'Ledger Account',
    searchable: ['account_code', 'account_name'], sortable: ['account_code', 'account_name'],
    defaultSort: 't.account_code', softDelete: false, hasAuditCols: false,
    filters: ['account_group', 'parent_id', 'is_bank'],
    fields: [
      f('account_code', s.strReq(30)), f('account_name', s.strReq(150)),
      f('account_group', s.enumReq(['ASSET','LIABILITY','INCOME','EXPENSE','EQUITY'])),
      f('parent_id', s.id()), f('is_bank', s.bool()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'tax-rates', table: 'cfg_tax_rate', permission: 'FINANCE', label: 'Tax Rate',
    searchable: ['hsn_code', 'description'], sortable: ['hsn_code'], defaultSort: 't.hsn_code',
    softDelete: false, hasAuditCols: false, filters: ['hsn_code'],
    fields: [
      f('hsn_code', s.strReq(10)), f('description', s.nullableStr(150)),
      f('igst_pct', s.dec()), f('cgst_pct', s.dec()), f('sgst_pct', s.dec()), f('cess_pct', s.dec()),
      f('effective_from', s.date()), f('effective_to', s.date()), f('is_active', s.bool()),
    ],
  },

  // ------------------------------------------------ Production line & shift config
  {
    path: 'sewing-lines', table: 'cfg_sewing_line', permission: 'PRODUCTION', label: 'Sewing Line',
    searchable: ['line_code', 'line_name'], sortable: ['line_code', 'line_name'],
    defaultSort: 't.line_code', softDelete: false, hasAuditCols: false,
    filters: ['unit_id'],
    selectExtra: 'un.unit_name', joins: 'LEFT JOIN mst_unit un ON un.id = t.unit_id',
    fields: [
      f('line_code', s.strReq(20)), f('line_name', s.strReq(80)), f('unit_id', s.id()),
      f('floor_name', s.nullableStr(40)), f('supervisor_name', s.nullableStr(80)),
      f('capacity_pcs', s.int()), f('manpower', s.int()), f('working_hours', s.dec()),
      f('sam_per_pcs', s.dec()), f('efficiency_pct', s.dec()),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'checking-lines', table: 'cfg_checking_line', permission: 'PRODUCTION', label: 'Checking Line',
    searchable: ['line_code', 'line_name'], sortable: ['line_code', 'line_name'],
    defaultSort: 't.line_code', softDelete: false, hasAuditCols: false,
    filters: ['unit_id'],
    selectExtra: 'un.unit_name', joins: 'LEFT JOIN mst_unit un ON un.id = t.unit_id',
    fields: [
      f('line_code', s.strReq(20)), f('line_name', s.strReq(80)), f('unit_id', s.id()),
      f('floor_name', s.nullableStr(40)), f('supervisor_name', s.nullableStr(80)),
      f('capacity_pcs', s.int()), f('manpower', s.int()), f('working_hours', s.dec()),
      f('sam_per_pcs', s.dec()), f('efficiency_pct', s.dec()),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'ironing-lines', table: 'cfg_ironing_line', permission: 'PRODUCTION', label: 'Ironing Line',
    searchable: ['line_code', 'line_name'], sortable: ['line_code', 'line_name'],
    defaultSort: 't.line_code', softDelete: false, hasAuditCols: false,
    filters: ['unit_id'],
    selectExtra: 'un.unit_name', joins: 'LEFT JOIN mst_unit un ON un.id = t.unit_id',
    fields: [
      f('line_code', s.strReq(20)), f('line_name', s.strReq(80)), f('unit_id', s.id()),
      f('floor_name', s.nullableStr(40)), f('supervisor_name', s.nullableStr(80)),
      f('capacity_pcs', s.int()), f('manpower', s.int()), f('working_hours', s.dec()),
      f('sam_per_pcs', s.dec()), f('efficiency_pct', s.dec()),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'packing-lines', table: 'cfg_packing_line', permission: 'PRODUCTION', label: 'Packing Line',
    searchable: ['line_code', 'line_name'], sortable: ['line_code', 'line_name'],
    defaultSort: 't.line_code', softDelete: false, hasAuditCols: false,
    filters: ['unit_id'],
    selectExtra: 'un.unit_name', joins: 'LEFT JOIN mst_unit un ON un.id = t.unit_id',
    fields: [
      f('line_code', s.strReq(20)), f('line_name', s.strReq(80)), f('unit_id', s.id()),
      f('floor_name', s.nullableStr(40)), f('supervisor_name', s.nullableStr(80)),
      f('capacity_pcs', s.int()), f('manpower', s.int()), f('working_hours', s.dec()),
      f('sam_per_pcs', s.dec()), f('efficiency_pct', s.dec()),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'shifts', table: 'cfg_shift', permission: 'SETTINGS', label: 'Shift',
    searchable: ['shift_code', 'shift_name'], sortable: ['shift_code'],
    defaultSort: 't.shift_code', softDelete: false, hasAuditCols: false,
    fields: [
      f('shift_code', s.strReq(20)), f('shift_name', s.strReq(80)),
      f('start_time', s.nullableStr(10)), f('end_time', s.nullableStr(10)),
      f('break_minutes', s.int()), f('is_active', s.bool()),
    ],
  },
  {
    path: 'delay-reasons', table: 'cfg_delay_reason', permission: 'PRODUCTION', label: 'Delay Reason',
    searchable: ['reason_code', 'reason_name'], sortable: ['reason_code'],
    defaultSort: 't.reason_code', softDelete: false, hasAuditCols: false,
    filters: ['category'],
    fields: [
      f('reason_code', s.strReq(30)), f('reason_name', s.strReq(120)),
      f('category', s.enum(['MACHINE','MATERIAL','MANPOWER','METHOD','QUALITY','OTHER'])),
      f('is_active', s.bool()),
    ],
  },
  {
    path: 'sewing-operation-masters', table: 'cfg_sewing_operation_master', permission: 'PRODUCTION', label: 'Sewing Operation',
    searchable: ['operation_code', 'operation_name'], sortable: ['sort_order', 'operation_code'],
    defaultSort: 't.sort_order', softDelete: false, hasAuditCols: false,
    fields: [
      f('operation_code', s.strReq(30)), f('operation_name', s.strReq(120)),
      f('smv', s.dec()), f('sort_order', s.int()), f('is_active', s.bool()),
    ],
  },
];
