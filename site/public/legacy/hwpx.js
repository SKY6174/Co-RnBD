// Inspect package structure only. Never inflate manuscript XML or embedded files.
const MIME = 'application/hwp+zip';
const MIME_CRC32 = 0x4741f082; // ZIP CRC-32 of the exact 19 ASCII bytes above
const REQUIRED = ['mimetype', 'Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml'];
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

async function matchesMime(data, method) {
  if (method === 0) return decoder.decode(data) === MIME;
  // Limit both the DEFLATE input and output independently of claimed sizes.
  if (data.length > 128) return false;
  try {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text === MIME;
      if (text.length + value.length > MIME.length) {
        await reader.cancel();
        return false;
      }
      text += decoder.decode(value);
    }
  } catch {
    return false;
  }
}

export async function isHwpx(file) {
  if (file.size < 22 || file.size > 20 * 1024 * 1024) return false;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);

  // The end record can precede a ZIP comment of up to 65,535 bytes.
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 65535);
  while (end >= earliest && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < earliest || u32(end + 4) !== 0) return false;
  const entries = u16(end + 10);
  const directory = u32(end + 16);
  if (entries !== u16(end + 8) || entries > 8192 || directory + u32(end + 12) !== end) return false;

  const required = new Set(REQUIRED);
  const ranges = [];
  let cursor = directory, mime, mimeMethod;
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50 || u16(cursor + 34) !== 0) return false;
    const flags = u16(cursor + 8), method = u16(cursor + 10);
    const crc = u32(cursor + 16), packed = u32(cursor + 20), size = u32(cursor + 24);
    const nameLength = u16(cursor + 28), local = u32(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (!nameLength || nameEnd > end || (flags & 1) || ![0, 8].includes(method)
      || (method === 0 && packed !== size) || local + 30 > directory || u32(local) !== 0x04034b50
      || u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== nameLength) return false;

    const nameBytes = bytes.subarray(cursor + 46, nameEnd);
    const start = local + 30 + nameLength + u16(local + 28);
    let next = start + packed;
    if (next > directory || !nameBytes.every((b, j) => b === bytes[local + 30 + j])) return false;
    // Streaming ZIP writers put the CRC and sizes after the data instead of in the local header.
    let sizes = local + 14;
    if (flags & 8) {
      sizes = next + (u32(next) === 0x08074b50 ? 4 : 0);
      next = sizes + 12;
    }
    if (next > directory || u32(sizes) !== crc || u32(sizes + 4) !== packed || u32(sizes + 8) !== size) return false;
    ranges.push([local, next]);

    const name = decoder.decode(nameBytes);
    if (REQUIRED.includes(name) && (!required.delete(name) || !size || !packed)) return false;
    if (name === 'mimetype') {
      if (size !== MIME.length || crc !== MIME_CRC32) return false;
      mime = bytes.subarray(start, start + packed);
      mimeMethod = method;
    }
    cursor = nameEnd + u16(cursor + 30) + u16(cursor + 32);
  }
  if (cursor !== end || required.size) return false;
  ranges.sort((a, b) => a[0] - b[0]);
  if (ranges[0][0] !== 0 || ranges.some(([start], i) => i && start < ranges[i - 1][1])) return false;
  return matchesMime(mime, mimeMethod);
}
