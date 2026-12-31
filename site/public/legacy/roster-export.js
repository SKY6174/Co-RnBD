// Local-only XLSX workbooks. Only the column accessors for each sheet
// select data for the file. Never serialize a session, RPC response or DOM row.
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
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

// The server issues the workbook structure to authorized operators only.
// Never send roster rows, contact details or filters to the template endpoint.
let operator = null;

function revokeExports() {
  operator = null;
  for (const button of document.querySelectorAll('button[id$="-export"]')) {
    button.hidden = true;
    button.disabled = true;
    button.onclick = null;
  }
  const note = document.querySelector('#monitor-export-note');
  if (note) note.hidden = true;
}

export function configureRosterExports(client, access) {
  revokeExports();
  if (!access?.user_id || (access.role !== 'super_admin' && access.staff_role !== 'secretariat')) return;
  operator = { client, access };
  const note = document.querySelector('#monitor-export-note');
  if (note) note.hidden = false;
  client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && session?.user?.id !== access.user_id)) revokeExports();
  });
}

async function exportSession({ client, access }) {
  const { data, error } = await client.auth.getSession();
  if (error || !data?.session?.access_token || data.session.user.id !== access.user_id) return null;
  return data.session;
}

async function workbookTemplate(current, year, report) {
  const session = await exportSession(current);
  if (!session || current !== operator) return null;
  const response = await fetch('/api/roster-export', {
    method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ year, report }),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('Workbook unavailable');
  const template = await response.json();
  const { access } = current;
  if (template.userId !== access.user_id || template.year !== year ||
      template.role !== access.role || template.staffRole !== access.staff_role ||
      template.deskRole !== access.desk_role || !await exportSession(current)) return null;
  return template;
}

export const exportTime = (value) => value ? new Date(value) : null;

export function setRosterExport(button, title, year, columns, rows) {
  setWorkbookExport(button, title, year, [{ title, columns, rows }], `${rows.length.toLocaleString('ko-KR')}건`);
}

export function setWorkbookExport(button, title, year, sheets, countLabel) {
  const current = operator;
  button.hidden = !current || current.access.edition.year !== year;
  button.disabled = button.hidden || !sheets.some((sheet) => sheet.rows.length);
  button.textContent = `엑셀 다운로드 (${countLabel})`;
  button.onclick = button.disabled ? null : download;

  async function download() {
    const active = () => current === operator && button.onclick === download;
    if (!active() || button.disabled) return;
    button.disabled = true;
    try {
      const template = await workbookTemplate(current, year, title);
      if (!active()) return;
      if (!template) {
        revokeExports();
        window.alert('엑셀 다운로드 권한을 확인할 수 없습니다. 새로고침 후 계정을 확인해 주세요.');
        return;
      }
      if (template.sheets.length !== sheets.length || sheets.some((s, i) => template.sheets[i] !== s.title)) {
        throw new Error('Unexpected workbook layout');
      }
      const file = zip({
        ...template.files,
        ...Object.fromEntries(sheets.map((sheet, i) => [`xl/worksheets/sheet${i + 1}.xml`, worksheet(sheet)])),
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `Co-RnBD_${year}_${title}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (active()) window.alert('엑셀 파일을 만들지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    } finally {
      if (active()) button.disabled = false;
    }
  }
}
