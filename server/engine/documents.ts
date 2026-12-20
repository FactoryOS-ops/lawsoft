import { DOMParser } from '@xmldom/xmldom';
import Docxtemplater from 'docxtemplater';
import PDFDocument from 'pdfkit';
import PizZip from 'pizzip';
import { createRequire } from 'node:module';
import { HttpError } from '../db.ts';
import { putFile } from '../storage.ts';
import { visible, type Ctx } from './access.ts';
import { audit, create, fetchRow } from './records.ts';
import { mergeFields } from './rules.ts';

const BLANK = '____________________';

/** Fill a Word template. The result is an ordinary .docx the firm can keep editing. */
export async function fillTemplate(c: Ctx, key: string, recordId: string) {
  const t = c.cfg.template(key);
  if (!t || !t.roles.some(r => c.roles.includes(r))) throw new HttpError(404, 'There is no such template');
  const row = await fetchRow(c, t.entity, recordId);
  const values = await mergeFields(c, t.entity, row);
  const missing = new Set<string>();
  const doc = new Docxtemplater(new PizZip(Buffer.from(t.docx_base64, 'base64')), {
    delimiters: { start: '{{', end: '}}' }, linebreaks: true, paragraphLoop: true,
    parser: tag => ({ get: () => {
      const k = tag.trim(), [e, f] = k.split('.');
      if (f && c.cfg.entities[e] && c.cfg.field(e, f) && !visible(c, e).some(x => x.key === f)) throw new HttpError(403, 'This document uses details your role cannot see');
      if (!values[k]) { missing.add(k); return BLANK; }
      return values[k];
    } }),
  });
  try { doc.render(); } catch (e: any) { throw findHttp(e) ?? new HttpError(422, `The template "${t.label}" has an error: ${e.properties?.errors?.[0]?.message ?? e.message}`); }
  const label = (k: string) => { const [e, f] = k.split('.'); const d = c.cfg.field(e, f); return d ? `${c.cfg.entities[e].label}: ${d.label}` : k; };
  return { template: t, row, docx: doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer, missing: [...missing].map(label) };
}
function findHttp(e: any): HttpError | null {
  if (e instanceof HttpError) return e;
  for (const x of e?.properties?.errors ?? []) { const h = findHttp(x?.properties?.rootError ?? x); if (h) return h; }
  return e?.properties?.rootError ? findHttp(e.properties.rootError) : null;
}

/** Fill the template and file the result as a document on the case. */
export async function generate(c: Ctx, key: string, recordId: string, format: 'docx' | 'pdf') {
  const { template: t, row, docx, missing } = await fillTemplate(c, key, recordId);
  if (!t.output.includes(format)) throw new HttpError(400, `This template cannot be made as ${format}`);
  const bytes = format === 'docx' ? docx : await docxToPdf(docx);
  const name = `${t.label} - ${row.title}`.replace(/[^\p{L}\p{M}\p{N} .,()-]/gu, ' ').replace(/\s+/g, ' ').slice(0, 120) + '.' + format;
  const mime = format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const { rows: [file] } = await c.q.query(`insert into files (tenant_id, name, mime, size, storage_path, uploaded_by) values ($1,$2,$3,$4,$5,$6) returning id`,
    [c.tenantId, name, mime, bytes.length, await putFile(c.tenantId, bytes), c.userId]);
  // Where generated files are kept is configuration too: entity, and which fields take the title, type, file and parent.
  const dest = c.cfg.settings.generated_documents;
  const id = await create(c, dest.entity, { [dest.title]: t.label, [dest.type]: t.doc_type ?? null, [dest.file]: file.id,
    ...(c.cfg.relation(dest.entity, t.entity) ? { [t.entity]: row.id } : { [dest.parent]: row.data[dest.parent] }) });
  await audit(c, 'generate', t.entity, row.id, { name: t.label });
  return { record_id: id, entity: dest.entity, file_id: file.id, missing };
}

