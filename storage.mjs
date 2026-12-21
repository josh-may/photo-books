import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const dataDir = process.env.DATA_DIR || fileURLToPath(new URL('.data/', import.meta.url))
const uploadLimit = 100 * 1024 * 1024
const bookId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const imageName = /^[1-9][0-9]*\.(jpg|png|webp|avif)$/
const imageTypes = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif'
}

class InputError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function json(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(JSON.stringify(value))
}

async function readUpload(req) {
  if (Number(req.headers['content-length']) > uploadLimit) {
    req.resume()
    throw new InputError('Upload exceeds the 100 MiB limit.', 413)
  }
  const type = req.headers['content-type'] || ''
  if (!/^multipart\/form-data\s*;/i.test(type)) {
    req.resume()
    throw new InputError('Expected a multipart form.', 415)
  }
  async function* uploadChunks() {
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > uploadLimit) {
        req.resume()
        throw new InputError('Upload exceeds the 100 MiB limit.', 413)
      }
      yield chunk
    }
  }
  try {
    return await new Response(Readable.toWeb(Readable.from(uploadChunks())), {
      headers: { 'Content-Type': type }
    }).formData()
  } catch (error) {
    if (error instanceof InputError) throw error
    throw new InputError('Invalid multipart form.')
  }
}

function formField(form, key) {
  const values = form.getAll(key)
  if (values.length !== 1 || typeof values[0] !== 'string') {
    throw new InputError('Missing or invalid ' + key + '.')
  }
  return values[0].trim()
}

// Check the format's signature as well as the browser-supplied MIME type.
function imageExtension(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg'
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (data.length >= 16 && data.toString('latin1', 4, 8) === 'ftyp') {
    const boxLength = data.readUInt32BE(0)
    if (boxLength < 16 || boxLength > data.length) return undefined
    const isAvif = offset => ['avif', 'avis'].includes(data.toString('latin1', offset, offset + 4))
    if (isAvif(8)) return 'avif'
    for (let offset = 16; offset + 4 <= boxLength; offset += 4) {
      if (isAvif(offset)) return 'avif'
    }
  }
}

function validateName(name) {
  if (!name || name.length > 70 || /[\u0000-\u001f\u007f]/.test(name)) throw new InputError('Enter a book title of 1–70 characters.')
}

const editing = new Set()
async function renameBook(req, id) {
  req.setEncoding('utf8')
  let body = ''
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    body += chunk
    if (body.length > 512) {
      req.resume()
      throw new InputError('Title too long.', 413)
    }
  }
  const name = body.trim()
  validateName(name)
  if (editing.has(id)) throw new InputError('Book is busy. Try again.', 409)
  editing.add(id)
  const file = join(dataDir, id, 'book.json')
  const temp = file + '.tmp'
  try {
    const record = JSON.parse(await readFile(file, 'utf8'))
    record.book.name = name
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 })
    await rename(temp, file)
    return record.book
  } catch (error) {
    if (error.code === 'ENOENT') throw new InputError('Book not found.', 404)
    throw error
  } finally {
    editing.delete(id)
  }
}

async function saveBook(req, id) {
  const form = await readUpload(req)
  if (editing.has(id)) throw new InputError('Book is busy. Try again.', 409)
  if (id) editing.add(id)
  try {
    return await writeBook(form, id)
  } finally {
    editing.delete(id)
  }
}

async function writeBook(form, existingId) {
  const name = formField(form, 'name')
  const yearText = form.has('year') ? formField(form, 'year') : String(new Date().getFullYear())
  const year = Number(yearText)
  const color = formField(form, 'color')
  const photos = form.getAll('photos')
  validateName(name)
  if (!/^\d{1,4}$/.test(yearText) || year < 1 || year > 9999) throw new InputError('Enter a year between 1 and 9999.')
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new InputError('Invalid cover color.')
  if ((existingId && !photos.length) || photos.some(photo => !(photo instanceof File) || !photo.size)) {
    throw new InputError('Choose at least one photo.')
  }
  const id = existingId || randomUUID()
  let book = { id, name, year, color, images: [] }
  let createdAt = performance.timeOrigin + performance.now()
  if (existingId) {
    try {
      const record = JSON.parse(await readFile(join(dataDir, id, 'book.json'), 'utf8'))
      book = record.book
      createdAt = record.createdAt
      if (!book.images.length) book.year = year
    } catch (error) {
      if (error.code === 'ENOENT') throw new InputError('Book not found.', 404)
      throw error
    }
  }
  const offset = book.images.length
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const pending = await mkdtemp(join(dataDir, '.pending-'))
  try {
    for (const [index, photo] of photos.entries()) {
      const data = Buffer.from(await photo.arrayBuffer())
      const extension = imageExtension(data)
      if (!extension || photo.type !== imageTypes[extension]) {
        throw new InputError('Choose JPEG, PNG, WebP or AVIF photos.')
      }
      const file = (offset + index + 1) + '.' + extension
      const title = photo.name.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255)
      await writeFile(join(pending, file), data, { mode: 0o600 })
      book.images.push({ src: '/uploads/' + id + '/' + file, title: title || 'Photo ' + (index + 1) })
    }
    await writeFile(join(pending, 'book.json'), JSON.stringify({ createdAt, book }), { mode: 0o600 })
    if (existingId) {
      // Publish the new metadata only after all new photos are in place.
      for (const file of await readdir(pending)) {
        if (file !== 'book.json') await rename(join(pending, file), join(dataDir, id, file))
      }
      await rename(join(pending, 'book.json'), join(dataDir, id, 'book.json'))
    } else await rename(pending, join(dataDir, id))
  } finally {
    await rm(pending, { recursive: true, force: true })
  }
  return book
}

