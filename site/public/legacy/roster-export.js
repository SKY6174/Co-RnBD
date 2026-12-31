// Local-only XLSX workbooks. Only the column accessors for each sheet
// select data for the file. Never serialize a session, RPC response or DOM row.
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const encoder = new TextEncoder();

// ZIP store mode keeps these small rosters dependency-free. Package paths are
// fixed ASCII and all entries have a known size before the download starts.
function zip(files) {
  const local = [], directory = [];
  let offset = 0, size = 0;
  for (const [path, xml] of Object.entries(files)) {
    const name = encoder.encode(path);
    const bytes = encoder.encode(xml);
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 33, true); // 1980-01-01
    header.setUint32(14, ~crc, true);
    header.setUint32(18, bytes.length, true);
    header.setUint32(22, bytes.length, true);
    header.setUint16(26, name.length, true);
    local.push(header, name, bytes);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    entry.setUint32(42, offset, true);
    directory.push(entry, name);
    offset += 30 + name.length + bytes.length;
    size += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length / 2, true);
  end.setUint16(10, directory.length / 2, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...local, ...directory, end], { type: MIME });
}

function xmlText(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/_x[0-9a-f]{4}_/gi, (token) => '_x005F_' + token.slice(1))
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function cell(ref, value, heading = false) {
  if (value == null || value === '') return '';
  if (value instanceof Date) {
    // Excel stores a local wall clock in fractional days. All exported times are KST.
    const serial = value.getTime() / 86400000 + 25569 + 9 / 24;
    return Number.isFinite(serial) ? `<c r="${ref}" s="2"><v>${serial}</v></c>` : '';
  }
  if (Number.isFinite(value)) return `<c r="${ref}" s="3"><v>${value}</v></c>`;
  // User text, including strings starting with "=" and zero-padded IDs, is never a formula.
  return `<c r="${ref}" s="${heading ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

const styles = `<styleSheet xmlns="${SHEET}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts>
  <fonts count="2"><font><sz val="11"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF155841"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function worksheet({ columns, rows }) {
  const letter = (i) => String.fromCharCode(65 + i);
  if (!columns.length || columns.length > 26) throw new RangeError('Expected 1–26 roster columns');
  const widths = columns.map(([, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
  const headings = columns.map(([label], i) => cell(letter(i) + '1', label, true)).join('');
  const body = rows.map((row, j) => `<row r="${j + 2}">${columns.map(([, , read], i) =>
    cell(letter(i) + (j + 2), read(row))).join('')}</row>`).join('');
  return `<worksheet xmlns="${SHEET}">
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${widths}</cols><sheetData><row r="1" ht="25" customHeight="1">${headings}</row>${body}</sheetData>
    <autoFilter ref="A1:${letter(columns.length - 1)}${rows.length + 1}"/>
  </worksheet>`;
}

export function rosterWorkbook(title, columns, rows) {
  return workbook([{ title, columns, rows }]);
}

function workbook(sheets) {
  const paths = sheets.map((_, i) => `worksheets/sheet${i + 1}.xml`);
  const relationships = (items) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, path], i) =>
    `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${path}"/>`).join('')}</Relationships>`;
  return zip({
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${MIME}.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      ${paths.map((path) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
    </Types>`,
    '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${SHEET}" xmlns:r="${REL}"><sheets>${sheets.map((sheet, i) =>
      `<sheet name="${xmlText(sheet.title)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([...paths.map((path) => ['worksheet', path]), ['styles', 'styles.xml']]),
    'xl/styles.xml': styles,
    ...Object.fromEntries(paths.map((path, i) => [`xl/${path}`, worksheet(sheets[i])])),
  });
}

export const exportTime = (value) => value ? new Date(value) : null;

export function setRosterExport(button, title, year, columns, rows) {
  setWorkbookExport(button, title, year, [{ title, columns, rows }], `${rows.length.toLocaleString('ko-KR')}건`);
}

export function setWorkbookExport(button, title, year, sheets, countLabel) {
  button.disabled = !sheets.some((sheet) => sheet.rows.length);
  button.textContent = `엑셀 다운로드 (${countLabel})`;
  button.onclick = button.disabled ? null : () => {
    try {
      const file = workbook(sheets);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `Co-RnBD_${year}_${title}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      window.alert('엑셀 파일을 만들지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    }
  };
}
