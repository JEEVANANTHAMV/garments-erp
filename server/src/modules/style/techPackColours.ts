import XLSX from 'xlsx';
import { BadRequest } from '../../core/errors.js';
import { readItems } from '../invoice/sbPdf.js';

/**
 * Buyer colours out of a tech pack (client SRS 22-Dec-2026: "Tech Pack import creates DIRECT rows automatically").
 * Reads Excel / CSV, a PDF with text, or pasted text. Two layouts are understood:
 *  • a table with a colour column (Colour / Colour Name / Colourway) and optionally code, Pantone and placement columns;
 *  • a fabric line of the order sheet: "95% COTTON … COLOUR - PAGEANT BLUE FOR BACK, SLEEVES & INSIDE NECKTAPE".
 * Names and codes are kept exactly as written. The result is only a proposal — the user checks it before it is saved.
 */
export interface TechPackRow { name: string; code: string; pantone: string; placement: string }

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const HEAD = {
  code: /^(buyer )?(colou?r|clr)\s*(code|no\.?|ref\.?|#)$|^code$/i,
  pantone: /pantone|\btcx\b|\btpx\b/i,
  placement: /^(placement|panel|position|component|body part|part|garment part)s?$/i,
  name: /^(buyer )?colou?r(way)?s?(\s*name)?$|^colou?r\s*\/\s*size$|^colou?r description$/i,
};
type ColKey = keyof typeof HEAD;

function headerOf(cells: string[]): Partial<Record<ColKey, number>> | null {
  const h: Partial<Record<ColKey, number>> = {};
  cells.forEach((c, i) => {
    for (const k of ['code', 'pantone', 'placement', 'name'] as ColKey[]) if (h[k] === undefined && c && HEAD[k].test(c)) { h[k] = i; return; }
  });
  // a lone "Colour" cell is a label ("Colour : NAVY"), not a table — it needs a second known column or more cells
  return h.name !== undefined && cells.filter(Boolean).length >= 2 ? h : null;
}

const NOT_A_COLOUR = /^(total|grand total|sub total|assortment ratio|ratio|size|merchandiser sign|md sign)\b/i;

/** "BACK, SLEEVES & INSIDE NECKTAPE" → BACK / SLEEVE / INSIDE NECKTAPE */
function placementsOf(text: string): string[] {
  const parts = clean(text).replace(/[.\s]+$/, '').split(/\s*(?:,|;|&|\band\b)\s*/i).map((p) => clean(p).toUpperCase()).filter(Boolean);
  return parts.map((p) => (/^SLEEV/.test(p) ? 'SLEEVE' : p)).map((p) => p.slice(0, 80));
}

function fromTable(rows: string[][]): TechPackRow[] {
  const out: TechPackRow[] = [];
  let h: Partial<Record<ColKey, number>> | null = null; let lastPlacement = ''; let blanks = 0;
  for (const raw of rows) {
    const cells = raw.map(clean);
    const nh = headerOf(cells);
    if (nh) { h = nh; lastPlacement = ''; blanks = 0; continue; }
    if (!h) continue;
    const at = (k: ColKey) => (h![k] === undefined ? '' : cells[h![k]!] ?? '');
    const name = at('name');
    if (h.placement !== undefined && at('placement')) lastPlacement = at('placement'); // merged placement cells
    if (!name) { if (++blanks > 3) h = null; continue; }
    blanks = 0;
    if (NOT_A_COLOUR.test(name) || !/[a-z]/i.test(name)) continue;
    const places = h.placement !== undefined ? placementsOf(lastPlacement) : [];
    for (const placement of places.length ? places : ['']) out.push({ name, code: at('code'), pantone: at('pantone'), placement });
  }
  return out;
}

function fromSentences(lines: string[]): TechPackRow[] {
  const out: TechPackRow[] = [];
  for (const l of lines) {
    const m = /\bcolou?r\s*[-–:]\s*(.+?)\s+for\s+(.+)$/i.exec(clean(l));
    if (m) for (const placement of placementsOf(m[2])) out.push({ name: clean(m[1]), code: '', pantone: '', placement });
  }
  return out;
}

const uniq = (rows: TechPackRow[]) => {
  const seen = new Map<string, TechPackRow>();
  for (const r of rows) {
    const k = `${r.name.toUpperCase()}|${r.placement.toUpperCase()}`;
    const ex = seen.get(k);
    if (!ex) seen.set(k, r); else { ex.code ||= r.code; ex.pantone ||= r.pantone; }
  }
  return [...seen.values()];
};

/** a colour found in the table and again, with its placement, in a fabric line: the placement line is enough */
function merge(table: TechPackRow[], lines: TechPackRow[]) {
  const placed = new Set(lines.map((r) => r.name.toUpperCase()));
  const info = new Map(table.map((r) => [r.name.toUpperCase(), r]));
  return uniq([
    ...table.filter((r) => r.placement || !placed.has(r.name.toUpperCase())),
    ...lines.map((r) => ({ ...r, code: r.code || info.get(r.name.toUpperCase())?.code || '', pantone: info.get(r.name.toUpperCase())?.pantone || '' })),
  ]);
}

/** PDF text → lines of cells; body cells are put under the header cell they start nearest to */
async function pdfRows(buf: Buffer) {
  const { items } = await readItems(buf, 40);
  if (!items.length) throw BadRequest('This PDF has no text (a scan or photo) — paste the colours or type them in the list');
  const lines: { y: number; p: number; cells: { x: number; w: number; s: string }[] }[] = [];
  for (const it of [...items].sort((a, b) => a.p - b.p || b.y - a.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && last.p === it.p && Math.abs(last.y - it.y) <= 3) last.cells.push({ x: it.x, w: it.w, s: it.s });
    else lines.push({ y: it.y, p: it.p, cells: [{ x: it.x, w: it.w, s: it.s }] });
  }
  const rows: string[][] = []; const text: string[] = [];
  let heads: number[] | null = null;
  for (const l of lines) {
    const cells: { x: number; w: number; s: string }[] = [];
    for (const c of l.cells.sort((a, b) => a.x - b.x)) {
      const prev = cells[cells.length - 1];
      if (prev && c.x - (prev.x + prev.w) < 6) { prev.s += ` ${c.s}`; prev.w = c.x + c.w - prev.x; } else cells.push({ ...c });
    }
    text.push(cells.map((c) => c.s).join(' '));
    if (headerOf(cells.map((c) => clean(c.s)))) { heads = cells.map((c) => c.x + c.w / 2); rows.push(cells.map((c) => c.s)); continue; }
    if (!heads) { rows.push(cells.map((c) => c.s)); continue; }
    const row = heads.map(() => '');
    for (const c of cells) {
      const mid = c.x + c.w / 2; let best = 0;
      heads.forEach((x, i) => { if (Math.abs(x - mid) < Math.abs(heads![best] - mid)) best = i; });
      row[best] = clean(`${row[best]} ${c.s}`);
    }
    rows.push(row);
  }
  return { rows, text };
}

const MAX_BYTES = 10 * 1024 * 1024;
export async function parseTechPack(input: { file_name?: string | null; file_data?: string | null; text?: string | null }): Promise<TechPackRow[]> {
  let rows: string[][] = []; let text: string[] = [];
  if (input.file_data) {
    const buf = Buffer.from(input.file_data.replace(/^data:[^,]*,/, ''), 'base64');
    if (buf.length > MAX_BYTES) throw BadRequest('The file is over 10 MB — send only the colour pages');
    const name = String(input.file_name ?? '').toLowerCase();
    if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
      try { ({ rows, text } = await pdfRows(buf)); } catch (e: any) {
        if (e?.status || e?.statusCode) throw e;
        throw BadRequest('The PDF could not be read — paste the colours or type them in the list');
      }
    } else if (/\.(xlsx?|csv)$/.test(name)) {
      try {
        const wb = XLSX.read(buf, { type: 'buffer' });
        for (const s of wb.SheetNames) {
          rows.push(...XLSX.utils.sheet_to_json<any[]>(wb.Sheets[s], { header: 1, raw: false, defval: '', blankrows: true }).slice(0, 5000).map((r) => r.map(clean)), [], [], [], []);
        }
      } catch { throw BadRequest('The Excel file could not be read'); }
      text = rows.flat();
    } else throw BadRequest('Use an Excel, CSV or PDF file');
  } else if (input.text?.trim()) {
    text = input.text.split(/\r?\n/).slice(0, 5000);
    rows = text.map((l) => l.split(/\t|\s*\|\s*/));
    // pasted without a heading: name, code, placement
    if (!rows.some((r) => headerOf(r.map(clean))) && rows.some((r) => r.length > 1)) rows.unshift(['Colour name', 'Colour code', 'Placement']);
  } else throw BadRequest('Choose a file or paste the colours');
  const found = merge(fromTable(rows), fromSentences(text));
  if (!found.length) throw BadRequest('No colours found. The table needs a "Colour" or "Colour name" heading — or paste / type the colours');
  if (found.length > 300) throw BadRequest(`${found.length} colour lines found — more than 300; send only the colour pages`);
  return found;
}
