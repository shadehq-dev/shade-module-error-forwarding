import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { zipStored } from '../../server/zip.ts'

/** The entries of a stored ZIP, read through its central directory as an unzipper does. */
function readZip(zip: Buffer): { name: string, data: string }[] {
  const end = zip.length - 22
  expect(zip.readUInt32LE(end)).toBe(0x06054b50)
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  const entries: { name: string, data: string }[] = []
  for (let index = 0; index < count; index++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50)
    const crc = zip.readUInt32LE(at + 16)
    const size = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const offset = zip.readUInt32LE(at + 42)
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    expect(zip.readUInt32LE(offset)).toBe(0x04034b50)
    const start = offset + 30 + zip.readUInt16LE(offset + 26)
    const data = zip.subarray(start, start + size)
    expect(crc32(data)).toBe(crc)
    entries.push({ name, data: data.toString('utf8') })
    at += 46 + nameLength
  }
  return entries
}

describe('the stored ZIP of a release bundle (plan ER2)', () => {
  it('holds each file as it is, findable through its central directory', () => {
    const zip = zipStored([
      { name: 'manifest.json', data: Buffer.from('{"files":{}}') },
      { name: 'files/_/_/_astro/ä.js', data: Buffer.from('console.log(1)') }
    ])
    expect(readZip(zip)).toEqual([
      { name: 'manifest.json', data: '{"files":{}}' },
      { name: 'files/_/_/_astro/ä.js', data: 'console.log(1)' }
    ])
  })

  it('gives the same bytes for the same files, so the same checksum', () => {
    const files = [{ name: 'a', data: Buffer.from('x') }]
    expect(zipStored(files).equals(zipStored(files))).toBe(true)
    expect(readZip(zipStored([]))).toEqual([])
  })
})
