const BOOLEAN_OPTIONS = new Set([
  'debug',
  'help',
  'version',
  'outline',
  'skeleton',
  'whole',
  'chain',
  'fresh',
  'regex',
  'caseSensitive',
  'includeIgnored',
  'dryRun',
  'confirmDownload',
  'noDownload',
  'noFiltersWrite',
  'noRunLog',
  'refreshFilters',
  'force',
  'yes',
  'json',
  'includeBody',
  'verify',
  'skillhub',
  'hooksOnly',
  'noHooks',
  'verbose'
])

const SHORT_ALIASES = {
  '-h': '--help',
  '-d': '--debug'
}

const OPTION_ALIASES = {
  file: 'path'
}

const MULTI_VALUE_OPTIONS = new Set(['header', 'urls', 'paths', 'path', 'line'])

function toCamel(name) {
  return name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
}

export function parseCli(argv) {
  const args = argv.map((item) => SHORT_ALIASES[item] ?? item)
  const options = {}
  const positional = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    let key
    let value
    const eq = arg.indexOf('=')
    if (eq >= 0) {
      key = arg.slice(2, eq)
      value = arg.slice(eq + 1)
    } else {
      key = arg.slice(2)
    }
    const camel = toCamel(OPTION_ALIASES[key] ?? key)
    if (value === undefined) {
      if (BOOLEAN_OPTIONS.has(camel)) {
        const next = args[index + 1]
        if (next === 'true' || next === 'false') {
          value = next === 'true'
          index++
        } else {
          value = true
        }
      } else {
        const next = args[index + 1]
        if (next === undefined || next.startsWith('--')) {
          value = true
        } else {
          value = next
          index++
        }
      }
    }
    if (MULTI_VALUE_OPTIONS.has(camel) && options[camel] !== undefined) {
      options[camel] = Array.isArray(options[camel]) ? [...options[camel], value] : [options[camel], value]
    } else {
      options[camel] = value
    }
  }
  return { command: positional[0] ?? null, positional: positional.slice(1), options }
}

export function optString(options, key, fallback) {
  const raw = options[key]
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw
  if (value === undefined) {
    return fallback
  }
  if (value === true) {
    throw new Error(`参数 --${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} 需要一个值`)
  }
  return String(value)
}

export function optNumber(options, key, fallback, { min, max } = {}) {
  const raw = options[key]
  if (raw === undefined) {
    return fallback
  }
  if (raw === true) {
    throw new Error(`参数 --${key} 需要一个数字`)
  }
  const value = Number(raw)
  if (!Number.isFinite(value)) {
    throw new Error(`参数 --${key} 不是合法数字：${raw}`)
  }
  const rounded = Math.trunc(value)
  if (min !== undefined && rounded < min) {
    throw new Error(`参数 --${key} 不能小于 ${min}`)
  }
  if (max !== undefined && rounded > max) {
    throw new Error(`参数 --${key} 不能大于 ${max}`)
  }
  return rounded
}

export function optBool(options, key, fallback = false) {
  const raw = options[key]
  if (raw === undefined) {
    return fallback
  }
  return raw === true || raw === 'true' || raw === '1'
}

export function parseKeywordsInput(raw) {
  if (raw === undefined || raw === true || raw === null) {
    return []
  }
  let items
  const text = String(raw).trim()
  if (!text) {
    return []
  }
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      if (!Array.isArray(parsed)) {
        throw new Error('关键词数组格式不正确')
      }
      items = parsed
    } catch (error) {
      throw new Error(`关键词 JSON 解析失败：${error.message}`)
    }
  } else {
    items = text.split(/[,，\n]/)
  }
  const cleaned = []
  for (const item of items) {
    if (typeof item !== 'string') {
      throw new Error('关键词必须是字符串')
    }
    const value = item.trim()
    if (value && !cleaned.includes(value)) {
      cleaned.push(value)
    }
  }
  if (cleaned.length === 0) {
    throw new Error('关键词不能为空')
  }

  return cleaned
}
