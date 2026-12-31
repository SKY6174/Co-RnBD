// This is a reader for our two reviewer-pool layouts, not a general Excel engine.
// Only inflate the necessary XML parts, and never resolve external links.
const MAX_FILE = 2 * 1024 * 1024;
const MAX_CONTENT = 8 * 1024 * 1024;
const INVALID = '엑셀 파일을 읽을 수 없습니다. 심사위원 풀 엑셀서식에 작성한 뒤 .xlsx로 저장해 주세요.';
const TOO_LARGE = '엑셀 파일의 내용이 너무 많습니다. 필요한 행만 새 서식으로 옮겨 주세요.';
const BAD_HEADER = '첫 행의 열 이름과 순서를 심사위원 풀 엑셀서식과 동일하게 맞춰 주세요.';
const MACROS = '매크로가 포함된 파일은 사용할 수 없습니다. 일반 .xlsx 파일로 저장해 주세요.';
const HEADERS = [
  ['이름', '가입 이메일', '담당 분야', '전문 분야', '역할', '상태', '계정 연결'],
  ['이름', '가입 이메일', '담당 분야', '역할', '상태', '계정 등록'],
];
const decoder = new TextDecoder('utf-8', { fatal: true });

class WorkbookError extends Error {}
function check(ok, message = INVALID) {
  if (!ok) throw new WorkbookError(message);
}

function zipParts(bytes) {
  const view = new DataView(bytes.buffer);
  const u16 = (offset) => view.getUint16(offset, true);
  const u32 = (offset) => view.getUint32(offset, true);
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  check(end >= earliest && u32(end + 4) === 0);
  const count = u16(end + 10), directory = u32(end + 16);
  check(count === u16(end + 8) && count <= 256 && directory + u32(end + 12) === end);
  const parts = new Map(), ranges = [];
  let cursor = directory, total = 0;
  for (let i = 0; i < count; i++) {
    check(cursor + 46 <= end && u32(cursor) === 0x02014b50 && u16(cursor + 34) === 0);
    const flags = u16(cursor + 8), method = u16(cursor + 10);
    const crc = u32(cursor + 16), packed = u32(cursor + 20), size = u32(cursor + 24);
    const length = u16(cursor + 28), local = u32(cursor + 42), nameEnd = cursor + 46 + length;
    check(!(flags & 1), '암호를 해제한 뒤 다시 업로드해 주세요.');
    check(length && nameEnd <= end && (method === 8 || (method === 0 && packed === size)));
    check(local + 30 <= directory && u32(local) === 0x04034b50 && u16(local + 6) === flags
      && u16(local + 8) === method && u16(local + 26) === length);
    const name = bytes.subarray(cursor + 46, nameEnd);
    const path = decoder.decode(name);
    check(!parts.has(path) && name.every((b, j) => bytes[local + 30 + j] === b));
    check(!/vbaproject|macrosheets/i.test(path), MACROS);
    const start = local + 30 + length + u16(local + 28);
    let next = start + packed, sizes = local + 14;
    check(next <= directory);
    if (flags & 8) { // ZIP data descriptor used by streaming writers.
      sizes = next + (u32(next) === 0x08074b50 ? 4 : 0);
      next = sizes + 12;
    }
    check(next <= directory && u32(sizes) === crc && u32(sizes + 4) === packed && u32(sizes + 8) === size);
    total += size;
    check(total <= MAX_CONTENT, TOO_LARGE);
    parts.set(path, { data: bytes.subarray(start, start + packed), method, size, crc });
    ranges.push([local, next]);
    cursor = nameEnd + u16(cursor + 30) + u16(cursor + 32);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  check(cursor === end && ranges[0]?.[0] === 0 && ranges.every(([start], i) => !i || start >= ranges[i - 1][1]));
  return parts;
}

async function readXml(parts, path, root) {
  const part = parts.get(path);
  check(part);
  let { data } = part;
  if (part.method === 8) {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    data = new Uint8Array(part.size);
    let offset = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > data.length) {
        await reader.cancel();
        throw new WorkbookError(INVALID);
      }
      data.set(value, offset);
      offset += value.length;
    }
    check(offset === data.length);
  }
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  check((~crc >>> 0) === part.crc);
  const xml = decoder.decode(data);
  check(!/<!DOCTYPE|<!ENTITY/i.test(xml));
  check((xml.match(/</g) || []).length <= 250000, TOO_LARGE);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  check(doc.documentElement?.localName === root && !doc.getElementsByTagNameNS('*', 'parsererror').length);
  return doc.documentElement;
}

