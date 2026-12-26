import { join } from 'node:path'
import { debug } from './debug.mjs'
import { ensureDir, readJsonFile, stateDir, writeJsonFile } from './fs-utils.mjs'

/** 环境变量标志：默认关闭读取台账；设为 1/true/on/yes 时开启。 */
export const READ_LEDGER_ENV = 'DEEP9999_SKILL_READ_LEDGER'

export function isReadLedgerEnabled() {
  const flag = String(process.env[READ_LEDGER_ENV] ?? '').trim().toLowerCase()
  return ['1', 'true', 'on', 'yes'].includes(flag)
}

function ledgerPath(root) {
  return join(stateDir(root), 'read-ledger.json')
}

export function loadLedger(root) {
  if (!isReadLedgerEnabled()) {
    return { version: 1, files: {} }
  }
  const raw = readJsonFile(ledgerPath(root), null)
  if (raw && raw.version === 1 && raw.files && typeof raw.files === 'object') {
    return raw
  }
  return { version: 1, files: {} }
}

export function saveLedger(root, ledger) {
  if (!isReadLedgerEnabled()) {
    return
  }
  ensureDir(stateDir(root))
  writeJsonFile(ledgerPath(root), ledger)
}

export function getLedgerEntry(ledger, relPath) {
  return ledger.files[relPath] ?? null
}

export function resetLedgerEntryIfChanged(ledger, relPath, hash) {
  const entry = ledger.files[relPath]
  if (entry && entry.hash !== hash) {
    delete ledger.files[relPath]
    debug('read', 'ledger stale hash, reset entry', { path: relPath })
    return null
  }
  return entry ?? null
}

export function invalidateLedgerEntry(root, relPath) {
  if (!isReadLedgerEnabled()) {
    return
  }
  const ledger = loadLedger(root)
  if (ledger.files[relPath]) {
    delete ledger.files[relPath]
    saveLedger(root, ledger)
    debug('read', 'ledger entry invalidated', { path: relPath })
  }
}
