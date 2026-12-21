import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z', 'base64')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHQsAAAAASUVORK5CYII=', 'base64')

function bookForm(options = {}) {
  const form = new FormData()
  form.append('name', options.name ?? 'My summer')
  form.append('year', options.year ?? '2026')
  form.append('color', options.color ?? '#8a4935')
  for (const [name, data, type] of options.photos ?? [['Summer.jpg', jpeg, 'image/jpeg']]) {
    form.append('photos', new Blob([data], { type }), name)
  }
  return form
}

async function startServer(handleStorage) {
  const server = createServer(async (req, res) => {
    if (!await handleStorage(req, res)) res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

test('persistent photo books API', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'photo-storage-test-'))
  process.env.DATA_DIR = dataDir
  const { handleStorage } = await import('./storage.mjs?first')
  let server = await startServer(handleStorage)
  t.after(async () => {
    await server.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  const headers = { 'X-Photos': '1' }
  function post(form, requestHeaders = headers) {
    return fetch(server.url + '/api/books', { method: 'POST', headers: requestHeaders, body: form })
  }
  async function list() {
    const response = await fetch(server.url + '/api/books')
    assert.equal(response.status, 200)
    return response.json()
  }

  await t.test('starts empty and requires mutation header', async () => {
    assert.deepEqual(await list(), [])
    assert.equal((await post(bookForm(), {})).status, 403)
    assert.deepEqual(await list(), [])
  })

  await t.test('validates fields, file types and declared request length', async () => {
    for (const options of [
      { name: '  ' }, { year: '0' }, { year: '2026.5' }, { color: 'url(example)' },
      { photos: [['bad.jpg', 'not a photo', 'image/jpeg']] },
      { photos: [['fine.jpg', jpeg, 'image/jpeg'], ['bad.png', '<html/>', 'image/png']] },
      { photos: [['bad.svg', '<svg/>', 'image/svg+xml']] },
      { photos: [['wrong.png', jpeg, 'image/png']] }
    ]) {
      const response = await post(bookForm(options))
      assert.equal(response.status, 400)
      assert.equal(typeof (await response.json()).error, 'string')
    }
    const duplicate = bookForm()
    duplicate.append('year', '2025')
    assert.equal((await post(duplicate)).status, 400)
    const oversized = await new Promise((resolve, reject) => {
      const req = request(server.url + '/api/books', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'multipart/form-data; boundary=test', 'Content-Length': String(100 * 1024 * 1024 + 1) }
      }, response => {
        response.resume()
        response.on('end', () => resolve(response.statusCode))
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(oversized, 413)
    assert.deepEqual(await list(), [])
    assert.deepEqual(await readdir(dataDir), [])
  })

  await t.test('creates an empty book and uses the first upload year', async () => {
    const form = bookForm({ photos: [] })
    form.delete('year')
    const empty = await (await post(form)).json()
    assert.equal(empty.year, new Date().getFullYear())
    assert.deepEqual(empty.images, [])
    const url = server.url + '/api/books/' + empty.id
    for (const year of [2018, 2020]) {
      const result = await fetch(url, { method: 'POST', headers, body: bookForm({ year }) })
      assert.equal((await result.json()).year, 2018)
    }
    const [saved] = await list()
    const patch = (body, h = headers) => fetch(url, { method: 'PATCH', headers: h, body })
    assert.equal((await patch('test', {})).status, 403)
    for (const bad of ['  ', 'a'.repeat(71), 'a\nb']) assert.equal((await patch(bad)).status, 400)
    assert.equal((await patch('  New title 🎄  ')).status, 200)
    assert.deepEqual(await list(), [{ ...saved, name: 'New title 🎄' }])
    assert.equal(saved.images.length, 2)
    assert.notEqual(saved.images[0].src, saved.images[1].src)
    await fetch(url, { method: 'DELETE', headers })
  })

  let first, second
  await t.test('stores ordered books and serves photo bytes', async () => {
    const response = await post(bookForm({ photos: [['Summer.jpg', jpeg, 'image/jpeg'], ['Garden.png', png, 'image/png']] }))
    assert.equal(response.status, 201)
    first = await response.json()
    assert.equal(first.name, 'My summer')
    assert.equal(first.year, 2026)
    assert.equal(first.color, '#8a4935')
    assert.deepEqual(first.images.map(image => image.title), ['Summer', 'Garden'])
    const next = await post(bookForm({ name: 'A new book', year: '2024' }))
    assert.equal(next.status, 201)
    second = await next.json()
    assert.deepEqual(await list(), [first, second])
    for (const [index, [data, type]] of [[jpeg, 'image/jpeg'], [png, 'image/png']].entries()) {
      const image = await fetch(server.url + first.images[index].src)
      assert.equal(image.status, 200)
      assert.equal(image.headers.get('content-type'), type)
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), data)
    }
    const head = await fetch(server.url + first.images[0].src, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(Number(head.headers.get('content-length')), jpeg.length)
    for (const path of ['/uploads/' + first.id + '/book.json', '/uploads/' + first.id + '/%2e%2e%2fbook.json']) {
      assert.equal((await fetch(server.url + path)).status, 404)
    }
  })

  await t.test('retains books after reloading storage and removes files on deletion', async () => {
    await server.close()
    const { handleStorage: newStorage } = await import('./storage.mjs?second')
    server = await startServer(newStorage)
    assert.deepEqual(await list(), [first, second])
    const path = server.url + '/api/books/' + first.id
    assert.equal((await fetch(path, { method: 'DELETE' })).status, 403)
    assert.equal((await fetch(path, { method: 'DELETE', headers })).status, 204)
    assert.equal((await fetch(path, { method: 'DELETE', headers })).status, 404)
    assert.equal((await fetch(server.url + first.images[0].src)).status, 404)
    assert.deepEqual(await list(), [second])
    assert.deepEqual(await readdir(dataDir), [second.id])
  })
})
