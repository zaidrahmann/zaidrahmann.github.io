/**
 * Small text-only PDF builder for extraction tests.
 * Offsets follow the PDF xref rule of 20-byte entries.
 */

export function buildTextPdf(pageTexts: string[]): Uint8Array {
  const pageCount = pageTexts.length;
  const ids = pageTexts.map((_, index) => ({
    pageId: 4 + index * 2,
    contentId: 5 + index * 2,
  }));

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let cursor = chunks[0]!.length;

  function addObject(id: number, body: string): void {
    const obj = `${id} 0 obj\n${body}\nendobj\n`;
    offsets[id] = cursor;
    chunks.push(obj);
    cursor += obj.length;
  }

  const kids = ids.map((page) => `${page.pageId} 0 R`).join(' ');
  addObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  addObject(2, `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`);
  addObject(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  pageTexts.forEach((text, index) => {
    const safe = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
    const page = ids[index]!;
    addObject(
      page.pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page.contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`
    );
    addObject(page.contentId, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  const xrefStart = cursor;
  const size = offsets.length;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer =
    `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return new Uint8Array(Buffer.from(chunks.join('') + xref + trailer));
}
