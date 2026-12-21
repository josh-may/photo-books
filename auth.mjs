import { createHmac, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'

const login = readFileSync(new URL('login.html', import.meta.url),'utf8')
const cookie = '__Host-photos'
const age = 365 * 86400
const derive = promisify(scrypt)
export function gate(file) {
  const {salt, hash, key} = JSON.parse(readFileSync(file,'utf8'))
  const sign = value => createHmac('sha256', key).update(value).digest('hex')
  const equal = (a,b) => a.length === b.length && timingSafeEqual(a,b)
  let attempts = 0, reset = 0
  return async (req,res,path) => {
    const set = value => res.setHeader('Set-Cookie', cookie+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+(value ? age : 0))
    const renew = () => {
      const expiry = String(Date.now()+age*1000)
      set(expiry+'.'+sign(expiry))
    }
    const redirect = location => { res.writeHead(303,{Location:location}).end(); return false }
    const form = (status, message='') => {
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'}).end(login.replace('<!--message-->',message ? '<p role="alert">'+message+'</p>' : ''))
      return false
    }
    if (req.method === 'POST' && path === '/logout') {
      set('')
      return redirect('/')
    }
    const [,expiry,mac] = req.headers.cookie?.match(/(?:^|;\s*)__Host-photos=(\d+)\.([a-f0-9]{64})(?:;|$)/) || []
    if (expiry > Date.now() && equal(Buffer.from(mac),Buffer.from(sign(expiry)))) {
      if (req.headers['sec-fetch-dest'] === 'document') renew()
      return true
    }
    if (path.startsWith('/api/') || path.startsWith('/uploads/') || path.includes('.')) {
      res.writeHead(401,{'Content-Type':'application/json'}).end('{"error":"Sign in again."}')
      return false
    }
    if (req.method === 'GET' || req.method === 'HEAD') return form(200)
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/x-www-form-urlencoded') return form(403)
    if (Date.now() > reset) { attempts = 0; reset = Date.now()+60000 }
    if (++attempts > 10) return form(429,'Please try again in a minute.')
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 4096) return form(413)
    }
    const password = new URLSearchParams(body).get('password') || ''
    if (!equal(await derive(password,salt,32), Buffer.from(hash,'hex'))) return form(401,'Incorrect password.')
    renew()
    return redirect(path === '/book' ? '/book?id='+encodeURIComponent(new URL(req.url,'https://localhost').searchParams.get('id') || '') : '/')
  }
}