async function listBooks() {
  let entries
  try {
    entries = await readdir(dataDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const records = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !bookId.test(entry.name)) continue
    try {
      records.push(JSON.parse(await readFile(join(dataDir, entry.name, 'book.json'), 'utf8')))
    } catch (error) {
      // The book may have been removed while this request was listing it.
      if (error.code !== 'ENOENT') throw error
    }
  }
  records.sort((a, b) => a.createdAt - b.createdAt || a.book.id.localeCompare(b.book.id))
  return records.map(record => record.book)
}

async function deleteBook(id) {
  const removed = join(dataDir, '.removed-' + randomUUID())
  try {
    // Unpublish the entire book before deleting its individual files.
    await rename(join(dataDir, id), removed)
  } catch (error) {
    if (error.code === 'ENOENT') throw new InputError('Book not found.', 404)
    throw error
  }
  await rm(removed, { recursive: true, force: true })
}

async function getImage(req, res, id, file) {
  let handle
  try {
    handle = await open(join(dataDir, id, file), 'r')
    const stat = await handle.stat()
    if (!stat.isFile()) throw new InputError('Photo not found.', 404)
    res.writeHead(200, {
      'Content-Type': imageTypes[file.split('.').pop()],
      'Content-Length': stat.size,
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff'
    })
    if (req.method === 'HEAD') res.end()
    else await pipeline(handle.createReadStream(), res)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new InputError('Photo not found.', 404)
    throw error
  } finally {
    await handle?.close()
  }
}

export async function handleStorage(req, res) {
  const path = req.url.split('?')[0]
  const parts = path.split('/')
  const isBooks = path === '/api/books' || path.startsWith('/api/books/')
  const isUploads = path.startsWith('/uploads/')
  if (!isBooks && !isUploads) return false
  try {
    if (isUploads) {
      if (parts.length !== 4 || !bookId.test(parts[2]) || !imageName.test(parts[3])) throw new InputError('Photo not found.', 404)
      if (!['GET', 'HEAD'].includes(req.method)) throw new InputError('Method not allowed.', 405)
      await getImage(req, res, parts[2], parts[3])
    } else if (path === '/api/books' && req.method === 'GET') {
      json(res, 200, await listBooks())
    } else if ((path === '/api/books' || (parts.length === 4 && bookId.test(parts[3]))) && req.method === 'POST') {
      if (req.headers['x-photos'] !== '1') throw new InputError('Request forbidden.', 403)
      json(res, 201, await saveBook(req, parts[3]))
    } else if (parts.length === 4 && bookId.test(parts[3]) && req.method === 'PATCH') {
      if (req.headers['x-photos'] !== '1') throw new InputError('Request forbidden.', 403)
      json(res, 200, await renameBook(req, parts[3]))
    } else if (parts.length === 4 && bookId.test(parts[3]) && req.method === 'DELETE') {
      if (req.headers['x-photos'] !== '1') throw new InputError('Request forbidden.', 403)
      if (editing.has(parts[3])) throw new InputError('Book is busy. Try again.', 409)
      await deleteBook(parts[3])
      res.writeHead(204, { 'Cache-Control': 'private, no-store' }).end()
    } else {
      throw new InputError(parts.length > 3 ? 'Book not found.' : 'Method not allowed.', parts.length > 3 ? 404 : 405)
    }
  } catch (error) {
    if (res.headersSent) res.destroy()
    else if (error instanceof InputError) json(res, error.status, { error: error.message })
    else {
      console.error('Book storage error:', error)
      json(res, 500, { error: 'Unable to access book storage.' })
    }
  }
  return true
}