// ---------------------------------------------------------------- Word to PDF
const font = (w: string) => createRequire(import.meta.url).resolve(`@expo-google-fonts/noto-serif/${w}/NotoSerif_${w}.ttf`);
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Lays out headings, paragraphs, bold, italic, alignment and simple tables. Enough for court forms and letters. */
export async function docxToPdf(docx: Buffer): Promise<Buffer> {
  const xml = new DOMParser().parseFromString(new PizZip(docx).file('word/document.xml')!.asText(), 'text/xml');
  const pdf = new PDFDocument({ size: 'A4', margins: { top: 72, bottom: 72, left: 72, right: 72 }, bufferPages: true });
  const chunks: Buffer[] = []; pdf.on('data', b => chunks.push(b));
  const done = new Promise<Buffer>((ok, no) => { pdf.on('end', () => ok(Buffer.concat(chunks))); pdf.on('error', no); });
  pdf.registerFont('r', font('400Regular')).registerFont('b', font('700Bold')).registerFont('i', font('400Regular_Italic')).registerFont('bi', font('700Bold_Italic'));
  const kids = (n: any, name: string): any[] => Array.from(n?.childNodes ?? []).filter((x: any) => x.namespaceURI === W && x.localName === name);
  const attr = (n: any, name: string): string | undefined => n?.getAttributeNS(W, name) || undefined;
  const on = (pr: any, name: string) => { const x = kids(pr, name)[0]; return !!x && !['0', 'false'].includes(attr(x, 'val') ?? ''); };
  const text = (r: any) => Array.from(r.childNodes).map((x: any) => x.localName === 't' ? x.textContent : x.localName === 'tab' ? '    ' : x.localName === 'br' ? '\n' : '').join('');

  const paragraph = (p: any) => {
    const pr = kids(p, 'pPr')[0], sp = kids(pr, 'spacing')[0], al = attr(kids(pr, 'jc')[0], 'val');
    const align = ({ center: 'center', right: 'right', end: 'right', both: 'justify' } as Record<string, 'center' | 'right' | 'justify'>)[al ?? ''] ?? 'left';
    const indent = Number(attr(kids(pr, 'ind')[0], 'left') ?? 0) / 20;
    const runs = Array.from(p.getElementsByTagNameNS(W, 'r') as any[]).map((r: any) => {
      const rp = kids(r, 'rPr')[0];
      return { s: text(r), size: Number(attr(kids(rp, 'sz')[0], 'val') ?? 24) / 2, font: ((on(rp, 'b') ? 'b' : '') + (on(rp, 'i') ? 'i' : '')) || 'r' };
    }).filter(r => r.s);
    pdf.y += Number(attr(sp, 'before') ?? 0) / 20;
    if (!runs.length) pdf.y += 12;
    const o = { align: align === 'justify' && runs.length > 1 ? 'left' as const : align, width: pdf.page.width - 144 - indent, lineGap: 2.5 };
    runs.forEach((r, i) => {
      pdf.font(r.font).fontSize(r.size);
      const opt = { ...o, continued: i < runs.length - 1 };
      if (i === 0) pdf.text(r.s, 72 + indent, pdf.y, opt); else pdf.text(r.s, opt);
    });
    pdf.y += Number(attr(sp, 'after') ?? 120) / 20;
  };
  const body = xml.getElementsByTagNameNS(W, 'body')[0];
  for (const n of Array.from(body.childNodes) as any[]) {
    if (n.localName === 'p') paragraph(n);
    if (n.localName === 'tbl') {
      for (const tr of kids(n, 'tr')) {
        const cells = kids(tr, 'tc').map(tc => kids(tc, 'p').map(p => Array.from(p.getElementsByTagNameNS(W, 't') as any[]).map((x: any) => x.textContent).join('')).join('\n'));
        const w = (pdf.page.width - 144) / cells.length; pdf.font('r').fontSize(11);
        const h = Math.max(...cells.map(s => pdf.heightOfString(s, { width: w - 10 }))) + 8;
        if (pdf.y + h > pdf.page.height - 72) pdf.addPage();
        const y = pdf.y; cells.forEach((s, i) => { pdf.rect(72 + i * w, y, w, h).lineWidth(0.5).stroke(); pdf.text(s, 77 + i * w, y + 4, { width: w - 10 }); });
        pdf.y = y + h;
      }
      pdf.y += 8;
    }
  }
  pdf.end();
  return done;
}
