import { randomBytes, scryptSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
const password = readFileSync(0,'utf8').replace(/\r?\n$/, '')
if (!password) throw new Error('Missing password')
const salt = randomBytes(16).toString('hex')
console.log(JSON.stringify({salt, hash:scryptSync(password,salt,32).toString('hex'), key:randomBytes(32).toString('hex')}))