const children = (node, name) => Array.from(node.children).filter((el) => el.localName === name);
const child = (node, name) => children(node, name)[0];

function richText(node) {
  // Include plain text and rich-text runs, excluding phonetic annotations.
  return Array.from(node.children, (el) => {
    if (el.localName === 't') return el.textContent;
    return el.localName === 'r' ? child(el, 't')?.textContent : '';
  }).join('').replace(/_x([0-9a-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function cellText(cell, strings) {
  const type = cell.getAttribute('t');
  const value = child(cell, 'v')?.textContent ?? '';
  if (type === 'inlineStr') {
    const inline = child(cell, 'is');
    return inline ? richText(inline) : '';
  }
  if (type === 's') {
    check(/^\d+$/.test(value) && Number(value) < strings.length);
    return strings[Number(value)];
  }
  check(!type || type === 'n' || type === 'str', '오류 값이 있는 셀을 확인하고 텍스트로 입력해 주세요.');
  return value;
}

function poolRows(sheet, strings) {
  check(!sheet.getElementsByTagNameNS('*', 'f').length, '수식이 있는 셀은 값만 붙여넣은 뒤 다시 업로드해 주세요.');
  const rows = children(child(sheet, 'sheetData'), 'row');
  check(rows.length <= 5001, TOO_LARGE);
  const result = [];
  let previous = 0, width = 0, chars = 0;
  for (const line of rows) {
    const row = Number(line.getAttribute('r'));
    check(Number.isInteger(row) && row > previous && row <= 1048576);
    previous = row;
    const values = Array(7).fill('');
    const seen = new Set();
    for (const cell of children(line, 'c')) {
      const ref = /^([A-Z]{1,3})(\d+)$/.exec(cell.getAttribute('r'));
      check(ref && Number(ref[2]) === row && !seen.has(ref[1]));
      seen.add(ref[1]);
      const value = cellText(cell, strings);
      chars += value.length;
      check(value.length <= 32767 && chars <= MAX_FILE, TOO_LARGE);
      if (!value.trim()) continue;
      const col = ref[1].charCodeAt(0) - 65;
      check(ref[1].length === 1 && col < (width || 7), BAD_HEADER);
      values[col] = value;
    }
    if (row === 1) {
      const header = HEADERS.find((labels) => values.every((value, i) => value.trim() === (labels[i] ?? '')));
      check(header, BAD_HEADER);
      width = header.length;
      continue;
    }
    check(width, BAD_HEADER);
    // The final account column is maintained by the site. Never import its value.
    if (width === 6) values.splice(3, 0, '');
    const [name, email, tracks, specialties, role, state] = values;
    if (values.slice(0, 6).some(Boolean)) result.push({ row, name, email, tracks, specialties, role, state });
  }
  check(width, BAD_HEADER);
  return result;
}

export async function readReviewerWorkbook(file) {
  check(file && /\.xlsx$/i.test(file.name), '엑셀 통합 문서(.xlsx) 파일을 선택해 주세요.');
  check(file.size <= MAX_FILE, '2MB 이하의 엑셀 파일을 선택해 주세요.');
  try {
    const parts = zipParts(new Uint8Array(await file.arrayBuffer()));
    const types = await readXml(parts, '[Content_Types].xml', 'Types');
    check(!Array.from(types.children).some((el) => /macro|vbaproject/i.test(el.getAttribute('ContentType'))), MACROS);
    const book = await readXml(parts, 'xl/workbook.xml', 'workbook');
    const matches = children(child(book, 'sheets'), 'sheet').filter((el) => el.getAttribute('name') === '심사위원 풀');
    check(matches.length === 1, '‘심사위원 풀’ 시트가 있는 엑셀서식을 사용해 주세요.');
    const id = Array.from(matches[0].attributes).find((attr) => attr.localName === 'id')?.value;
    const rels = await readXml(parts, 'xl/_rels/workbook.xml.rels', 'Relationships');
    const links = children(rels, 'Relationship').filter((el) => el.getAttribute('Id') === id);
    check(id && links.length === 1 && /\/worksheet$/.test(links[0].getAttribute('Type'))
      && links[0].getAttribute('TargetMode') !== 'External');
    const target = links[0].getAttribute('Target');
    check(/^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(target));
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    const sheet = await readXml(parts, path, 'worksheet');
    const shared = 'xl/sharedStrings.xml';
    const strings = parts.has(shared) ? children(await readXml(parts, shared, 'sst'), 'si').map(richText) : [];
    return poolRows(sheet, strings);
  } catch (error) {
    if (error instanceof WorkbookError) throw error;
    throw new WorkbookError(INVALID);
  }
}
