import { constants, deflateRawSync } from "node:zlib";

// A streaming ZIP writer for the data export. Each file's text arrives in chunks; each chunk is
// compressed on its own with a sync flush (so the chunks join into one valid deflate stream), and
// the file's CRC and sizes follow its data in a data descriptor. Memory use is one chunk at a
// time, whatever the size of the workspace. No ZIP64: the export stays far under 4 GB.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export type ZipFile = { name: string; chunks: AsyncIterable<string> | Iterable<string> };

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function header(size: number, fill: (v: DataView) => void): Uint8Array {
  const b = new Uint8Array(size);
  fill(new DataView(b.buffer));
  return b;
}

/** Yields the bytes of a ZIP archive holding the files, in order. */
export async function* zipStream(files: Iterable<ZipFile> | AsyncIterable<ZipFile>, now = new Date()): AsyncGenerator<Uint8Array> {
  const enc = new TextEncoder();
  const { time, date } = dosTime(now);
  const central: Uint8Array[] = [];
  let offset = 0;
  let count = 0;

  for await (const file of files) {
    const name = enc.encode(file.name);
    const start = offset;
    // Flags: bit 3 (sizes in the data descriptor), bit 11 (UTF-8 names). Method 8: deflate.
    const local = header(30 + name.length, (v) => {
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, 0x0808, true);
      v.setUint16(8, 8, true);
      v.setUint16(10, time, true);
      v.setUint16(12, date, true);
      v.setUint16(26, name.length, true);
    });
    local.set(name, 30);
    yield local;
    offset += local.length;

    let crc = 0;
    let size = 0;
    let compressed = 0;
    for await (const text of file.chunks) {
      if (!text) continue;
      const raw = enc.encode(text);
      crc = crc32(raw, crc);
      size += raw.length;
      const out = deflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH });
      compressed += out.length;
      yield out;
    }
    // The final, empty block.
    const end = deflateRawSync(new Uint8Array(0));
    compressed += end.length;
    yield end;
    offset += compressed;

    const descriptor = header(16, (v) => {
      v.setUint32(0, 0x08074b50, true);
      v.setUint32(4, crc, true);
      v.setUint32(8, compressed, true);
      v.setUint32(12, size, true);
    });
    yield descriptor;
    offset += 16;

    const entry = header(46 + name.length, (v) => {
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, 20, true);
      v.setUint16(6, 20, true);
      v.setUint16(8, 0x0808, true);
      v.setUint16(10, 8, true);
      v.setUint16(12, time, true);
      v.setUint16(14, date, true);
      v.setUint32(16, crc, true);
      v.setUint32(20, compressed, true);
      v.setUint32(24, size, true);
      v.setUint16(28, name.length, true);
      v.setUint32(42, start, true);
    });
    entry.set(name, 46);
    central.push(entry);
    count++;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const e of central) {
    yield e;
    centralSize += e.length;
  }
  yield header(22, (v) => {
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, count, true);
    v.setUint16(10, count, true);
    v.setUint32(12, centralSize, true);
    v.setUint32(16, centralStart, true);
  });
}
