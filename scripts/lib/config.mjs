import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir, writeJsonFile } from './fs-utils.mjs'

export function configPath(root) {
  return join(stateDir(root), 'config.json')
}

export function loadSkillConfig(root) {
  const file = configPath(root)
  if (!existsSync(file)) {
    return {}
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveSkillConfig(root, config) {
  writeJsonFile(configPath(root), config)
}
