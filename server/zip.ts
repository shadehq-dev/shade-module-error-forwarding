import { crc32 } from 'node:zlib'

/*
 * A ZIP archive with its files stored as they are (no compression): what an error server's release bundle is (plan
 * ER2). Written here because Node has no ZIP writer and the format needs only CRC-32 (node:zlib) and fixed headers;
 * the whole archive is gzipped when it is sent anyway.
 */

/** At most this many bytes in all: ZIP's 32-bit sizes and offsets, with room to spare. */
export const MAX_ZIP_BYTES = 0x7fff_ffff

export interface ZipEntry {
  /** The path inside the archive, with `/`. */
  name: string
  data: Uint8Array
}

/** The archive of `entries`, stored, with a fixed date (the same files give the same bytes, so the same checksum). */
export function zipStored(entries: readonly ZipEntry[]): Buffer {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.from(entry.data)
    const crc = crc32(data)
    // Version 2.0, flag 0x0800 (UTF-8 names), method 0 (stored), 1 January 1980 at midnight.
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x0800, 6)
    head.writeUInt16LE(0, 8)
    head.writeUInt16LE(0, 10)
    head.writeUInt16LE(0x21, 12)
    head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(name.length, 26)
    head.writeUInt16LE(0, 28)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(20, 4)
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(0, 10)
    record.writeUInt16LE(0, 12)
    record.writeUInt16LE(0x21, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(data.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt32LE(offset, 42)
    local.push(head, name, data)
    central.push(record, name)
    offset += head.length + name.length + data.length
    if (offset > MAX_ZIP_BYTES) throw new Error('the archive is too large')
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}
