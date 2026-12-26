#!/usr/bin/env node
// 从相邻的私仓 deep9999-core 的 TypeScript 源码打包一个可被裸 Node 导入的 ESM 单文件，
// 供 scan / search 复用 core 的分级压缩（buildKeywordScan）。
// 直接使用未混淆的 src/*.ts，避免把混淆 dist 带进发布包而触发安全扫描误报；
// core 源码使用无扩展名的相对导入与 @shared/* 别名，必须经 bundler 合并。
// 用法：node scripts/build-core-vendor.mjs
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const SKILL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROJECT_ROOT = resolve(SKILL_ROOT, '..')
const coreRoot = resolve(process.env.DEEP9999_CORE_ROOT || join(PROJECT_ROOT, 'deep9999-core'))
const sharedDir = resolve(process.env.DEEP9999_SHARED_DIR || join(PROJECT_ROOT, 'deep9999', 'packages', 'shared'))
const desktopRoot = resolve(process.env.DEEP9999_DESKTOP_ROOT || join(PROJECT_ROOT, 'deep9999', 'desktop'))
const outFile = join(SKILL_ROOT, 'scripts', 'vendor', 'deep9999-core', 'core.mjs')

function fail(message) {
  process.stderr.write(`错误：${message}\n`)
  process.exit(1)
}

for (const file of ['context-scanner.ts', 'project.ts', 'outline-tree-sitter.ts']) {
  if (!existsSync(join(coreRoot, 'src', file))) {
    fail(`找不到 core 源码：${join(coreRoot, 'src', file)}`)
  }
}
if (!existsSync(join(sharedDir, 'scan-policy.ts'))) {
  fail(`找不到 shared 源码：${sharedDir}`)
}

const esbuildPath = process.env.DEEP9999_ESBUILD || join(desktopRoot, 'node_modules', 'esbuild')
let esbuild
try {
  esbuild = createRequire(import.meta.url)(esbuildPath)
} catch (error) {
  fail(`无法加载 esbuild（${esbuildPath}）：${error.message}`)
}

const entry = [
  "export { buildKeywordScan, renderLocateReport } from './src/context-scanner.ts'",
  "export { expandRangesToWholeSymbols } from './src/symbol-tree.ts'",
  "export { configureOutlineTreeSitter } from './src/outline-tree-sitter.ts'",
  "export { projectService } from './src/project.ts'"
].join('\n')

// skill 只使用 core 的扫描/项目服务；剥离 shared/defaults 中与扫描无关的封存提示词，
// 避免把 base64/XOR 封存逻辑和密文提示词带进 vendor 触发安全扫描误报。
const stripSealedPromptsPlugin = {
  name: 'strip-sealed-prompts',
  setup(build) {
    build.onLoad({ filter: /packages[\\/]shared[\\/]defaults\.ts$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8')
      const contents = source.replace(/unseal\(\s*['"]sealed:v1:[^'"]*['"]\s*\)/g, "''")
      return { contents, loader: 'ts' }
    })
  }
}

mkdirSync(dirname(outFile), { recursive: true })
await esbuild.build({
  plugins: [stripSealedPromptsPlugin],
  stdin: {
    contents: entry,
    resolveDir: coreRoot,
    loader: 'ts',
    sourcefile: 'deep9999-core-vendor-entry.ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile: outFile,
  alias: { '@shared': sharedDir },
  packages: 'external',
  // 技能包没有 typescript 依赖；core 内部按需加载失败会自动回退，不能把编译器打进 vendor。
  external: ['typescript'],
  banner: {
    js: '/* Generated from @deep9999/core TypeScript source (MIT). Rebuild: node scripts/build-core-vendor.mjs */'
  },
  logLevel: 'warning'
})
process.stdout.write(`已生成：${outFile}\n`)
