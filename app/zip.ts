// Just enough of the .zip format for backups (app/backup.ts): writing files
// as they are, and reading them back with every file checked against its
// checksum. Photos are already compressed, so a backup stores them without
// compressing again. That keeps the writer small and dependency-free, and
// the .zip still opens anywhere: Finder, Files on a phone, Windows.
//
// The reader also takes compressed ("deflated") files, so a backup that's
// been unzipped and zipped up again on a computer still restores.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const END_OF_DIRECTORY = 0x06054b50
const UTF8_NAMES = 0x0800
const LIMIT = 0xffffffff

// Zip times are local wall-clock time, to the even second, from 1980.
function dosDateTime(when: Date) {
  const year = Math.min(2107, Math.max(1980, when.getFullYear()))
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
  }
}

export type ZipInput = { name: string; data: Blob }

/** A .zip of `files`, stored as they are. Each file is read once for its checksum. */
export async function makeZip(files: ZipInput[], when = new Date()): Promise<Blob> {
  if (files.length >= 0xffff) throw new Error("Too many files for one .zip")
  const { time, date } = dosDateTime(when)
  const encoder = new TextEncoder()
  const body: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0
  let directorySize = 0
  for (const file of files) {
    const name = encoder.encode(file.name)
    const crc = crc32(new Uint8Array(await file.data.arrayBuffer()))
    const size = file.data.size
    if (size >= LIMIT || offset + 30 + name.length + size >= LIMIT) {
      throw new Error("Too much for one .zip")
    }

    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, LOCAL_HEADER, true)
    local.setUint16(4, 20, true) // version needed: 2.0
    local.setUint16(6, UTF8_NAMES, true)
    local.setUint16(8, 0, true) // stored
    local.setUint16(10, time, true)
    local.setUint16(12, date, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, size, true)
    local.setUint32(22, size, true)
    local.setUint16(26, name.length, true)
    local.setUint16(28, 0, true)
    // The file itself goes in as the Blob it came as, not as the bytes read
    // for its checksum, so the browser needn't hold the whole backup in memory.
    body.push(local.buffer, name, file.data)

    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, CENTRAL_HEADER, true)
    entry.setUint16(4, 20, true) // made by
    entry.setUint16(6, 20, true) // version needed
    entry.setUint16(8, UTF8_NAMES, true)
    entry.setUint16(10, 0, true)
    entry.setUint16(12, time, true)
    entry.setUint16(14, date, true)
    entry.setUint32(16, crc, true)
    entry.setUint32(20, size, true)
    entry.setUint32(24, size, true)
    entry.setUint16(28, name.length, true)
    // extra field, comment, disk, internal and external attributes: all 0
    entry.setUint32(42, offset, true)
    directory.push(entry.buffer, name)

    offset += 30 + name.length + size
    directorySize += 46 + name.length
  }

  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, END_OF_DIRECTORY, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, directorySize, true)
  end.setUint32(16, offset, true)
  return new Blob([...body, ...directory, end.buffer], { type: "application/zip" })
}

/** The file isn't a .zip, or isn't one this reader understands. */
export class NotAZip extends Error {}

/** The .zip is there, but a file in it isn't what it should be. */
export class DamagedZip extends Error {}

export type ZipEntry = {
  name: string
  size: number
  /** The file's contents, checked against its checksum first. */
  read(type?: string): Promise<Blob>
}

/** Lists the files in a .zip. Nothing is read or checked until `read()`. */
export async function readZip(zip: Blob): Promise<Map<string, ZipEntry>> {
  const tailSize = Math.min(zip.size, 22 + 0xffff)
  const tail = new DataView(await zip.slice(zip.size - tailSize).arrayBuffer())
  let end = -1
  for (let i = tailSize - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === END_OF_DIRECTORY) {
      end = i
      break
    }
  }
  if (end < 0) throw new NotAZip("No .zip directory found")
  const count = tail.getUint16(end + 10, true)
  const directorySize = tail.getUint32(end + 12, true)
  const directoryOffset = tail.getUint32(end + 16, true)
  if (count === 0xffff || directoryOffset === LIMIT || directorySize === LIMIT) {
    throw new NotAZip("Zip64 isn't supported")
  }
  if (directoryOffset + directorySize > zip.size) throw new DamagedZip("The .zip is cut short")

  const directory = new DataView(
    await zip.slice(directoryOffset, directoryOffset + directorySize).arrayBuffer()
  )
  const decoder = new TextDecoder()
  const entries = new Map<string, ZipEntry>()
  let p = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > directory.byteLength || directory.getUint32(p, true) !== CENTRAL_HEADER) {
      throw new DamagedZip("The .zip directory is damaged")
    }
    const flags = directory.getUint16(p + 8, true)
    const method = directory.getUint16(p + 10, true)
    const crc = directory.getUint32(p + 16, true)
    const packedSize = directory.getUint32(p + 20, true)
    const size = directory.getUint32(p + 24, true)
    const nameLength = directory.getUint16(p + 28, true)
    const extraLength = directory.getUint16(p + 30, true)
    const commentLength = directory.getUint16(p + 32, true)
    const offset = directory.getUint32(p + 42, true)
    const name = decoder.decode(
      new Uint8Array(directory.buffer, directory.byteOffset + p + 46, nameLength)
    )
    p += 46 + nameLength + extraLength + commentLength

    entries.set(name, {
      name,
      size,
      async read(type = "") {
        if (flags & 1) throw new NotAZip(`${name} is encrypted`)
        const header = new DataView(await zip.slice(offset, offset + 30).arrayBuffer())
        if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_HEADER) {
          throw new DamagedZip(`${name} is damaged`)
        }
        const start = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
        const packed = zip.slice(start, start + packedSize)
        if (packed.size !== packedSize) throw new DamagedZip(`${name} is cut short`)
        let data: Blob
        if (method === 0) data = packed
        else if (method === 8) {
          try {
            data = await new Response(
              packed.stream().pipeThrough(new DecompressionStream("deflate-raw"))
            ).blob()
          } catch {
            throw new DamagedZip(`${name} is damaged`)
          }
        } else throw new NotAZip(`${name} uses a compression this app can't read`)
        const bytes = new Uint8Array(await data.arrayBuffer())
        if (bytes.length !== size || crc32(bytes) !== crc) throw new DamagedZip(`${name} is damaged`)
        return method === 0 ? data.slice(0, data.size, type) : new Blob([bytes], { type })
      },
    })
  }
  return entries
}
