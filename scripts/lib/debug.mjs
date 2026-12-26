let enabled = false

export function setDebug(value) {
  enabled = value === true
}

export function debugEnabled() {
  return enabled
}

function compact(value) {
  if (value === undefined) {
    return ''
  }
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > 1200 ? `${text.slice(0, 1200)}…` : text
  } catch {
    return String(value)
  }
}

export function debug(scope, message, data) {
  if (!enabled) {
    return
  }
  const extra = data === undefined ? '' : ` ${compact(data)}`
  process.stderr.write(`[debug ${new Date().toISOString()}] ${scope}: ${message}${extra}\n`)
}
