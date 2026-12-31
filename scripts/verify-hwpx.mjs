// Run offline with node scripts/verify-hwpx.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';

const source = await readFile(new URL('../site/public/legacy/hwpx.js', import.meta.url));
const { isHwpx } = await import('data:text/javascript;base64,' + source.toString('base64'));
const template = await readFile(new URL('../site/public/downloads/co-rnbd-2026-paper-template.hwpx', import.meta.url));
const check = bytes => isHwpx(new File([bytes], '투고 원고.hwpx', { type: 'application/octet-stream' }));
const mime = 'application/hwp+zip';
const contents = ['Contents/content.hpf', 'Contents/header.xml', 'Contents/section0.xml'];

// Small ZIP fixtures with the marker last, optional data descriptors, extra fields and comment.
function archive({ names = [...contents, 'mimetype'], marker = mime, compressed = false,
  descriptor = '', packedMarker } = {}) {
  const locals = [], directory = [];
  const extra = Buffer.from([0xfe, 0xca, 1, 0, 0]);
  let offset = 0;
  for (const name of names) {
    const filename = Buffer.from(name);
    const data = Buffer.from(name === 'mimetype' ? marker : '<xml/>');
    const packed = name === 'mimetype' && packedMarker ? packedMarker : compressed ? deflateRawSync(data) : data;
    const info = Buffer.alloc(12);
    info.writeUInt32LE(crc32(data));
    info.writeUInt32LE(packed.length, 4);
    info.writeUInt32LE(data.length, 8);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(descriptor ? 8 : 0, 6);
    header.writeUInt16LE(compressed ? 8 : 0, 8);
    if (!descriptor) info.copy(header, 14);
    header.writeUInt16LE(filename.length, 26);
    header.writeUInt16LE(extra.length, 28);
    const parts = [header, filename, extra, packed];
    if (descriptor === 'signed') parts.push(Buffer.from('504b0708', 'hex'));
    if (descriptor) parts.push(info);
    const local = Buffer.concat(parts);
    locals.push(local);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    header.copy(central, 6, 4);
    info.copy(central, 16);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename, extra);
    offset += local.length;
  }
  const records = Buffer.concat(directory);
  const comment = Buffer.from('test');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(records.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, records, end, comment]);
}

assert.equal(await check(template), true, 'conference template');
for (const compressed of [false, true]) {
  for (const descriptor of ['', 'signed', 'unsigned']) {
    assert.equal(await check(archive({ compressed, descriptor })), true, 'reordered ZIP with extra fields');
  }
}
assert.equal(await check(template.subarray(0, -1)), false, 'truncated ZIP');
assert.equal(await check(archive({ names: ['other.txt'] })), false, 'renamed ZIP');
assert.equal(await check(archive({ names: ['mimetype'] })), false, 'missing contents');
assert.equal(await check(archive({ names: [...contents, 'mimetype', 'mimetype'] })), false, 'duplicate marker');
assert.equal(await check(archive({ marker: 'application/xxx+zip' })), false, 'wrong MIME');
assert.equal(await check(archive({ compressed: true, packedMarker: Buffer.from([255]) })), false, 'invalid deflate');
const overflow = deflateRawSync(Buffer.alloc(32768));
assert.equal(await check(archive({ compressed: true, packedMarker: overflow })), false, 'false declared length');
const damaged = archive({ descriptor: 'signed' });
damaged[damaged.indexOf(Buffer.from('504b0708', 'hex')) + 4] ^= 1;
assert.equal(await check(damaged), false, 'descriptor mismatch');
for (const offset of [0, 14, 30, 38, template.length - 6]) {
  const copy = Buffer.from(template);
  copy[offset] ^= 1;
  assert.equal(await check(copy), false, 'corrupt header, name, marker or directory');
}
await assert.rejects(isHwpx({ size: 100, async arrayBuffer() { throw new Error('read failed'); } }), /read failed/);
console.log('HWPX template, ZIP variants, corrupt input and read error checks passed.');
