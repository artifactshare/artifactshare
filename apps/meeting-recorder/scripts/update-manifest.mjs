import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'

const MINISIGN_ALGORITHM_BYTES = 2
const MINISIGN_KEY_ID_BYTES = 8

const [version, target, url, file] = process.argv.slice(2)
if (!file)
  throw new Error('usage: update-manifest.mjs <version> <target> <url> <file>')

function minisignContent(base64Text) {
  const [, secondLine] = Buffer.from(base64Text, 'base64')
    .toString()
    .split('\n')
  return Buffer.from(secondLine, 'base64').subarray(
    MINISIGN_ALGORITHM_BYTES + MINISIGN_KEY_ID_BYTES,
  )
}

const settings = JSON.parse(
  readFileSync(
    new URL('../app/src-tauri/tauri.conf.json', import.meta.url),
    'utf8',
  ),
)
const keyOfInstalledApps = createPublicKey({
  key: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: minisignContent(settings.plugins.updater.pubkey).toString('base64url'),
  },
  format: 'jwk',
})
const signature = readFileSync(`${file}.sig`, 'utf8')
const digest = createHash('blake2b512').update(readFileSync(file)).digest()
if (!verify(null, digest, keyOfInstalledApps, minisignContent(signature)))
  throw new Error(`${file} is not signed with the key that installed apps know`)

console.log(
  JSON.stringify({ version, platforms: { [target]: { url, signature } } }),
)
