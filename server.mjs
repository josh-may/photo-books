import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

import { gate } from './auth.mjs'
import { handleStorage } from './storage.mjs'

const origin = process.env.PUBLIC_ORIGIN
if (origin && (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin)) {
  throw new Error('PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash')
}
const authorize = origin && gate(process.env.AUTH_FILE || new URL('.auth.json', import.meta.url))
const port = Number(process.env.PORT || 3000)
const files = new Map([['/', 'index.html'], ['/photos.js', 'photos.js']])
files.set('/exifr.js', 'vendor/exifr.js')
files.set('/book', 'book.html')

createServer(async (req, res) => {
  const hosts = origin ? [new URL(origin).host] : ['localhost:' + port, '127.0.0.1:' + port]
  if (!hosts.includes(req.headers.host)) {
    return res.writeHead(403).end()
  }
  const path = req.url.split('?')[0]
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  if (req.headers.origin && !['GET','HEAD'].includes(req.method) &&
      req.headers.origin !== (origin || 'http://' + req.headers.host)) {
    return res.writeHead(403).end()
  }
  try {
    if (origin && !await authorize(req,res,path)) return
    if (await handleStorage(req,res)) return
  } catch (error) {
    console.error('Request failed',error.code || error.name)
    if (!res.headersSent) res.writeHead(500)
    return res.end()
  }
  if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end()
  const file = files.get(path)
  if (!file) return res.writeHead(404).end()
  try {
    const data = await readFile(new URL(file, import.meta.url))
    const type = file.endsWith('.js') ? 'text/javascript' : 'text/html'
    res.writeHead(200, {'Content-Type': type})
    res.end(data)
  } catch {
    res.writeHead(404).end()
  }
}).listen(port, '127.0.0.1', () => console.log('http://localhost:' + port))
