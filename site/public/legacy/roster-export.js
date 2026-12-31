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

const TEMPLATE_ROWS = 100;
const letter = (i) => String.fromCharCode(65 + i);

// Each column declares a fixed input type or allowed labels. Never infer options
// from the roster, even when some of the filtered values are missing.
const STATUS_COLORS = [
  ['활성', '계정 연결 완료', '등록됨', '연결됨', '참가 확정', '납부 확인', '인증 완료', '채택', '제출', '최종본 확인 완료'],
  ['일부 활성', '계정 연결 대기', '연결 대기', '가입 대기', '인증 대기', '인증 전', '확인 대기', '납부 확인 전', '심사 중', '판정 대기', '수정 요청', '미제출', '최종본 확인 대기', '최종본 미제출'],
  ['비활성', '미가입', '취소', '취소됨', '환불', '반려', '철회'],
];

function inputRules(columns, end, title, blank) {
  if (end < 2) return '';
  const colors = [], validations = [];
  let priority = 1;
  columns.forEach(([label, , , kind], i) => {
    const range = `${letter(i)}2:${letter(i)}${end}`;
    const pool = title === '심사위원 풀';
    const multiple = pool && label === '담당 분야';
    let rule, hint, formula;
    if (Array.isArray(kind)) {
      const list = kind.join(',');
      if (!list || list.length > 253 || kind.some((option) => /[",\r\n]/.test(option))) {
        throw new RangeError('Invalid Excel dropdown');
      }
      rule = 'type="list"';
      formula = `"${xmlText(list)}"`;
      hint = multiple ? '여러 분야는 한 셀 안에 줄바꿈 또는 쉼표로 구분해 입력하세요.'
        : pool && label === '역할' ? '비워 두면 심사위원으로 등록됩니다.'
        : pool && label === '상태' ? '신규 위원의 상태를 비워 두면 활성으로 등록됩니다.'
        : '목록에서 한 항목을 선택하세요.';
      const matches = kind.map((option) => {
        const id = STATUS_COLORS.findIndex((values) => values.includes(option));
        return id < 0 ? '' : `<cfRule type="cellIs" operator="equal" dxfId="${id}" priority="${priority++}"><formula>"${xmlText(option)}"</formula></cfRule>`;
      }).join('');
      if (matches) colors.push(`<conditionalFormatting sqref="${range}">${matches}</conditionalFormatting>`);
    } else if (kind === 'number') {
      rule = 'type="whole" operator="greaterThanOrEqual"';
      formula = '0';
      hint = '0 이상의 정수를 입력하세요.';
    } else if (kind === 'time') {
      rule = 'type="date" operator="greaterThanOrEqual"';
      formula = '1';
      hint = '한국 시각으로 연-월-일 시:분을 입력하세요.';
    } else if (pool && ['가입 이메일', '담당 분야', '역할', '전문 분야', '계정 등록', '계정 연결'].includes(label)) {
      if (blank && label === '가입 이메일') {
        const col = letter(i);
        const duplicate = `AND(${col}2&lt;&gt;"",COUNTIF($${col}$2:$${col}$${end},${col}2)&gt;1)`;
        colors.push(`<conditionalFormatting sqref="${range}"><cfRule type="expression" dxfId="2" priority="${priority++}"><formula>${duplicate}</formula></cfRule></conditionalFormatting>`);
      }
      const prompt = label === '가입 이메일' ? '한 사람당 한 행에 작성하세요. 이미 등록된 이메일은 건너뜁니다.'
        : label.startsWith('계정') ? '비워 두세요. 가입 이메일 인증 여부에 따라 자동으로 연결됩니다.'
        : label === '전문 분야' ? '각 40자 이내로 최대 8개까지 쉼표로 구분하세요.'
        : label === '역할' ? '신규 등록은 심사위원만 가능합니다.'
        : '여러 항목은 셀 안에서 줄을 바꿔 입력하세요.';
      validations.push(`<dataValidation type="none" sqref="${range}" showInputMessage="1" promptTitle="${label}" prompt="${prompt}"/>`);
      return;
    } else return;
    validations.push(`<dataValidation ${rule} allowBlank="1" sqref="${range}" showInputMessage="1" showErrorMessage="${multiple ? 0 : 1}"
      promptTitle="${xmlText(label)}" prompt="${hint}" errorTitle="입력값 확인" error="${hint}"><formula1>${formula}</formula1></dataValidation>`);
  });
  const rules = validations.length ? `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>` : '';
  return colors.join('') + rules;
}

function cell(ref, value, style) {
  const start = `<c r="${ref}" s="${style}"`;
  if (value instanceof Date) {
    // Excel stores a local wall clock in fractional days. All exported times are KST.
    value = value.getTime() / 86400000 + 25569 + 9 / 24;
    if (!Number.isFinite(value)) value = null;
  }
  if (value == null || value === '') return start + '/>';
  if (Number.isFinite(value)) return `${start}><v>${value}</v></c>`;
  // User text, including strings starting with "=" and zero-padded IDs, is never a formula.
  return `${start} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

function worksheet({ title, columns, rows }, { formats, year }, blank) {
  if (!columns.length || columns.length > 26) throw new RangeError('Expected 1–26 roster columns');
  // The optional fifth field describes input choices for new records only.
  if (blank) columns = columns.map(([label, width, read, kind, input = kind]) => [label, width, read, input]);
  const size = blank ? TEMPLATE_ROWS : rows.length;
  const range = `A1:${letter(columns.length - 1)}${size + 1}`;
  const widths = columns.map(([, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
  const headings = columns.map(([label, , , kind], i) =>
    cell(letter(i) + '1', label, Array.isArray(kind) ? formats.choiceHeading : formats.heading)).join('');
  const body = Array.from({ length: size }, (_, j) => {
    let lines = 1;
    const cells = columns.map(([, width, read, kind], i) => {
      const value = blank ? null : read(rows[j]);
      const style = Array.isArray(kind) ? 'choice' : kind || (i === 0 ? 'key' : 'text');
      if (typeof value === 'string') {
        // Allow for explicit line breaks and wide Korean characters.
        const wrapped = value.split(/\r?\n/).reduce((n, line) =>
          n + Math.max(1, Math.ceil(line.replace(/[^\x00-\x7f]/g, 'xx').length / (width - 3))), 0);
        lines = Math.max(lines, wrapped);
      }
      return cell(letter(i) + (j + 2), value, formats[style][j % 2]);
    }).join('');
    // Let Excel expand a blank row when the operator enters multiple lines.
    const height = blank ? '' : ` ht="${Math.min(409, 10 + 15 * lines)}" customHeight="1"`;
    return `<row r="${j + 2}"${height}>${cells}</row>`;
  }).join('');
  return `<worksheet xmlns="${SHEET}">
    <sheetPr><tabColor rgb="${blank ? 'FF1A866C' : 'FF104C41'}"/><pageSetUpPr fitToPage="1"/></sheetPr>
    <dimension ref="${range}"/>
    <sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="25"/>
    <cols>${widths}</cols><sheetData><row r="1" ht="32" customHeight="1">${headings}</row>${body}</sheetData>
    <autoFilter ref="${range}"/>
    ${inputRules(columns, size + 1, title, blank)}
    <pageMargins left="0.3" right="0.3" top="0.6" bottom="0.6" header="0.25" footer="0.25"/>
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
    <headerFooter><oddHeader>&amp;LCo-R&amp;&amp;BD ${year}&amp;R&amp;A${blank ? ' (서식)' : ''}</oddHeader><oddFooter>&amp;R&amp;P / &amp;N</oddFooter></headerFooter>
  </worksheet>`;
}

// The server issues the workbook structure to authorized operators only.
// Never send roster rows, contact details or filters to the template endpoint.
let operator = null;

const templateButton = (button) => document.getElementById(button.id.replace(/-export$/, '-template'));

export function clearRosterExport(button, { keepLayout = false } = {}) {
  for (const control of [button, templateButton(button)]) {
    if (!keepLayout) control.hidden = true;
    control.disabled = true;
    control.onclick = null;
    control.removeAttribute('aria-label');
  }
  if (!keepLayout) button.textContent = '엑셀 다운로드';
}

function revokeExports() {
  operator = null;
  document.querySelectorAll('.roster-files button[id$="-export"]').forEach((button) => clearRosterExport(button));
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
  setWorkbookExport(button, title, year, [{ title, columns, rows }], `${rows.length.toLocaleString('ko-KR')}건`, rows.length > 0);
}

export function setWorkbookExport(button, title, year, sheets, countLabel, hasData) {
  const current = operator;
  if (!current || current.access.edition.year !== year) {
    clearRosterExport(button);
    return;
  }
  const blankButton = templateButton(button);
  button.textContent = `엑셀 다운로드 (${countLabel})`;
  blankButton.setAttribute('aria-label', `엑셀서식 받기, ${title} 빈 양식`);
  button.setAttribute('aria-label', `${button.textContent}, ${title}`);
  button.hidden = blankButton.hidden = false;
  button.disabled = !hasData;
  blankButton.disabled = false;
  button.onclick = hasData ? () => download(false) : null;
  const downloadTemplate = () => download(true);
  blankButton.onclick = downloadTemplate;

  async function download(blank) {
    const active = () => current === operator && blankButton.onclick === downloadTemplate;
    if (!active() || (blank ? blankButton : button).disabled) return;
    button.disabled = blankButton.disabled = true;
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
        ...Object.fromEntries(sheets.map((sheet, i) =>
          [`xl/worksheets/sheet${i + 1}.xml`, worksheet(sheet, template, blank)])),
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `Co-RnBD_${year}_${title}${blank ? '_서식' : ''}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (active()) window.alert('엑셀 파일을 만들지 못했습니다. 새로고침 후 다시 시도해 주세요.');
    } finally {
      if (active()) {
        button.disabled = !hasData;
        blankButton.disabled = false;
      }
    }
  }
}
