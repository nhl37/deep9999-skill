/* Generated from @deep9999/core TypeScript source (MIT). Rebuild: node scripts/build-core-vendor.mjs */

// ../deep9999-core/src/context-scanner.ts
import { existsSync as existsSync9, statSync as statSync7 } from "node:fs";

// ../deep9999/packages/shared/tokens.ts
function estimateTokens(text) {
  let cjk = 0;
  let otherUnicode = 0;
  let ascii = 0;
  let lineBreaks = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 13312 && code <= 19903 || code >= 19968 && code <= 40959 || code >= 63744 && code <= 64255 || code >= 131072 && code <= 195103) {
      cjk++;
    } else if (code > 127) {
      otherUnicode++;
    } else if (char === "\n" || char === "\r") {
      lineBreaks++;
    } else {
      ascii++;
    }
  }
  return Math.ceil(cjk + otherUnicode + ascii / 4 + lineBreaks);
}

// ../deep9999/packages/shared/scan-policy.ts
var MAX_SCAN_KEYWORDS = 12;
var SCAN_TIER_RULES = {
  A: { tier: "A", linesPerHit: 5, maxTokensPerHit: 1e3, label: "\u6BCF\u5904 5 \u884C\uFF08\u5355\u5904 \u22641K token\uFF09" },
  B: { tier: "B", linesPerHit: 3, maxTokensPerHit: 500, label: "\u6BCF\u5904 3 \u884C\uFF08\u5355\u5904 \u22640.5K token\uFF09" },
  C: { tier: "C", linesPerHit: 1, maxTokensPerHit: 200, label: "\u6BCF\u5904 1 \u884C\uFF08\u5355\u5904 \u22640.2K token\uFF09" },
  D: { tier: "D", linesPerHit: 0, maxTokensPerHit: 0, label: "\u538B\u7F29\u5230\u603B\u884C\u6570 300 \u884C\u4EE5\u5185" }
};
function resolveScanTier(hitCount) {
  if (hitCount <= 30) {
    return SCAN_TIER_RULES.A;
  }
  if (hitCount <= 70) {
    return SCAN_TIER_RULES.B;
  }
  if (hitCount <= 200) {
    return SCAN_TIER_RULES.C;
  }
  return SCAN_TIER_RULES.D;
}
function resolveLocateTier(hitCount) {
  return hitCount <= 200 ? SCAN_TIER_RULES.C : SCAN_TIER_RULES.D;
}
var SCAN_DENSE_HIT_MAX = 100;
var SCAN_DENSE_SMALL_FILES = 10;
var SCAN_DENSE_MEDIUM_FILES = 30;
var SCAN_DENSE_MIN_HITS = 3;
function isDenseDistribution(hitCount, fileCount) {
  if (hitCount > 30 && hitCount <= SCAN_DENSE_HIT_MAX) {
    return fileCount < SCAN_DENSE_SMALL_FILES;
  }
  if (hitCount > SCAN_DENSE_HIT_MAX) {
    return fileCount < SCAN_DENSE_MEDIUM_FILES;
  }
  return false;
}
var SCAN_CLUSTER_MIN_RATIO = 0.12;
var SCAN_CLUSTER_MIN_HITS = 6;
var SCAN_CLUSTER_MAX_FILES = 3;
var SCAN_CLUSTER_MAX_FILE_RATIO = 0.4;
function splitHitsByDistribution(locations) {
  const byPath = /* @__PURE__ */ new Map();
  for (const loc of locations) {
    const list = byPath.get(loc.path);
    if (list) {
      list.push(loc);
    } else {
      byPath.set(loc.path, [loc]);
    }
  }
  const total = locations.length;
  const fileCount = byPath.size;
  const unchanged = {
    detached: false,
    denseMode: false,
    clustered: [],
    scattered: locations,
    fileCount,
    top1Ratio: 0,
    top3Ratio: 0
  };
  if (total === 0) {
    return unchanged;
  }
  if (total <= 200) {
    return unchanged;
  }
  const ranked = [...byPath.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
  );
  const top1Ratio = ranked[0][1].length / total;
  const top3Ratio = ranked.slice(0, 3).reduce((sum, item) => sum + item[1].length, 0) / total;
  const denseMode = isDenseDistribution(total, fileCount);
  const minHits = denseMode ? SCAN_DENSE_MIN_HITS : Math.max(SCAN_CLUSTER_MIN_HITS, Math.ceil(total * SCAN_CLUSTER_MIN_RATIO));
  const maxFiles = denseMode ? fileCount : Math.max(1, Math.min(SCAN_CLUSTER_MAX_FILES, Math.floor(fileCount * SCAN_CLUSTER_MAX_FILE_RATIO)));
  const clusterPaths = /* @__PURE__ */ new Set();
  const clustered = [];
  for (const [path, list] of ranked) {
    if (clustered.length >= maxFiles || list.length < minHits) {
      break;
    }
    const keywords = /* @__PURE__ */ new Set();
    for (const loc of list) {
      for (const query of loc.queries ?? []) {
        keywords.add(query.toLowerCase());
      }
    }
    clusterPaths.add(path);
    clustered.push({
      path,
      hits: list.length,
      keywords: [...keywords],
      lines: [...new Set(list.map((item) => item.line))].sort((a, b) => a - b)
    });
  }
  if (clustered.length === 0) {
    return { ...unchanged, top1Ratio, top3Ratio };
  }
  const scattered = locations.filter((loc) => !clusterPaths.has(loc.path));
  return { detached: true, denseMode, clustered, scattered, fileCount, top1Ratio, top3Ratio };
}

// ../deep9999-core/src/call-chain.ts
import { basename, isAbsolute, relative } from "node:path";

// ../deep9999-core/src/debug-log.ts
var MAX_CHARS = 4e5;
function timestamp() {
  const now = /* @__PURE__ */ new Date();
  const pad = (value, length = 2) => String(value).padStart(length, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(
    now.getMilliseconds(),
    3
  )}`;
}
var DebugLog = class {
  buffer = "";
  sink = null;
  verboseSse = false;
  setSink(sink) {
    this.sink = sink;
  }
  setVerboseSse(verbose) {
    this.verboseSse = verbose;
  }
  isVerboseSse() {
    return this.verboseSse;
  }
  /**
   * 是否输出完整请求体。默认关闭：一次 20 轮的任务光请求体就有几十万字符，
   * 会把 400k 的环形缓冲挤满，真正有用的摘要行反而被冲掉。
   * 与 SSE 明细共用同一个"详细日志"开关。
   */
  isVerboseRequest() {
    return this.verboseSse;
  }
  info(message) {
    this.append(`[${timestamp()}] ${message}`);
  }
  error(message, error) {
    let line = message;
    if (error instanceof Error) {
      line += `: ${error.name}: ${error.message}`;
    } else if (error !== void 0) {
      line += `: ${String(error)}`;
    }
    this.append(`[${timestamp()}] ${line}`);
  }
  dump() {
    return this.buffer;
  }
  clear() {
    this.buffer = "";
  }
  append(line) {
    this.buffer += `${line}
`;
    if (this.buffer.length > MAX_CHARS) {
      this.buffer = this.buffer.slice(this.buffer.length - Math.floor(MAX_CHARS * 0.75));
      const newline = this.buffer.indexOf("\n");
      if (newline >= 0) {
        this.buffer = this.buffer.slice(newline + 1);
      }
    }
    try {
      this.sink?.(line);
    } catch {
    }
  }
};
var debugLog = new DebugLog();

// ../deep9999-core/src/code-index.ts
import { existsSync as existsSync3, readdirSync as readdirSync3, readFileSync as readFileSync3, statSync as statSync2 } from "node:fs";
import { createRequire } from "node:module";
import { join as join3 } from "node:path";

// ../deep9999-core/src/store.ts
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";
var dataDir = "";
var appDir = "";
var resDir = "";
function isRuntimeConfigured() {
  return Boolean(dataDir);
}
function resourcesPath() {
  return resDir;
}
function appPath() {
  if (!appDir) {
    throw new Error("core \u8FD0\u884C\u76EE\u5F55\u672A\u521D\u59CB\u5316\uFF08configureRuntime \u672A\u8C03\u7528\uFF09");
  }
  return appDir;
}
function userDataPath(...parts) {
  if (!dataDir) {
    throw new Error("core \u6570\u636E\u76EE\u5F55\u672A\u521D\u59CB\u5316\uFF08configureRuntime \u672A\u8C03\u7528\uFF09");
  }
  return join(dataDir, ...parts);
}
function projectDirName(root) {
  const name = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const safe = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 40);
  const key = createHash("sha256").update(root).digest("hex").slice(0, 8);
  return `${safe || "project"}-${key}`;
}
var NO_PROJECT_DIR = "_no-project";
function projectDataDir(root) {
  return userDataPath(root ? projectDirName(root) : NO_PROJECT_DIR);
}
function projectDataPath(root, ...parts) {
  return join(projectDataDir(root), ...parts);
}
function readJson(file, fallback) {
  try {
    if (!existsSync(file)) {
      return fallback;
    }
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeTextFile(file, text) {
  const dir = dirname(file);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const temp = `${file}.tmp`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, file);
}

// ../deep9999-core/src/parser-manager.ts
import { existsSync as existsSync2, mkdirSync as mkdirSync2, readdirSync as readdirSync2, readFileSync as readFileSync2, statSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
import { gunzipSync } from "node:zlib";
var GRAMMAR_PKG = "tree-sitter-wasms";
var GRAMMAR_VERSION = "0.1.13";
var GRAMMAR_PREFIX = "tree-sitter-";
var RUNTIME_FILE = "tree-sitter-runtime.wasm";
var DOWNLOAD_TIMEOUT_MS = 4e4;
var LANGUAGE_SPECS = [
  { id: "typescript", label: "TypeScript", extensions: [".ts", ".mts", ".cts"], sizeKB: 0, viaTypeScript: true },
  { id: "ets", label: "ArkTS", extensions: [".ets"], sizeKB: 0, viaTypeScript: true },
  { id: "tsx", label: "TSX", extensions: [".tsx"], sizeKB: 0, viaTypeScript: true },
  { id: "javascript", label: "JavaScript", extensions: [".js", ".jsx", ".mjs", ".cjs"], sizeKB: 0, viaTypeScript: true },
  { id: "java", label: "Java", extensions: [".java"], sizeKB: 420 },
  { id: "python", label: "Python", extensions: [".py", ".pyi"], sizeKB: 465 },
  { id: "go", label: "Go", extensions: [".go"], sizeKB: 230 },
  { id: "rust", label: "Rust", extensions: [".rs"], sizeKB: 800 },
  { id: "c", label: "C", extensions: [".c"], sizeKB: 774 },
  { id: "cpp", label: "C++", extensions: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx", ".ino"], sizeKB: 4554 },
  { id: "c_sharp", label: "C#", extensions: [".cs"], sizeKB: 3885 },
  { id: "kotlin", label: "Kotlin", extensions: [".kt", ".kts"], sizeKB: 3958 },
  { id: "swift", label: "Swift", extensions: [".swift"], sizeKB: 3074 },
  { id: "php", label: "PHP", extensions: [".php"], sizeKB: 794 },
  { id: "ruby", label: "Ruby", extensions: [".rb"], sizeKB: 2057 },
  { id: "scala", label: "Scala", extensions: [".scala", ".sc"], sizeKB: 210 },
  { id: "dart", label: "Dart", extensions: [".dart"], sizeKB: 962 },
  { id: "lua", label: "Lua", extensions: [".lua"], sizeKB: 43 },
  { id: "zig", label: "Zig", extensions: [".zig"], sizeKB: 675 },
  { id: "objc", label: "Objective-C", extensions: [".m", ".mm"], sizeKB: 7528 },
  { id: "ocaml", label: "OCaml", extensions: [".ml", ".mli"], sizeKB: 4900 },
  { id: "elixir", label: "Elixir", extensions: [".ex", ".exs"], sizeKB: 1580 },
  { id: "elm", label: "Elm", extensions: [".elm"], sizeKB: 145 },
  { id: "solidity", label: "Solidity", extensions: [".sol"], sizeKB: 414 },
  { id: "rescript", label: "ReScript", extensions: [".res", ".resi"], sizeKB: 662 },
  { id: "bash", label: "Shell", extensions: [".sh", ".bash", ".zsh"], sizeKB: 1367 },
  { id: "elisp", label: "Emacs Lisp", extensions: [".el"], sizeKB: 52 }
];
var EXT_TO_SPEC = /* @__PURE__ */ new Map();
for (const spec of LANGUAGE_SPECS) {
  for (const ext of spec.extensions) {
    EXT_TO_SPEC.set(ext, spec);
  }
}
function specForFile(file) {
  const dot = file.lastIndexOf(".");
  if (dot < 0) {
    return null;
  }
  return EXT_TO_SPEC.get(file.slice(dot).toLowerCase()) ?? null;
}
function parserDir() {
  const dir = userDataPath("parsers");
  if (!existsSync2(dir)) {
    mkdirSync2(dir, { recursive: true });
  }
  return dir;
}
function grammarFileName(spec) {
  return `${GRAMMAR_PREFIX}${spec.id}.wasm`;
}
function wasmPath(spec) {
  return join2(parserDir(), grammarFileName(spec));
}
function bundledWasmPath(spec) {
  const res = resourcesPath();
  if (!res) {
    return null;
  }
  return join2(res, "parsers", grammarFileName(spec));
}
function resolveGrammarPath(spec) {
  if (spec.viaTypeScript) {
    return null;
  }
  const res = resourcesPath();
  const candidates = [
    wasmPath(spec),
    bundledWasmPath(spec),
    // 兼容旧命名：历史版本曾把文件存成 <id>.wasm（userData 与预装两处都兜底）
    join2(parserDir(), `${spec.id}.wasm`),
    res ? join2(res, "parsers", `${spec.id}.wasm`) : null
  ];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      if (existsSync2(candidate) && statSync(candidate).size > 1024) {
        return candidate;
      }
    } catch {
    }
  }
  return null;
}
function isWasm(buffer) {
  return buffer.length > 1024 && buffer[0] === 0 && buffer[1] === 97 && buffer[2] === 115 && buffer[3] === 109;
}
async function httpFetch(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const doFetch = fetch;
    const res = await doFetch(url, { signal: controller.signal, redirect: "follow" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}
function extractFromTarball(tgz, fileName) {
  const tar = gunzipSync(tgz);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const name = prefix ? `${prefix}/${rawName}` : rawName;
    const size = parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim(), 8) || 0;
    const type = header.subarray(156, 157).toString("utf8");
    const dataStart = offset + 512;
    if ((type === "0" || type === "") && name.endsWith(fileName)) {
      return tar.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}
var SOURCES = [
  { label: "unpkg", single: (file) => `https://unpkg.com/${GRAMMAR_PKG}@${GRAMMAR_VERSION}/out/${file}` },
  {
    label: "npmmirror",
    tarball: `https://registry.npmmirror.com/${GRAMMAR_PKG}/-/${GRAMMAR_PKG}-${GRAMMAR_VERSION}.tgz`
  },
  {
    label: "npmjs",
    tarball: `https://registry.npmjs.org/${GRAMMAR_PKG}/-/${GRAMMAR_PKG}-${GRAMMAR_VERSION}.tgz`
  },
  { label: "jsdelivr", single: (file) => `https://cdn.jsdelivr.net/npm/${GRAMMAR_PKG}@${GRAMMAR_VERSION}/out/${file}` }
];
var installing = /* @__PURE__ */ new Map();
function ensureParser(spec) {
  if (spec.viaTypeScript) {
    return Promise.resolve({ ok: true, path: "", source: "builtin", cached: true });
  }
  const existing = resolveGrammarPath(spec);
  if (existing) {
    const res = resourcesPath();
    const isBundled = !!res && existing.startsWith(join2(res, "parsers"));
    return Promise.resolve({ ok: true, path: existing, source: isBundled ? "bundled" : "cache", cached: true });
  }
  const pending = installing.get(spec.id);
  if (pending) {
    return pending;
  }
  const task = installParser(spec).finally(() => installing.delete(spec.id));
  installing.set(spec.id, task);
  return task;
}
async function installParser(spec) {
  const file = grammarFileName(spec);
  const target = wasmPath(spec);
  const tried = [];
  for (const source of SOURCES) {
    try {
      let buffer = null;
      if (source.single) {
        buffer = await httpFetch(source.single(file));
      } else if (source.tarball) {
        const tgz = await httpFetch(source.tarball);
        buffer = extractFromTarball(tgz, `/out/${file}`);
        buffer = buffer ?? extractFromTarball(tgz, file);
      }
      if (!buffer || !isWasm(buffer)) {
        tried.push(`${source.label}: \u5185\u5BB9\u4E0D\u662F wasm`);
        continue;
      }
      writeFileSync2(target, buffer);
      debugLog.info(`[\u8BED\u6CD5\u5305] ${spec.label} \u5DF2\u4ECE ${source.label} \u5B89\u88C5\uFF08${Math.round(buffer.length / 1024)}KB\uFF09`);
      return { ok: true, path: target, source: source.label, cached: false };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      tried.push(`${source.label}: ${message}`);
      debugLog.info(`[\u8BED\u6CD5\u5305] ${spec.label} \u4ECE ${source.label} \u5B89\u88C5\u5931\u8D25\uFF1A${message}`);
    }
  }
  return { ok: false, reason: `\u5168\u90E8\u4E0B\u8F7D\u6E90\u5931\u8D25`, tried };
}
function ensureRuntime() {
  const target = join2(parserDir(), RUNTIME_FILE);
  if (existsSync2(target) && statSync(target).size > 1e4) {
    return target;
  }
  const candidates = [
    // 打包后 node_modules 被 files 排除，运行时 wasm 在 extraResources（asar 外）。
    join2(resourcesPath(), "parsers-runtime", "tree-sitter.wasm"),
    join2(appPath(), "node_modules", "web-tree-sitter", "tree-sitter.wasm"),
    join2(__dirname, "../../node_modules/web-tree-sitter/tree-sitter.wasm")
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync2(candidate)) {
        writeFileSync2(target, readFileSync2(candidate));
        return target;
      }
    } catch (error) {
      debugLog.info(`[\u8BED\u6CD5\u5305] \u8FD0\u884C\u65F6\u590D\u5236\u5931\u8D25\uFF08${candidate}\uFF09\uFF1A${String(error)}`);
    }
  }
  return null;
}

// ../deep9999-core/src/code-index.ts
var MAX_FILE_BYTES = 15e5;
var MAX_FILES = 4e3;
var PRODUCT_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  "oh_modules",
  ".git",
  ".svn",
  "out",
  "dist",
  "build",
  "release",
  "target",
  "bin",
  "obj",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".gradle",
  "coverage",
  ".next",
  ".nuxt",
  ".workbuddy",
  ".cache",
  "backup"
]);
function isIgnoredDir(name) {
  return name.startsWith(".") || PRODUCT_DIRS.has(name) || name.startsWith("d9-stale");
}
function isIgnoredFile(rel, name) {
  if (name.startsWith(".")) {
    return true;
  }
  if (/\.d\.ts$/.test(name) || /\.min\.(js|css|mjs|cjs)$/.test(name) || /\.bundle\.(js|mjs|cjs)$/.test(name)) {
    return true;
  }
  return /(^|\/)index\.js$/.test(rel) && !/(^|\/)src\//.test(rel);
}
var fileCaches = /* @__PURE__ */ new Map();
var building = /* @__PURE__ */ new Map();
function walkSources(root) {
  const found = [];
  const queue = [""];
  while (queue.length > 0 && found.length < MAX_FILES) {
    const current = queue.shift();
    let entries;
    try {
      entries = readdirSync3(join3(root, current), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const rel = current ? `${current}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!isIgnoredDir(entry.name)) {
          queue.push(rel);
        }
        continue;
      }
      const spec = specForFile(entry.name);
      if (spec && !isIgnoredFile(rel, entry.name)) {
        found.push({ rel, spec });
        if (found.length >= MAX_FILES) {
          break;
        }
      }
    }
  }
  return found;
}
function pushDef(map, def) {
  const bucket = map.get(def.name);
  if (bucket) {
    bucket.push(def);
  } else {
    map.set(def.name, [def]);
  }
}
function pushCall(map, call) {
  const bucket = map.get(call.name);
  if (bucket) {
    bucket.push(call);
  } else {
    map.set(call.name, [call]);
  }
}
function loadRuntimeModule(packed, local) {
  const requireFromApp = createRequire(join3(appPath(), "package.json"));
  const candidates = [
    join3(resourcesPath(), "parsers-runtime", packed),
    join3(appPath(), "node_modules", local),
    join3(__dirname, "../../node_modules", local)
  ];
  for (const path of candidates) {
    try {
      if (existsSync3(path)) {
        return requireFromApp(path);
      }
    } catch (error) {
      debugLog.info(`[\u7D22\u5F15] \u52A0\u8F7D ${path} \u5931\u8D25\uFF1A${String(error)}`);
    }
  }
  debugLog.info(`[\u7D22\u5F15] \u8FD0\u884C\u65F6\u6587\u4EF6\u672A\u627E\u5230\uFF1A${packed}\uFF08\u5DF2\u8BD5 ${candidates.length} \u4E2A\u4F4D\u7F6E\uFF09`);
  return null;
}
var tsModule = null;
function loadTypeScriptSync() {
  if (tsModule) {
    return tsModule;
  }
  try {
    const bundled = loadRuntimeModule("typescript.js", "typescript/lib/typescript.js");
    if (bundled && typeof bundled.createSourceFile === "function") {
      tsModule = bundled;
      return tsModule;
    }
  } catch {
  }
  return null;
}
async function loadTypeScript() {
  if (tsModule) {
    return tsModule;
  }
  const bundled = loadTypeScriptSync();
  if (bundled) {
    return bundled;
  }
  try {
    const mod = await import("typescript");
    tsModule = mod.default ?? mod;
    return tsModule;
  } catch (error) {
    debugLog.error("[\u7D22\u5F15] TypeScript \u7F16\u8BD1\u5668\u52A0\u8F7D\u5931\u8D25", error);
    return null;
  }
}
function tsFunctionName(ts, node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node)) {
    if (node.name && ts.isIdentifier(node.name)) {
      return node.name.text;
    }
    return null;
  }
  if (ts.isConstructorDeclaration(node)) {
    return "constructor";
  }
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
    const init = node.initializer;
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
      return ts.isIdentifier(node.name) ? node.name.text : null;
    }
  }
  return null;
}
function tsOwnerName(ts, node) {
  let current = node.parent;
  while (current) {
    if (ts.isClassDeclaration(current) || ts.isInterfaceDeclaration(current)) {
      return current.name?.text;
    }
    current = current.parent;
  }
  return void 0;
}
function tsIpcChannel(ts, node) {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.name)) {
    return null;
  }
  if (callee.name.text !== "handle" && callee.name.text !== "on" && callee.name.text !== "handleOnce") {
    return null;
  }
  const receiver = callee.expression;
  if (!ts.isIdentifier(receiver) || !/^(ipcMain|ipcRenderer)$/.test(receiver.text)) {
    return null;
  }
  const first = node.arguments[0];
  if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
    return first.text;
  }
  return null;
}
function tsCalleeName(ts, node) {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    return callee.text;
  }
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
    return callee.name.text;
  }
  if (ts.isElementAccessExpression(callee)) {
    return null;
  }
  return null;
}
function normalizeArkTs(text) {
  return text.replace(/\bstruct(\s+)([A-Za-z_$][\w$]*)/g, "class$1$2");
}
function indexTypeScriptFile(ts, root, rel, defs, calls) {
  const absolute = join3(root, rel);
  if (statSync2(absolute).size > MAX_FILE_BYTES) {
    return;
  }
  const raw = readFileSync3(absolute, "utf8");
  const text = rel.endsWith(".ets") ? normalizeArkTs(raw) : raw;
  const kind = rel.endsWith(".tsx") || rel.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const stack = [];
  const visit = (node) => {
    let pushed = false;
    const name = tsFunctionName(ts, node);
    if (name) {
      const start = lineOf(node.getStart(source));
      const end = lineOf(node.getEnd());
      const owner = tsOwnerName(ts, node);
      const isCtor = ts.isConstructorDeclaration(node);
      const isMethod = ts.isMethodDeclaration(node);
      pushDef(defs, {
        name,
        owner,
        kind: isCtor ? "constructor" : isMethod ? "method" : "function",
        file: rel,
        start,
        end
      });
      stack.push(owner && isMethod ? `${owner}.${name}` : name);
      pushed = true;
    } else if (ts.isCallExpression(node)) {
      const channel = tsIpcChannel(ts, node);
      if (channel) {
        pushDef(defs, {
          name: channel,
          kind: "ipc",
          file: rel,
          start: lineOf(node.getStart(source)),
          end: lineOf(node.getEnd())
        });
        stack.push(`ipc:${channel}`);
        pushed = true;
      } else {
        const callee = tsCalleeName(ts, node);
        if (callee) {
          pushCall(calls, {
            name: callee,
            file: rel,
            line: lineOf(node.getStart(source)),
            caller: stack.length > 0 ? stack[stack.length - 1] : null,
            callerFile: rel
          });
        }
      }
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      const tagName = ts.isIdentifier(tag) ? tag.text : ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.name) ? tag.name.text : null;
      if (tagName && /^[A-Z]/.test(tagName)) {
        pushCall(calls, {
          name: tagName,
          file: rel,
          line: lineOf(node.getStart(source)),
          caller: stack.length > 0 ? stack[stack.length - 1] : null,
          callerFile: rel
        });
      }
    }
    ts.forEachChild(node, visit);
    if (pushed) {
      stack.pop();
    }
  };
  visit(source);
}
var GRAMMAR_CONFIG = {
  java: {
    defs: ["method_declaration", "constructor_declaration", "compact_constructor_declaration"],
    calls: ["method_invocation", "object_creation_expression", "explicit_constructor_invocation"]
  },
  python: {
    defs: ["function_definition"],
    calls: ["call"]
  },
  go: {
    defs: ["function_declaration", "method_declaration", "func_literal"],
    calls: ["call_expression"]
  },
  rust: {
    defs: ["function_item"],
    calls: ["call_expression", "macro_invocation"]
  },
  c: {
    defs: ["function_definition"],
    calls: ["call_expression"]
  },
  cpp: {
    defs: ["function_definition"],
    calls: ["call_expression"]
  },
  c_sharp: {
    defs: ["method_declaration", "constructor_declaration", "local_function_statement"],
    calls: ["invocation_expression", "object_creation_expression"]
  },
  kotlin: {
    defs: ["function_declaration", "secondary_constructor"],
    calls: ["call_expression", "navigation_expression"]
  },
  swift: {
    defs: ["function_declaration", "init_declaration"],
    calls: ["call_expression"]
  },
  php: {
    defs: ["function_definition", "method_declaration"],
    calls: ["function_call_expression", "member_call_expression", "scoped_call_expression"]
  },
  ruby: {
    defs: ["method", "singleton_method"],
    calls: ["call", "method_call"]
  },
  scala: {
    defs: ["function_definition", "function_declaration"],
    calls: ["call_expression", "generic_function"]
  },
  dart: {
    defs: ["function_declaration", "method_declaration", "function_signature"],
    calls: ["method_invocation", "function_expression_invocation"]
  },
  lua: {
    defs: ["function_declaration", "function_definition", "local_function"],
    calls: ["function_call"]
  },
  zig: {
    defs: ["function_declaration"],
    calls: ["call_expression"]
  },
  objc: {
    defs: ["function_definition", "method_definition"],
    calls: ["call_expression", "message_expression"]
  },
  ocaml: {
    defs: ["let_binding", "value_definition"],
    calls: ["application_expression"]
  },
  elixir: {
    defs: ["call"],
    calls: ["call"]
  },
  elm: {
    defs: ["function_declaration", "value_declaration"],
    calls: ["function_call_expr", "apply"]
  },
  solidity: {
    defs: ["function_definition", "constructor_definition"],
    calls: ["call_expression"]
  },
  rescript: {
    defs: ["function_declaration", "let_declaration"],
    calls: ["call_expression"]
  },
  bash: {
    defs: ["function_definition"],
    calls: ["command"]
  },
  elisp: {
    defs: ["function_definition", "defun"],
    calls: ["function_call", "list"]
  }
};
var DEF_FALLBACK = /(^|_)(function|method|constructor|defun)(_definition|_declaration|_item|_statement)?$/;
var CALL_FALLBACK = /^(call|invocation|apply|command)(_expression|_invocation)?$|^method_invocation$|^function_call$/;
var IDENT_TYPES = /* @__PURE__ */ new Set([
  "identifier",
  "property_identifier",
  "field_identifier",
  "type_identifier",
  "constant",
  "variable_name",
  "simple_identifier",
  "word",
  "name",
  "scoped_identifier"
]);
function resolveGrammar(lang, id) {
  const all = [];
  const count = lang.nodeTypeCount;
  for (let index = 1; index <= count; index++) {
    if (lang.nodeTypeIsNamed(index)) {
      const type = lang.nodeTypeForId(index);
      if (type) {
        all.push(type);
      }
    }
  }
  const config = GRAMMAR_CONFIG[id];
  const pick = (wanted, fallback) => {
    const existing = wanted.filter((type) => all.includes(type));
    if (existing.length > 0) {
      return new Set(existing);
    }
    return new Set(all.filter((type) => fallback.test(type)));
  };
  return {
    defs: pick(config?.defs ?? [], DEF_FALLBACK),
    calls: pick(config?.calls ?? [], CALL_FALLBACK)
  };
}
function rightmostName(node, depth = 0) {
  if (depth > 4) {
    return null;
  }
  if (IDENT_TYPES.has(node.type)) {
    return node.text;
  }
  const children = node.namedChildren;
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index];
    if (!child) {
      continue;
    }
    const found = rightmostName(child, depth + 1);
    if (found) {
      return found;
    }
  }
  return null;
}
function calleeName(node) {
  for (const field of ["function", "name", "method", "callee", "expression", "macro"]) {
    const child = node.childForFieldName(field);
    if (child) {
      const found = rightmostName(child);
      if (found) {
        return found;
      }
    }
  }
  const first = node.namedChildren[0];
  return first ? rightmostName(first) : null;
}
var TYPE_CONTAINER_TYPES = /* @__PURE__ */ new Set([
  "class_declaration",
  "struct_declaration",
  "extension_declaration",
  "protocol_declaration",
  "enum_declaration",
  "interface_declaration",
  "object_declaration",
  "trait_declaration",
  "actor_declaration"
]);
var NAME_WRAPPER_TYPES = /* @__PURE__ */ new Set([
  "qualified_identifier",
  "scoped_identifier",
  "template_function",
  "destructor_name",
  "operator_name"
]);
function declaratorName(node) {
  let current = node.childForFieldName("declarator");
  for (let depth = 0; current && depth < 6; depth++) {
    if (IDENT_TYPES.has(current.type) || NAME_WRAPPER_TYPES.has(current.type)) {
      return rightmostName(current);
    }
    const next = current.childForFieldName("declarator");
    if (next) {
      current = next;
      continue;
    }
    const nested = current.namedChildren.find(
      (child) => child !== null && child.type.endsWith("declarator")
    );
    if (!nested) {
      return null;
    }
    current = nested;
  }
  return null;
}
var parserReady = null;
function installLibcShims(moduleOptions) {
  const fallback = {
    iswspace: (c) => c === 32 || c >= 9 && c <= 13 ? 1 : 0,
    iswblank: (c) => c === 32 || c === 9 ? 1 : 0,
    iswalpha: (c) => c >= 65 && c <= 90 || c >= 97 && c <= 122 ? 1 : 0,
    iswalnum: (c) => c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 ? 1 : 0,
    iswdigit: (c) => c >= 48 && c <= 57 ? 1 : 0,
    iswlower: (c) => c >= 97 && c <= 122 ? 1 : 0,
    iswupper: (c) => c >= 65 && c <= 90 ? 1 : 0,
    iswxdigit: (c) => c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102 ? 1 : 0,
    isalpha: (c) => c >= 65 && c <= 90 || c >= 97 && c <= 122 ? 1 : 0,
    strcmp: () => 0,
    memset: () => 0,
    abort: () => 0
  };
  const shims = {};
  for (const [name, fn] of Object.entries(fallback)) {
    shims[name] = (...args) => {
      const real = moduleOptions[`_${name}`];
      return typeof real === "function" ? real(...args) : fn(...args);
    };
  }
  const inject = (info) => {
    if (!info || typeof info !== "object") {
      return;
    }
    const env = info.env;
    if (!env) {
      return;
    }
    for (const [name, fn] of Object.entries(shims)) {
      if (!(name in env)) {
        env[name] = fn;
      }
    }
  };
  const originalInstantiate = WebAssembly.instantiate;
  const OriginalInstance = WebAssembly.Instance;
  const patchedInstantiate = (binary, info) => {
    inject(info);
    return originalInstantiate(
      binary,
      info
    );
  };
  const PatchedInstance = function(module, info) {
    inject(info);
    return new OriginalInstance(module, info);
  };
  PatchedInstance.prototype = OriginalInstance.prototype;
  WebAssembly.instantiate = patchedInstantiate;
  WebAssembly.Instance = PatchedInstance;
  return () => {
    WebAssembly.instantiate = originalInstantiate;
    WebAssembly.Instance = OriginalInstance;
  };
}
async function loadRuntime() {
  const runtime2 = ensureRuntime();
  if (!runtime2) {
    return null;
  }
  let mod = loadRuntimeModule(
    "tree-sitter.cjs",
    "web-tree-sitter/tree-sitter.cjs"
  );
  if (!mod || typeof mod.Parser !== "function") {
    try {
      mod = await import("web-tree-sitter");
    } catch (error) {
      debugLog.error("[\u7D22\u5F15] tree-sitter \u8FD0\u884C\u65F6\u52A0\u8F7D\u5931\u8D25", error);
      return null;
    }
  }
  if (!parserReady) {
    const options = { locateFile: () => runtime2 };
    const restore = installLibcShims(options);
    parserReady = mod.Parser.init(
      options
    ).then(() => true).finally(restore);
  }
  await parserReady;
  return mod;
}
var loadedLanguages = /* @__PURE__ */ new Map();
async function indexTreeSitterFile(root, rel, spec, runtime2, grammarCache, defs, calls) {
  if (!runtime2) {
    return;
  }
  let entry = grammarCache.get(spec.id);
  if (!entry) {
    let lang = loadedLanguages.get(spec.id);
    if (!lang) {
      const path = resolveGrammarPath(spec);
      if (!path) {
        debugLog.info(`[\u7D22\u5F15] ${spec.label} \u8BED\u6CD5\u5305\u4E0D\u53EF\u7528\uFF0C\u8DF3\u8FC7 ${rel}`);
        return;
      }
      lang = await runtime2.Language.load(path);
      loadedLanguages.set(spec.id, lang);
    }
    const parser = new runtime2.Parser();
    parser.setLanguage(lang);
    entry = { parser, grammar: resolveGrammar(lang, spec.id) };
    grammarCache.set(spec.id, entry);
  }
  const absolute = join3(root, rel);
  if (statSync2(absolute).size > MAX_FILE_BYTES) {
    return;
  }
  const text = readFileSync3(absolute, "utf8");
  const tree = entry.parser.parse(text);
  if (!tree) {
    return;
  }
  const rootNode = tree.rootNode;
  const pendingCalls = [];
  const visit = (node, currentOwner, currentContainer) => {
    const container = TYPE_CONTAINER_TYPES.has(node.type) ? node.childForFieldName("name")?.text ?? node.childForFieldName("type")?.text ?? node.namedChildren.find(
      (child) => child !== null && (IDENT_TYPES.has(child.type) || child.type === "user_type")
    )?.text ?? currentContainer : currentContainer;
    let owner = currentOwner;
    if (entry.grammar.defs.has(node.type)) {
      let name = node.childForFieldName("name")?.text ?? declaratorName(node) ?? node.namedChildren.find((child) => child !== null && IDENT_TYPES.has(child.type))?.text ?? null;
      if (name && spec.id === "swift" && node.type === "init_declaration" && container) {
        name = container;
      }
      if (name && name.length <= 80) {
        pushDef(defs, {
          name,
          kind: /method/.test(node.type) || node.type === "init_declaration" && !!container ? "method" : "function",
          file: rel,
          start: node.startPosition.row + 1,
          end: node.endPosition.row + 1
        });
        owner = name;
      }
    }
    if (entry.grammar.calls.has(node.type)) {
      const name = calleeName(node);
      if (name && name.length <= 80) {
        pendingCalls.push({ name, line: node.startPosition.row + 1, caller: owner });
      }
    }
    for (const child of node.namedChildren) {
      if (child) {
        visit(child, owner, container);
      }
    }
  };
  visit(rootNode, null, null);
  for (const call of pendingCalls) {
    pushCall(calls, {
      name: call.name,
      file: rel,
      line: call.line,
      caller: call.caller,
      callerFile: rel
    });
  }
  tree.delete();
}
async function buildProjectIndex(root, options = {}) {
  const pending = building.get(root);
  if (pending) {
    return pending;
  }
  const task = buildProjectIndexInternal(root, options).finally(() => {
    building.delete(root);
  });
  building.set(root, task);
  return task;
}
async function buildProjectIndexInternal(root, options) {
  const startedAt = Date.now();
  const failures = [];
  const missing = [];
  const sources = walkSources(root);
  const truncated = sources.length >= MAX_FILES;
  const fileCache = fileCaches.get(root) ?? /* @__PURE__ */ new Map();
  fileCaches.set(root, fileCache);
  const alive = new Set(sources.map((item) => item.rel));
  for (const rel of [...fileCache.keys()]) {
    if (!alive.has(rel)) {
      fileCache.delete(rel);
    }
  }
  const entries = /* @__PURE__ */ new Map();
  const stats = /* @__PURE__ */ new Map();
  const changedGroups = /* @__PURE__ */ new Map();
  for (const item of sources) {
    let info;
    try {
      info = statSync2(join3(root, item.rel));
    } catch {
      continue;
    }
    if (!info.isFile()) {
      continue;
    }
    stats.set(item.rel, { mtimeMs: info.mtimeMs, size: info.size });
    const cached = fileCache.get(item.rel);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      entries.set(item.rel, cached);
      continue;
    }
    const bucket = changedGroups.get(item.spec.id);
    if (bucket) {
      bucket.files.push(item.rel);
    } else {
      changedGroups.set(item.spec.id, { spec: item.spec, files: [item.rel] });
    }
  }
  const remember = (rel, defs2, calls2) => {
    let info;
    try {
      info = statSync2(join3(root, rel));
    } catch {
      return;
    }
    const before = stats.get(rel);
    if (before && (before.mtimeMs !== info.mtimeMs || before.size !== info.size)) {
      return;
    }
    const entry = {
      mtimeMs: info.mtimeMs,
      size: info.size,
      defs: [...defs2.values()].reduce((all, list) => all.concat(list), []),
      calls: [...calls2.values()].reduce((all, list) => all.concat(list), [])
    };
    entries.set(rel, entry);
    fileCache.set(rel, entry);
  };
  const tsGroups = [...changedGroups.values()].filter((group) => group.spec.viaTypeScript);
  if (tsGroups.length > 0) {
    const ts = await loadTypeScript();
    if (!ts) {
      failures.push("TypeScript \u7F16\u8BD1\u5668\u4E0D\u53EF\u7528");
    } else {
      for (const group of tsGroups) {
        for (const rel of group.files) {
          try {
            const fileDefs = /* @__PURE__ */ new Map();
            const fileCalls = /* @__PURE__ */ new Map();
            indexTypeScriptFile(ts, root, rel, fileDefs, fileCalls);
            remember(rel, fileDefs, fileCalls);
          } catch (error) {
            debugLog.info(`[\u7D22\u5F15] \u8DF3\u8FC7 ${rel}\uFF1A${String(error)}`);
          }
        }
      }
    }
  }
  const treeGroups = [...changedGroups.values()].filter((group) => !group.spec.viaTypeScript);
  if (treeGroups.length > 0) {
    const runtime2 = await loadRuntime();
    if (!runtime2) {
      failures.push("tree-sitter \u8FD0\u884C\u65F6\u7F3A\u5931");
      for (const group of treeGroups) {
        missing.push(group.spec);
      }
    } else {
      const grammarCache = /* @__PURE__ */ new Map();
      const indexGroup = async (group) => {
        try {
          for (const rel of group.files) {
            if (options.signal?.aborted) {
              return;
            }
            const fileDefs = /* @__PURE__ */ new Map();
            const fileCalls = /* @__PURE__ */ new Map();
            await indexTreeSitterFile(root, rel, group.spec, runtime2, grammarCache, fileDefs, fileCalls);
            remember(rel, fileDefs, fileCalls);
          }
        } catch (error) {
          failures.push(`${group.spec.label} \u89E3\u6790\u5931\u8D25\uFF1A${String(error)}`);
          debugLog.error(`[\u7D22\u5F15] ${group.spec.label} \u89E3\u6790\u5931\u8D25`, error);
          if (error instanceof Error && error.stack) {
            debugLog.info(`[\u7D22\u5F15] ${group.spec.label} \u5806\u6808\uFF1A${error.stack.split("\n").slice(0, 7).join(" | ")}`);
          }
        }
      };
      const failed = [];
      for (const group of treeGroups) {
        if (options.signal?.aborted) {
          break;
        }
        if (options.allowed && !options.allowed.has(group.spec.id)) {
          missing.push(group.spec);
          continue;
        }
        const outcome = await ensureParser(group.spec);
        if (!outcome.ok) {
          failed.push(group);
          debugLog.info(`[\u7D22\u5F15] ${group.spec.label} \u81EA\u52A8\u5B89\u88C5\u5931\u8D25\uFF1A${outcome.tried.join("\uFF1B")}`);
          continue;
        }
        await indexGroup(group);
      }
      if (failed.length > 0) {
        let retry = false;
        if (options.askInstall) {
          try {
            retry = await options.askInstall(failed.map((group) => group.spec));
          } catch (error) {
            debugLog.info(`[\u7D22\u5F15] \u8BE2\u95EE\u5B89\u88C5\u5931\u8D25\uFF1A${String(error)}`);
          }
        }
        const still = [];
        for (const group of failed) {
          if (!retry) {
            still.push(group);
            continue;
          }
          const outcome = await ensureParser(group.spec);
          if (!outcome.ok) {
            still.push(group);
            continue;
          }
          await indexGroup(group);
        }
        for (const group of still) {
          missing.push(group.spec);
          failures.push(`${group.spec.label} \u8BED\u6CD5\u5305\u672A\u5B89\u88C5\uFF0C\u672C\u6B21\u4E0D\u751F\u6210\u8BE5\u8BED\u8A00\u7684\u8C03\u7528\u94FE`);
        }
      }
    }
  }
  const defs = /* @__PURE__ */ new Map();
  const calls = /* @__PURE__ */ new Map();
  const defsByFile = /* @__PURE__ */ new Map();
  const languages2 = /* @__PURE__ */ new Set();
  for (const item of sources) {
    const entry = entries.get(item.rel);
    if (!entry) {
      continue;
    }
    for (const def of entry.defs) {
      pushDef(defs, def);
      const bucket = defsByFile.get(def.file);
      if (bucket) {
        bucket.push(def);
      } else {
        defsByFile.set(def.file, [def]);
      }
    }
    for (const call of entry.calls) {
      pushCall(calls, call);
    }
    languages2.add(item.spec.label);
  }
  const index = {
    defs,
    calls,
    defsByFile,
    files: sources.length,
    languages: [...languages2],
    missing,
    failures,
    truncated,
    elapsedMs: Date.now() - startedAt
  };
  debugLog.info(
    `[\u7D22\u5F15] ${sources.length} \u4E2A\u6587\u4EF6 / ${defs.size} \u4E2A\u5B9A\u4E49 / ${[...calls.values()].reduce((sum, list) => sum + list.length, 0)} \u4E2A\u8C03\u7528\u70B9\uFF0C\u8017\u65F6 ${index.elapsedMs}ms\uFF1B\u8BED\u8A00\uFF1A${[...languages2].join("\u3001") || "\u65E0"}`
  );
  return index;
}

// ../deep9999-core/src/call-chain.ts
var DEFAULT_DEPTH = 3;
var MAX_CHAIN_DEPTH = 4;
var MAX_CHAIN_PATHS = 3;
var MAX_KEYWORDS = 5;
function nodeWeight(file) {
  let score = /(^|\/)src\//.test(file) ? 3 : 0;
  if (/(^|\/)(backup|test|tests|__tests__|spec)\//.test(file)) {
    score -= 6;
  }
  if (/\.(md|json|lock|min\.js)$/.test(file)) {
    score -= 6;
  }
  return score;
}
function toNode(def) {
  return {
    name: def.owner ? `${def.owner}.${def.name}` : def.kind === "ipc" ? `ipc:${def.name}` : def.name,
    file: def.file,
    start: def.start,
    end: def.end
  };
}
function resolveCaller(index, call) {
  if (!call.caller) {
    return null;
  }
  const caller = call.caller;
  if (caller.startsWith("ipc:")) {
    const channel = caller.slice(4);
    const list = index.defs.get(channel) ?? [];
    return list.find((def) => def.kind === "ipc") ?? null;
  }
  const dot = caller.lastIndexOf(".");
  if (dot > 0) {
    const owner = caller.slice(0, dot);
    const method = caller.slice(dot + 1);
    const list = index.defs.get(method) ?? [];
    const hit = list.find((def) => def.owner === owner && def.file === call.callerFile) ?? list.find((def) => def.owner === owner);
    if (hit) {
      return hit;
    }
  }
  const plain = index.defs.get(caller) ?? [];
  return plain.find((def) => def.file === call.callerFile) ?? plain[0] ?? null;
}
function pickHead(index, keyword) {
  const defs = index.defs.get(keyword);
  if (!defs || defs.length === 0) {
    return null;
  }
  return [...defs].sort((a, b) => {
    const weight = nodeWeight(b.file) - nodeWeight(a.file);
    if (weight !== 0) {
      return weight;
    }
    return a.end - a.start - (b.end - b.start);
  })[0];
}
function callersOf(index, target) {
  const lookup = target.name.replace(/^ipc:/, "").split(".").pop() ?? target.name;
  const sites = index.calls.get(lookup) ?? [];
  const seen = /* @__PURE__ */ new Set([`${target.file}:${target.start}:${target.name}`]);
  const nodes = [];
  for (const site of sites) {
    if (site.file === target.file && site.line === target.start) {
      continue;
    }
    const def = resolveCaller(index, site);
    if (!def) {
      continue;
    }
    const node = toNode(def);
    const key = `${node.file}:${node.start}:${node.name}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    nodes.push(node);
  }
  return nodes.sort(
    (a, b) => nodeWeight(b.file) - nodeWeight(a.file) || a.file.localeCompare(b.file) || a.start - b.start
  );
}
function nodeKey(node) {
  return `${node.file}:${node.start}:${node.name}`;
}
function buildChainFromDef(index, head, depth) {
  const keyword = head.name;
  const rootNode = toNode(head);
  const sites = index.calls.get(head.name) ?? [];
  const callCount = sites.filter((site) => !(site.file === head.file && site.line === head.start)).length;
  const visited = /* @__PURE__ */ new Set([nodeKey(rootNode)]);
  const root = { node: rootNode, children: [] };
  let frontier = [root];
  for (let level = 1; level < depth; level++) {
    const next = [];
    for (const parent of frontier) {
      for (const node of callersOf(index, parent.node)) {
        const key = nodeKey(node);
        if (visited.has(key)) {
          continue;
        }
        visited.add(key);
        const branch = { node, children: [] };
        parent.children.push(branch);
        next.push(branch);
      }
    }
    if (next.length === 0) {
      break;
    }
    frontier = next;
  }
  return { keyword, status: "ok", callCount, root };
}
function buildChain(index, keyword, depth = DEFAULT_DEPTH) {
  const head = pickHead(index, keyword);
  if (!head) {
    return { keyword, status: "no-def", callCount: 0, root: null };
  }
  return buildChainFromDef(index, head, depth);
}
function nodeRef(node) {
  const file = basename(node.file);
  const name = node.name?.trim();
  if (!name) {
    return `${file}:${node.start}`;
  }
  const range = node.end > node.start ? `${node.start}-${node.end}` : `${node.start}`;
  return `${file}(${name}[${range}])`;
}
function renderChain(chain, lines) {
  if (!chain.root) {
    return;
  }
  const head = chain.root.node;
  if (chain.root.children.length === 0) {
    lines.push(`${nodeRef(head)}\uFF08\u65E0\u8C03\u7528\u8005\uFF09`);
    return;
  }
  const paths = [];
  let truncated = false;
  const walk = (branch, path) => {
    if (branch.children.length === 0 || path.length >= MAX_CHAIN_DEPTH) {
      paths.push(path);
      truncated ||= branch.children.length > 0;
      return;
    }
    for (const child of branch.children) {
      if (paths.length >= MAX_CHAIN_PATHS) {
        truncated = true;
        return;
      }
      walk(child, [...path, child.node]);
    }
  };
  walk(chain.root, [head]);
  for (const path of paths) {
    lines.push(path.map(nodeRef).join(" -> "));
  }
  if (truncated) {
    lines[lines.length - 1] += " \u2026";
  }
}
async function buildCallChains(root, keywords, askInstall) {
  const empty = {
    lines: [],
    keywords: [],
    chains: [],
    languages: [],
    missingLanguages: [],
    failures: []
  };
  if (!root) {
    return empty;
  }
  const keys = [...new Set(keywords.map((item) => item.split(".").pop() ?? item))].filter((item) => /^[A-Za-z_$][\w$]*$/.test(item)).slice(0, MAX_KEYWORDS);
  if (keys.length === 0) {
    return empty;
  }
  const index = await buildProjectIndex(root, { askInstall });
  const chains = keys.map((key) => buildChain(index, key));
  const lines = [];
  for (const chain of chains) {
    if (chain.status === "no-def") {
      continue;
    }
    renderChain(chain, lines);
  }
  debugLog.info(
    `[\u8C03\u7528\u94FE] ${keys.length} \u4E2A\u5173\u952E\u5B57 \u2192 ${chains.filter((chain) => chain.status === "ok").length} \u6761\u94FE\uFF0C${chains.filter((chain) => chain.status === "no-def").length} \u4E2A\u672A\u89E3\u6790\uFF1B\u7D22\u5F15 ${index.elapsedMs}ms`
  );
  return {
    lines,
    keywords: keys,
    chains,
    languages: index.languages,
    missingLanguages: index.missing.map((spec) => spec.label),
    failures: index.failures
  };
}

// ../deep9999-core/src/keyword-group.ts
function formatLineRanges(lines) {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  if (sorted.length === 0) {
    return "";
  }
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const line of sorted.slice(1)) {
    if (line === prev + 1) {
      prev = line;
      continue;
    }
    parts.push(start === prev ? `L${start}` : `L${start}-${prev}`);
    start = line;
    prev = line;
  }
  parts.push(start === prev ? `L${start}` : `L${start}-${prev}`);
  return parts.join("\u3001");
}

// ../deep9999/packages/shared/defaults.ts
var DEFAULT_GENERAL_PROMPT = [
  "",
  "",
  "",
  "",
  "",
  ""
].join("\n");
var DEFAULT_GENERAL_PROMPT_EN = [
  "",
  "",
  "",
  "",
  "",
  ""
].join("\n");
var DEFAULT_OPS_PROMPT = [
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  ""
].join("\n");
var DEFAULT_OPS_PROMPT_EN = [
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  ""
].join("\n");
var DEFAULT_MAX_FILE_READ_KB = 5 * 1024;
var MAX_MAX_FILE_READ_KB = 5 * 1024;
function isModificationLogDoc(path) {
  const normalized = path.replace(/\\/g, "/");
  if (!/\.(md|txt|rst)$/i.test(normalized)) {
    return false;
  }
  if (/(^|\/)\.workbuddy\/memory\/[^/]+\.(md|txt|rst)$/i.test(normalized)) {
    return true;
  }
  return /(^|\/)[^/]*(修改日志|变更日志|改动日志|改动说明|changelog)[^/]*\.(md|txt|rst)$/i.test(normalized);
}
var SCAN_REPORT_FILE = "AI\u8F85\u52A9\u626B\u63CF\u62A5\u544A.md";

// ../deep9999-core/src/outline-tree-sitter.ts
import { existsSync as existsSync4, statSync as statSync3 } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { extname, join as join4 } from "node:path";
import { pathToFileURL } from "node:url";
var assets = {};
function configureOutlineTreeSitter(next) {
  const prev = assets;
  assets = { ...prev, ...next };
  if (prev.runtimeJs !== assets.runtimeJs || prev.runtimeWasm !== assets.runtimeWasm || prev.grammarDir !== assets.grammarDir) {
    resetRuntime();
  }
}
var runtimePromise = null;
var runtime = null;
var languages = /* @__PURE__ */ new Map();
var parsers = /* @__PURE__ */ new Map();
var grammarPaths = /* @__PURE__ */ new Map();
function resetRuntime() {
  runtimePromise = null;
  runtime = null;
  languages.clear();
  parsers.clear();
  grammarPaths.clear();
}
function fileSize(path) {
  try {
    return statSync3(path).size;
  } catch {
    return 0;
  }
}
async function loadConfiguredRuntime(runtimeJs, runtimeWasm) {
  if (!existsSync4(runtimeJs) || !existsSync4(runtimeWasm)) {
    debugLog.info(`[\u9AA8\u67B6] tree-sitter \u8FD0\u884C\u65F6\u7F3A\u5931\uFF1A${runtimeJs} / ${runtimeWasm}`);
    return null;
  }
  let mod;
  try {
    mod = await import(pathToFileURL(runtimeJs).href);
  } catch (importError) {
    try {
      mod = createRequire2(runtimeJs)(runtimeJs);
    } catch (requireError) {
      debugLog.info(`[\u9AA8\u67B6] tree-sitter \u8FD0\u884C\u65F6\u52A0\u8F7D\u5931\u8D25\uFF1A${String(importError)} / ${String(requireError)}`);
      return null;
    }
  }
  const Parser = mod.Parser ?? mod.default?.Parser ?? mod.default;
  const Language = mod.Language ?? mod.default?.Language;
  if (typeof Parser !== "function" || typeof Language !== "function") {
    debugLog.info("[\u9AA8\u67B6] tree-sitter \u8FD0\u884C\u65F6\u7F3A\u5C11 Parser/Language");
    return null;
  }
  const options = { locateFile: () => runtimeWasm };
  const restore = installLibcShims(options);
  try {
    await Parser.init(options);
  } catch (error) {
    debugLog.info(`[\u9AA8\u67B6] tree-sitter \u8FD0\u884C\u65F6\u521D\u59CB\u5316\u5931\u8D25\uFF1A${String(error)}`);
    return null;
  } finally {
    restore();
  }
  return {
    Parser,
    Language
  };
}
async function initRuntime() {
  if (runtime) {
    return runtime;
  }
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (assets.runtimeJs && assets.runtimeWasm) {
        return loadConfiguredRuntime(assets.runtimeJs, assets.runtimeWasm);
      }
      if (isRuntimeConfigured()) {
        const mod = await loadRuntime();
        if (!mod) {
          return null;
        }
        return {
          Parser: mod.Parser,
          Language: mod.Language
        };
      }
      return null;
    })().then((value) => {
      runtime = value;
      return value;
    }).catch((error) => {
      debugLog.info(`[\u9AA8\u67B6] tree-sitter \u521D\u59CB\u5316\u5F02\u5E38\uFF1A${String(error)}`);
      runtimePromise = null;
      return null;
    });
  }
  return runtimePromise;
}
var EXT_TO_GRAMMAR_ID = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  ets: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  go: "go",
  rs: "rust",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  ino: "cpp",
  cs: "c_sharp",
  swift: "swift",
  scala: "scala",
  sc: "scala",
  php: "php",
  rb: "ruby",
  dart: "dart",
  m: "objc",
  mm: "objc"
};
function grammarIdForPath(filePath) {
  const ext = extname(String(filePath ?? "")).toLowerCase().replace(/^\./, "");
  if (!ext) {
    return null;
  }
  return EXT_TO_GRAMMAR_ID[ext] ?? null;
}
function grammarCandidates(id) {
  const candidates = [];
  if (assets.grammarDir) {
    candidates.push(
      join4(assets.grammarDir, `tree-sitter-${id}.wasm`),
      join4(assets.grammarDir, `${id}.wasm`)
    );
    return candidates;
  }
  if (isRuntimeConfigured()) {
    try {
      const dir = userDataPath("parsers");
      candidates.push(join4(dir, `tree-sitter-${id}.wasm`), join4(dir, `${id}.wasm`));
    } catch {
    }
  }
  const res = resourcesPath();
  if (res) {
    candidates.push(join4(res, "parsers", `tree-sitter-${id}.wasm`), join4(res, "parsers", `${id}.wasm`));
  }
  return candidates;
}
function resolveGrammarFile(id) {
  const cached = grammarPaths.get(id);
  if (cached) {
    return cached;
  }
  for (const candidate of grammarCandidates(id)) {
    if (fileSize(candidate) > 1024) {
      grammarPaths.set(id, candidate);
      return candidate;
    }
  }
  return null;
}
async function prepareOutlineTreeSitter(paths) {
  if (!(assets.runtimeJs && assets.runtimeWasm) && !isRuntimeConfigured()) {
    return;
  }
  const ids = /* @__PURE__ */ new Set();
  for (const filePath of paths) {
    const id = grammarIdForPath(filePath);
    if (id && !parsers.has(id)) {
      ids.add(id);
    }
  }
  const rt = await initRuntime();
  if (!rt) {
    return;
  }
  for (const id of ids) {
    try {
      let language = languages.get(id);
      if (!language) {
        const grammarPath = resolveGrammarFile(id);
        if (!grammarPath) {
          continue;
        }
        language = await rt.Language.load(grammarPath);
        languages.set(id, language);
      }
      if (!parsers.has(id)) {
        const parser = new rt.Parser();
        parser.setLanguage(language);
        parsers.set(id, parser);
      }
    } catch (error) {
      debugLog.info(`[\u9AA8\u67B6] ${id} \u8BED\u6CD5\u52A0\u8F7D\u5931\u8D25\uFF1A${String(error)}`);
    }
  }
}
var CLASS_NODE_TYPES = /* @__PURE__ */ new Set([
  "class",
  "class_declaration",
  "class_definition",
  "class_specifier",
  "interface_declaration",
  "interface_definition",
  "enum_declaration",
  "enum_specifier",
  "enum_definition",
  "struct_declaration",
  "struct_specifier",
  "struct_definition",
  "struct_item",
  "record_declaration",
  "record_struct_declaration",
  "type_spec",
  "trait_declaration",
  "trait_item",
  "trait_definition",
  "annotation_type_declaration",
  "protocol_declaration",
  "actor_declaration",
  "object_declaration",
  "object_item",
  "object_definition",
  "module_declaration",
  "namespace_declaration",
  "namespace_definition",
  "module",
  "singleton_class",
  "extension_declaration",
  "extension",
  "union_specifier"
]);
var CONTAINER_ONLY_NODE_TYPES = /* @__PURE__ */ new Map([["impl_item", "type"]]);
var METHOD_NODE_TYPES = /* @__PURE__ */ new Set([
  "method",
  "method_declaration",
  "method_definition",
  "method_item",
  "method_signature",
  "constructor_declaration",
  "constructor_definition",
  "compact_constructor_declaration",
  "secondary_constructor",
  "init_declaration",
  "deinit_declaration",
  "destructor_definition",
  "destructor_declaration",
  "singleton_method"
]);
var FUNCTION_NODE_TYPES = /* @__PURE__ */ new Set([
  "function",
  "function_declaration",
  "function_definition",
  "function_item",
  "function_expression",
  "arrow_function",
  "generator_function_declaration",
  "function_signature",
  "func_declaration",
  "macro_definition",
  "test_declaration",
  "def",
  "function_clause",
  "sub_declaration",
  "proc_declaration",
  "lambda",
  "lambda_expression",
  "closure_expression",
  "anonymous_function",
  "function_literal"
]);
var FUNCTION_VALUE_TYPES = /* @__PURE__ */ new Set([
  "arrow_function",
  "function_expression",
  "function",
  "function_definition",
  "lambda",
  "lambda_expression",
  "closure_expression",
  "anonymous_function",
  "function_literal",
  "generator_function"
]);
var FIELD_NODE_TYPES = /* @__PURE__ */ new Set([
  "declaration",
  "constant_declaration",
  "variable_declaration",
  "const_declaration",
  "let_declaration",
  "var_declaration",
  "lexical_declaration",
  "field_declaration",
  "field_definition",
  "field_item",
  "property_declaration",
  "property_definition",
  "property_signature",
  "global_variable_declaration",
  "static_declaration",
  "variable_declarator",
  "init_declarator",
  "enumerator",
  "enum_constant",
  "const_item",
  "static_item",
  "val_definition",
  "var_definition",
  "value_declaration",
  "preproc_def"
]);
var DECL_PLUMBING_TYPES = /* @__PURE__ */ new Set([
  "variable_declaration",
  "variable_declarator",
  "init_declarator",
  "const_spec",
  "var_spec",
  "field_declaration",
  "field_definition",
  "field_item",
  "property_declaration",
  "property_definition",
  "property_signature",
  "declaration",
  "constant_declaration",
  "const_declaration",
  "let_declaration",
  "var_declaration",
  "lexical_declaration",
  "global_variable_declaration",
  "static_declaration",
  "val_definition",
  "var_definition",
  "value_declaration",
  "pointer_declarator",
  "array_declarator",
  "function_declarator",
  "parenthesized_declarator",
  "reference_declarator",
  "struct_declarator",
  "enum_constant",
  "enumerator",
  "const_item",
  "static_item"
]);
var DECL_NAME_LEAF_TYPES = /* @__PURE__ */ new Set([
  "identifier",
  "simple_identifier",
  "field_identifier",
  "property_identifier",
  "variable_name",
  "constant",
  "name",
  "key"
]);
var SKIP_SUBTREE_TYPES = /* @__PURE__ */ new Set([
  "block",
  "statement_block",
  "compound_statement",
  "function_body",
  "constructor_body",
  "static_initializer",
  "initializer_block",
  "switch_block",
  "expression_statement",
  "return_statement",
  "if_statement",
  "for_statement",
  "enhanced_for_statement",
  "while_statement",
  "do_statement",
  "switch_statement",
  "try_statement",
  "catch_clause",
  "finally_clause",
  "throw_statement",
  "assert_statement",
  "synchronized_statement",
  "yield_statement",
  "expression",
  "argument_list",
  "parenthesized_expression"
]);
var NAME_NODE_TYPES = /* @__PURE__ */ new Set([
  "identifier",
  "simple_identifier",
  "type_identifier",
  "property_identifier",
  "field_identifier",
  "shorthand_property_identifier",
  "shorthand_property_identifier_pattern",
  "variable_name",
  "function_name",
  "method_name",
  "attribute_name",
  "tag_name",
  "constant",
  "name",
  "key",
  "string",
  "string_literal",
  "qualified_identifier",
  "scoped_identifier"
]);
var FIELD_NAME_NODE_TYPES = new Set([...NAME_NODE_TYPES].filter((type) => type !== "type_identifier"));
function cleanName(text) {
  const raw = String(text ?? "").trim();
  if (!raw) {
    return "";
  }
  return raw.replace(/^["'`]/, "").replace(/["'`]$/, "").replace(/^[*&]\s*/, "").replace(/<.*$/, "").split(/\s+/)[0];
}
function nameFromNode(node, depth = 0) {
  if (!node || depth > 6) {
    return "";
  }
  if (FIELD_NAME_NODE_TYPES.has(node.type)) {
    return cleanName(node.text);
  }
  if (node.type === "type_identifier") {
    return cleanName(node.text);
  }
  for (const child of node.namedChildren) {
    const found = nameFromNode(child, depth + 1);
    if (found) {
      return found;
    }
  }
  return "";
}
function declaratorName2(node, depth = 0) {
  if (!node || depth > 6) {
    return "";
  }
  if (node.type === "type_identifier") {
    return "";
  }
  if (FIELD_NAME_NODE_TYPES.has(node.type)) {
    return cleanName(node.text);
  }
  for (const field of ["declarator", "name", "field"]) {
    const child = node.childForFieldName(field);
    if (child) {
      const found = declaratorName2(child, depth + 1);
      if (found) {
        return found;
      }
    }
  }
  for (const child of node.namedChildren) {
    if (child.type === "parameter_list" || child.type === "parameters" || child.type === "argument_list" || child.type === "template_argument_list" || child.type === "type_parameters") {
      continue;
    }
    const found = declaratorName2(child, depth + 1);
    if (found) {
      return found;
    }
  }
  return "";
}
function containerNameOf(node) {
  const nameField = node.childForFieldName("name");
  if (nameField) {
    const name = nameFromNode(nameField);
    if (name) {
      return name;
    }
  }
  const typeField = node.childForFieldName("type");
  if (typeField) {
    const name = nameFromNode(typeField);
    if (name) {
      return name;
    }
  }
  for (const child of node.namedChildren) {
    if (child.type === "type_identifier" || child.type === "identifier" || child.type === "constant") {
      const name = cleanName(child.text);
      if (name) {
        return name;
      }
    }
  }
  return "";
}
function callableNameOf(node) {
  if (node.type === "init_declaration") {
    return "init";
  }
  if (node.type === "deinit_declaration") {
    return "deinit";
  }
  if (node.type === "secondary_constructor") {
    return "constructor";
  }
  for (const field of ["name", "property", "key"]) {
    const child = node.childForFieldName(field);
    if (child) {
      const name = nameFromNode(child);
      if (name) {
        return name;
      }
    }
  }
  const declarator = node.childForFieldName("declarator");
  if (declarator) {
    const name = declaratorName2(declarator);
    if (name) {
      return name;
    }
  }
  for (const child of node.namedChildren) {
    if (fieldIsName(child.type)) {
      const name = nameFromNode(child);
      if (name) {
        return name;
      }
    }
  }
  return "";
}
function fieldIsName(type) {
  return FIELD_NAME_NODE_TYPES.has(type);
}
function isFunctionValue(node) {
  if (!node) {
    return false;
  }
  if (FUNCTION_VALUE_TYPES.has(node.type)) {
    return true;
  }
  for (const child of node.namedChildren) {
    if (FUNCTION_VALUE_TYPES.has(child.type)) {
      return true;
    }
  }
  return false;
}
function extractFieldDeclarations(node) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const add = (name, isFunction = false) => {
    const clean = cleanName(name);
    if (!clean || seen.has(clean)) {
      return;
    }
    seen.add(clean);
    out.push({ name: clean, isFunction });
  };
  const directName = node.childForFieldName("name");
  if (directName && fieldIsName(directName.type)) {
    add(directName.text, isFunctionValue(node.childForFieldName("value")));
    return out;
  }
  const directDeclarator = node.childForFieldName("declarator");
  if (directDeclarator) {
    const name = declaratorName2(directDeclarator);
    if (name) {
      add(name, isFunctionValue(node.childForFieldName("value")));
    }
  }
  const visit = (current, depth) => {
    if (depth > 5) {
      return;
    }
    if (current !== node) {
      const nameField = current.childForFieldName("name");
      if (nameField && fieldIsName(nameField.type)) {
        add(
          nameField.text,
          isFunctionValue(current.childForFieldName("value") ?? current.childForFieldName("init"))
        );
        return;
      }
      const declarator = current.childForFieldName("declarator");
      if (declarator) {
        const name = declaratorName2(declarator);
        if (name) {
          add(name, isFunctionValue(current.childForFieldName("value") ?? current.childForFieldName("init")));
          return;
        }
      }
      if (DECL_NAME_LEAF_TYPES.has(current.type)) {
        add(current.text);
        return;
      }
    }
    const skip = /* @__PURE__ */ new Set();
    for (const field of ["value", "init", "body", "type", "accessor_list", "parameters", "formal_parameters"]) {
      const child = current.childForFieldName(field);
      if (child) {
        skip.add(child);
      }
    }
    for (const child of current.namedChildren) {
      if (skip.has(child)) {
        continue;
      }
      if (current === node) {
        const type = child.type;
        if (DECL_NAME_LEAF_TYPES.has(type)) {
          add(child.text, isFunctionValue(node.childForFieldName("value")));
        } else if (DECL_PLUMBING_TYPES.has(type)) {
          visit(child, depth + 1);
        }
        continue;
      }
      if (DECL_NAME_LEAF_TYPES.has(child.type)) {
        add(child.text);
      } else if (DECL_PLUMBING_TYPES.has(child.type)) {
        visit(child, depth + 1);
      }
    }
  };
  visit(node, 0);
  return out;
}
function receiverOwnerOf(node) {
  const receiver = node.childForFieldName("receiver");
  if (!receiver) {
    return void 0;
  }
  const findType = (current, depth) => {
    if (depth > 6) {
      return void 0;
    }
    if (current.type === "type_identifier") {
      const name = cleanName(current.text);
      return name || void 0;
    }
    for (const child of current.namedChildren) {
      const found = findType(child, depth + 1);
      if (found) {
        return found;
      }
    }
    return void 0;
  };
  return findType(receiver, 0);
}
function collectSymbolsFromTree(root, lines, totalLines) {
  const symbols = [];
  const seen = /* @__PURE__ */ new Set();
  const rangeOf = (node) => {
    const start = Math.max(1, node.startPosition.row + 1);
    let rawEnd = node.endPosition.row + 1;
    if (node.endPosition.column === 0 && node.endPosition.row > node.startPosition.row) {
      rawEnd -= 1;
    }
    const end = Math.min(Math.max(start, rawEnd), Math.max(start, totalLines));
    return { start, end };
  };
  const push = (symbol, node) => {
    if (!symbol.name) {
      return;
    }
    const { start, end } = rangeOf(node);
    const key = `${symbol.kind}|${symbol.name}|${start}|${end}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    symbols.push({ ...symbol, start, end });
  };
  const detailOf = (node) => {
    const raw = (lines[node.startPosition.row] ?? node.text.split(/\r?\n/)[0] ?? "").trim();
    return raw.slice(0, 100);
  };
  const visit = (node, containerName, depth) => {
    if (!node || depth > 64) {
      return;
    }
    const type = node.type;
    const containerOnlyField = CONTAINER_ONLY_NODE_TYPES.get(type);
    if (containerOnlyField) {
      const nameField = node.childForFieldName(containerOnlyField);
      const name = nameField ? nameFromNode(nameField) : "";
      const nextContainer = name || containerName;
      for (const child of node.namedChildren) {
        visit(child, nextContainer, depth + 1);
      }
      return;
    }
    if (CLASS_NODE_TYPES.has(type)) {
      const name = containerNameOf(node);
      if (name) {
        push({ kind: "class", name }, node);
      }
      const nextContainer = name || containerName;
      for (const child of node.namedChildren) {
        visit(child, nextContainer, depth + 1);
      }
      return;
    }
    if (METHOD_NODE_TYPES.has(type) || FUNCTION_NODE_TYPES.has(type)) {
      const name = callableNameOf(node);
      if (name) {
        const isMethod = METHOD_NODE_TYPES.has(type) || !!containerName || type.includes("method") || type.includes("constructor");
        let owner = containerName ?? void 0;
        if (!owner && type === "method_declaration") {
          owner = receiverOwnerOf(node);
        }
        push({ kind: isMethod ? "method" : "function", name, owner }, node);
      }
      return;
    }
    if (FIELD_NODE_TYPES.has(type)) {
      const declarations = extractFieldDeclarations(node);
      const detail = detailOf(node);
      for (const declaration of declarations) {
        const kind = declaration.isFunction ? containerName ? "method" : "function" : "field";
        push(
          {
            kind,
            name: declaration.name,
            owner: containerName ?? void 0,
            ...kind === "field" ? { detail } : {}
          },
          node
        );
      }
      return;
    }
    if (SKIP_SUBTREE_TYPES.has(type)) {
      return;
    }
    for (const child of node.namedChildren) {
      visit(child, containerName, depth + 1);
    }
  };
  visit(root, null, 0);
  return symbols;
}
function parseOutlineWithTreeSitter(path, content, lines) {
  const id = grammarIdForPath(path);
  if (!id) {
    return null;
  }
  const parser = parsers.get(id);
  const language = languages.get(id);
  if (!parser || !language) {
    return null;
  }
  let tree = null;
  try {
    tree = parser.parse(content);
    if (!tree || !tree.rootNode) {
      return null;
    }
    return collectSymbolsFromTree(tree.rootNode, lines, lines.length);
  } catch (error) {
    debugLog.info(`[\u9AA8\u67B6] Tree-sitter \u89E3\u6790\u5931\u8D25\uFF08${path}\uFF09\uFF1A${String(error)}`);
    return null;
  } finally {
    try {
      tree?.delete?.();
    } catch {
    }
  }
}

// ../deep9999-core/src/file-outline.ts
function splitFileLines(content) {
  if (!content) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  if (lines[lines.length - 1] === "" && /(?:\r?\n)$/.test(content)) {
    lines.pop();
  }
  return lines;
}
var KIND_LABEL = {
  class: "\u7C7B",
  method: "\u65B9\u6CD5",
  function: "\u51FD\u6570",
  field: "\u5E38\u91CF",
  property: "\u5C5E\u6027",
  section: "\u7AE0\u8282"
};
var CONTROL_KEYWORDS = /* @__PURE__ */ new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "try",
  "else",
  "do",
  "return",
  "new",
  "throw",
  "case",
  "super",
  "this",
  "assert",
  "synchronized",
  "with",
  "await"
]);
var PREFIX_TOKENS = /^(?:(?:export|default|async|function|const|let|var|get|set|public|private|protected|package|readonly|override|abstract|static|final|synchronized|native|default|strictfp|open|internal|suspend|inline|operator|infix|tailrec|external|data|sealed|enum|void)\s*)+$/;
function stripNoise(line) {
  let out = line.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");
  out = out.replace(/\/\*[\s\S]*?\*\//g, "");
  const lineComment = out.indexOf("//");
  if (lineComment >= 0) {
    out = out.slice(0, lineComment);
  }
  const blockStart = out.indexOf("/*");
  if (blockStart >= 0) {
    out = out.slice(0, blockStart);
  }
  return out;
}
function computeDepths(lines) {
  const depths = new Array(lines.length);
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    depths[i] = depth;
    const cleaned = stripNoise(lines[i]);
    for (const char of cleaned) {
      if (char === "{") {
        depth++;
      } else if (char === "}") {
        depth = Math.max(0, depth - 1);
      }
    }
  }
  return depths;
}
function findBlockEnd(depths, startIndex) {
  const base = depths[startIndex];
  let last = startIndex;
  for (let i = startIndex; i < depths.length; i++) {
    if (depths[i] > base) {
      last = i;
    } else if (i > startIndex && last > startIndex) {
      break;
    }
  }
  return last + 1;
}
function opensBlock(cleaned) {
  return /{\s*$/.test(cleaned);
}
function matchType(cleaned) {
  const match = cleaned.match(/\b(class|interface|enum|record|@interface|object|trait|struct)\s+([A-Za-z_$][\w$]*)/);
  if (!match) {
    return null;
  }
  return match[2];
}
function matchCallable(cleaned, allowBare = false) {
  const text = cleaned.trim();
  if (!text || text.startsWith("*") || text.startsWith("@") || text.startsWith("#")) {
    return null;
  }
  const paren = text.indexOf("(");
  if (paren <= 0) {
    return null;
  }
  const equals = text.indexOf("=");
  if (equals >= 0 && equals < paren) {
    return null;
  }
  let close = -1;
  let depthParen = 0;
  for (let index = paren; index < text.length; index++) {
    if (text[index] === "(") {
      depthParen++;
    } else if (text[index] === ")") {
      depthParen--;
      if (depthParen === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < paren) {
    return null;
  }
  const tail = text.slice(close + 1).trim();
  const tailOk = tail === "" || tail.startsWith("{") || tail.startsWith(":") && tail.length <= 80;
  if (!tailOk) {
    return null;
  }
  const before = text.slice(0, paren).trim();
  const nameMatch = before.match(/([A-Za-z_$][\w$]*)$/);
  if (!nameMatch) {
    return null;
  }
  const name = nameMatch[1];
  if (CONTROL_KEYWORDS.has(name)) {
    return null;
  }
  const prefix = before.slice(0, before.length - name.length).trim();
  if (!prefix) {
    return allowBare ? name : null;
  }
  if (/\bnew$/.test(prefix)) {
    return null;
  }
  const prefixTokens = prefix.split(/\s+/).filter(Boolean);
  const allModifiers = prefixTokens.every((token) => PREFIX_TOKENS.test(token));
  const lastToken = prefixTokens[prefixTokens.length - 1] ?? "";
  const looksLikeType = /^[A-Za-z_$][\w$.<>[\],?]*$/.test(lastToken);
  if (!allModifiers && !looksLikeType) {
    return null;
  }
  if (allModifiers && prefixTokens.length === 0) {
    return null;
  }
  return name;
}
function matchConstant(cleaned) {
  if (!/\b(?:static\s+final|final\s+static|const|static\s+readonly|readonly\s+static)\b/.test(cleaned)) {
    return null;
  }
  const match = cleaned.match(/([A-Za-z_$][\w$]*)\s*[:=]/);
  if (!match) {
    return null;
  }
  return { name: match[1], detail: cleaned.trim().slice(0, 100) };
}
function outlinePython(lines) {
  const symbols = [];
  const indentOf = (line) => line.length - line.replace(/^\s*/, "").length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^(\s*)(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/);
    if (!match) {
      continue;
    }
    const indent = indentOf(line);
    const kind = line.trimStart().startsWith("class ") ? "class" : "function";
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next.trim()) {
        continue;
      }
      if (indentOf(next) <= indent) {
        end = j;
        break;
      }
    }
    symbols.push({ kind, name: match[2], start: i + 1, end });
  }
  return symbols;
}
var CODE_EXTENSIONS = /* @__PURE__ */ new Set([
  "java",
  "kt",
  "kts",
  "ts",
  "tsx",
  "ets",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "cs",
  "go",
  "rs",
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hpp",
  "hh",
  "swift",
  "scala",
  "php",
  "rb",
  "groovy",
  "dart"
]);
var MARKDOWN_EXTENSIONS = /* @__PURE__ */ new Set(["md", "mdx", "markdown"]);
var STYLE_EXTENSIONS = /* @__PURE__ */ new Set(["css", "scss", "sass", "less", "styl", "stylus"]);
var HTML_EXTENSIONS = /* @__PURE__ */ new Set(["html", "htm", "vue", "svelte"]);
var JSON_EXTENSIONS = /* @__PURE__ */ new Set(["json", "jsonc"]);
var YAML_EXTENSIONS = /* @__PURE__ */ new Set(["yaml", "yml"]);
var INI_EXTENSIONS = /* @__PURE__ */ new Set(["toml", "ini", "cfg", "conf", "properties"]);
var SQL_EXTENSIONS = /* @__PURE__ */ new Set(["sql"]);
var SHELL_EXTENSIONS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "fish"]);
var HTML_BLOCK_TAGS = /* @__PURE__ */ new Set([
  "head",
  "body",
  "main",
  "header",
  "footer",
  "nav",
  "aside",
  "article",
  "section",
  "div",
  "form",
  "fieldset",
  "table",
  "thead",
  "tbody",
  "ul",
  "ol",
  "select",
  "dialog",
  "details",
  "template",
  "canvas",
  "svg",
  "script",
  "style"
]);
var HTML_VOID_TAGS = /* @__PURE__ */ new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr"
]);
var HTML_MAX_DEPTH = 2;
var HTML_MIN_LINES = 3;
var MAX_OUTLINE_CHARS = 2e6;
function extensionOf(path) {
  const match = path.match(/\.([A-Za-z0-9]+)$/);
  return match ? match[1].toLowerCase() : "";
}
function outlineSupportOf(path) {
  const extension = extensionOf(path);
  if (MARKDOWN_EXTENSIONS.has(extension)) {
    return "markdown";
  }
  if (STYLE_EXTENSIONS.has(extension)) {
    return "style";
  }
  if (HTML_EXTENSIONS.has(extension)) {
    return "html";
  }
  if (JSON_EXTENSIONS.has(extension)) {
    return "json";
  }
  if (YAML_EXTENSIONS.has(extension)) {
    return "yaml";
  }
  if (INI_EXTENSIONS.has(extension)) {
    return "ini";
  }
  if (SQL_EXTENSIONS.has(extension)) {
    return "sql";
  }
  if (SHELL_EXTENSIONS.has(extension)) {
    return "shell";
  }
  return CODE_EXTENSIONS.has(extension) ? "code" : "none";
}
function isStyle(path) {
  return STYLE_EXTENSIONS.has(extensionOf(path));
}
function isPython(path) {
  return /\.py$/i.test(path);
}
function isMarkdown(path) {
  return MARKDOWN_EXTENSIONS.has(extensionOf(path));
}
function outlineMarkdown(lines) {
  const symbols = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) {
      continue;
    }
    symbols.push({
      kind: "section",
      name: match[2].slice(0, 60),
      start: i + 1,
      end: i + 1,
      detail: `H${match[1].length}`
    });
  }
  for (let i = 0; i < symbols.length; i++) {
    symbols[i].end = i + 1 < symbols.length ? symbols[i + 1].start - 1 : lines.length;
  }
  return symbols;
}
function stripHtmlComment(line, state) {
  let out = "";
  let rest = line;
  while (rest.length > 0) {
    if (state.open) {
      const end = rest.indexOf("-->");
      if (end < 0) {
        return out;
      }
      rest = rest.slice(end + 3);
      state.open = false;
      continue;
    }
    const start = rest.indexOf("<!--");
    if (start < 0) {
      out += rest;
      break;
    }
    out += rest.slice(0, start);
    rest = rest.slice(start + 4);
    state.open = true;
  }
  return out;
}
function htmlBlockName(tag, attrs) {
  const id = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1];
  if (id) {
    return `${tag}#${id}`.slice(0, 60);
  }
  const cls = attrs.match(/\bclass\s*=\s*["']([^"']+)["']/i)?.[1];
  if (cls) {
    return `${tag}.${cls.trim().split(/\s+/).slice(0, 2).join(".")}`.slice(0, 60);
  }
  return tag;
}
function outlineHtml(lines) {
  const symbols = [];
  const stack = [];
  const comment = { open: false };
  let rawTag = "";
  const closeBlock = (line) => {
    const block = stack.pop();
    if (!block) {
      return;
    }
    const span = line - block.start + 1;
    const always = block.tag === "script" || block.tag === "style";
    if (span < HTML_MIN_LINES || !always && block.depth > HTML_MAX_DEPTH) {
      return;
    }
    symbols.push({ kind: "section", name: block.name, start: block.start, end: line });
  };
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    if (rawTag) {
      if (lines[i].toLowerCase().includes(`</${rawTag}`)) {
        rawTag = "";
        closeBlock(lineNo);
      }
      continue;
    }
    const text = stripHtmlComment(lines[i], comment);
    if (!text.trim()) {
      continue;
    }
    const tagRe = /<(\/?)([A-Za-z][\w:-]*)([^>]*)>/g;
    let match;
    while ((match = tagRe.exec(text)) !== null) {
      const tag = match[2].toLowerCase();
      if (match[1] === "/") {
        let index = -1;
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].tag === tag) {
            index = k;
            break;
          }
        }
        if (index < 0) {
          continue;
        }
        while (stack.length > index) {
          closeBlock(lineNo);
        }
        continue;
      }
      if (HTML_VOID_TAGS.has(tag) || /\/\s*$/.test(match[3])) {
        continue;
      }
      if (!HTML_BLOCK_TAGS.has(tag)) {
        continue;
      }
      stack.push({ tag, start: lineNo, name: htmlBlockName(tag, match[3]), depth: stack.length });
      if (tag === "script" || tag === "style") {
        rawTag = tag;
        break;
      }
    }
  }
  while (stack.length > 0) {
    closeBlock(lines.length);
  }
  symbols.sort((a, b) => a.start - b.start);
  return symbols;
}
function indentWidth(line) {
  let width = 0;
  for (const char of line) {
    if (char === " ") {
      width++;
    } else if (char === "	") {
      width += 4;
    } else {
      break;
    }
  }
  return width;
}
var STYLE_REGION_PATTERN = /^\s*\/\*\s*-{2,}\s*(.+?)\s*-{2,}\s*\*\/\s*$/;
function computeStyleDepths(lines) {
  const depths = new Array(lines.length);
  let depth = 0;
  let inBlockComment = false;
  for (let i = 0; i < lines.length; i++) {
    depths[i] = depth;
    let index = 0;
    const line = lines[i];
    while (index < line.length) {
      if (inBlockComment) {
        const close = line.indexOf("*/", index);
        if (close < 0) {
          break;
        }
        inBlockComment = false;
        index = close + 2;
        continue;
      }
      const open = line.indexOf("/*", index);
      if (open >= 0 && (line.indexOf("{", index) < 0 || open < line.indexOf("{", index))) {
        inBlockComment = true;
        index = open + 2;
        continue;
      }
      const char = line[index];
      if (char === "{") {
        depth++;
      } else if (char === "}") {
        depth = Math.max(0, depth - 1);
      }
      index++;
    }
  }
  return depths;
}
var STYLE_HEADER_SECTION = "\u6587\u4EF6\u5934 \xB7 \u53D8\u91CF\u4E0E\u5168\u5C40";
function rootVariableDetail(headLines) {
  const names = [];
  const seen = /* @__PURE__ */ new Set();
  for (const line of headLines) {
    const match = line.match(/^\s*(--[A-Za-z0-9-]+)\s*:/);
    if (!match) {
      continue;
    }
    const name = match[1];
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  if (names.length === 0) {
    return "";
  }
  const shown = names.slice(0, 16).join("\u3001");
  return `\u53D8\u91CF ${names.length} \u4E2A\uFF1A${shown}${names.length > 16 ? "\u2026" : ""}`;
}
function jsonSkeletonLine(line, state) {
  let cleaned = "";
  let index = 0;
  let inString = false;
  while (index < line.length) {
    const char = line[index];
    if (state.blockComment) {
      const close = line.indexOf("*/", index);
      if (close < 0) {
        break;
      }
      state.blockComment = false;
      index = close + 2;
      continue;
    }
    if (inString) {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === '"') {
        inString = false;
        cleaned += '""';
      }
      index++;
      continue;
    }
    if (char === '"') {
      inString = true;
      index++;
      continue;
    }
    if (char === "/" && line[index + 1] === "/") {
      break;
    }
    if (char === "/" && line[index + 1] === "*") {
      state.blockComment = true;
      index += 2;
      continue;
    }
    cleaned += char;
    index++;
  }
  return { cleaned, depthBefore: 0 };
}
function outlineJson(lines) {
  const state = { blockComment: false };
  const cleanedLines = [];
  const depthAfter = [];
  let depth = 0;
  let firstNonSpace = "";
  for (const line of lines) {
    const result = jsonSkeletonLine(line, state);
    cleanedLines.push(result.cleaned);
    if (!firstNonSpace) {
      firstNonSpace = result.cleaned.trim().slice(0, 1);
    }
    for (const char of result.cleaned) {
      if (char === "{" || char === "[") {
        depth++;
      } else if (char === "}" || char === "]") {
        depth = Math.max(0, depth - 1);
      }
    }
    depthAfter.push(depth);
  }
  if (firstNonSpace !== "{") {
    return [];
  }
  const lineDepth = [];
  let before = 0;
  for (let i = 0; i < lines.length; i++) {
    lineDepth.push(before);
    before = depthAfter[i] ?? before;
  }
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    if (lineDepth[i] !== 1) {
      continue;
    }
    const keyMatch = lines[i].match(/^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.*)$/);
    if (!keyMatch) {
      continue;
    }
    const after = keyMatch[2].replace(/\/\/.*$/, "").trim();
    let valueLine = -1;
    let opensBlock2 = false;
    if (after.startsWith("{") || after.startsWith("[")) {
      valueLine = i;
      opensBlock2 = true;
    } else if (!after) {
      for (let j = i + 1; j < lines.length; j++) {
        const next = cleanedLines[j].trim();
        if (!next) {
          continue;
        }
        if (next.startsWith("{") || next.startsWith("[")) {
          valueLine = j;
          opensBlock2 = true;
        }
        break;
      }
    }
    if (!opensBlock2 || valueLine < 0 || (depthAfter[valueLine] ?? 0) <= 1) {
      continue;
    }
    let end = lines.length - 1;
    for (let j = valueLine; j < lines.length; j++) {
      if (j > valueLine && depthAfter[j] === 1) {
        end = j;
        break;
      }
    }
    const name = keyMatch[1].replace(/\\"/g, '"').slice(0, 80);
    symbols.push({
      kind: "section",
      name,
      start: i + 1,
      end: end + 1,
      detail: after.startsWith("[") ? "\u6570\u7EC4" : "\u5BF9\u8C61"
    });
  }
  return symbols;
}
function outlineYaml(lines) {
  const entries = [];
  let inBlockScalar = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) {
      continue;
    }
    if (inBlockScalar) {
      if (/^\s+/.test(line)) {
        continue;
      }
      inBlockScalar = false;
    }
    if (/^\s/.test(line) || /^---/.test(line) || /^\.\.\./.test(line)) {
      continue;
    }
    const match = line.match(/^(['"]?)([^:#][^:]*?)\1\s*:\s*(.*)$/);
    if (!match) {
      continue;
    }
    const name = match[2].trim();
    if (!name || name.startsWith("- ")) {
      continue;
    }
    entries.push({ name: name.slice(0, 80), start: i + 1 });
    if (/^\s*[|>][+-]?\s*$/.test(match[3] ?? "")) {
      inBlockScalar = true;
    }
  }
  return entries.map((entry, index) => ({
    kind: "section",
    name: entry.name,
    start: entry.start,
    end: index + 1 < entries.length ? entries[index + 1].start - 1 : lines.length
  }));
}
function outlineIni(lines) {
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:[#;].*)?$/);
    if (!match) {
      continue;
    }
    const name = match[1].trim();
    if (name) {
      entries.push({ name: name.slice(0, 80), start: i + 1 });
    }
  }
  return entries.map((entry, index) => ({
    kind: "section",
    name: entry.name,
    start: entry.start,
    end: index + 1 < entries.length ? entries[index + 1].start - 1 : lines.length
  }));
}
function outlineSql(lines) {
  const symbols = [];
  const statementPattern = /^(?:CREATE|ALTER)\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:UNIQUE\s+)?(TABLE|VIEW|FUNCTION|PROCEDURE|TRIGGER|INDEX|SCHEMA|TYPE|DATABASE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"\[\]\w.$]+)/i;
  let start = -1;
  let buffer = "";
  let quoted = "";
  const feed = (text) => {
    const line = text.replace(/--.*$/, "");
    if (start < 0 && line.trim()) {
      start = currentLine;
    }
    buffer += ` ${line}`;
    for (const char of line) {
      if (quoted) {
        if (char === quoted) {
          quoted = "";
        }
      } else if (char === "'" || char === '"' || char === "`") {
        quoted = char;
      } else if (char === ";") {
        finalize();
      }
    }
  };
  let currentLine = 0;
  const finalize = () => {
    const statement = buffer.trim();
    if (statement && start > 0) {
      const match = statement.match(statementPattern);
      if (match) {
        const kind = match[1].toUpperCase();
        const name = match[2].replace(/^[`"\[]|[`"\]]$/g, "");
        symbols.push({
          kind: "section",
          name: `${kind} ${name}`.slice(0, 80),
          start,
          end: currentLine
        });
      }
    }
    buffer = "";
    start = -1;
    quoted = "";
  };
  for (let i = 0; i < lines.length; i++) {
    currentLine = i + 1;
    feed(lines[i]);
  }
  finalize();
  return symbols;
}
function outlineShell(lines) {
  const depths = computeStyleDepths(lines);
  const symbols = [];
  const functionPattern = /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*(?:\{|$)|^\s*function\s+([A-Za-z_][\w-]*)\s*(?:\(\s*\))?\s*\{/;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(functionPattern);
    if (!match) {
      continue;
    }
    const name = match[1] ?? match[2];
    const base = depths[i];
    let end = i + 1;
    for (let j = i + 1; j < lines.length; j++) {
      end = j + 1;
      if (depths[j] <= base && lines[j].trim()) {
        break;
      }
    }
    if (end > lines.length) {
      end = lines.length;
    }
    symbols.push({ kind: "function", name, start: i + 1, end });
  }
  return symbols;
}
function outlineStyle(lines) {
  const regions = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(STYLE_REGION_PATTERN);
    if (match) {
      regions.push({ name: match[1], start: i + 1 });
    }
  }
  if (regions.length >= 3) {
    const sections = regions.map((region, index) => ({
      kind: "section",
      name: region.name.slice(0, 60),
      start: region.start,
      end: index + 1 < regions.length ? regions[index + 1].start - 1 : lines.length
    }));
    if (regions[0].start > 1) {
      const headEnd = regions[0].start - 1;
      sections.unshift({
        kind: "section",
        name: STYLE_HEADER_SECTION,
        start: 1,
        end: headEnd,
        detail: rootVariableDetail(lines.slice(0, headEnd))
      });
    }
    return sections;
  }
  const depths = computeStyleDepths(lines);
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    if (depths[i] !== 0) {
      continue;
    }
    const trimmed = lines[i].trim();
    if (!trimmed.endsWith("{") || trimmed.startsWith("/*") || trimmed.startsWith("//")) {
      continue;
    }
    const selector = trimmed.slice(0, -1).trim();
    if (!selector) {
      continue;
    }
    let end = i + 1;
    for (let j = i + 1; j < lines.length; j++) {
      if (depths[j] === 0) {
        end = j;
        break;
      }
      end = j + 1;
    }
    symbols.push({ kind: "section", name: selector.slice(0, 80), start: i + 1, end });
  }
  return symbols;
}
var DRILL_SKIP_PREFIX = /^(?:const|let|var|return|export|import|function|class|interface|type|enum|declare|public|private|protected|static|final|readonly|async|await|if|for|while|switch|catch|try|else|do|break|continue|case|default|new|throw|yield|with)\b/;
function matchDrillEntry(clean, line) {
  const reg = clean.match(
    /^[\w$.]+\.(?:handle|handleOnce|on|once|addListener|register|addCommand|command|createElement|route|get|post|put|delete|patch)\(\s*['"`]([^'"`]{1,80})['"`]/
  );
  if (reg) {
    return { label: reg[1], line };
  }
  const cs = clean.match(/^case\s+(['"`]?[^:'"`]{1,60}['"`]?)\s*:/);
  if (cs) {
    return { label: `case ${cs[1]}`, line };
  }
  const stateDecl = clean.match(/^const\s*\[\s*([\w$]+)\s*,\s*set[\w$]*\s*\]/);
  if (stateDecl) {
    return { label: `state ${stateDecl[1]}`, line };
  }
  const fnDecl = clean.match(
    /^const\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|useCallback|useMemo|useRef|\([^)]*\)\s*(?::[^=]+)?=>)/
  );
  if (fnDecl) {
    return { label: `fn ${fnDecl[1]}`, line };
  }
  if (DRILL_SKIP_PREFIX.test(clean)) {
    return null;
  }
  const key = clean.match(/^['"]?([A-Za-z_$][\w$-]{1,60})['"]?\s*:\s*\S/);
  if (key) {
    return { label: key[1], line };
  }
  return null;
}
function drillEntries(lines, symbol, max) {
  const children = [];
  let total = 0;
  const declaration = lines[symbol.start - 1] ?? "";
  const base = indentWidth(declaration);
  let previous = "";
  for (let index = symbol.start; index < symbol.end; index++) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      continue;
    }
    const indent = indentWidth(line);
    if (indent <= base || indent > base + 4) {
      continue;
    }
    const clean = line.trim();
    if (!clean) {
      continue;
    }
    const entry = matchDrillEntry(clean, index + 1);
    if (!entry || entry.label === previous) {
      continue;
    }
    previous = entry.label;
    total++;
    if (children.length < max) {
      children.push(entry);
    }
  }
  return { children, total };
}
function styleSamplesIn(lines, symbol, max = 3) {
  const depths = computeStyleDepths(lines);
  const samples = [];
  for (let i = symbol.start; i < symbol.end; i++) {
    if (depths[i] !== 0) {
      continue;
    }
    const trimmed = lines[i].trim();
    if (!trimmed.endsWith("{") || trimmed.startsWith("/*") || trimmed.startsWith("//")) {
      continue;
    }
    const selector = trimmed.slice(0, -1).trim();
    if (!selector || selector.startsWith("@")) {
      continue;
    }
    samples.push(selector.slice(0, 40));
    if (samples.length >= max) {
      break;
    }
  }
  return samples;
}
function parenBalance(text) {
  let balance = 0;
  for (const char of text) {
    if (char === "(") {
      balance++;
    } else if (char === ")") {
      balance--;
    }
  }
  return balance;
}
function collectDeclaration(lines, startIndex, initial) {
  let text = initial;
  let balance = parenBalance(stripNoise(initial));
  let cursor = startIndex;
  while (balance > 0 && cursor - startIndex < 200 && cursor + 1 < lines.length) {
    cursor++;
    const next = stripNoise(lines[cursor]);
    text += ` ${next.trim()}`;
    balance += parenBalance(next);
  }
  return text;
}
function declarationEndLine(lines, startIndex, initial) {
  let balance = 0;
  for (let i = startIndex; i < lines.length && i - startIndex < 500; i++) {
    const text = stripNoise(i === startIndex ? initial : lines[i]);
    for (const char of text) {
      if (char === "{" || char === "[" || char === "(") {
        balance += 1;
      } else if (char === "}" || char === "]" || char === ")") {
        balance = Math.max(0, balance - 1);
      }
    }
    const continues = balance > 0 || /(?:[=(\[{,?:]|&&|\|\||\?\?|=>|[+\-*/])$/.test(text.trimEnd());
    if (!continues) {
      return i + 1;
    }
  }
  return startIndex + 1;
}
function languageLabel(path) {
  const extension = extensionOf(path);
  const map = {
    java: "Java",
    kt: "Kotlin",
    kts: "Kotlin",
    ts: "TypeScript",
    tsx: "TypeScript",
    js: "JavaScript",
    jsx: "JavaScript",
    mjs: "JavaScript",
    cjs: "JavaScript",
    py: "Python",
    cs: "C#",
    go: "Go",
    rs: "Rust",
    c: "C",
    cpp: "C++",
    h: "C/C++",
    hpp: "C++",
    swift: "Swift",
    scala: "Scala",
    php: "PHP",
    rb: "Ruby",
    groovy: "Groovy",
    dart: "Dart",
    md: "Markdown",
    mdx: "MDX",
    json: "JSON",
    jsonc: "JSON",
    yaml: "YAML",
    yml: "YAML",
    toml: "TOML",
    ini: "INI",
    css: "CSS",
    scss: "SCSS",
    less: "Less",
    html: "HTML",
    htm: "HTML",
    vue: "Vue",
    svelte: "Svelte",
    xml: "XML",
    svg: "SVG",
    sql: "SQL",
    sh: "Shell",
    bash: "Shell",
    zsh: "Shell",
    ps1: "PowerShell",
    txt: "\u7EAF\u6587\u672C",
    log: "\u65E5\u5FD7",
    csv: "CSV"
  };
  return map[extension] ?? (extension ? extension.toUpperCase() : "\u65E0\u6269\u5C55\u540D");
}
var DEFAULT_DRILL_MIN_LINES = 150;
function outlineTypeScript(path, content, lines, ts) {
  const extension = extensionOf(path);
  const scriptKind = extension === "tsx" ? ts.ScriptKind.TSX : extension === "ts" || extension === "mts" || extension === "cts" ? ts.ScriptKind.TS : null;
  if (scriptKind === null) {
    return null;
  }
  let source;
  try {
    source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKind);
  } catch {
    return null;
  }
  const lineOf = (position) => source.getLineAndCharacterOfPosition(Math.min(Math.max(position, 0), content.length)).line + 1;
  const rangeOf = (node) => ({
    start: lineOf(node.getStart(source)),
    // node.end 落在结束 token 之后；-1 指到最后一个字符，避免多行声明把结尾算到下一行。
    end: lineOf(Math.max(node.getStart(source), node.end - 1))
  });
  const textDetail = (node) => (lines[lineOf(node.getStart(source)) - 1] ?? "").trim().slice(0, 100);
  const symbols = [];
  const ownerOf = (node) => {
    let cursor = node.parent;
    while (cursor) {
      if (ts.isClassDeclaration(cursor) || ts.isInterfaceDeclaration(cursor)) {
        return cursor.name?.text;
      }
      cursor = cursor.parent;
    }
    return void 0;
  };
  const collectCallable = (node, name, kind, owner) => {
    symbols.push({ kind, name, owner, ...rangeOf(node) });
  };
  const walk = (node) => {
    if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      if (node.name) {
        collectCallable(node, node.name.text, "class");
      }
      for (const member of node.members) {
        if ((ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || // 仅 TS/TSX AST 路径收录接口方法签名，其它语言/文本兜底不受影响。
        ts.isInterfaceDeclaration(node) && ts.isMethodSignature(member)) && member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) {
          collectCallable(member, member.name.text, "method", node.name?.text);
        } else if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
          symbols.push({
            kind: "field",
            name: member.name.text,
            owner: node.name?.text,
            detail: textDetail(member),
            ...rangeOf(member)
          });
        } else if (ts.isInterfaceDeclaration(node) && ts.isPropertySignature(member) && member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) {
          symbols.push({
            kind: "property",
            name: member.name.text,
            owner: node.name?.text,
            detail: textDetail(member),
            ...rangeOf(member)
          });
        }
      }
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      collectCallable(node, node.name.text, "class");
      return;
    }
    if (ts.isFunctionDeclaration(node)) {
      if (node.name) {
        collectCallable(node, node.name.text, "function", ownerOf(node));
      }
      return;
    }
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          continue;
        }
        const init = declaration.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          collectCallable(node, declaration.name.text, "function", ownerOf(node));
        } else {
          symbols.push({
            kind: "field",
            name: declaration.name.text,
            owner: ownerOf(node),
            detail: textDetail(node),
            ...rangeOf(node)
          });
        }
      }
      return;
    }
    if (ts.isModuleDeclaration(node) && node.body && ts.isModuleBlock(node.body)) {
      for (const statement of node.body.statements) {
        walk(statement);
      }
      return;
    }
  };
  for (const statement of source.statements) {
    walk(statement);
  }
  return symbols;
}
function buildOutline(path, content, options = {}) {
  const lines = splitFileLines(content);
  const total = lines.length;
  const support = outlineSupportOf(path);
  if (support === "none") {
    return {
      text: [
        `\u6587\u4EF6\uFF1A${path}\uFF08\u5171 ${total} \u884C\uFF0C${languageLabel(path)}\uFF09`,
        "\u8BE5\u7C7B\u578B\u6CA1\u6709\u53EF\u89E3\u6790\u7684\u7ED3\u6784\u7D22\u5F15\uFF08\u76EE\u524D\u652F\u6301\u4EE3\u7801\u6587\u4EF6\u3001CSS/SCSS/LESS \u6837\u5F0F\u8868\u3001Markdown \u6807\u9898\u3001HTML/Vue/Svelte \u533A\u5757\u3001JSON\u3001YAML\u3001TOML/INI\u3001SQL\u3001Shell \u51FD\u6570\uFF09\u3002\u5EFA\u8BAE\u6539\u7528 files_search_auto_locate \u641C\u5185\u5BB9\u5B9A\u4F4D\u3002"
      ].join("\n"),
      symbolCount: 0,
      status: "unsupported",
      totalLines: total
    };
  }
  if (content.length > MAX_OUTLINE_CHARS) {
    return {
      text: [
        `\u6587\u4EF6\uFF1A${path}\uFF08\u5171 ${total} \u884C\uFF0C${Math.round(content.length / 1024)} KB\uFF0C${languageLabel(path)}\uFF09`,
        `\u6587\u4EF6\u8D85\u8FC7\u7ED3\u6784\u7D22\u5F15\u4E0A\u9650 ${Math.round(MAX_OUTLINE_CHARS / 1024)} KB\uFF08\u591A\u4E3A\u6253\u5305\u538B\u7F29\u4EA7\u7269\uFF09\uFF0C\u672A\u505A\u89E3\u6790\u3002`
      ].join("\n"),
      symbolCount: 0,
      status: "too-large",
      totalLines: total
    };
  }
  const collected = isPython(path) ? outlinePython(lines) : isMarkdown(path) ? outlineMarkdown(lines) : support === "html" ? outlineHtml(lines) : isStyle(path) ? outlineStyle(lines) : support === "json" ? outlineJson(lines) : support === "yaml" ? outlineYaml(lines) : support === "ini" ? outlineIni(lines) : support === "sql" ? outlineSql(lines) : support === "shell" ? outlineShell(lines) : (() => {
    const ts = loadTypeScriptSync();
    if (ts) {
      const astSymbols = outlineTypeScript(path, content, lines, ts);
      if (astSymbols && astSymbols.length > 0) {
        return astSymbols;
      }
    }
    const treeSitterSymbols = parseOutlineWithTreeSitter(path, content, lines);
    if (treeSitterSymbols && treeSitterSymbols.length > 0) {
      return treeSitterSymbols;
    }
    const depths = computeDepths(lines);
    const result = [];
    let currentType = null;
    for (let i = 0; i < lines.length; i++) {
      if (depths[i] > 1) {
        continue;
      }
      const raw = stripNoise(lines[i]);
      if (!raw.trim()) {
        continue;
      }
      const cleaned = parenBalance(raw) > 0 ? collectDeclaration(lines, i, raw) : raw;
      const typeName = matchType(cleaned);
      if (typeName && depths[i] === 0) {
        const symbol = {
          kind: "class",
          name: typeName,
          start: i + 1,
          end: opensBlock(cleaned) ? findBlockEnd(depths, i) : i + 1
        };
        result.push(symbol);
        currentType = symbol;
        continue;
      }
      const callable = matchCallable(cleaned, depths[i] === 1 && currentType !== null);
      if (callable) {
        result.push({
          kind: depths[i] === 0 ? "function" : "method",
          name: callable,
          start: i + 1,
          end: opensBlock(cleaned) ? findBlockEnd(depths, i) : i + 1,
          ...currentType && depths[i] > 0 ? { owner: currentType.name } : {}
        });
        continue;
      }
      const constant = matchConstant(cleaned);
      if (constant) {
        result.push({
          kind: "field",
          name: constant.name,
          start: i + 1,
          end: declarationEndLine(lines, i, raw),
          detail: constant.detail,
          ...currentType ? { owner: currentType.name } : {}
        });
      }
    }
    return result;
  })();
  const functions = collected.filter((symbol) => symbol.kind === "function");
  const pruned = functions.length ? collected.filter(
    (symbol) => symbol.kind === "class" || !functions.some(
      (fn) => fn !== symbol && fn.start <= symbol.start && fn.end >= symbol.end
    )
  ) : collected;
  const fields = pruned.filter((symbol) => symbol.kind === "field");
  const keptFields = new Set(
    fields.filter((symbol) => /^[A-Z][A-Z0-9_]{1,}$/.test(symbol.name)).slice(0, 40).map((symbol) => `${symbol.name}@${symbol.start}`)
  );
  const symbols = pruned.filter(
    (symbol) => symbol.kind !== "field" || keptFields.has(`${symbol.name}@${symbol.start}`)
  );
  const types = symbols.filter((symbol) => symbol.kind === "class");
  for (const symbol of symbols) {
    if (symbol.owner || symbol.kind === "class") {
      continue;
    }
    const owner = types.find((type) => type.start <= symbol.start && type.end >= symbol.end);
    if (owner) {
      symbol.owner = owner.name;
    }
  }
  const header = `\u6587\u4EF6\uFF1A${path}\uFF08\u5171 ${total} \u884C\uFF0C${languageLabel(path)}\uFF09`;
  if (symbols.length === 0) {
    return {
      text: [
        header,
        support === "html" ? "\u6CA1\u6709\u8BC6\u522B\u5230 3 \u884C\u4EE5\u4E0A\u7684\u5757\u7EA7\u6807\u7B7E\uFF08\u53EF\u80FD\u662F\u6A21\u677F\u7247\u6BB5\u6216\u5355\u884C\u538B\u7F29\u4EA7\u7269\uFF09\u3002" : support === "style" ? "\u6CA1\u6709\u8BC6\u522B\u5230\u6837\u5F0F\u8868\u5206\u533A\u6216\u9876\u5C42\u9009\u62E9\u5668\u3002" : support === "json" ? "\u6CA1\u6709\u8BC6\u522B\u5230\u9876\u5C42\u5BF9\u8C61\u5757\uFF08\u53EF\u80FD\u662F\u5355\u884C\u538B\u7F29 JSON \u6216\u9876\u5C42\u6570\u7EC4\uFF09\u3002" : support === "yaml" ? "\u6CA1\u6709\u8BC6\u522B\u5230\u9876\u5C42 key\uFF08\u53EF\u80FD\u662F\u7EAF\u5217\u8868\u6216\u6CE8\u91CA\u6587\u4EF6\uFF09\u3002" : support === "ini" ? "\u6CA1\u6709\u8BC6\u522B\u5230 [section] \u5206\u533A\u3002" : support === "sql" ? "\u6CA1\u6709\u8BC6\u522B\u5230 CREATE/ALTER \u8868\u3001\u89C6\u56FE\u3001\u51FD\u6570\u7B49\u5BF9\u8C61\u3002" : "\u6CA1\u6709\u8BC6\u522B\u5230\u7C7B / \u65B9\u6CD5 / \u6807\u9898\u7EA7\u7ED3\u6784\uFF08\u53EF\u80FD\u662F\u7EAF\u6A21\u677F\u3001\u538B\u7F29\u4EA7\u7269\uFF0C\u6216\u6574\u4E2A\u6587\u4EF6\u90FD\u7531\u7BAD\u5934\u51FD\u6570\u7EC4\u6210\uFF09\u3002"
      ].join("\n"),
      symbolCount: 0,
      status: "empty",
      totalLines: total
    };
  }
  const effective = symbols;
  const maxSymbols = Math.max(20, Math.min(options.maxSymbols ?? 240, 600));
  const capped = effective.slice(0, maxSymbols);
  const drillMin = Math.max(0, options.drillMinLines ?? DEFAULT_DRILL_MIN_LINES);
  const styleMode = support === "style";
  const htmlMode = support === "html";
  if (styleMode) {
    for (const symbol of capped) {
      if (symbol.name === STYLE_HEADER_SECTION && symbol.detail) {
        continue;
      }
      const samples = styleSamplesIn(lines, symbol, 3);
      if (samples.length > 0) {
        symbol.detail = `${samples.join(" / ")}${symbol.detail ? ` ${symbol.detail}` : ""}`;
      }
    }
  } else if (drillMin > 0) {
    for (const symbol of capped) {
      if (symbol.kind === "field" || symbol.kind === "property" || symbol.kind === "section") {
        continue;
      }
      if (symbol.end - symbol.start + 1 < drillMin) {
        continue;
      }
      const drilled = drillEntries(lines, symbol, 120);
      if (drilled.children.length > 0) {
        symbol.children = drilled.children;
        symbol.childTotal = drilled.total;
      }
    }
  }
  const rows = [];
  let childBudget = 400;
  for (const symbol of capped) {
    const kindLabel = symbol.kind !== "section" ? KIND_LABEL[symbol.kind] : styleMode ? "\u5206\u533A" : htmlMode ? "\u533A\u5757" : KIND_LABEL.section;
    const label = `${kindLabel} ${symbol.name}`;
    const childNote = symbol.children ? `\uFF08\u5185\u542B ${symbol.childTotal ?? symbol.children.length} \u9879\uFF09` : "";
    const suffix = symbol.kind === "field" || symbol.kind === "property" || symbol.kind === "section" ? symbol.detail ? `  ${symbol.detail}` : "" : symbol.owner ? `  \u2039${symbol.owner}\u203A` : "";
    rows.push(`${label}${suffix}${childNote}`);
    if (!symbol.children) {
      continue;
    }
    for (const child of symbol.children) {
      if (childBudget <= 0) {
        rows.push("  \u2026\uFF08\u5B50\u6761\u76EE\u8FC7\u591A\uFF0C\u5DF2\u622A\u65AD\uFF1B\u53EF\u7528 file_read \u7684 lines + symbol \u8BFB\u53D6\uFF09");
        break;
      }
      childBudget--;
      rows.push(`  ${child.label}`);
    }
  }
  const notes = [];
  if (capped.length < effective.length) {
    notes.push(`\uFF08\u7B26\u53F7\u8F83\u591A\uFF0C\u53EA\u5217\u51FA\u524D ${capped.length} \u4E2A\uFF0C\u5171 ${effective.length} \u4E2A\uFF09`);
  }
  return {
    text: [
      header,
      `\u7ED3\u6784\u7D22\u5F15\uFF08${effective.length} \u4E2A\u7B26\u53F7\uFF09\uFF1A`,
      ...rows,
      ...notes,
      "\u7528\u6CD5\uFF1A\u6309\u7D22\u5F15\u6311\u4E2D\u76EE\u6807\u7B26\u53F7\uFF0C\u518D\u7528 file_read \u7684 lines\uFF08symbol\uFF09\u8BFB\u53D6\u6B63\u6587\uFF1B\u4E0D\u8981\u9760\u8FDE\u7EED\u8BD5\u8BFB\u6765\u6478\u7D22\u540C\u4E00\u4E2A\u5927\u6587\u4EF6\u3002"
    ].join("\n"),
    symbolCount: effective.length,
    status: "ok",
    totalLines: total,
    symbols
  };
}

// ../deep9999-core/src/project.ts
import { createHash as createHash3 } from "node:crypto";
import {
  closeSync,
  existsSync as existsSync6,
  openSync,
  readdirSync as readdirSync5,
  readFileSync as readFileSync5,
  readSync,
  realpathSync,
  statSync as statSync4,
  unlinkSync
} from "node:fs";
import { basename as basename2, dirname as dirname2, extname as extname3, isAbsolute as isAbsolute2, join as join6, relative as relative2, resolve, sep } from "node:path";

// ../deep9999-core/src/dir-profile.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync5, readdirSync as readdirSync4, readFileSync as readFileSync4 } from "node:fs";
import { extname as extname2, join as join5 } from "node:path";
var EXCLUDED_DIRS = /* @__PURE__ */ new Set([
  ".git",
  ".svn",
  ".hg",
  ".idea",
  ".vscode",
  ".gradle",
  ".mvn",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".angular",
  ".output",
  ".turbo",
  ".parcel-cache",
  ".cache",
  ".tmp",
  ".pnpm-store",
  ".venv",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "venv",
  "__pycache__",
  "node_modules",
  "bower_components",
  "jspm_packages",
  "dist",
  "build",
  "out",
  "target",
  "bin",
  "obj",
  "coverage",
  "htmlcov",
  "storybook-static",
  "vendor"
]);
var ARTIFACT_DIR_NAME = /^(out|dist|build|release|bundles?)([-._](prev|old|tmp|bak|backup|copy|dist|\d)|)$/i;
var DOT_ALLOWLIST = /* @__PURE__ */ new Set([".github", ".storybook", ".devcontainer"]);
var MAX_DEPTH = 2;
var MAX_OUTLINE_ENTRIES = 400;
var cache = /* @__PURE__ */ new Map();
var SOURCE_EXTENSIONS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".jsx",
  ".vue",
  ".svelte",
  ".java",
  ".kt",
  ".kts",
  ".groovy",
  ".scala",
  ".py",
  ".go",
  ".rs",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".dart",
  ".lua",
  ".r",
  ".m",
  ".mm",
  ".sql",
  ".sh",
  ".bash",
  ".ps1"
]);
var HASHED_BUNDLE_NAME = /[-.][A-Za-z0-9_-]{8,}\.(js|mjs|cjs|css)$/;
var BUILD_EXTENSIONS = /* @__PURE__ */ new Set([".js", ".mjs", ".cjs", ".map", ".css", ".html"]);
function hashText(text) {
  return createHash2("sha1").update(text).digest("hex").slice(0, 16);
}
function profileFile(root) {
  return projectDataPath(root, "dir-profile.json");
}
function legacyProfileFile(root) {
  return userDataPath("dir-profiles", `${hashText(root)}.json`);
}
function norm(path) {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}
function scanTree(root) {
  const out = [];
  const visit = (abs, rel, depth) => {
    if (out.length >= MAX_OUTLINE_ENTRIES) {
      return;
    }
    let entries;
    try {
      entries = readdirSync4(abs, { withFileTypes: true });
    } catch {
      return;
    }
    const info = {
      rel,
      files: 0,
      dirs: 0,
      ext: /* @__PURE__ */ new Map(),
      samples: [],
      hashed: 0,
      skipped: false
    };
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        info.dirs++;
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        const staticSkip = EXCLUDED_DIRS.has(entry.name) || ARTIFACT_DIR_NAME.test(entry.name);
        if (staticSkip || depth >= MAX_DEPTH) {
          out.push({
            rel: childRel,
            files: 0,
            dirs: 0,
            ext: /* @__PURE__ */ new Map(),
            samples: [],
            hashed: 0,
            skipped: staticSkip
          });
          continue;
        }
        visit(join5(abs, entry.name), childRel, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      info.files++;
      const ext = extname2(entry.name).toLowerCase() || "(none)";
      info.ext.set(ext, (info.ext.get(ext) ?? 0) + 1);
      if (HASHED_BUNDLE_NAME.test(entry.name)) {
        info.hashed++;
      }
      if (info.samples.length < 3) {
        info.samples.push(entry.name);
      }
    }
    out.push(info);
  };
  visit(root, "", 0);
  return out;
}
function fingerprintOf(infos, includeLines = []) {
  const paths = infos.map((info) => info.rel).filter((rel) => rel !== "").sort();
  return hashText([...paths, "#scan", ...[...includeLines].sort()].join("\n"));
}
function extensionSummary(info) {
  const parts = [...info.ext.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([ext, count]) => `${ext}:${count}`);
  return parts.join(" ") || "\uFF08\u65E0\u6587\u4EF6\uFF09";
}
function looksLikeArtifact(info) {
  if (info.files < 20) {
    return false;
  }
  let source = 0;
  let built = 0;
  let maps = 0;
  for (const [ext, count] of info.ext) {
    if (SOURCE_EXTENSIONS.has(ext)) {
      source += count;
    }
    if (BUILD_EXTENSIONS.has(ext)) {
      built += count;
    }
    if (ext === ".map") {
      maps += count;
    }
  }
  if (source > 0 || built / info.files < 0.85) {
    return false;
  }
  return maps > 0 || info.hashed > 0;
}
var SCAN_INCLUDE_FILE = ".deep9999";
var LEGACY_INCLUDE_FILE = ".deep9999scan";
function readIncludeFile(root) {
  const lines = [];
  for (const name of [SCAN_INCLUDE_FILE, LEGACY_INCLUDE_FILE]) {
    const file = join5(root, name);
    if (!existsSync5(file)) {
      continue;
    }
    try {
      lines.push(
        ...readFileSync4(file, "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).map((line) => norm(line.replace(/^\//, ""))).filter((line) => line && !line.includes("*") && !line.includes("?"))
      );
    } catch {
    }
  }
  return lines;
}
function readGitignoreDirs(root) {
  const file = join5(root, ".gitignore");
  if (!existsSync5(file)) {
    return [];
  }
  let text = "";
  try {
    text = readFileSync4(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    if (/[*?[\]]/.test(line)) {
      continue;
    }
    const rel = norm(line.replace(/^\//, ""));
    if (!rel || rel === "." || rel === "..") {
      continue;
    }
    try {
      if (existsSync5(join5(root, rel))) {
        out.push(rel);
      }
    } catch {
    }
  }
  return out;
}
function ruleExcludes(root, infos, includes) {
  const excludes = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (path, reason, source) => {
    const key = norm(path);
    if (!key || seen.has(key)) {
      return;
    }
    if (excludes.some((item) => isUnder(key, item.path))) {
      return;
    }
    seen.add(key);
    excludes.push({ path: key, reason, source });
  };
  const allowed = (rel) => includes.some((item) => isUnder(rel, item)) || rel.split("/").some((part) => DOT_ALLOWLIST.has(part));
  for (const info of infos) {
    if (!info.rel) {
      continue;
    }
    const name = info.rel.slice(info.rel.lastIndexOf("/") + 1);
    if (EXCLUDED_DIRS.has(name)) {
      push(info.rel, "\u56FA\u5B9A\u6392\u9664\u7684\u4F9D\u8D56/\u7F13\u5B58\u76EE\u5F55", "rule");
      continue;
    }
    if (ARTIFACT_DIR_NAME.test(name)) {
      push(info.rel, "\u6784\u5EFA\u6B8B\u7559\u76EE\u5F55\uFF08\u4EA7\u7269\u8BCD + \u7248\u672C\u540E\u7F00\uFF09", "rule");
      continue;
    }
    if (name.startsWith(".") && !allowed(info.rel)) {
      push(info.rel, "\u70B9\u5F00\u5934\u76EE\u5F55\u9ED8\u8BA4\u4E0D\u68C0\u7D22", "dot");
      continue;
    }
    if (looksLikeArtifact(info)) {
      push(info.rel, `\u65E0\u6E90\u7801\u6587\u4EF6\uFF0C${extensionSummary(info)}`, "rule");
    }
  }
  for (const rel of readGitignoreDirs(root)) {
    push(rel, ".gitignore \u5FFD\u7565", "gitignore");
  }
  return excludes.filter(
    (item) => !excludes.some((other) => other !== item && isUnder(item.path, other.path))
  );
}
function mergeIncludes(...groups) {
  return [...new Set(groups.flat().filter(Boolean))];
}
function isUnder(path, parent) {
  return path === parent || path.startsWith(`${parent}/`);
}
function loadFromDisk(root) {
  try {
    const current = profileFile(root);
    const legacy = legacyProfileFile(root);
    const source = existsSync5(current) ? current : existsSync5(legacy) ? legacy : current;
    const raw = readJson(source, null);
    if (!raw || raw.version !== 1 || !Array.isArray(raw.excludes)) {
      return null;
    }
    const includes = Array.isArray(raw.includes) ? raw.includes.map(norm) : [];
    const profile = {
      ...raw,
      includes,
      effectiveIncludes: mergeIncludes(includes, readIncludeFile(root)),
      judged: Array.isArray(raw.judged) ? raw.judged : []
    };
    if (source === legacy) {
      saveToDisk(root, profile);
    }
    return profile;
  } catch {
    return null;
  }
}
function saveToDisk(root, profile) {
  try {
    const { effectiveIncludes: _ignored, ...persisted } = profile;
    writeTextFile(profileFile(root), JSON.stringify(persisted, null, 2));
  } catch (error) {
    debugLog.info(`[\u76EE\u5F55\u753B\u50CF] \u843D\u76D8\u5931\u8D25\uFF08\u4E0D\u5F71\u54CD\u672C\u6B21\u8FD0\u884C\uFF09\uFF1A${String(error)}`);
  }
}
function getDirProfile(root) {
  const cached = cache.get(root);
  if (cached) {
    return cached.profile;
  }
  const infos = scanTree(root);
  const fileIncludes = readIncludeFile(root);
  const fingerprint = fingerprintOf(infos, fileIncludes);
  const disk = loadFromDisk(root);
  if (disk && disk.fingerprint === fingerprint) {
    cache.set(root, { profile: disk, checkedAt: Date.now() });
    return disk;
  }
  const includes = disk?.includes ?? [];
  const effectiveIncludes = mergeIncludes(includes, fileIncludes);
  const profile = {
    version: 1,
    fingerprint,
    updatedAt: Date.now(),
    excludes: ruleExcludes(root, infos, effectiveIncludes),
    includes,
    effectiveIncludes,
    judged: []
  };
  cache.set(root, { profile, checkedAt: 0 });
  return profile;
}
function isProfileExcluded(root, relativePath) {
  const path = norm(relativePath);
  if (!path) {
    return false;
  }
  const profile = getDirProfile(root);
  if (profile.excludes.length === 0) {
    return false;
  }
  let probe = path;
  while (probe) {
    if ((profile.effectiveIncludes ?? profile.includes).includes(probe)) {
      return false;
    }
    if (profile.excludes.some((item) => item.path === probe)) {
      return true;
    }
    const cut = probe.lastIndexOf("/");
    if (cut <= 0) {
      return false;
    }
    probe = probe.slice(0, cut);
  }
  return false;
}

// ../deep9999-core/src/range-mark.ts
var RANGE_MARK_PATTERN = /^(?:range\s*)?\[\s*(\d+)\s*,\s*(\d+)\s*\]$/i;
function formatRangeMark(start, end) {
  return `range[${start},${end}]`;
}
function parseRangeMark(value) {
  if (typeof value !== "string") {
    return null;
  }
  const matched = RANGE_MARK_PATTERN.exec(value.trim());
  if (!matched) {
    return null;
  }
  const start = Number(matched[1]);
  const end = Number(matched[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    return null;
  }
  return { start, end };
}

// ../deep9999-core/src/symbol-tree.ts
var WHOLE_FILE_SYMBOL = "$file$";
var WHOLE_FILE_ALIAS = "*";
var KIND_LABEL2 = {
  class: "\u7C7B",
  method: "\u65B9\u6CD5",
  function: "\u51FD\u6570",
  field: "\u5E38\u91CF",
  property: "\u5C5E\u6027",
  section: "\u7AE0\u8282"
};
function sectionLabelFor(path) {
  const support = outlineSupportOf(path);
  if (support === "style" || support === "json" || support === "yaml" || support === "ini" || support === "sql") {
    return "\u5206\u533A";
  }
  if (support === "html") {
    return "\u533A\u5757";
  }
  return KIND_LABEL2.section;
}
function kindLabelOf(path, kind) {
  return kind === "section" ? sectionLabelFor(path) : KIND_LABEL2[kind];
}
function buildTreeNodes(symbols) {
  const ordered = symbols.map((symbol, index) => ({ symbol, index })).sort(
    (a, b) => a.symbol.start - b.symbol.start || b.symbol.end - a.symbol.end || a.index - b.index
  );
  const roots = [];
  const flat = [];
  const stack = [];
  for (const item of ordered) {
    const symbol = item.symbol;
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const sameRange = top.symbol.start === symbol.start && top.symbol.end === symbol.end;
      const contains = top.symbol.start <= symbol.start && top.symbol.end >= symbol.end && !sameRange;
      if (contains) {
        break;
      }
      stack.pop();
    }
    const parent = stack[stack.length - 1] ?? null;
    const node = {
      symbol,
      parent,
      children: [],
      depth: parent ? parent.depth + 1 : 0,
      path: parent ? `${parent.path} \u203A ${symbol.name}` : symbol.name
    };
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    flat.push(node);
    stack.push(node);
  }
  return { roots, flat };
}
function buildOutlineTree(path, content, options = {}) {
  const result = buildOutline(path, content, options);
  const { roots, flat } = buildTreeNodes(result.symbols ?? []);
  return {
    path,
    totalLines: result.totalLines,
    result,
    roots,
    flat
  };
}
function symbolPathParts(node) {
  const parts = [];
  let cursor = node;
  while (cursor) {
    parts.unshift(cursor.symbol.name);
    cursor = cursor.parent;
  }
  return parts;
}
function isWholeFileSymbolRef(ref) {
  if (typeof ref !== "string") {
    return false;
  }
  const clean = ref.trim();
  return clean === WHOLE_FILE_SYMBOL || clean === WHOLE_FILE_ALIAS;
}
var KIND_PREFIX = /^(?:类|方法|函数|常量|分区|区块|章节)\s+/;
function cleanSegment(part) {
  return part.trim().replace(KIND_PREFIX, "").trim();
}
function pathSegments(ref) {
  return ref.split(/\s*(?:›|::)\s*/).map(cleanSegment).filter((part) => part.length > 0);
}
function matchesParts(node, parts) {
  if (parts.length === 0) {
    return false;
  }
  const nodeParts = symbolPathParts(node).map(cleanSegment);
  if (parts.length === nodeParts.length) {
    return parts.every((part, index) => nodeParts[index] === part);
  }
  if (parts.length < nodeParts.length) {
    const tail = nodeParts.slice(nodeParts.length - parts.length);
    return parts.every((part, index) => tail[index] === part);
  }
  return false;
}
function candidateList(candidates, limit = 12) {
  const shown = candidates.slice(0, limit).map((node) => `- ${node.path}`);
  if (candidates.length > limit) {
    shown.push(`\u2026\uFF08\u8FD8\u6709 ${candidates.length - limit} \u4E2A\uFF0C\u4F7F\u7528 files_symbol_info \u67E5\u770B\u5B8C\u6574\u7B26\u53F7\u6811\uFF09`);
  }
  return shown.join("\n");
}
function uniqueNodes(nodes) {
  return [...new Set(nodes)];
}
function resolveSymbolRef(tree, rawRef, options = {}) {
  const ref = rawRef.trim();
  if (!ref) {
    return {
      ok: false,
      error: '\u7B26\u53F7\u4E0D\u80FD\u4E3A\u7A7A\uFF1B\u5982\u679C\u8981\u8868\u793A\u6574\u4EFD\u6587\u4EF6\u8BF7\u5199 "$file$"\u3002',
      candidates: []
    };
  }
  if (ref === WHOLE_FILE_SYMBOL || ref === WHOLE_FILE_ALIAS) {
    return {
      ok: true,
      wholeFile: true,
      node: null,
      range: { start: 1, end: tree.totalLines }
    };
  }
  if (tree.flat.length === 0) {
    const reason = tree.result.status === "unsupported" ? "\u8BE5\u6587\u4EF6\u7C7B\u578B\u6CA1\u6709\u53EF\u89E3\u6790\u7684\u7B26\u53F7\u7ED3\u6784" : tree.result.status === "too-large" ? "\u6587\u4EF6\u8D85\u51FA\u7ED3\u6784\u7D22\u5F15\u4E0A\u9650" : "\u6CA1\u6709\u8BC6\u522B\u5230\u7B26\u53F7\u7ED3\u6784";
    return {
      ok: false,
      error: `\u65E0\u6CD5\u6309\u7B26\u53F7\u5B9A\u4F4D\u300C${ref}\u300D\uFF1A${reason}\u3002\u53EF\u7528 "$file$" \u8868\u793A\u6574\u4EFD\u6587\u4EF6\uFF0C\u6216\u68C0\u67E5\u7B26\u53F7\u540D\u3002`,
      candidates: []
    };
  }
  let candidates = [];
  const cleaned = cleanSegment(ref);
  candidates.push(...tree.flat.filter((node2) => node2.path === cleaned || node2.path === ref.trim()));
  candidates.push(...tree.flat.filter((node2) => node2.symbol.name === cleaned || node2.symbol.name === ref.trim()));
  const parts = pathSegments(ref);
  if (parts.length > 1) {
    candidates.push(...tree.flat.filter((node2) => matchesParts(node2, parts)));
  }
  if (parts.length <= 1 && !ref.startsWith(".") && ref.includes(".") && !ref.includes(" ")) {
    const dotParts = ref.split(".").map(cleanSegment).filter(Boolean);
    if (dotParts.length > 1) {
      candidates.push(...tree.flat.filter((node2) => matchesParts(node2, dotParts)));
    }
  }
  if (parts.length <= 1 && candidates.length === 0) {
    candidates.push(...tree.flat.filter((node2) => matchesParts(node2, [cleaned])));
  }
  candidates = uniqueNodes(candidates);
  if (options.range) {
    const hint = options.range;
    const overlapping = candidates.filter(
      (node2) => node2.symbol.start <= hint.end && node2.symbol.end >= hint.start
    );
    if (overlapping.length > 0) {
      candidates = overlapping;
    }
  }
  if (candidates.length === 0) {
    return {
      ok: false,
      error: `\u672A\u627E\u5230\u7B26\u53F7\u300C${ref}\u300D\u3002\u6587\u4EF6\u5185\u53EF\u7528\u7684\u7B26\u53F7\uFF1A
${candidateList(tree.flat, 15)}
\u8BF7\u6309\u7B26\u53F7\u8DEF\u5F84\u91CD\u8BD5\uFF0C\u6216\u7528 "$file$" \u8868\u793A\u6574\u4EFD\u6587\u4EF6\u3002`,
      candidates: []
    };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      error: `\u7B26\u53F7\u300C${ref}\u300D\u5339\u914D\u5230 ${candidates.length} \u4E2A\uFF0C\u8BF7\u5199\u5B8C\u6574\u7B26\u53F7\u8DEF\u5F84\uFF08\u5982 A \u203A B\uFF09\uFF1A
${candidateList(candidates)}`,
      candidates
    };
  }
  const node = candidates[0];
  return {
    ok: true,
    wholeFile: false,
    node,
    range: { start: node.symbol.start, end: node.symbol.end }
  };
}
var AUTO_EXPAND_SYMBOL_MAX_LINES = 100;
var AUTO_EXPAND_REQUEST_MIN_LINES = 10;
function mergeExpandRanges(ranges) {
  if (ranges.length === 0) {
    return [];
  }
  const sorted = ranges.map(([start, end]) => [start, end]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [sorted[0]];
  for (let index = 1; index < sorted.length; index++) {
    const [start, end] = sorted[index];
    const last = merged[merged.length - 1];
    if (start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}
function coveringSymbolOfRange(tree, start, end) {
  let best = null;
  for (const node of tree.flat) {
    if (node.symbol.start > start || node.symbol.end < end) {
      continue;
    }
    if (!best) {
      best = node;
      continue;
    }
    const span = node.symbol.end - node.symbol.start;
    const bestSpan = best.symbol.end - best.symbol.start;
    if (span < bestSpan || span === bestSpan && node.depth > best.depth) {
      best = node;
    }
  }
  return best;
}
function expandRangesToWholeSymbols(tree, rawRanges, explicitScope, maxLines = AUTO_EXPAND_SYMBOL_MAX_LINES) {
  if (rawRanges.length === 0) {
    return [];
  }
  const input = rawRanges.map(([start, end]) => [start, end]);
  const groups = [];
  const freeRanges = [];
  if (explicitScope) {
    groups.push({ start: explicitScope.start, end: explicitScope.end, ranges: input });
  } else {
    for (const range of input) {
      const node = coveringSymbolOfRange(tree, range[0], range[1]);
      if (!node) {
        freeRanges.push(range);
        continue;
      }
      const group = groups.find(
        (item) => item.start === node.symbol.start && item.end === node.symbol.end
      );
      if (group) {
        group.ranges.push(range);
      } else {
        groups.push({
          start: node.symbol.start,
          end: node.symbol.end,
          ranges: [range]
        });
      }
    }
  }
  const result = [...freeRanges];
  for (const group of groups) {
    const merged = mergeExpandRanges(group.ranges);
    const symbolStart = group.start;
    const symbolEnd = group.end;
    const symbolLines = symbolEnd - symbolStart + 1;
    const requestedLines = merged.reduce((sum, [start, end]) => sum + (end - start + 1), 0);
    const remaining = symbolLines - requestedLines;
    const expand = symbolLines < maxLines && requestedLines > AUTO_EXPAND_REQUEST_MIN_LINES || remaining < maxLines && requestedLines / symbolLines > 0.5 || group.ranges.length >= 2 && remaining < maxLines;
    if (expand) {
      result.push([symbolStart, symbolEnd]);
    } else {
      result.push(...merged);
    }
  }
  return mergeExpandRanges(result);
}

// ../deep9999-core/src/file-patch.ts
var DELETE_SYMBOL_MARKER = "$delete symbol$";
function findLiteralMatches(text, needle) {
  const matches = [];
  if (!needle) {
    return matches;
  }
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(needle, from);
    if (at < 0) {
      break;
    }
    matches.push({ index: at, text: needle });
    from = at + needle.length;
  }
  return matches;
}
function lookupOldText(text, edit, normalize) {
  if (typeof edit.oldStart !== "string") {
    const legacy = normalize(edit.oldText ?? "");
    return { anchor: legacy, matches: findLiteralMatches(text, legacy) };
  }
  const anchor = normalize(edit.oldStart);
  if (!anchor) {
    return { anchor, matches: [], miss: "no-start" };
  }
  if (edit.oldEnd === void 0) {
    return { anchor, matches: [], miss: "no-end" };
  }
  if (edit.oldEnd === "") {
    const matches2 = [];
    let from2 = 0;
    while (from2 <= text.length) {
      const startAt = text.indexOf(anchor, from2);
      if (startAt < 0) {
        break;
      }
      matches2.push({ index: startAt, text: text.slice(startAt, startAt + anchor.length) });
      from2 = startAt + anchor.length;
    }
    return { anchor, matches: matches2, ...matches2.length === 0 ? { miss: "no-start" } : {} };
  }
  const endAnchor = normalize(edit.oldEnd);
  if (!endAnchor) {
    return { anchor, matches: [], miss: "no-end" };
  }
  let middlePattern = null;
  if (edit.middleRegex !== void 0) {
    try {
      middlePattern = new RegExp(normalize(edit.middleRegex), "s");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`middle_regex \u4E0D\u662F\u5408\u6CD5\u7684\u6B63\u5219\u8868\u8FBE\u5F0F\u300C${edit.middleRegex}\u300D\uFF1A${message}`);
    }
  }
  const matches = [];
  let foundStart = false;
  let foundEnd = false;
  let middleOk = false;
  let from = 0;
  while (from <= text.length) {
    const startAt = text.indexOf(anchor, from);
    if (startAt < 0) {
      break;
    }
    foundStart = true;
    const middleStart = startAt + anchor.length;
    let searchFrom = startAt;
    while (searchFrom <= text.length) {
      const endAt = text.indexOf(endAnchor, searchFrom);
      if (endAt < 0) {
        break;
      }
      const endStop = endAt + endAnchor.length;
      if (endStop <= middleStart) {
        searchFrom = endAt + 1;
        continue;
      }
      foundEnd = true;
      const middle = endAt < middleStart ? "" : text.slice(middleStart, endAt);
      if (middlePattern && !middlePattern.test(middle)) {
        searchFrom = endAt + 1;
        continue;
      }
      if (middlePattern) {
        middleOk = true;
      }
      matches.push({ index: startAt, text: text.slice(startAt, endStop) });
      break;
    }
    from = startAt + anchor.length;
  }
  let miss;
  if (matches.length === 0) {
    if (!foundStart) {
      miss = "no-start";
    } else if (!foundEnd) {
      miss = "no-end";
    } else if (middlePattern && !middleOk) {
      miss = "middle-regex";
    }
  }
  return { anchor, matches, ...miss ? { miss } : {} };
}
function truncatedAnchor(text) {
  const flat = text.replace(/\r\n|\r|\n/g, "\\n");
  return flat.length > 120 ? `${flat.slice(0, 60)}\u2026${flat.slice(-50)}` : flat;
}
function formatDiagnosisMiss(index, where, hint) {
  const label = hint.anchor ?? "old_start";
  const from = Math.max(1, hint.line - 3);
  const next = hint.noMatch ? `\u4E0B\u4E00\u6B65\uFF1A\u8FD9\u6BB5\u5185\u5BB9\u5728\u6587\u4EF6\u91CC\u627E\u4E0D\u5230\u3002\u5148\u786E\u8BA4\u8DEF\u5F84\u662F\u5426\u6B63\u786E\uFF0C\u518D\u7528 files_search_auto_locate \u641C\u5173\u952E\u7B26\u53F7\uFF08\u6216 file_read \u7684 symbol \u770B\u9AA8\u67B6\uFF09\u786E\u8BA4\u4F4D\u7F6E\u540E\u91CD\u5199 ${label}\u3002` : `\u4E0B\u4E00\u6B65\uFF1A\u5148\u7528 file_read \u7684 lines \u8BFB\u7B2C ${from}-${hint.line} \u884C\u53D6\u539F\u6587\uFF0C\u6309\u539F\u6587\uFF08\u542B\u884C\u5C3E\u7A7A\u767D\u4E0E\u7F29\u8FDB\uFF09\u91CD\u5199 ${label} \u518D\u53D1\uFF1B\u4E0D\u8981\u51ED\u8BB0\u5FC6\u8865\u7A7A\u683C\u3001\u6539\u7F29\u8FDB\u6216\u6539\u5199\u6CE8\u91CA\u3002`;
  return [
    `\u7B2C ${index} \u5904\u4FEE\u6539\u7684${where}\u627E\u4E0D\u5230 ${label}\uFF08\u6700\u63A5\u8FD1\u7B2C ${hint.line} \u884C\uFF09\u3002`,
    `  \u5DEE\u5F02\uFF1A${hint.detail}`,
    `  \u6587\u4EF6\u7B2C ${hint.line} \u884C\uFF1A${hint.fileLine}`,
    `  \u4F60\u7684 ${label}\uFF1A${hint.givenLine}`,
    next
  ].join("\n");
}
function lookupMissSummary(index, lookup, label, content = "", eol = "\n", lineOffset = 0) {
  const where = label ? `${label}\u5185` : "\u6587\u4EF6\u5185";
  if (lookup.miss === "no-end") {
    return [
      `\u7B2C ${index} \u5904\u4FEE\u6539\u7684${where}\u627E\u5230 old_start\u300C${truncatedAnchor(lookup.anchor)}\u300D\uFF0C\u4F46\u627E\u4E0D\u5230 old_end\uFF08old_end \u4E0D\u80FD\u662F old_start \u7684\u672B\u5C3E/\u540E\u7F00\u6216\u5B8C\u5168\u843D\u5728 old_start \u5185\uFF1Bold_end \u53EF\u4E0E old_start \u5C3E\u90E8\u90E8\u5206\u91CD\u53E0\uFF0C\u4F46\u7EC8\u70B9\u5FC5\u987B\u665A\u4E8E old_start \u7EC8\u70B9\uFF09\uFF0C\u8BE5\u5904\u672A\u5199\u5165\u3002`,
      '\u4E0B\u4E00\u6B65\uFF1A\u7F29\u77ED old_start\uFF0C\u8BA9 old_end \u843D\u5728 old_start \u4E4B\u540E\u6216\u6BD4 old_start \u5EF6\u4F38\u5F97\u66F4\u9760\u540E\uFF08\u4F8B\u5982 old_start:"A\\nB", old_end:"B" \u5E94\u6539\u4E3A old_start:"A", old_end:"B"\uFF09\uFF0C\u7528 file_read \u786E\u8BA4\u539F\u6587\u540E\u91CD\u8BD5\u3002'
    ].join("\n");
  }
  if (lookup.miss === "middle-regex") {
    return [
      `\u7B2C ${index} \u5904\u4FEE\u6539\u7684${where} old_start \u7ED3\u675F\u5230 old_end \u8D77\u70B9\u4E4B\u95F4\u5185\u5BB9\u4E0D\u5339\u914D middle_regex\uFF0C\u8BE5\u5904\u672A\u5199\u5165\u3002`,
      "\u4E0B\u4E00\u6B65\uFF1A\u7528 file_read \u786E\u8BA4\u5BF9\u5E94\u8303\u56F4\u539F\u6587\u540E\u8C03\u6574 middle_regex\uFF0C\u6216\u53BB\u6389\u5B83\u91CD\u8BD5\u3002"
    ].join("\n");
  }
  const hint = diagnosePatchMiss(content, lookup.anchor, eol, "old_start");
  const adjusted = lineOffset ? { ...hint, line: hint.line + lineOffset } : hint;
  return formatDiagnosisMiss(index, where, adjusted);
}
function multipleMatchesMessage(index, lookup, label, preview = "") {
  const lines = [
    `\u7B2C ${index} \u5904\u4FEE\u6539\u7684 old_start\u2192old_end \u5728${label}\u5185\u5339\u914D\u5230 ${lookup.matches.length} \u6BB5\u6570\u636E\uFF0C\u8BE5\u5904\u672A\u5199\u5165\u3002`,
    "\u4E0B\u4E00\u6B65\uFF1A\u6536\u7D27\u6216\u52A0\u957F old_start / old_end\uFF0C\u6216\u8C03\u6574 middle_regex\uFF0C\u6216\u6362\u66F4\u5C0F\u7684 range / \u66F4\u5177\u4F53\u7684 symbol\u3002"
  ];
  if (preview) {
    lines.push("\u8303\u56F4\u5185\u5B9E\u9645\u5185\u5BB9\uFF1A", preview);
  }
  return lines.join("\n");
}
function patchMissMessage(index, lookup, content, eol) {
  return lookupMissSummary(index, lookup, "", content, eol);
}
function fallbackHintOf(index, edit, reason) {
  return `\u7B2C ${index + 1} \u5904\u4FEE\u6539\u7684 ${reason}\uFF0C\u5DF2\u6539\u4E3A\u6574\u6587\u4EF6\u552F\u4E00\u5339\u914D\u7EE7\u7EED\u6267\u884C\u3002`;
}
function fallbackFailure(scopeError, wholeError) {
  return new Error([scopeError, "\u5DF2\u6539\u4E3A\u6574\u6587\u4EF6\u68C0\u7D22\uFF0C\u4ECD\u65E0\u6CD5\u552F\u4E00\u5339\u914D\uFF1A", wholeError].join("\n"));
}
function resolveEditScope(tree, filePath, edit, index) {
  const rangeText = edit.range?.trim();
  if (rangeText) {
    const parsed = parseRangeMark(rangeText);
    if (!parsed) {
      const reason = "range \u683C\u5F0F\u4E0D\u6B63\u786E";
      return {
        ok: false,
        strict: true,
        reason,
        error: `\u7B2C ${index + 1} \u5904\u4FEE\u6539\u7684 range\u300C${rangeText}\u300D\u683C\u5F0F\u4E0D\u6B63\u786E\uFF1A\u5E94\u4E3A\u4ECE file_read \u7ED3\u679C\u6587\u4EF6\u540D\u672B\u5C3E\u539F\u6837\u590D\u5236\u7684 range[\u8D77\u59CB\u884C,\u7ED3\u675F\u884C] \u6807\u8BB0\uFF0C\u5982 "range[12,100]"\u3002`
      };
    }
    const marker = formatRangeMark(parsed.start, parsed.end);
    return {
      ok: true,
      scope: {
        range: { start: parsed.start, end: parsed.end },
        label: `${filePath} ${marker}`,
        strict: true
      }
    };
  }
  const symbol = edit.symbol?.trim();
  if (!symbol) {
    return { ok: true, scope: { range: null, label: "" } };
  }
  if (isWholeFileSymbolRef(symbol)) {
    return { ok: true, scope: { range: null, label: `${filePath}\uFF08\u5168\u6587\u4EF6\uFF09` } };
  }
  if (!tree) {
    const reason = "\u5F53\u524D\u6587\u4EF6\u6CA1\u6709\u53EF\u7528\u7684\u7B26\u53F7\u6811";
    return {
      ok: false,
      reason,
      error: `\u7B2C ${index + 1} \u5904\u4FEE\u6539\u7ED9\u4E86 symbol\u300C${symbol}\u300D\uFF0C\u4F46${reason}\uFF1B\u8BF7\u6539\u7528 ${WHOLE_FILE_SYMBOL} \u8868\u793A\u6574\u4EFD\u6587\u4EF6\u3002`
    };
  }
  const resolved = resolveSymbolRef(tree, symbol);
  if (!resolved.ok) {
    const reason = resolved.error.split("\n")[0].replace(/文件内可用的符号：\s*$/, "").replace(/[：:]\s*$/, "").trim();
    return {
      ok: false,
      reason,
      error: `\u7B2C ${index + 1} \u5904\u4FEE\u6539\u7684\u7B26\u53F7\u5B9A\u4F4D\u5931\u8D25\uFF1A${resolved.error}
\u63D0\u793A\uFF1A\u53EF\u7528 ${WHOLE_FILE_SYMBOL} \u8868\u793A\u6574\u4EFD\u6587\u4EF6\u3002`
    };
  }
  if (resolved.wholeFile) {
    return { ok: true, scope: { range: null, label: `${filePath}\uFF08\u5168\u6587\u4EF6\uFF09` } };
  }
  return {
    ok: true,
    scope: {
      range: resolved.range,
      label: resolved.node.path
    }
  };
}
function locateInScope(content, starts, edit, range, label, index, eol, options) {
  const lineCount = starts.length;
  if (range.start < 1 || range.end > lineCount) {
    return {
      ok: false,
      kind: "range",
      error: [
        `\u7B2C ${index + 1} \u5904${options.purpose}\u7684${label}\u8D85\u51FA\u6587\u4EF6\uFF08\u73B0\u6587\u4EF6 ${lineCount} \u884C\uFF09\u3002`,
        options.strict ? "\u4E0B\u4E00\u6B65\uFF1A\u7528 file_read \u786E\u8BA4\u6700\u65B0\u884C\u53F7\u540E\u91CD\u65B0\u53D6 range\uFF1B\u5DF2\u5C1D\u8BD5\u6574\u6587\u4EF6\u552F\u4E00\u5339\u914D\u4ECD\u672A\u547D\u4E2D\u3002" : '\u4E0B\u4E00\u6B65\uFF1A\u786E\u8BA4\u7B26\u53F7\u4F4D\u7F6E\uFF1B\u53EF\u6539\u7528\u5176\u5B83\u7B26\u53F7\u6216 "$file$"\u3002'
      ].join("\n")
    };
  }
  const from = starts[range.start - 1];
  const to = starts[range.end] ?? content.length;
  const scoped = content.slice(from, to);
  const normalize = (text) => text.replace(/\r\n|\r|\n/g, eol);
  const lookup = lookupOldText(scoped, edit, normalize);
  const preview = () => rangePreview(content, starts, range.start, range.end, eol);
  if (lookup.matches.length === 0) {
    const lines = [
      lookupMissSummary(index + 1, lookup, label, scoped, eol, range.start - 1),
      ...options.strict ? ["\u4E0B\u4E00\u6B65\uFF1A\u7528 file_read \u786E\u8BA4\u6700\u65B0\u884C\u53F7\u540E\u91CD\u65B0\u53D6 range\uFF1B\u5DF2\u5C1D\u8BD5\u6574\u6587\u4EF6\u552F\u4E00\u5339\u914D\u4ECD\u672A\u547D\u4E2D\u3002"] : [],
      "\u8303\u56F4\u5185\u5B9E\u9645\u5185\u5BB9\uFF1A",
      preview()
    ];
    return {
      ok: false,
      kind: "missing-start",
      error: lines.join("\n")
    };
  }
  if (lookup.matches.length > 1) {
    return {
      ok: false,
      kind: "multiple",
      error: multipleMatchesMessage(index + 1, lookup, label, preview())
    };
  }
  const match = lookup.matches[0];
  return { ok: true, offset: from + match.index, matchedText: match.text };
}
var REGEX_SUMMARY_HEAD_CHARS = 15;
var REGEX_SUMMARY_TAIL_CHARS = 15;
function middleRegexMatchSummary(matched) {
  const flat = matched.replace(/\r\n|\r|\n/g, "\\n");
  if (flat.length <= REGEX_SUMMARY_HEAD_CHARS + REGEX_SUMMARY_TAIL_CHARS) {
    return flat;
  }
  return `${flat.slice(0, REGEX_SUMMARY_HEAD_CHARS)}...${flat.slice(-REGEX_SUMMARY_TAIL_CHARS)}`;
}
function countLines(text, eol) {
  if (!text) {
    return 0;
  }
  const parts = text.split(eol);
  return parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;
}
var MAX_HINT_LINES = 60;
var SNIPPET_CHARS = 120;
var trimEnd = (text) => text.replace(/[ \t]+$/, "");
var trimBoth = (text) => text.replace(/^[ \t]+|[ \t]+$/g, "");
var squeeze = (text) => text.replace(/[ \t]+/g, "");
function markTrailing(text) {
  return text.replace(/[ \t]+$/, (blank) => blank.replace(/ /g, "\u2420").replace(/\t/g, "\u21E5"));
}
function snippet(text) {
  const shown = markTrailing(text);
  return shown.length > SNIPPET_CHARS ? `\u2026${shown.slice(-SNIPPET_CHARS)}` : shown;
}
function describeIndent(text) {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? "";
  if (!indent) {
    return "\u65E0\u7F29\u8FDB";
  }
  const tabs = (indent.match(/\t/g) ?? []).length;
  const spaces = indent.length - tabs;
  return [tabs ? `${tabs} \u4E2A\u5236\u8868\u7B26` : "", spaces ? `${spaces} \u4E2A\u7A7A\u683C` : ""].filter(Boolean).join(" + ");
}
function trailingBlank(text) {
  return /[ \t]+$/.exec(text)?.[0] ?? "";
}
function describeDifference(kind, fileLine, givenLine, label = "old_start") {
  if (kind === "trailing-space") {
    const actual = trailingBlank(fileLine);
    const given = trailingBlank(givenLine);
    if (actual && !given) {
      return `\u6587\u4EF6\u8FD9\u4E00\u884C\u884C\u5C3E\u6709 ${actual.length} \u4E2A\u7A7A\u767D\uFF08${markTrailing(actual)}\uFF09\uFF0C\u4F60\u7684 ${label} \u6CA1\u6709`;
    }
    if (given && !actual) {
      return `\u4F60\u7684 ${label} \u884C\u5C3E\u591A\u4E86 ${given.length} \u4E2A\u7A7A\u767D\uFF08${markTrailing(given)}\uFF09\uFF0C\u6587\u4EF6\u91CC\u6CA1\u6709`;
    }
    return `\u884C\u5C3E\u7A7A\u767D\u6570\u91CF\u4E0D\u540C\uFF1A\u6587\u4EF6 ${actual.length} \u4E2A\uFF0C\u4F60\u7684 ${label} ${given.length} \u4E2A`;
  }
  if (kind === "indent") {
    return `\u7F29\u8FDB\u4E0D\u540C\uFF1A\u6587\u4EF6\u662F ${describeIndent(fileLine)}\uFF0C\u4F60\u7684 ${label} \u662F ${describeIndent(givenLine)}`;
  }
  if (kind === "whitespace") {
    return "\u6B63\u6587\u76F8\u540C\u4F46\u7A7A\u767D\u5199\u6CD5\u4E0D\u540C\uFF08\u7A7A\u683C / \u5236\u8868\u7B26\u4E0D\u4E00\u81F4\uFF09";
  }
  return "\u8FD9\u4E00\u884C\u7684\u5185\u5BB9\u4E0E\u6587\u4EF6\u4E0D\u4E00\u81F4";
}
function diagnosePatchMiss(content, oldText, eol, label = "old_start") {
  const fileLines = content.split(eol);
  const givenLines = oldText.split(eol);
  const limit = Math.min(givenLines.length, MAX_HINT_LINES);
  const forms = [
    { kind: "trailing-space", norm: trimEnd },
    { kind: "indent", norm: trimBoth },
    { kind: "whitespace", norm: squeeze }
  ];
  let best = { score: 0, start: 0, kind: "content" };
  for (const form of forms) {
    const file = fileLines.map(form.norm);
    const given = givenLines.slice(0, limit).map(form.norm);
    for (let start = 0; start + limit <= file.length; start++) {
      let matched = 0;
      while (matched < limit && file[start + matched] === given[matched]) {
        matched++;
      }
      if (matched > best.score) {
        best = { score: matched, start, kind: form.kind };
      }
    }
    if (best.score >= limit) {
      break;
    }
  }
  if (best.score === 0) {
    const target = squeeze(givenLines[0] ?? "");
    let near = 0;
    let nearScore = -1;
    for (let index = 0; index < fileLines.length; index++) {
      const probe = squeeze(fileLines[index]);
      let same = 0;
      while (same < probe.length && same < target.length && probe[same] === target[same]) {
        same++;
      }
      if (same > nearScore) {
        nearScore = same;
        near = index;
      }
    }
    return {
      line: near + 1,
      kind: "content",
      fileLine: snippet(fileLines[near] ?? ""),
      givenLine: snippet(givenLines[0] ?? ""),
      detail: nearScore >= 8 ? "\u9996\u884C\u76F8\u8FD1\uFF0C\u4F46\u540E\u9762\u51E0\u884C\u5BF9\u4E0D\u4E0A" : "\u8FD9\u4E2A\u6587\u4EF6\u91CC\u6CA1\u6709\u4E0E\u951A\u70B9\u76F8\u8FD1\u7684\u5185\u5BB9",
      noMatch: nearScore < 8
    };
  }
  let offset = 0;
  while (offset < limit && fileLines[best.start + offset] === givenLines[offset]) {
    offset++;
  }
  if (offset >= limit) {
    offset = 0;
  }
  const fileLine = fileLines[best.start + offset] ?? "";
  const givenLine = givenLines[offset] ?? "";
  return {
    line: best.start + offset + 1,
    kind: best.kind,
    fileLine: snippet(fileLine),
    givenLine: snippet(givenLine),
    detail: describeDifference(best.kind, fileLine, givenLine, label)
  };
}
function locatePatchAnchors(content, edits, path = "") {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const normalize = (text) => text.replace(/\r\n|\r|\n/g, eol);
  const starts = lineStartsOf(content, eol);
  const tree = buildOutlineTree(path, content);
  const missHintOf = (target, edit, lookup, lineOffset, prefix = "") => {
    if (lookup.miss === "no-end" || lookup.miss === "middle-regex") {
      const startAt = target.indexOf(lookup.anchor);
      const line = startAt >= 0 ? target.slice(0, startAt).split(eol).length + lineOffset : lineOffset + 1;
      const isNoEnd = lookup.miss === "no-end";
      return {
        line,
        kind: "content",
        fileLine: snippet(target.split(eol)[line - lineOffset - 1] ?? ""),
        givenLine: snippet(normalize(isNoEnd ? edit.oldEnd ?? "" : edit.middleRegex ?? "")),
        detail: `${prefix}${isNoEnd ? "\u627E\u5230 old_start\uFF0C\u4F46\u627E\u4E0D\u5230 old_end\uFF08old_end \u4E0D\u80FD\u662F old_start \u7684\u672B\u5C3E/\u540E\u7F00\u6216\u5B8C\u5168\u843D\u5728 old_start \u5185\uFF1Bold_end \u53EF\u4E0E old_start \u5C3E\u90E8\u90E8\u5206\u91CD\u53E0\uFF0C\u4F46\u7EC8\u70B9\u5FC5\u987B\u665A\u4E8E old_start \u7EC8\u70B9\uFF09" : "old_start \u7ED3\u675F\u5230 old_end \u8D77\u70B9\u4E4B\u95F4\u5185\u5BB9\u4E0D\u5339\u914D middle_regex"}`,
        anchor: isNoEnd ? "old_end" : "middle_regex",
        noMatch: false
      };
    }
    const hint = diagnosePatchMiss(target, lookup.anchor, eol, "old_start");
    return {
      ...hint,
      line: hint.line + lineOffset,
      anchor: "old_start",
      ...prefix ? { detail: `${prefix}${hint.detail}` } : {}
    };
  };
  const lookupAt = (target, lineOffset, edit, index, fallbackReason) => {
    const lookup = lookupOldText(target, edit, normalize);
    if (lookup.matches.length === 0) {
      return { ok: false, hint: missHintOf(target, edit, lookup, lineOffset) };
    }
    const match = lookup.matches[0];
    return {
      ok: true,
      line: lineOffset + target.slice(0, match.index).split(eol).length,
      duplicate: lookup.matches.length > 1,
      ...fallbackReason ? { fallbackHint: fallbackHintOf(index, edit, fallbackReason) } : {}
    };
  };
  return edits.map((edit, index) => {
    const anchorText = normalize(edit.oldStart ?? edit.oldText ?? "");
    const mismatch = (prefix, target, lineOffset) => {
      const lookup = lookupOldText(target, edit, normalize);
      if (lookup.matches.length === 0) {
        return {
          ok: false,
          hint: missHintOf(target, edit, lookup, lineOffset, prefix)
        };
      }
      return {
        ok: false,
        hint: {
          line: 1,
          kind: "content",
          fileLine: path || "\uFF08\u672A\u77E5\u8DEF\u5F84\uFF09",
          givenLine: snippet(anchorText),
          detail: prefix,
          noMatch: true,
          anchor: "old_start"
        }
      };
    };
    const scopeResult = resolveEditScope(tree, path, edit, index);
    if (!scopeResult.ok) {
      if (scopeResult.strict) {
        return mismatch(scopeResult.error, content, 0);
      }
      const reason = `symbol\u300C${edit.symbol ?? ""}\u300D\u65E0\u6CD5\u5B9A\u4F4D\uFF08${scopeResult.reason}\uFF09`;
      const fallback = lookupAt(content, 0, edit, index, reason);
      if (!fallback.ok) {
        return mismatch(`${scopeResult.reason}\uFF1B\u6574\u6587\u4EF6\u68C0\u7D22\uFF1A`, content, 0);
      }
      return fallback;
    }
    const scope = scopeResult.scope;
    if (!scope.range) {
      return lookupAt(content, 0, edit, index);
    }
    const { range } = scope;
    if (range.start < 1 || range.end > starts.length) {
      const rangeReason = `range\u300C${edit.range ?? ""}\u300D\u8D85\u51FA\u6587\u4EF6\u8303\u56F4`;
      const reason = scope.strict ? rangeReason : `symbol\u300C${edit.symbol ?? ""}\u300D\u8D85\u51FA\u6587\u4EF6\u8303\u56F4`;
      const fallback = lookupAt(content, 0, edit, index, reason);
      if (!fallback.ok) {
        return mismatch(`${scope.label}\u8D85\u51FA\u6587\u4EF6\uFF1B\u6574\u6587\u4EF6\u68C0\u7D22\uFF1A`, content, 0);
      }
      return fallback;
    }
    const from = starts[range.start - 1];
    const to = starts[range.end] ?? content.length;
    const scoped = content.slice(from, to);
    const scopedLookup = lookupOldText(scoped, edit, normalize);
    if (scopedLookup.matches.length === 0) {
      const rangeReason = `range\u300C${edit.range ?? ""}\u300D\u5185\u627E\u4E0D\u5230 old_start\u2192old_end`;
      const reason = scope.strict ? rangeReason : `symbol\u300C${edit.symbol ?? ""}\u300D\u8303\u56F4\u5185\u627E\u4E0D\u5230 old_start\u2192old_end`;
      const fallback = lookupAt(content, 0, edit, index, reason);
      if (!fallback.ok) {
        return mismatch(`${scope.label}\u5185\u627E\u4E0D\u5230 old_start\u2192old_end\uFF1B\u6574\u6587\u4EF6\u68C0\u7D22\uFF1A`, content, 0);
      }
      return fallback;
    }
    return lookupAt(scoped, range.start - 1, edit, index);
  });
}
function lineStartsOf(content, eol) {
  if (!content) {
    return [];
  }
  const starts = [0];
  for (let at = content.indexOf(eol); at >= 0; at = content.indexOf(eol, at + eol.length)) {
    starts.push(at + eol.length);
  }
  if (starts.length > 1 && starts[starts.length - 1] === content.length) {
    starts.pop();
  }
  return starts;
}
function lineTextAt(content, starts, lineIndex, eol) {
  const from = starts[lineIndex];
  const next = starts[lineIndex + 1];
  const to = next == null ? content.length : next - eol.length;
  const text = content.slice(from, to);
  return text.endsWith(eol) ? text.slice(0, -eol.length) : text;
}
function rangePreview(content, starts, fromLine, toLine, eol) {
  const lines = [];
  let chars = 0;
  for (let line = fromLine; line <= toLine && lines.length < 12; line++) {
    const shown = snippet(lineTextAt(content, starts, line - 1, eol));
    lines.push(`  ${line} | ${shown}`);
    chars += shown.length;
    if (chars > 1200) {
      lines.push("  \u2026\uFF08\u5DF2\u622A\u65AD\uFF09");
      break;
    }
  }
  return lines.join("\n");
}
function nearestOccurrence(text, target, hint) {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + 1)) {
    const distance = Math.abs(at - hint);
    if (distance < bestDistance) {
      best = at;
      bestDistance = distance;
    }
    if (at >= hint) {
      break;
    }
  }
  return best;
}
function planDeleteSymbol(content, starts, tree, edit, index) {
  const symbol = (edit.deleteSymbol ?? edit.symbol ?? "").trim();
  if (!symbol) {
    throw new Error(
      `\u7B2C ${index + 1} \u5904\u4FEE\u6539\u7684 old_start="${DELETE_SYMBOL_MARKER}" \u8868\u793A\u6309\u7B26\u53F7\u5220\u9664\uFF0C\u5FC5\u987B\u7ED9\u9876\u5C42 symbol\uFF08\u5982 "Class \u203A method"\uFF09\u3002`
    );
  }
  if (isWholeFileSymbolRef(symbol)) {
    throw new Error(`\u7B2C ${index + 1} \u5904\u4FEE\u6539\u4E0D\u80FD\u7528 "${WHOLE_FILE_SYMBOL}" \u5220\u9664\u6574\u4EFD\u6587\u4EF6\uFF1B\u8BF7\u6307\u5B9A\u5177\u4F53\u7B26\u53F7\u3002`);
  }
  const resolved = resolveSymbolRef(tree, symbol);
  if (!resolved.ok) {
    throw new Error(
      `\u7B2C ${index + 1} \u5904\u6309\u7B26\u53F7\u5220\u9664\u5B9A\u4F4D\u5931\u8D25\uFF1A${resolved.error}
\u63D0\u793A\uFF1A\u5220\u9664\u8BF7\u6307\u5B9A\u5177\u4F53\u7B26\u53F7\uFF0C\u4F8B\u5982 "Class \u203A method"\u3002`
    );
  }
  if (resolved.wholeFile) {
    throw new Error(`\u7B2C ${index + 1} \u5904\u4FEE\u6539\u4E0D\u80FD\u7528 "${WHOLE_FILE_SYMBOL}" \u5220\u9664\u6574\u4EFD\u6587\u4EF6\uFF1B\u8BF7\u6307\u5B9A\u5177\u4F53\u7B26\u53F7\u3002`);
  }
  const { start, end } = resolved.range;
  const lineCount = starts.length;
  if (start < 1 || end > lineCount) {
    throw new Error(
      `\u7B2C ${index + 1} \u5904\u8981\u5220\u9664\u7684\u7B26\u53F7\u300C${resolved.node.path}\u300D\u8D85\u51FA\u6587\u4EF6\uFF08\u5171 ${lineCount} \u884C\uFF09\u3002`
    );
  }
  const offset = starts[start - 1];
  const to = starts[end] ?? content.length;
  return {
    start,
    end,
    offset,
    oldText: content.slice(offset, to),
    label: resolved.node.path
  };
}
function applyFilePatchDetailed(content, edits, path = "") {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const normalize = (text) => text.replace(/\r\n|\r|\n/g, eol);
  const starts = lineStartsOf(content, eol);
  const tree = buildOutlineTree(path, content);
  const plans = /* @__PURE__ */ new Map();
  const taken = [];
  const failures = [];
  const failedIndices = /* @__PURE__ */ new Set();
  const recordFailure = (index, error) => {
    failedIndices.add(index);
    failures.push({
      index,
      message: error instanceof Error ? error.message : String(error)
    });
  };
  edits.forEach((edit, index) => {
    if (edit.deleteSymbol === void 0 && edit.oldStart !== DELETE_SYMBOL_MARKER) {
      return;
    }
    try {
      const plan = planDeleteSymbol(content, starts, tree, edit, index);
      for (const other of taken) {
        if (plan.start <= other.end && other.start <= plan.end) {
          throw new Error(
            `\u7B2C ${index + 1} \u5904\u8981\u5220\u9664\u7684\u7B26\u53F7\u300C${plan.label}\u300D\u4E0E\u53E6\u4E00\u5904\u5220\u9664\u8303\u56F4\u91CD\u53E0\uFF1B\u540C\u4E00\u8F6E\u7684\u5220\u9664\u8303\u56F4\u4E0D\u80FD\u4EA4\u53C9\u3002`
          );
        }
      }
      taken.push(plan);
      plans.set(index, plan);
    } catch (error) {
      recordFailure(index, error);
    }
  });
  let updated = content;
  let delta = 0;
  let lineDelta = 0;
  const spots = [];
  for (let index = 0; index < edits.length; index++) {
    if (failedIndices.has(index)) {
      continue;
    }
    const plan = plans.get(index);
    const edit = edits[index];
    try {
      if (plan) {
        const oldText = plan.oldText;
        const first2 = nearestOccurrence(updated, oldText, Math.max(0, plan.offset + delta));
        if (first2 < 0) {
          throw new Error(
            `\u7B2C ${index + 1} \u5904\u8981\u5220\u9664\u7684\u7B26\u53F7\u300C${plan.label}\u300D\u5185\u5BB9\u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF08\u53EF\u80FD\u88AB\u540C\u4E00\u8F6E\u7684\u5176\u5B83\u4FEE\u6539\u52A8\u8FC7\uFF09\u3002\u8BF7\u5148\u91CD\u65B0\u8BFB\u53D6\u6587\u4EF6\u540E\u518D\u53D1\u3002`
          );
        }
        const oldLines2 = plan.end - plan.start + 1;
        spots.push({
          line: updated.slice(0, first2).split(eol).length,
          oldLines: oldLines2,
          newLines: 0,
          oldText,
          newText: ""
        });
        updated = updated.slice(0, first2) + updated.slice(first2 + oldText.length);
        delta -= oldText.length;
        lineDelta -= oldLines2;
        continue;
      }
      const newText = normalize(edit.newText);
      const scopeResult = resolveEditScope(tree, path, edit, index);
      const newLines = countLines(newText, eol);
      let located = null;
      let fallbackIssue = null;
      let fallbackReason = "";
      if (!scopeResult.ok) {
        if (scopeResult.strict) {
          throw new Error(scopeResult.error);
        }
        fallbackIssue = scopeResult.error;
        fallbackReason = `symbol\u300C${edit.symbol ?? ""}\u300D\u65E0\u6CD5\u5B9A\u4F4D\uFF08${scopeResult.reason}\uFF09`;
      } else if (!scopeResult.scope.range) {
        const lookup = lookupOldText(updated, edit, normalize);
        if (lookup.matches.length === 0) {
          throw new Error(patchMissMessage(index + 1, lookup, updated, eol));
        }
        if (lookup.matches.length > 1) {
          throw new Error(multipleMatchesMessage(index + 1, lookup, "\u6587\u4EF6"));
        }
        const match = lookup.matches[0];
        located = { offset: match.index, matchedText: match.text };
      } else {
        const scope = scopeResult.scope;
        const startsNow = lineStartsOf(updated, eol);
        const baseRange = scope.range;
        const range = {
          start: baseRange.start + lineDelta,
          end: baseRange.end + lineDelta
        };
        const result = locateInScope(updated, startsNow, edit, range, scope.label, index, eol, {
          purpose: "\u4FEE\u6539",
          strict: scope.strict
        });
        if (result.ok) {
          located = { offset: result.offset, matchedText: result.matchedText };
        } else if (result.kind === "multiple") {
          throw new Error(result.error);
        } else {
          fallbackIssue = result.error;
          if (scope.strict) {
            fallbackReason = result.kind === "range" ? `range\u300C${edit.range ?? ""}\u300D\u8D85\u51FA\u6587\u4EF6\u8303\u56F4` : `range\u300C${edit.range ?? ""}\u300D\u5185\u627E\u4E0D\u5230 old_start\u2192old_end`;
          } else {
            fallbackReason = result.kind === "range" ? `symbol\u300C${edit.symbol ?? ""}\u300D\u8D85\u51FA\u6587\u4EF6\u8303\u56F4` : `symbol\u300C${edit.symbol ?? ""}\u300D\u8303\u56F4\u5185\u627E\u4E0D\u5230 old_start\u2192old_end`;
          }
        }
      }
      let fallbackHintText;
      if (!located) {
        const lookup = lookupOldText(updated, edit, normalize);
        if (lookup.matches.length > 1) {
          throw fallbackFailure(
            fallbackIssue ?? "",
            multipleMatchesMessage(index + 1, lookup, "\u6587\u4EF6")
          );
        }
        const match = lookup.matches[0];
        if (!match) {
          throw fallbackFailure(
            fallbackIssue ?? "",
            patchMissMessage(index + 1, lookup, updated, eol)
          );
        }
        located = { offset: match.index, matchedText: match.text };
        fallbackHintText = fallbackHintOf(index, edit, fallbackReason);
      }
      const first = located.offset;
      const matchedOldText = located.matchedText;
      const oldLines = countLines(matchedOldText, eol);
      if (matchedOldText === newText) {
        continue;
      }
      spots.push({
        line: updated.slice(0, first).split(eol).length,
        oldLines,
        newLines,
        oldText: matchedOldText,
        newText,
        ...fallbackHintText ? { fallbackHint: fallbackHintText } : {},
        ...edit.middleRegex ? { middleRegexMatch: middleRegexMatchSummary(matchedOldText) } : {}
      });
      updated = updated.slice(0, first) + newText + updated.slice(first + matchedOldText.length);
      delta += newText.length - matchedOldText.length;
      lineDelta += newLines - oldLines;
    } catch (error) {
      recordFailure(index, error);
    }
  }
  return { updated, spots, failures };
}
function patchIsAnchorsOnly(content, edits, path = "") {
  if (edits.length === 0 || edits.some((edit) => edit.deleteSymbol !== void 0 || edit.oldStart === DELETE_SYMBOL_MARKER)) {
    return false;
  }
  const result = applyFilePatchDetailed(content, edits, path);
  return result.updated === content && result.spots.length === 0 && result.failures.length === 0;
}

// ../deep9999-core/src/project.ts
var MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;
var MAX_WRITE_BYTES = 10 * 1024 * 1024;
var MAX_DIR_ENTRIES = 1e3;
function parseIgnoreRules(value) {
  return value.split(",").map((item) => item.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "")).filter(Boolean);
}
function ignoreGlobMatches(pattern, value) {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          source += "(?:.*/)?";
          i += 2;
        } else {
          source += ".*";
          i++;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  source += "$";
  return new RegExp(source, "i").test(value);
}
function classifyFilterRule(rule) {
  const clean = rule.trim();
  if (!clean) {
    return "paths";
  }
  return !clean.includes("/") && clean.includes(".") && !clean.endsWith("/") ? "files" : "paths";
}
function mergeRuleList(current, incoming) {
  const list = parseIgnoreRules(current);
  for (const rule of parseIgnoreRules(incoming.join(","))) {
    if (!list.includes(rule)) {
      list.push(rule);
    }
  }
  return list.join(",");
}
function ignoreRuleMatches(name, relativePath, rules) {
  return rules.some((rule) => {
    if (rule.includes("*") || rule.includes("?")) {
      return ignoreGlobMatches(rule, name) || ignoreGlobMatches(rule, relativePath);
    }
    return rule === name || rule === relativePath || relativePath.startsWith(`${rule}/`);
  });
}
var LANGUAGE_BY_EXTENSION = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescript",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".groovy": "groovy",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".php": "php",
  ".rb": "ruby",
  ".swift": "swift",
  ".dart": "dart",
  ".lua": "lua",
  ".r": "r",
  ".html": "html",
  ".htm": "html",
  ".vue": "html",
  ".svelte": "html",
  ".css": "css",
  ".scss": "scss",
  ".less": "less",
  ".json": "json",
  ".jsonc": "json",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "ini",
  ".ini": "ini",
  ".xml": "xml",
  ".md": "markdown",
  ".markdown": "markdown",
  ".sql": "sql",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".ps1": "powershell",
  ".dockerfile": "dockerfile",
  ".gradle": "groovy",
  ".properties": "ini"
};
var KIND_BY_EXTENSION = {
  ".png": "PNG \u56FE\u7247",
  ".jpg": "JPEG \u56FE\u7247",
  ".jpeg": "JPEG \u56FE\u7247",
  ".gif": "GIF \u56FE\u7247",
  ".webp": "WebP \u56FE\u7247",
  ".bmp": "BMP \u56FE\u7247",
  ".ico": "\u56FE\u6807\u6587\u4EF6",
  ".svg": "SVG \u56FE\u7247",
  ".pdf": "PDF \u6587\u6863",
  ".zip": "ZIP \u538B\u7F29\u5305",
  ".gz": "GZIP \u538B\u7F29\u5305",
  ".tar": "TAR \u538B\u7F29\u5305",
  ".7z": "7z \u538B\u7F29\u5305",
  ".rar": "RAR \u538B\u7F29\u5305",
  ".jar": "JAR \u5305",
  ".war": "WAR \u5305",
  ".class": "Java \u5B57\u8282\u7801",
  ".so": "\u52A8\u6001\u5E93",
  ".dll": "\u52A8\u6001\u5E93",
  ".dylib": "\u52A8\u6001\u5E93",
  ".exe": "\u53EF\u6267\u884C\u6587\u4EF6",
  ".node": "\u539F\u751F\u6A21\u5757",
  ".woff": "\u5B57\u4F53\u6587\u4EF6",
  ".woff2": "\u5B57\u4F53\u6587\u4EF6",
  ".ttf": "\u5B57\u4F53\u6587\u4EF6",
  ".otf": "\u5B57\u4F53\u6587\u4EF6",
  ".mp4": "\u89C6\u9891",
  ".mov": "\u89C6\u9891",
  ".mkv": "\u89C6\u9891",
  ".mp3": "\u97F3\u9891",
  ".wav": "\u97F3\u9891",
  ".ogg": "\u97F3\u9891",
  ".db": "\u6570\u636E\u5E93\u6587\u4EF6",
  ".sqlite": "\u6570\u636E\u5E93\u6587\u4EF6",
  ".xlsx": "Excel \u8868\u683C",
  ".xls": "Excel \u8868\u683C",
  ".docx": "Word \u6587\u6863",
  ".doc": "Word \u6587\u6863",
  ".pptx": "PPT \u6F14\u793A\u6587\u7A3F",
  ".ppt": "PPT \u6F14\u793A\u6587\u7A3F"
};
function languageForPath(path) {
  const name = basename2(path).toLowerCase();
  if (name === "dockerfile") {
    return "dockerfile";
  }
  if (name === "makefile") {
    return "makefile";
  }
  return LANGUAGE_BY_EXTENSION[extname3(name)] ?? "plaintext";
}
function insidePath(base, target) {
  const rel = relative2(base, target);
  if (!rel) {
    return "";
  }
  if (rel === ".." || rel.startsWith(`..${sep}`)) {
    return null;
  }
  return rel.split(sep).join("/");
}
var ProjectService = class {
  projects = [];
  activeRoot = null;
  realRoots = /* @__PURE__ */ new Map();
  /** 当前项目 → 关联项目；只允许关联已打开的项目。 */
  associations = /* @__PURE__ */ new Map();
  /** 用户声明的全局忽略规则；由宿主在设置加载/保存时注入。 */
  ignoredPaths = [];
  /** 「文件」过滤规则；同样由宿主注入，检索时和路径规则一起挡文件。 */
  ignoredFiles = [];
  /** 宿主注入的项目信息过滤配置读写：AI 工具直接改用户可见的三个字段。 */
  filtersAccessor = null;
  setIgnoredPaths(value) {
    this.ignoredPaths = parseIgnoreRules(value);
  }
  /** 一次性同步「路径 / 文件」两组规则，宿主保存设置后调用。 */
  setIgnoreFilters(ignorePaths, ignoreFiles) {
    this.ignoredPaths = parseIgnoreRules(ignorePaths);
    this.ignoredFiles = parseIgnoreRules(ignoreFiles);
  }
  /** 由宿主注册：读当前三个字段，写回时统一保存设置。 */
  setProjectInfoFiltersAccessor(accessor) {
    this.filtersAccessor = accessor;
  }
  getProjectInfoFilters() {
    return this.filtersAccessor?.read() ?? null;
  }
  /** AI 直接改「路径 / 文件 / 收录类型」；写回由宿主保存并同步检索缓存。 */
  updateProjectInfoFilters(patch) {
    if (!this.filtersAccessor) {
      return false;
    }
    this.filtersAccessor.write(patch);
    return true;
  }
  /** 把批量垃圾规则按形状分流到「路径」「文件」两个字段。 */
  appendProjectInfoFilterRules(rules) {
    const current = this.filtersAccessor?.read();
    const paths = [];
    const files = [];
    for (const rule of parseIgnoreRules(rules.join(","))) {
      if (classifyFilterRule(rule) === "files") {
        files.push(rule);
      } else {
        paths.push(rule);
      }
    }
    if (current) {
      const patch = {};
      if (paths.length > 0) {
        patch.ignorePaths = mergeRuleList(current.ignorePaths, paths);
      }
      if (files.length > 0) {
        patch.ignoreFiles = mergeRuleList(current.ignoreFiles, files);
      }
      if (Object.keys(patch).length > 0) {
        this.filtersAccessor?.write(patch);
      }
    }
    return { paths, files };
  }
  /** 当前「路径 / 文件」规则，供整理提示词与过滤工具读取。 */
  getIgnoreFilterValues() {
    return { paths: [...this.ignoredPaths], files: [...this.ignoredFiles] };
  }
  /** 文件是否命中「路径 / 文件」过滤规则：用于代码定位等检索，规则内的文件不参与候选。 */
  isExcludedFile(relativePath) {
    const rules = [...this.ignoredPaths, ...this.ignoredFiles];
    if (rules.length === 0) {
      return false;
    }
    const clean = (relativePath ?? "").replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!clean) {
      return false;
    }
    const name = clean.split("/").pop() ?? clean;
    return ignoreRuleMatches(name, clean, rules);
  }
  getProject(root = this.activeRoot) {
    if (!root) {
      return null;
    }
    return this.projects.find((project) => project.root === root) ?? null;
  }
  getProjects() {
    return this.projects.map((project) => ({ ...project }));
  }
  getState() {
    return {
      projects: this.getProjects(),
      activeProject: this.getProject(),
      associations: this.getAssociations()
    };
  }
  getAssociations(root = this.activeRoot) {
    if (!root) {
      return [];
    }
    return (this.associations.get(root) ?? []).map((item) => ({ ...item }));
  }
  getAssociationMap() {
    const result = {};
    for (const [root, list] of this.associations) {
      if (list.length) {
        result[root] = list.map((item) => ({ ...item }));
      }
    }
    return result;
  }
  /** 启动时恢复关联；只保留两端都还在已打开项目里的关系。 */
  setAssociationMap(map) {
    this.associations.clear();
    if (!map) {
      return;
    }
    for (const [root, list] of Object.entries(map)) {
      const active = this.getProject(root);
      if (!active || !Array.isArray(list)) {
        continue;
      }
      const accepted = [];
      for (const item of list) {
        const target = this.getProject(item?.root);
        if (!target || target.root === active.root) {
          continue;
        }
        if (accepted.some((entry) => entry.name === target.name && entry.root !== target.root)) {
          continue;
        }
        accepted.push({ root: target.root, name: target.name, writable: item.writable === true });
      }
      if (accepted.length) {
        this.associations.set(active.root, accepted);
      }
    }
    for (const [root, list] of [...this.associations]) {
      for (const item of list) {
        const reverse = this.associations.get(item.root) ?? [];
        if (reverse.some((entry) => entry.root === root)) {
          continue;
        }
        const name = root.split("/").filter(Boolean).pop() ?? root;
        if (!name || reverse.some((entry) => entry.name === name)) {
          continue;
        }
        this.associations.set(item.root, [...reverse, { root, name, writable: false }]);
      }
    }
  }
  associate(root, target, writable = false) {
    const active = this.context(root);
    const targetProject = this.getProject(target);
    if (!targetProject) {
      throw new Error("\u53EA\u80FD\u5173\u8054\u5DF2\u6253\u5F00\u7684\u9879\u76EE");
    }
    if (targetProject.root === active.root) {
      throw new Error("\u4E0D\u80FD\u5173\u8054\u9879\u76EE\u81EA\u8EAB");
    }
    const list = this.associations.get(active.root) ?? [];
    if (list.some((item) => item.name === targetProject.name && item.root !== targetProject.root)) {
      throw new Error(`\u5DF2\u6709\u540C\u540D\u5173\u8054\u9879\u76EE\u300C${targetProject.name}\u300D\uFF0C\u8BF7\u5148\u53D6\u6D88\u539F\u5173\u8054`);
    }
    const existing = list.find((item) => item.root === targetProject.root);
    const next = {
      root: targetProject.root,
      name: targetProject.name,
      writable: existing ? existing.writable || writable : writable
    };
    this.associations.set(
      active.root,
      [...list.filter((item) => item.root !== targetProject.root), next]
    );
    const reverseName = active.root.split("/").filter(Boolean).pop() ?? active.root;
    const reverseList = this.associations.get(targetProject.root) ?? [];
    const reverseExisting = reverseList.find((item) => item.root === active.root);
    const nameTaken = reverseList.some(
      (item) => item.name === reverseName && item.root !== active.root
    );
    if (!nameTaken) {
      const reverseNext = {
        root: active.root,
        name: reverseName,
        writable: reverseExisting ? reverseExisting.writable || writable : writable
      };
      this.associations.set(targetProject.root, [
        ...reverseList.filter((item) => item.root !== active.root),
        reverseNext
      ]);
    }
    debugLog.info(`[\u9879\u76EE] ${active.root} \u5173\u8054 ${targetProject.root}\uFF08${next.writable ? "\u53EF\u5199" : "\u53EA\u8BFB"}\uFF09`);
  }
  disassociate(root, target) {
    const active = this.context(root);
    const list = this.associations.get(active.root);
    if (!list) {
      return;
    }
    const next = list.filter((item) => item.root !== target);
    if (next.length) {
      this.associations.set(active.root, next);
    } else {
      this.associations.delete(active.root);
    }
    const reverseList = this.associations.get(target);
    if (reverseList) {
      const rest = reverseList.filter((item) => item.root !== active.root);
      if (rest.length) {
        this.associations.set(target, rest);
      } else {
        this.associations.delete(target);
      }
    }
    debugLog.info(`[\u9879\u76EE] ${active.root} \u53D6\u6D88\u5173\u8054 ${target}`);
  }
  setAssociationWritable(root, target, writable) {
    const active = this.context(root);
    const list = this.associations.get(active.root);
    const item = list?.find((entry) => entry.root === target);
    if (!list || !item) {
      throw new Error("\u8BE5\u5173\u8054\u9879\u76EE\u4E0D\u5B58\u5728");
    }
    item.writable = writable;
    debugLog.info(`[\u9879\u76EE] ${active.root} \u5173\u8054 ${target} \u6539\u4E3A${writable ? "\u53EF\u5199" : "\u53EA\u8BFB"}`);
  }
  /** 关掉某个项目后，所有指向它的关联都要清掉，避免 @name 指向已关闭的目录。 */
  pruneAssociations() {
    const opened = new Set(this.projects.map((project) => project.root));
    for (const [root, list] of [...this.associations]) {
      if (!opened.has(root)) {
        this.associations.delete(root);
        continue;
      }
      const next = list.filter((item) => opened.has(item.root));
      if (next.length === list.length) {
        continue;
      }
      if (next.length) {
        this.associations.set(root, next);
      } else {
        this.associations.delete(root);
      }
    }
  }
  hasProject(path) {
    return this.projects.some((project) => project.root === resolve(path));
  }
  getRoot(root = this.activeRoot) {
    return root ? this.requireRoot(root) : null;
  }
  open(path) {
    const resolved = resolve(path);
    if (!existsSync6(resolved) || !statSync4(resolved).isDirectory()) {
      throw new Error("\u9879\u76EE\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u6587\u4EF6\u5939");
    }
    const realRoot = realpathSync(resolved);
    let project = this.projects.find(
      (item) => this.realRoots.get(item.root) === realRoot
    );
    if (!project) {
      project = { root: resolved, name: basename2(resolved) };
      this.projects.push(project);
      this.realRoots.set(project.root, realRoot);
    }
    this.activeRoot = project.root;
    debugLog.info(`[\u9879\u76EE] \u5DF2\u6253\u5F00 ${project.root}`);
    return { ...project };
  }
  switchTo(path) {
    const resolved = resolve(path);
    const project = this.projects.find((item) => item.root === resolved);
    if (!project) {
      throw new Error("\u9879\u76EE\u672A\u6253\u5F00");
    }
    this.activeRoot = project.root;
    debugLog.info(`[\u9879\u76EE] \u5DF2\u5207\u6362 ${project.root}`);
    return { ...project };
  }
  close(path) {
    const resolved = resolve(path);
    const index = this.projects.findIndex((project) => project.root === resolved);
    if (index >= 0) {
      const [removed] = this.projects.splice(index, 1);
      this.realRoots.delete(removed.root);
      if (this.activeRoot === removed.root) {
        const next = this.projects[Math.min(index, this.projects.length - 1)] ?? null;
        this.activeRoot = next?.root ?? null;
      }
      this.pruneAssociations();
      debugLog.info(`[\u9879\u76EE] \u5DF2\u5173\u95ED ${removed.root}`);
    }
    return this.getState();
  }
  restore(paths, activePath, associations) {
    this.projects = [];
    this.realRoots.clear();
    this.activeRoot = null;
    for (const path of paths) {
      try {
        this.open(path);
      } catch {
      }
    }
    if (activePath && this.hasProject(activePath)) {
      this.switchTo(activePath);
    }
    this.setAssociationMap(associations);
    return this.getState();
  }
  context(root = this.activeRoot) {
    if (!root) {
      throw new Error("\u8BF7\u5148\u6253\u5F00\u9879\u76EE\u6587\u4EF6\u5939");
    }
    const resolved = resolve(root);
    const project = this.projects.find((item) => item.root === resolved);
    const realRoot = project ? this.realRoots.get(project.root) : void 0;
    if (!project || !realRoot) {
      throw new Error("\u9879\u76EE\u672A\u6253\u5F00");
    }
    return { root: project.root, realRoot };
  }
  requireRoot(root = this.activeRoot) {
    return this.context(root).root;
  }
  /**
   * 解析 @关联项目名/相对路径；普通相对路径仍落在当前项目。
   * 关联项目必须是已打开项目，writable 由关联记录决定。
   */
  resolveAccess(relativePath, root = this.activeRoot) {
    const active = this.context(root);
    const clean = (relativePath ?? "").trim().replace(/\\/g, "/");
    if (!clean.startsWith("@")) {
      return { root: active.root, path: clean, label: null, writable: true };
    }
    const slash = clean.indexOf("/");
    const label = (slash >= 0 ? clean.slice(1, slash) : clean.slice(1)).trim();
    const rest = slash >= 0 ? clean.slice(slash + 1) : "";
    if (!label) {
      throw new Error("\u5173\u8054\u8DEF\u5F84\u7F3A\u5C11\u9879\u76EE\u540D\uFF0C\u5E94\u5199\u6210 @\u9879\u76EE\u540D/\u76F8\u5BF9\u8DEF\u5F84");
    }
    const assoc = this.getAssociations(active.root).find((item) => item.name === label);
    if (!assoc) {
      throw new Error(`\u6CA1\u6709\u5173\u8054\u9879\u76EE\u300C${label}\u300D\uFF0C\u8BF7\u5148\u5728\u300C\u9879\u76EE\u8BBE\u7F6E \u2192 \u5173\u8054\u9879\u76EE\u300D\u91CC\u5173\u8054\u8BE5\u9879\u76EE`);
    }
    return { root: assoc.root, path: rest, label, writable: assoc.writable };
  }
  /**
   * 把绝对路径换算成给模型看的路径：当前项目内是普通相对路径，关联项目带 @name 前缀，
   * 项目外路径原样返回绝对路径（读取/检索不受项目范围限制）。
   */
  toRelative(absolutePath, root = this.activeRoot) {
    const active = this.context(root);
    const local = insidePath(active.root, absolutePath);
    if (local !== null) {
      return local;
    }
    for (const assoc of this.getAssociations(active.root)) {
      const nested = insidePath(assoc.root, absolutePath);
      if (nested !== null) {
        return `@${assoc.name}${nested ? `/${nested}` : ""}`;
      }
    }
    return absolutePath;
  }
  assertWritable(relativePath, root) {
    const access = this.resolveAccess(relativePath, root);
    if (!access.writable) {
      throw new Error(
        `\u5173\u8054\u9879\u76EE\u300C${access.label ?? ""}\u300D\u5F53\u524D\u4E3A\u53EA\u8BFB\uFF1A\u8BF7\u5728\u300C\u9879\u76EE\u8BBE\u7F6E \u2192 \u5173\u8054\u9879\u76EE\u300D\u91CC\u5141\u8BB8\u5199\u5165\uFF0C\u6216\u5207\u6362\u5230\u8BE5\u9879\u76EE\u540E\u4FEE\u6539`
      );
    }
    return access;
  }
  /**
   * 目录是否不该进检索。
   *
   * 名字层面的规则（固定排除 + 产物名模式 + 回收站）对所有项目通用；
   * 给了 `relativePath` 与 `root` 时再叠一层项目画像（gitignore、产物特征、AI 判定），
   * 这样 `desktop/.tmp` 底下带版本后缀的构建残留这类只在某个项目里存在的目录也能被挡住。
   */
  isExcludedDir(name, relativePath, root = this.activeRoot) {
    if (EXCLUDED_DIRS.has(name) || ARTIFACT_DIR_NAME.test(name) || /^\.Trash-\d+$/.test(name)) {
      return true;
    }
    const rules = this.ignoredPaths;
    if (rules.length > 0) {
      if (ignoreRuleMatches(name, relativePath ?? name, rules)) {
        return true;
      }
    }
    if (!relativePath || !root) {
      return false;
    }
    try {
      return isProfileExcluded(root, relativePath);
    } catch {
      return false;
    }
  }
  safeResolve(relativePath, root = this.activeRoot) {
    const access = this.resolveAccess(relativePath, root);
    const context = this.context(access.root);
    const target = access.path ? resolve(context.root, access.path) : context.root;
    if (target !== context.root && !target.startsWith(context.root + sep)) {
      throw new Error("\u8DEF\u5F84\u8D85\u51FA\u9879\u76EE\u6839\u76EE\u5F55");
    }
    let probe = target;
    while (!existsSync6(probe)) {
      const parent = dirname2(probe);
      if (parent === probe) {
        break;
      }
      probe = parent;
    }
    const realProbe = realpathSync(probe);
    if (realProbe !== context.realRoot && !realProbe.startsWith(context.realRoot + sep)) {
      throw new Error("\u8DEF\u5F84\u8D85\u51FA\u9879\u76EE\u6839\u76EE\u5F55");
    }
    return target;
  }
  /**
   * 读取/检索用的路径解析：不做项目根越界限制。
   * `@关联项目/...` 仍按关联项目解析；绝对路径直接使用；相对路径落在当前项目根。
   * 写入仍走 safeResolve，项目外写入的授权流程不受影响。
   */
  resolveReadPath(relativePath, root = this.activeRoot) {
    const clean = (relativePath ?? "").trim().replace(/\\/g, "/");
    if (clean.startsWith("@")) {
      const access = this.resolveAccess(clean, root);
      return access.path ? resolve(access.root, access.path) : access.root;
    }
    if (clean && isAbsolute2(clean)) {
      return resolve(clean);
    }
    const active = this.context(root);
    return clean ? resolve(active.root, clean) : active.root;
  }
  /**
   * 路径不存在时给出候选：模型经常拿着「记忆里的路径」来读，文件早已改名/搬到关联项目，
   * 只回一句 ENOENT 会让它换同义词再猜几轮。这里只做有界匹配：
   * ① 同相对路径在其他项目（或当前项目，当传入的是 @ 前缀）；
   * ② 各项目里同名文件；
   * ③ 目标目录内名字相近的文件（改名后最常见）。
   * 返回展示用路径：关联项目带 @name 前缀，可直接拿来重试。
   */
  suggestPath(relativePath, root = this.activeRoot) {
    let active;
    try {
      active = this.context(root);
    } catch {
      return [];
    }
    const clean = (relativePath ?? "").trim().replace(/\\/g, "/");
    if (!clean) {
      return [];
    }
    let access = null;
    try {
      access = this.resolveAccess(clean, active.root);
    } catch {
      access = null;
    }
    const rel = (access ? access.path : clean).replace(/^\.\//, "");
    const currentLabel = access?.label ?? null;
    const projects = [
      { label: null, root: active.root },
      ...this.getAssociations(active.root).map((item) => ({ label: item.name, root: item.root }))
    ];
    const suggestions = [];
    const push = (value) => {
      if (value && !suggestions.includes(value) && suggestions.length < 6) {
        suggestions.push(value);
      }
    };
    const display = (label, relativePath2) => label ? `@${label}/${relativePath2}` : relativePath2;
    if (rel) {
      for (const project of projects) {
        if (project.label === currentLabel) {
          continue;
        }
        if (existsSync6(resolve(project.root, rel))) {
          push(display(project.label, rel));
        }
      }
    }
    const name = basename2(rel);
    if (name) {
      const target = name.toLowerCase();
      for (const project of projects) {
        for (const hit of this.findFiles(project.root, (entryName) => entryName === target)) {
          if (project.label === currentLabel && hit === rel) {
            continue;
          }
          push(display(project.label, hit));
        }
        if (suggestions.length >= 6) {
          break;
        }
      }
    }
    const stem = basename2(rel, extname3(rel)).toLowerCase();
    if (stem.length >= 3) {
      for (const project of projects) {
        const dirRel = dirname2(rel);
        const dirAbs = resolve(project.root, dirRel === "." ? "" : dirRel);
        if (!existsSync6(dirAbs)) {
          continue;
        }
        let entries;
        try {
          entries = readdirSync5(dirAbs, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (!entry.isFile() || this.isExcludedDir(entry.name, dirRel === "." ? "" : dirRel, project.root)) {
            continue;
          }
          const entryStem = basename2(entry.name, extname3(entry.name)).toLowerCase();
          if (entryStem === stem) {
            continue;
          }
          if (entryStem.includes(stem) || stem.includes(entryStem)) {
            const hit = dirRel === "." ? entry.name : `${dirRel}/${entry.name}`;
            push(display(project.label, hit));
          }
          if (suggestions.length >= 6) {
            break;
          }
        }
        if (suggestions.length >= 6) {
          break;
        }
      }
    }
    if (suggestions.length === 0 && stem.length >= 4) {
      for (const project of projects) {
        for (const hit of this.findFiles(project.root, (_entryName, entryStem) => entryStem.includes(stem))) {
          if (project.label === currentLabel && hit === rel) {
            continue;
          }
          push(display(project.label, hit));
        }
        if (suggestions.length >= 4) {
          break;
        }
      }
    }
    return suggestions;
  }
  /** 路径不存在时的统一报错文本：指出位置并附可重试的候选路径。 */
  missingPathMessage(relativePath, root = this.activeRoot) {
    const clean = (relativePath ?? "").trim().replace(/\\/g, "/") || "\uFF08\u7A7A\u8DEF\u5F84\uFF09";
    const suggestions = this.suggestPath(clean, root);
    if (suggestions.length === 0) {
      return `\u8DEF\u5F84\u4E0D\u5B58\u5728\uFF1A${clean}\u3002\u8BF7\u68C0\u67E5\u62FC\u5199\uFF1B\u8BFB\u53D6\u5173\u8054\u9879\u76EE\u8981\u5199\u6210 @\u9879\u76EE\u540D/\u76F8\u5BF9\u8DEF\u5F84\u3002`;
    }
    return [
      `\u8DEF\u5F84\u4E0D\u5B58\u5728\uFF1A${clean}`,
      "\u53EF\u80FD\u662F\uFF1A",
      ...suggestions.map((item) => `- ${item}`),
      "\u5173\u8054\u9879\u76EE\u8DEF\u5F84\u4EE5 @\u9879\u76EE\u540D/ \u5F00\u5934\uFF1B\u8FD9\u4E9B\u5019\u9009\u6765\u81EA\u6587\u4EF6\u7CFB\u7EDF\u5B9E\u626B\uFF0C\u786E\u8BA4\u540E\u76F4\u63A5\u7528\u5B83\u91CD\u8BD5\u3002"
    ].join("\n");
  }
  /**
   * 在项目内有界遍历（跳过排除目录），按文件名/词根匹配，返回相对路径。
   * 只服务于「路径不存在」的候选提示，不参与正常读取。
   */
  findFiles(root, match, limit = 3) {
    const results = [];
    const stack = [{ abs: root, rel: "" }];
    let visited = 0;
    while (stack.length > 0 && visited < 4e3 && results.length < limit) {
      const current = stack.pop();
      let entries;
      try {
        entries = readdirSync5(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        visited++;
        if (visited >= 4e3) {
          break;
        }
        if (entry.isSymbolicLink()) {
          continue;
        }
        const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!this.isExcludedDir(entry.name, rel, root)) {
            stack.push({ abs: join6(current.abs, entry.name), rel });
          }
          continue;
        }
        if (entry.isFile() && match(entry.name.toLowerCase(), basename2(entry.name, extname3(entry.name)).toLowerCase())) {
          results.push(rel);
        }
      }
    }
    return results;
  }
  readDir(relativePath, root = this.activeRoot) {
    const target = this.resolveReadPath(relativePath, root);
    if (!existsSync6(target)) {
      throw new Error(this.missingPathMessage(relativePath, root));
    }
    if (!statSync4(target).isDirectory()) {
      throw new Error("\u76EE\u6807\u4E0D\u662F\u6587\u4EF6\u5939");
    }
    const entries = [];
    for (const entry of readdirSync5(target, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory() && this.isExcludedDir(entry.name)) {
        continue;
      }
      if (!entry.isDirectory() && !entry.isFile()) {
        continue;
      }
      const absolute = join6(target, entry.name);
      entries.push({
        name: entry.name,
        path: this.toRelative(absolute, root),
        isDir: entry.isDirectory()
      });
      if (entries.length >= MAX_DIR_ENTRIES) {
        break;
      }
    }
    entries.sort((a, b) => {
      if (a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      return a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" });
    });
    return entries;
  }
  /**
   * 文件列表的内容关键字检索：当前项目 + 关联项目，按行做字面量匹配。
   * 沿用 readDir 的排除规则（node_modules/dist 等），跳过符号链接、二进制与超大文件。
   * 当前项目命中返回相对路径，关联项目命中带 `@项目名/` 前缀。结果不落盘，按路径升序返回。
   */
  searchContent(keyword, root = this.activeRoot, options = {}) {
    const needle = (keyword ?? "").trim();
    if (!needle) {
      return [];
    }
    const limit = Math.max(1, options.limit ?? 300);
    const perFileLimit = Math.max(1, options.perFileLimit ?? 500);
    const caseSensitive = Boolean(options.caseSensitive);
    const needleCmp = caseSensitive ? needle : needle.toLowerCase();
    const active = this.context(root);
    const targets = [{ abs: active.root, prefix: "" }];
    if (options.includeAssociations !== false) {
      const seen = /* @__PURE__ */ new Set([resolve(active.root)]);
      for (const assoc of this.getAssociations(root)) {
        const assocRoot = resolve(assoc.root);
        if (seen.has(assocRoot) || !existsSync6(assocRoot)) {
          continue;
        }
        seen.add(assocRoot);
        targets.push({ abs: assocRoot, prefix: `@${assoc.name}/` });
      }
    }
    const hits = [];
    for (const target of targets) {
      if (hits.length >= limit) {
        break;
      }
      this.scanContentRoot(
        target.abs,
        target.prefix,
        needleCmp,
        caseSensitive,
        limit,
        perFileLimit,
        hits
      );
    }
    return hits.sort(
      (a, b) => a.path.localeCompare(b.path, "zh-CN", { numeric: true, sensitivity: "base" })
    );
  }
  /**
   * 文件列表的「按名称过滤」：当前项目 + 关联项目内按文件名（basename）做大小写不敏感子串匹配。
   * 只看名字、不读内容；沿用 searchContent 的目录排除规则与 `@项目名/` 前缀约定。
   */
  searchFileNames(keyword, root = this.activeRoot, options = {}) {
    const needle = (keyword ?? "").trim().toLowerCase();
    if (!needle) {
      return [];
    }
    const limit = Math.max(1, options.limit ?? 500);
    const active = this.context(root);
    const targets = [{ abs: active.root, prefix: "" }];
    if (options.includeAssociations !== false) {
      const seen = /* @__PURE__ */ new Set([resolve(active.root)]);
      for (const assoc of this.getAssociations(root)) {
        const assocRoot = resolve(assoc.root);
        if (seen.has(assocRoot) || !existsSync6(assocRoot)) {
          continue;
        }
        seen.add(assocRoot);
        targets.push({ abs: assocRoot, prefix: `@${assoc.name}/` });
      }
    }
    const hits = [];
    for (const target of targets) {
      if (hits.length >= limit) {
        break;
      }
      const stack = [{ abs: target.abs, rel: "" }];
      let visited = 0;
      while (stack.length > 0 && hits.length < limit && visited < 2e4) {
        const current = stack.pop();
        let entries;
        try {
          entries = readdirSync5(current.abs, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) {
            continue;
          }
          const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            if (!this.isExcludedDir(entry.name, rel, target.abs)) {
              stack.push({ abs: join6(current.abs, entry.name), rel });
            }
            continue;
          }
          if (!entry.isFile()) {
            continue;
          }
          visited++;
          if (visited > 2e4) {
            break;
          }
          if (entry.name.toLowerCase().includes(needle)) {
            hits.push(`${target.prefix}${rel}`);
            if (hits.length >= limit) {
              break;
            }
          }
        }
      }
    }
    return hits.sort(
      (a, b) => a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" })
    );
  }
  /** searchContent 的单项目扫描：把一个项目根下命中的文件追加到 hits。 */
  scanContentRoot(absRoot, prefix, needleCmp, caseSensitive, limit, perFileLimit, hits) {
    const stack = [{ abs: absRoot, rel: "" }];
    let visited = 0;
    while (stack.length > 0 && hits.length < limit && visited < 2e4) {
      const current = stack.pop();
      let entries;
      try {
        entries = readdirSync5(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          continue;
        }
        const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!this.isExcludedDir(entry.name, rel, absRoot)) {
            stack.push({ abs: join6(current.abs, entry.name), rel });
          }
          continue;
        }
        if (!entry.isFile()) {
          continue;
        }
        visited++;
        if (visited > 2e4) {
          break;
        }
        const absolute = join6(current.abs, entry.name);
        let size = 0;
        try {
          size = statSync4(absolute).size;
        } catch {
          continue;
        }
        if (size === 0 || size > MAX_TEXT_FILE_BYTES) {
          continue;
        }
        let content;
        try {
          content = readFileSync5(absolute, "utf8");
        } catch {
          continue;
        }
        if (content.includes("\0")) {
          continue;
        }
        const lines = [];
        let count = 0;
        const rows = content.split(/\r?\n/);
        for (let i = 0; i < rows.length; i++) {
          const row = caseSensitive ? rows[i] : rows[i].toLowerCase();
          if (!row.includes(needleCmp)) {
            continue;
          }
          count++;
          if (lines.length < perFileLimit) {
            lines.push(i + 1);
          }
        }
        if (count > 0) {
          hits.push({ path: `${prefix}${rel}`, lines, count });
          if (hits.length >= limit) {
            break;
          }
        }
      }
    }
  }
  readFile(relativePath, root = this.activeRoot) {
    const target = this.resolveReadPath(relativePath, root);
    if (!existsSync6(target)) {
      throw new Error(this.missingPathMessage(relativePath, root));
    }
    const stat = statSync4(target);
    if (!stat.isFile()) {
      throw new Error("\u76EE\u6807\u4E0D\u662F\u6587\u4EF6");
    }
    if (stat.size > MAX_TEXT_FILE_BYTES) {
      throw new Error(`\u6587\u4EF6\u8FC7\u5927\uFF08${stat.size} \u5B57\u8282\uFF09\uFF0C\u65E0\u6CD5\u5728\u7F16\u8F91\u5668\u4E2D\u6253\u5F00`);
    }
    const buffer = readFileSync5(target);
    const sample = buffer.subarray(0, Math.min(buffer.length, 8e3));
    if (sample.includes(0)) {
      throw new Error("\u4E8C\u8FDB\u5236\u6587\u4EF6\u65E0\u6CD5\u4EE5\u6587\u672C\u65B9\u5F0F\u6253\u5F00");
    }
    return {
      path: this.toRelative(target, root),
      content: buffer.toString("utf8"),
      language: languageForPath(target),
      size: stat.size
    };
  }
  /**
   * 只读元数据：二进制或超大文件不能进编辑器，但右侧要能显示文件信息。
   * 只读文件头 8KB 判断是否二进制，避免把 1GB 文件读进内存。
   */
  statFile(relativePath, root = this.activeRoot) {
    const target = this.resolveReadPath(relativePath, root);
    if (!existsSync6(target)) {
      throw new Error(this.missingPathMessage(relativePath, root));
    }
    const info = statSync4(target);
    const isDir = info.isDirectory();
    const tooLarge = !isDir && info.size > MAX_TEXT_FILE_BYTES;
    let binary = false;
    if (!isDir && !tooLarge && info.size > 0) {
      const fd = openSync(target, "r");
      try {
        const head = Buffer.alloc(Math.min(8e3, info.size));
        const read = readSync(fd, head, 0, head.length, 0);
        binary = head.subarray(0, read).includes(0);
      } finally {
        closeSync(fd);
      }
    }
    const language = languageForPath(target);
    const kind = isDir ? "\u6587\u4EF6\u5939" : KIND_BY_EXTENSION[extname3(target).toLowerCase()] ?? (binary ? "\u4E8C\u8FDB\u5236\u6587\u4EF6" : language !== "plaintext" ? `${language} \u6587\u672C` : "\u6587\u672C\u6587\u4EF6");
    return {
      path: this.toRelative(target, root),
      absolutePath: target,
      size: info.size,
      mtimeMs: info.mtimeMs,
      isDir,
      language,
      binary,
      tooLarge,
      kind
    };
  }
  contentHash(relativePath, root = this.activeRoot) {
    return createHash3("sha256").update(this.readFile(relativePath, root).content).digest("hex");
  }
  /** 读取文件用于版本快照；文件不存在时返回空内容而不是抛错。 */
  readFileIfExists(relativePath, root = this.activeRoot) {
    const target = this.resolveReadPath(relativePath, root);
    if (!existsSync6(target)) {
      return { content: "", existed: false };
    }
    if (!statSync4(target).isFile()) {
      throw new Error("\u76EE\u6807\u4E0D\u662F\u6587\u4EF6");
    }
    return { content: this.readFile(relativePath, root).content, existed: true };
  }
  deleteFile(relativePath, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    const target = this.safeResolve(relativePath, root);
    if (!existsSync6(target)) {
      return;
    }
    if (!statSync4(target).isFile()) {
      throw new Error("\u76EE\u6807\u4E0D\u662F\u6587\u4EF6\uFF0C\u65E0\u6CD5\u5220\u9664");
    }
    unlinkSync(target);
    debugLog.info(`[\u6587\u4EF6] \u5DF2\u5220\u9664 ${relativePath}`);
  }
  previewPatch(relativePath, edits, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    const current = this.readFile(relativePath, root);
    const { updated: newContent, spots, failures } = applyFilePatchDetailed(
      current.content,
      edits,
      relativePath
    );
    if (spots.length === 0) {
      if (failures.length > 0) {
        throw new Error(failures.map((failure) => failure.message).join("\n\n"));
      }
      throw new Error("\u8865\u4E01\u6CA1\u6709\u5B9E\u9645\u4FEE\u6539\u5185\u5BB9");
    }
    if (Buffer.byteLength(newContent, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u4FEE\u6539\u540E\u7684\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    return { oldContent: current.content, newContent, applied: spots.length, failures };
  }
  /** 锚点校验：全部命中的区间旧文本与 new_text 相同（只校验锚点）时只报落点，不写盘。 */
  isAnchorsOnlyPatch(relativePath, edits, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    return patchIsAnchorsOnly(this.readFile(relativePath, root).content, edits, relativePath);
  }
  isAnchorsOnlyPatchExternal(absolutePath, edits) {
    const current = this.readExternalFile(absolutePath);
    if (!current.existed) {
      return false;
    }
    return patchIsAnchorsOnly(current.content, edits, absolutePath);
  }
  locatePatch(relativePath, edits, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    return locatePatchAnchors(this.readFile(relativePath, root).content, edits, relativePath);
  }
  locatePatchExternal(absolutePath, edits) {
    const current = this.readExternalFile(absolutePath);
    if (!current.existed) {
      throw new Error("\u76EE\u6807\u6587\u4EF6\u4E0D\u5B58\u5728\uFF0C\u65E0\u6CD5\u6821\u9A8C\u951A\u70B9");
    }
    return locatePatchAnchors(current.content, edits, absolutePath);
  }
  patchFile(relativePath, edits, expectedOldContent, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    const current = this.readFile(relativePath, root);
    if (current.content !== expectedOldContent) {
      throw new Error("\u6587\u4EF6\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u5E76\u751F\u6210\u8865\u4E01");
    }
    const { updated: newContent, spots, failures } = applyFilePatchDetailed(
      current.content,
      edits,
      relativePath
    );
    if (spots.length === 0) {
      if (failures.length > 0) {
        throw new Error(failures.map((failure) => failure.message).join("\n\n"));
      }
      throw new Error("\u8865\u4E01\u6CA1\u6709\u5B9E\u9645\u4FEE\u6539\u5185\u5BB9");
    }
    if (Buffer.byteLength(newContent, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u4FEE\u6539\u540E\u7684\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    writeTextFile(this.safeResolve(relativePath, root), newContent);
    debugLog.info(`[\u6587\u4EF6] \u5DF2\u5E94\u7528 ${spots.length} \u5904\u5C40\u90E8\u4FEE\u6539 ${relativePath}`);
    return { spots, failures };
  }
  writeFile(relativePath, content, root = this.activeRoot) {
    this.assertWritable(relativePath, root);
    const target = this.safeResolve(relativePath, root);
    if (existsSync6(target) && statSync4(target).isDirectory()) {
      throw new Error("\u76EE\u6807\u662F\u4E00\u4E2A\u6587\u4EF6\u5939");
    }
    if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    writeTextFile(target, content);
    debugLog.info(`[\u6587\u4EF6] \u5DF2\u5199\u5165 ${relativePath}`);
  }
  /**
   * 用户已明确授权写入项目外路径时的读写：不受项目根约束。
   * 只给「项目外写入」审批通过后的调用方使用，写前仍做大小与目录检查。
   */
  readExternalFile(absolutePath) {
    if (!existsSync6(absolutePath)) {
      return { content: "", existed: false };
    }
    if (!statSync4(absolutePath).isFile()) {
      throw new Error("\u76EE\u6807\u4E0D\u662F\u6587\u4EF6");
    }
    return { content: readFileSync5(absolutePath, "utf8"), existed: true };
  }
  previewPatchExternal(absolutePath, edits) {
    const current = this.readExternalFile(absolutePath);
    if (!current.existed) {
      throw new Error("\u76EE\u6807\u6587\u4EF6\u4E0D\u5B58\u5728\uFF0C\u65E0\u6CD5\u5E94\u7528\u8865\u4E01");
    }
    const { updated: newContent, spots, failures } = applyFilePatchDetailed(
      current.content,
      edits,
      absolutePath
    );
    if (spots.length === 0) {
      if (failures.length > 0) {
        throw new Error(failures.map((failure) => failure.message).join("\n\n"));
      }
      throw new Error("\u8865\u4E01\u6CA1\u6709\u5B9E\u9645\u4FEE\u6539\u5185\u5BB9");
    }
    if (Buffer.byteLength(newContent, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u4FEE\u6539\u540E\u7684\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    return { oldContent: current.content, newContent, applied: spots.length, failures };
  }
  writeExternalFile(absolutePath, content) {
    if (existsSync6(absolutePath) && statSync4(absolutePath).isDirectory()) {
      throw new Error("\u76EE\u6807\u662F\u4E00\u4E2A\u6587\u4EF6\u5939");
    }
    if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    writeTextFile(absolutePath, content);
    debugLog.info(`[\u6587\u4EF6] \u5DF2\u5199\u5165\u9879\u76EE\u5916 ${absolutePath}`);
  }
  patchExternalFile(absolutePath, edits, expectedOldContent) {
    const current = this.readExternalFile(absolutePath);
    if (current.content !== expectedOldContent) {
      throw new Error("\u6587\u4EF6\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u5E76\u751F\u6210\u8865\u4E01");
    }
    const { updated, spots, failures } = applyFilePatchDetailed(
      current.content,
      edits,
      absolutePath
    );
    if (spots.length === 0) {
      if (failures.length > 0) {
        throw new Error(failures.map((failure) => failure.message).join("\n\n"));
      }
      throw new Error("\u8865\u4E01\u6CA1\u6709\u5B9E\u9645\u4FEE\u6539\u5185\u5BB9");
    }
    if (Buffer.byteLength(updated, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("\u4FEE\u6539\u540E\u7684\u5185\u5BB9\u8FC7\u5927\uFF0C\u65E0\u6CD5\u5199\u5165");
    }
    writeTextFile(absolutePath, updated);
    debugLog.info(`[\u6587\u4EF6] \u5DF2\u5E94\u7528 ${spots.length} \u5904\u5C40\u90E8\u4FEE\u6539\uFF08\u9879\u76EE\u5916\uFF09 ${absolutePath}`);
    return { spots, failures };
  }
};
var projectService = new ProjectService();

// ../deep9999-core/src/project-info.ts
var MAX_INFO_BYTES = 10 * 1024 * 1024;

// ../deep9999-core/src/tools.ts
import { existsSync as existsSync7, readdirSync as readdirSync6, readFileSync as readFileSync6, statSync as statSync5 } from "node:fs";
import { join as join7, resolve as resolve2, sep as sep2 } from "node:path";

// ../deep9999-core/src/diagnostics.ts
var MAX_STATE_FILE_BYTES = 64 * 1024;

// ../deep9999-core/src/tools.ts
var MAX_SEARCH_FILES = 3e3;
var MAX_SEARCH_MATCHES = 120;
var MAX_SEARCH_LINE_LENGTH = 300;
var BINARY_FILE_EXTENSIONS = /* @__PURE__ */ new Set([
  ".asar",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".jar",
  ".class",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".woff",
  ".woff2",
  ".ttf",
  ".mp4",
  ".mp3",
  ".appimage"
]);
var MAX_READ_BYTES = 5 * 1024 * 1024;
var MAX_MATCHES_PER_FILE = 5;
var MAX_ALL_LINE_NUMBERS = 300;
var MAX_SEARCH_RESULT_TOKENS = 4e3;
function searchRank(name, isDir) {
  if (!isDir) {
    return 1;
  }
  if (/^\.Trash-\d+$/.test(name)) {
    return 9;
  }
  if (name === "backup") {
    return 8;
  }
  if (/^(src|app|lib|main|pkg|internal|core|cmd)$/.test(name)) {
    return 0;
  }
  if (/^(doc|docs|\.workbuddy)$/.test(name)) {
    return 2;
  }
  return 1;
}
function searchPathRank(filePath) {
  if (/^\.Trash-|(^|\/)backup\//.test(filePath)) {
    return 3;
  }
  if (/^(src|app|lib|main|pkg|internal|core|cmd)\//.test(filePath)) {
    return 0;
  }
  if (/\.(md|txt|rst)$/i.test(filePath)) {
    return 2;
  }
  return 1;
}
function isDocumentFile(path) {
  return /\.(md|txt|rst)$/i.test(path);
}
function searchFilesDetailed(query, path, useRegex, caseSensitive, projectRoot, options = {}) {
  const maxMatches = Math.max(1, options.maxMatches ?? MAX_SEARCH_MATCHES);
  const maxLinesPerFile = Math.max(1, options.maxLinesPerFile ?? MAX_MATCHES_PER_FILE);
  if (!query) {
    return {
      text: "\u641C\u7D22\u5185\u5BB9\u4E3A\u7A7A\u3002",
      files: [],
      totalMatches: 0,
      scanned: 0,
      truncated: false,
      error: "\u641C\u7D22\u5185\u5BB9\u4E3A\u7A7A"
    };
  }
  let pattern;
  try {
    pattern = useRegex ? new RegExp(query, caseSensitive ? "g" : "gi") : new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      text: `\u6B63\u5219\u8868\u8FBE\u5F0F\u65E0\u6548\uFF1A${message}`,
      files: [],
      totalMatches: 0,
      scanned: 0,
      truncated: false,
      error: `\u6B63\u5219\u8868\u8FBE\u5F0F\u65E0\u6548\uFF1A${message}`
    };
  }
  const start = projectService.resolveReadPath(path, projectRoot);
  if (!existsSync7(start)) {
    return {
      text: `\u641C\u7D22\u8D77\u70B9\u4E0D\u5B58\u5728\uFF1A${path || "\uFF08\u9879\u76EE\u6839\uFF09"}
${projectService.missingPathMessage(path, projectRoot)}`,
      files: [],
      totalMatches: 0,
      scanned: 0,
      truncated: false,
      error: `\u641C\u7D22\u8D77\u70B9\u4E0D\u5B58\u5728\uFF1A${path || "\uFF08\u9879\u76EE\u6839\uFF09"}`
    };
  }
  const displayPath = (absolute) => {
    try {
      return projectService.toRelative(absolute, projectRoot);
    } catch {
      return absolute;
    }
  };
  const rootHasTsconfig = existsSync7(join7(start, "tsconfig.json"));
  const isRootBundle = (name, size) => rootHasTsconfig && /\.(js|mjs|cjs)$/i.test(name) && size > 200 * 1024;
  const hits = /* @__PURE__ */ new Map();
  let totalMatches = 0;
  let scanned = 0;
  let truncated = false;
  const excerpt = (rawText, matchIndex) => {
    const text = rawText.trim();
    if (text.length <= MAX_SEARCH_LINE_LENGTH) {
      return text;
    }
    const lead = rawText.length - rawText.trimStart().length;
    const center = Math.max(0, Math.min(matchIndex - lead, Math.max(0, text.length - 1)));
    const start2 = Math.max(0, center - 120);
    const end = Math.min(text.length, center + 120);
    return `${start2 > 0 ? "\u2026" : ""}${text.slice(start2, end)}${end < text.length ? "\u2026" : ""}`;
  };
  const addMatch = (filePath, lineNo, rawText, stat, matchIndex) => {
    totalMatches++;
    const shown = excerpt(rawText, matchIndex);
    const entry = hits.get(filePath) ?? {
      lines: [],
      lineNumbers: [],
      allLines: [],
      total: 0,
      size: stat.size,
      mtimeMs: stat.mtimeMs
    };
    entry.total++;
    if (entry.allLines.length < MAX_ALL_LINE_NUMBERS) {
      entry.allLines.push(lineNo);
    }
    if (entry.lines.length < maxLinesPerFile) {
      entry.lines.push(`${filePath}:${lineNo}: ${shown}`);
      entry.lineNumbers.push(lineNo);
    }
    hits.set(filePath, entry);
  };
  const formatMtime = (ms) => {
    const at = new Date(ms);
    const pad = (value) => String(value).padStart(2, "0");
    return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  };
  const scanAsar = (archivePath) => {
    const buffer = readFileSync6(archivePath);
    const headerSize = buffer.length >= 20 ? buffer.readUInt32LE(4) : 0;
    const jsonLength = headerSize ? buffer.readUInt32LE(12) : 0;
    if (!headerSize || !jsonLength || 8 + headerSize > buffer.length || 16 + jsonLength > buffer.length) {
      throw new Error("\u5934\u90E8\u957F\u5EA6\u5F02\u5E38\uFF0C\u53EF\u80FD\u4E0D\u662F\u5B8C\u6574\u7684 asar");
    }
    const header2 = JSON.parse(buffer.subarray(16, 16 + jsonLength).toString("utf8"));
    const dataStart = 8 + headerSize;
    const archiveName = displayPath(archivePath);
    const archiveMtime = statSync5(archivePath).mtimeMs;
    const visit = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        if (totalMatches >= maxMatches || scanned >= MAX_SEARCH_FILES) {
          truncated = true;
          return;
        }
        const rel = `${prefix}/${name}`;
        if (child.files) {
          visit(child, rel);
          continue;
        }
        if (child.unpacked || typeof child.offset !== "string") {
          continue;
        }
        if (rel.includes("/node_modules/")) {
          continue;
        }
        const size = Number(child.size ?? 0);
        if (size <= 0 || size > 32 * 1024 * 1024) {
          continue;
        }
        const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
        if (BINARY_FILE_EXTENSIONS.has(extension)) {
          continue;
        }
        const from = dataStart + Number(child.offset);
        if (from + size > buffer.length) {
          continue;
        }
        const content = buffer.subarray(from, from + size);
        if (content.subarray(0, 4e3).includes(0)) {
          continue;
        }
        scanned++;
        const shownPath = `${archiveName}!${rel}`;
        const lines = content.toString("utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (totalMatches >= maxMatches) {
            truncated = true;
            return;
          }
          pattern.lastIndex = 0;
          const found = pattern.exec(lines[i]);
          if (found) {
            addMatch(shownPath, i + 1, lines[i], { size, mtimeMs: archiveMtime }, found.index);
          }
        }
      }
    };
    visit(header2, "");
  };
  const walk = (dir, depth) => {
    if (totalMatches >= maxMatches || scanned >= MAX_SEARCH_FILES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync6(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (depth === 0) {
        const diff = searchRank(a.name, a.isDirectory()) - searchRank(b.name, b.isDirectory());
        if (diff !== 0) {
          return diff;
        }
      }
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (totalMatches >= maxMatches || scanned >= MAX_SEARCH_FILES) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      const absolute = join7(dir, entry.name);
      if (entry.isDirectory()) {
        let relativeDir = "";
        try {
          relativeDir = displayPath(absolute);
        } catch {
          relativeDir = "";
        }
        if (!projectService.isExcludedDir(entry.name, relativeDir, projectRoot)) {
          walk(absolute, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = displayPath(absolute);
      if (projectService.isExcludedFile(relativePath)) {
        continue;
      }
      const extension = relativePath.slice(relativePath.lastIndexOf(".")).toLowerCase();
      if (BINARY_FILE_EXTENSIONS.has(extension)) {
        continue;
      }
      if (options.skipDocs && isDocumentFile(relativePath)) {
        continue;
      }
      let stat;
      try {
        stat = statSync5(absolute);
      } catch {
        continue;
      }
      if (stat.size > 2 * 1024 * 1024) {
        continue;
      }
      if (depth === 0 && isRootBundle(entry.name, stat.size)) {
        continue;
      }
      scanned++;
      let content;
      try {
        const buffer = readFileSync6(absolute);
        if (buffer.subarray(0, 4e3).includes(0)) {
          continue;
        }
        content = buffer.toString("utf8");
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (totalMatches >= maxMatches) {
          truncated = true;
          return;
        }
        pattern.lastIndex = 0;
        const found = pattern.exec(lines[i]);
        if (found) {
          addMatch(relativePath, i + 1, lines[i], stat, found.index);
        }
      }
    }
  };
  const startIsFile = existsSync7(start) && statSync5(start).isFile();
  if (startIsFile && /\.asar$/i.test(start)) {
    try {
      scanAsar(start);
    } catch (error) {
      return {
        text: `\u89E3\u6790 asar \u5931\u8D25\uFF1A${displayPath(start)}\uFF08${error instanceof Error ? error.message : String(error)}\uFF09\u3002\u53EF\u6539\u7528 \`npx asar list/extract\` \u68C0\u67E5\u3002`,
        files: [],
        totalMatches: 0,
        scanned,
        truncated,
        error: "\u89E3\u6790 asar \u5931\u8D25"
      };
    }
  } else if (startIsFile && /\.(jar|zip)$/i.test(start)) {
    return {
      text: `\u4E0D\u80FD\u641C\u7D22\u538B\u7F29\u5F52\u6863\u5185\u90E8\uFF1A${displayPath(start)}\u3002\u8BF7\u7528\u5BF9\u5E94\u7684\u5F52\u6863\u5217\u8868/\u89E3\u5305\u547D\u4EE4\u68C0\u67E5\uFF0C\u6216\u6539\u67E5\u6784\u5EFA\u914D\u7F6E\u4E0E\u6E90\u6587\u4EF6\u3002`,
      files: [],
      totalMatches: 0,
      scanned,
      truncated,
      error: "\u4E0D\u80FD\u641C\u7D22\u538B\u7F29\u5F52\u6863\u5185\u90E8"
    };
  } else if (startIsFile && /\.appimage$/i.test(start)) {
    return {
      text: `AppImage \u662F squashfs \u955C\u50CF\uFF0C\u4E0D\u80FD\u76F4\u63A5\u5F53\u6587\u672C\u641C\uFF1A${displayPath(start)}\u3002\u53EF\u7528 \`--appimage-extract\` \u89E3\u5305\uFF0C\u6216\u76F4\u63A5\u6307\u5411\u5B83\u6302\u8F7D\u540E\u7684 resources/app.asar\uFF08search_files \u652F\u6301 asar \u5305\u5185\u68C0\u7D22\uFF09\u3002`,
      files: [],
      totalMatches: 0,
      scanned,
      truncated,
      error: "\u4E0D\u80FD\u76F4\u63A5\u641C\u7D22 AppImage"
    };
  } else if (startIsFile) {
    const filePath = displayPath(start);
    if (options.skipDocs && isDocumentFile(filePath)) {
      return {
        text: `\u5B9A\u4F4D\u68C0\u7D22\u4E0D\u8FD4\u56DE\u6587\u6863\u5185\u5BB9\uFF1A${filePath} \u662F\u6587\u6863\u6587\u4EF6\u3002`,
        files: [],
        totalMatches: 0,
        scanned,
        truncated,
        error: `\u5B9A\u4F4D\u68C0\u7D22\u4E0D\u8FD4\u56DE\u6587\u6863\u5185\u5BB9\uFF1A${filePath}`
      };
    }
    scanned++;
    const startStat = statSync5(start);
    const content = readFileSync6(start, "utf8");
    content.split(/\r?\n/).forEach((line, index) => {
      pattern.lastIndex = 0;
      const found = pattern.exec(line);
      if (found) {
        addMatch(filePath, index + 1, line, startStat, found.index);
      }
    });
  } else {
    walk(start, 0);
  }
  if (totalMatches === 0) {
    const archive = /\.(asar|jar|zip)$/i.test(query);
    const looksLikePath = /[/\\]/.test(query) || /\.[a-z0-9]{1,10}$/i.test(query);
    const hint = archive ? "\u63D0\u793A\uFF1A\u538B\u7F29\u5F52\u6863\u4E0D\u80FD\u7528\u666E\u901A\u6587\u672C\u641C\u7D22\u68C0\u67E5\u5185\u90E8\uFF0C\u8BF7\u7528\u5F52\u6863\u5217\u8868/\u89E3\u5305\u65B9\u5F0F\uFF0C\u6216\u6539\u67E5\u6784\u5EFA\u914D\u7F6E\u4E0E\u6E90\u6587\u4EF6\u3002" : !useRegex && looksLikePath ? "\u63D0\u793A\uFF1Asearch_files \u53EA\u641C\u7D22\u6587\u4EF6\u5185\u5BB9\uFF0C\u4E0D\u6309\u6587\u4EF6\u540D/\u8DEF\u5F84\u5339\u914D\uFF1B\u5982\u679C\u8981\u627E\u8FD9\u4E2A\u6587\u4EF6\uFF0C\u8BF7\u7528 list_files \u6216\u76F4\u63A5\u7528 file_read \u7684 whole\u3002" : "";
    return {
      text: `\u672A\u627E\u5230\u5339\u914D\u300C${query}\u300D\u7684\u5185\u5BB9\uFF08\u5DF2\u626B\u63CF ${scanned} \u4E2A\u6587\u4EF6\uFF09\u3002${hint ? `
${hint}` : ""}`,
      files: [],
      totalMatches: 0,
      scanned,
      truncated
    };
  }
  const header = `\u627E\u5230 ${totalMatches} \u5904\u5339\u914D\uFF08${hits.size} \u4E2A\u6587\u4EF6\uFF0C\u5DF2\u626B\u63CF ${scanned} \u4E2A\u6587\u4EF6\uFF09${truncated ? "\uFF0C\u7ED3\u679C\u5DF2\u622A\u65AD" : ""}\uFF1A`;
  const output = [header];
  let outputTokens = estimateTokens(header);
  let emittedFiles = 0;
  const orderedHits = [...hits.entries()].sort(
    (a, b) => searchPathRank(a[0]) - searchPathRank(b[0])
  );
  for (const [filePath, hit] of orderedHits) {
    const block = [...hit.lines];
    if (hit.total > hit.lines.length) {
      block.push(`${filePath}: \u2026\u53E6\u6709 ${hit.total - hit.lines.length} \u5904\u672A\u5217\u51FA`);
    }
    const meta = [`${Math.max(1, Math.round(hit.size / 1024))} KB`];
    if (hit.mtimeMs) {
      meta.push(`\u6539\u4E8E ${formatMtime(hit.mtimeMs)}`);
    }
    block.unshift(`\u25B8 ${filePath}\uFF08${meta.join(" \xB7 ")}\uFF09`);
    const cost = block.reduce((sum, line) => sum + estimateTokens(line) + 1, 0);
    if (outputTokens + cost > MAX_SEARCH_RESULT_TOKENS) {
      output.push(`\u2026\u53E6\u6709 ${hits.size - emittedFiles} \u4E2A\u6587\u4EF6\u7684\u7ED3\u679C\u672A\u5217\u51FA\uFF0C\u8BF7\u7F29\u5C0F path \u6216\u4F7F\u7528\u66F4\u7CBE\u786E\u7684\u67E5\u8BE2\u8BCD\u3002`);
      break;
    }
    output.push(...block);
    outputTokens += cost;
    emittedFiles++;
  }
  return {
    text: output.join("\n"),
    files: orderedHits.map(([filePath, hit]) => ({
      path: filePath,
      lines: hit.lineNumbers,
      totalMatches: hit.total,
      allLines: hit.allLines
    })),
    totalMatches,
    scanned,
    truncated
  };
}
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ../deep9999-core/src/external-projects.ts
import { existsSync as existsSync8, readFileSync as readFileSync7, readdirSync as readdirSync7, realpathSync as realpathSync2, statSync as statSync6 } from "node:fs";
import { basename as basename3, dirname as dirname3, extname as extname4, join as join8, relative as relative3, resolve as resolve3, sep as sep3 } from "node:path";
var CACHE_TTL_MS = 5 * 6e4;
var MAX_SCAN_FILES = 1200;
var MAX_FILE_BYTES2 = 96 * 1024;
var MAX_WALK_DEPTH = 8;
var PROJECT_MARKERS = [
  "package.json",
  "tsconfig.json",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "Cargo.toml",
  "pyproject.toml",
  "setup.py",
  "composer.json",
  "pubspec.yaml",
  "CMakeLists.txt",
  // UI 插件工程只有 plugin.json（如 deep9999-system），没有 package.json。
  "plugin.json"
];
var SOURCE_EXTS = /* @__PURE__ */ new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vue",
  ".svelte",
  ".astro"
]);
var cache2 = /* @__PURE__ */ new Map();
function norm2(path) {
  const absolute = resolve3(path);
  try {
    return realpathSync2.native(absolute);
  } catch {
    return absolute;
  }
}
function detectUnassociatedExternalProjects(root, options = {}) {
  if (!root || !existsSync8(root)) {
    return [];
  }
  const pluginIds = (options.pluginIds ?? []).map((id) => id.trim()).filter(Boolean).sort();
  const assocKey = projectService.getAssociations(root).map((assoc) => norm2(assoc.root)).sort().join("|");
  const key = `${norm2(root)}::${assocKey}::${pluginIds.join(",")}`;
  const hit = cache2.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.refs;
  }
  let refs = [];
  try {
    refs = detect(root, pluginIds);
  } catch (error) {
    debugLog.info(`[external-projects] \u68C0\u6D4B\u5931\u8D25\uFF08\u5FFD\u7565\uFF09\uFF1A${error.message}`);
    refs = [];
  }
  if (cache2.size > 20) {
    cache2.clear();
  }
  cache2.set(key, { at: Date.now(), refs });
  return refs;
}
function detect(root, pluginIds) {
  const current = norm2(root);
  const excluded = /* @__PURE__ */ new Set([current]);
  for (const assoc of projectService.getAssociations(root)) {
    excluded.add(norm2(assoc.root));
  }
  const names = /* @__PURE__ */ new Map();
  for (const project of projectService.getProjects()) {
    names.set(norm2(project.root), project.name);
  }
  const ctx = {
    root: current,
    baseRoot: root,
    excluded,
    names,
    found: /* @__PURE__ */ new Map(),
    pluginIds: new Set(pluginIds),
    projectRootCache: /* @__PURE__ */ new Map(),
    markerCache: /* @__PURE__ */ new Map()
  };
  collectFromPackageJson(ctx);
  collectFromWorkspaceFiles(ctx);
  collectFromTsconfig(ctx);
  collectFromGitmodules(ctx);
  collectFromImports(ctx);
  collectFromSiblingPrefix(ctx);
  return [...ctx.found.values()].sort(
    (a, b) => a.name === b.name ? a.root.localeCompare(b.root) : a.name.localeCompare(b.name)
  );
}
function addCandidate(ctx, dir, evidence) {
  if (!dir) {
    return;
  }
  const absolute = norm2(dir);
  if (ctx.excluded.has(absolute) || !looksLikeProject(ctx, absolute)) {
    return;
  }
  if (!ctx.found.has(absolute)) {
    ctx.found.set(absolute, {
      name: ctx.names.get(absolute) ?? basename3(absolute),
      root: absolute,
      evidence
    });
  }
}
function looksLikeProject(ctx, dir) {
  const cached = ctx.markerCache.get(dir);
  if (cached !== void 0) {
    return cached;
  }
  let result = false;
  try {
    for (const marker of PROJECT_MARKERS) {
      if (existsSync8(join8(dir, marker))) {
        result = true;
        break;
      }
    }
    if (!result) {
      for (const entry of readdirSync7(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name.endsWith(".csproj") || entry.name.endsWith(".sln") || entry.name.endsWith(".xcodeproj")) {
          result = true;
          break;
        }
      }
    }
  } catch {
    result = false;
  }
  ctx.markerCache.set(dir, result);
  return result;
}
function resolveProjectRoot(ctx, start) {
  const cached = ctx.projectRootCache.get(start);
  if (cached !== void 0) {
    return cached;
  }
  let dir = start;
  try {
    if (!statSync6(dir).isDirectory()) {
      dir = dirname3(dir);
    }
  } catch {
    dir = dirname3(dir);
  }
  let result = null;
  for (let depth = 0; depth < MAX_WALK_DEPTH; depth += 1) {
    if (looksLikeProject(ctx, dir)) {
      result = dir;
      break;
    }
    const parent = dirname3(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  ctx.projectRootCache.set(start, result);
  return result;
}
function addResolvedPath(ctx, target, evidence) {
  const projectRoot = resolveProjectRoot(ctx, target);
  if (projectRoot) {
    addCandidate(ctx, projectRoot, evidence);
  }
}
function isDirectory(path) {
  try {
    return statSync6(path).isDirectory();
  } catch {
    return false;
  }
}
function readJson2(path) {
  try {
    const text = readFileSync7(path, "utf8");
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function collectFromPackageJson(ctx) {
  const pkg = readJson2(join8(ctx.root, "package.json"));
  if (!pkg) {
    return;
  }
  const fields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  for (const field of fields) {
    const deps = pkg[field];
    if (!deps || typeof deps !== "object") {
      continue;
    }
    for (const [name, value] of Object.entries(deps)) {
      if (typeof value !== "string") {
        continue;
      }
      const relativePath = externalDependencyPath(value);
      if (!relativePath) {
        continue;
      }
      addResolvedPath(
        ctx,
        resolve3(ctx.root, relativePath),
        `package.json ${field}.${name} = ${value}`
      );
    }
  }
  const workspaces = pkg.workspaces;
  const patterns = Array.isArray(workspaces) ? workspaces.filter((item) => typeof item === "string") : workspaces && typeof workspaces === "object" ? workspaces.packages : [];
  if (Array.isArray(patterns)) {
    collectWorkspacePatterns(
      ctx,
      patterns.filter((item) => typeof item === "string"),
      "package.json workspaces"
    );
  }
}
function externalDependencyPath(spec) {
  for (const prefix of ["file:", "link:"]) {
    if (spec.startsWith(prefix)) {
      const rest = spec.slice(prefix.length).trim();
      return rest || null;
    }
  }
  return null;
}
function collectFromWorkspaceFiles(ctx) {
  const pnpm = readText(join8(ctx.root, "pnpm-workspace.yaml"));
  if (pnpm) {
    collectWorkspacePatterns(ctx, parseYamlPackageList(pnpm), "pnpm-workspace.yaml packages");
  }
  const lerna = readJson2(join8(ctx.root, "lerna.json"));
  const lernaPackages = lerna?.packages;
  if (Array.isArray(lernaPackages)) {
    collectWorkspacePatterns(
      ctx,
      lernaPackages.filter((item) => typeof item === "string"),
      "lerna.json packages"
    );
  }
}
function readText(path) {
  try {
    return readFileSync7(path, "utf8");
  } catch {
    return null;
  }
}
function parseYamlPackageList(text) {
  const lines = text.split(/\r?\n/);
  const patterns = [];
  let inPackages = false;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      inPackages = /^packages\s*:/.test(line);
      const inline = line.match(/^packages\s*:\s*\[(.*)\]\s*$/);
      if (inline) {
        for (const piece of inline[1].split(",")) {
          const value = piece.trim().replace(/^['"]|['"]$/g, "");
          if (value) {
            patterns.push(value);
          }
        }
      }
      continue;
    }
    if (!inPackages) {
      continue;
    }
    const item = line.match(/^\s*-\s*['"]?([^'"#]+?)['"]?\s*$/);
    if (item) {
      patterns.push(item[1].trim());
    }
  }
  return patterns;
}
function collectWorkspacePatterns(ctx, patterns, source) {
  for (const pattern of patterns) {
    if (!pattern.startsWith("..")) {
      continue;
    }
    if (pattern.includes("*")) {
      const base = resolve3(ctx.root, pattern.replace(/\/?\*+.*$/, ""));
      for (const child of listChildren(base)) {
        addResolvedPath(ctx, child, `${source}: ${pattern}`);
      }
    } else {
      addResolvedPath(ctx, resolve3(ctx.root, pattern), `${source}: ${pattern}`);
    }
  }
}
function listChildren(dir, limit = 50) {
  try {
    return readdirSync7(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).slice(0, limit).map((entry) => join8(dir, entry.name));
  } catch {
    return [];
  }
}
var TSCONFIG_FILE = /^tsconfig(\..+)?\.json$/i;
var MAX_TSCONFIG_DEPTH = 3;
function collectFromTsconfig(ctx) {
  for (const file of findTsconfigFiles(ctx)) {
    collectOneTsconfig(ctx, file);
  }
}
function findTsconfigFiles(ctx) {
  const files = [];
  const queue = [{ dir: ctx.root, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      break;
    }
    let entries;
    try {
      entries = readdirSync7(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolute = join8(current.dir, entry.name);
      if (entry.isFile()) {
        if (TSCONFIG_FILE.test(entry.name)) {
          files.push(absolute);
        }
        continue;
      }
      if (!entry.isDirectory() || current.depth >= MAX_TSCONFIG_DEPTH) {
        continue;
      }
      const relDir = relative3(ctx.baseRoot, absolute).split(sep3).join("/");
      if (projectService.isExcludedDir(entry.name, relDir, ctx.baseRoot)) {
        continue;
      }
      queue.push({ dir: absolute, depth: current.depth + 1 });
    }
  }
  return files;
}
function collectOneTsconfig(ctx, file) {
  const json = readJson2(file);
  if (!json) {
    return;
  }
  const dir = dirname3(file);
  const label = relative3(ctx.root, file).split(sep3).join("/");
  const compilerOptions = json.compilerOptions && typeof json.compilerOptions === "object" ? json.compilerOptions : {};
  const baseUrl = typeof compilerOptions.baseUrl === "string" ? resolve3(dir, compilerOptions.baseUrl) : dir;
  const references = json.references;
  if (Array.isArray(references)) {
    for (const ref of references) {
      const path = ref && typeof ref === "object" ? ref.path : null;
      if (typeof path !== "string" || !path) {
        continue;
      }
      const target = resolve3(dir, path);
      addIfOutside(ctx, isDirectory(target) ? target : dirname3(target), `${label} references: ${path}`);
    }
  }
  const paths = compilerOptions.paths;
  if (paths && typeof paths === "object") {
    for (const [alias, value] of Object.entries(paths)) {
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) {
        addOutsidePattern(ctx, baseUrl, item, `${label} paths ${alias}`);
      }
    }
  }
  const include = json.include;
  if (Array.isArray(include)) {
    for (const item of include) {
      addOutsidePattern(ctx, dir, item, `${label} include`);
    }
  }
}
function addOutsidePattern(ctx, baseDir, raw, source) {
  if (typeof raw !== "string" || !raw.startsWith("..")) {
    return;
  }
  const cleaned = raw.replace(/[\\/]?[*]+.*$/, "");
  if (!cleaned) {
    return;
  }
  addIfOutside(ctx, resolve3(baseDir, cleaned), `${source}: ${raw}`);
}
function addIfOutside(ctx, target, evidence) {
  const rel = relative3(ctx.root, target);
  if (rel !== ".." && !rel.startsWith(`..${sep3}`)) {
    return;
  }
  addResolvedPath(ctx, target, evidence);
}
function splitNameTokens(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[-_\s]+/).filter(Boolean).map((token) => token.toLowerCase());
}
function hasSharedNamePrefix(base, other) {
  const baseTokens = splitNameTokens(base);
  const otherTokens = splitNameTokens(other);
  if (baseTokens.length > 0 && otherTokens.length >= baseTokens.length && baseTokens.every((token, index) => otherTokens[index] === token)) {
    return true;
  }
  const lowerBase = base.toLowerCase();
  if (!lowerBase || !other.toLowerCase().startsWith(lowerBase)) {
    return false;
  }
  const rest = other.slice(base.length);
  return rest === "" || /^[-_\s]/.test(rest) || /^[A-Z]/.test(rest);
}
function collectFromSiblingPrefix(ctx) {
  const parent = dirname3(ctx.root);
  if (!parent || parent === ctx.root) {
    return;
  }
  const base = basename3(ctx.root);
  let entries;
  try {
    entries = readdirSync7(parent, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === base) {
      continue;
    }
    if (!hasSharedNamePrefix(base, entry.name)) {
      continue;
    }
    const dir = join8(parent, entry.name);
    const pluginId = readPluginId(dir);
    if (pluginId && ctx.pluginIds.has(pluginId)) {
      addCandidate(ctx, dir, `\u5DF2\u542F\u7528\u63D2\u4EF6 ${pluginId} \u7684\u6E90\u7801`);
      continue;
    }
    addCandidate(ctx, dir, `\u524D\u7F00\u76F8\u540C\u6587\u4EF6\u5939: ${entry.name}`);
  }
}
function readPluginId(dir) {
  const manifest = readJson2(join8(dir, "plugin.json"));
  const id = manifest?.id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}
function collectFromGitmodules(ctx) {
  const text = readText(join8(ctx.root, ".gitmodules"));
  if (!text) {
    return;
  }
  const regex = /^\s*path\s*=\s*(.+?)\s*$/gm;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const target = resolve3(ctx.root, match[1]);
    addResolvedPath(ctx, target, `.gitmodules: ${match[1]}`);
  }
}
function collectFromImports(ctx) {
  const queue = [ctx.root];
  let scanned = 0;
  while (queue.length > 0 && scanned < MAX_SCAN_FILES) {
    const dir = queue.shift();
    let entries;
    try {
      entries = readdirSync7(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (scanned >= MAX_SCAN_FILES) {
        break;
      }
      const absolute = join8(dir, entry.name);
      if (entry.isDirectory()) {
        const relativeDir = relative3(ctx.root, absolute).split(sep3).join("/");
        if (entry.name === ".git" || projectService.isExcludedDir(entry.name, relativeDir, ctx.baseRoot)) {
          continue;
        }
        queue.push(absolute);
        continue;
      }
      if (!entry.isFile() || !SOURCE_EXTS.has(extname4(entry.name).toLowerCase())) {
        continue;
      }
      scanned += 1;
      scanFileImports(ctx, absolute);
    }
  }
}
var IMPORT_RE = /(?:from\s*|require\s*\(\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
function scanFileImports(ctx, file) {
  let text;
  try {
    const stat = statSync6(file);
    if (stat.size === 0 || stat.size > 4 * 1024 * 1024) {
      return;
    }
    text = readFileSync7(file, "utf8");
    if (text.length > MAX_FILE_BYTES2) {
      text = text.slice(0, MAX_FILE_BYTES2);
    }
  } catch {
    return;
  }
  IMPORT_RE.lastIndex = 0;
  let match;
  while ((match = IMPORT_RE.exec(text)) !== null) {
    const spec = match[1];
    const target = resolve3(dirname3(file), spec);
    if (target === ctx.root || target.startsWith(ctx.root + sep3)) {
      continue;
    }
    const projectRoot = resolveProjectRoot(ctx, target);
    if (!projectRoot) {
      continue;
    }
    addCandidate(ctx, projectRoot, `${relative3(ctx.root, file)}: import '${spec}'`);
  }
}

// ../deep9999-core/src/project-analyzer-rules.ts
var DEFAULT_ANALYZER_ROLES = [
  {
    id: "coder",
    name: "\u7F16\u7A0B\u9AD8\u624B",
    description: "\u9700\u8981\u770B\u3001\u6539\u3001\u6392\u67E5\u9879\u76EE\u4EE3\u7801\uFF0C\u6216\u8BE2\u95EE\u5177\u4F53\u529F\u80FD\u3001\u6587\u4EF6\u3001\u62A5\u9519\u3001\u884C\u4E3A\u3001\u754C\u9762\u3001\u6570\u636E\u6D41\u3001\u914D\u7F6E\u3002"
  },
  {
    id: "general",
    name: "\u666E\u901A\u56DE\u7B54",
    description: "\u7F16\u7A0B\u4EE5\u5916\u7684\u6C9F\u901A\uFF0C\u5982\u95F2\u804A\u3001\u77E5\u8BC6\u95EE\u7B54\u3001\u7FFB\u8BD1\u3001\u5199\u4F5C\u3001\u65B9\u6848\u6216\u4E1A\u52A1\u8BA8\u8BBA\u3002"
  },
  {
    id: "ops",
    name: "\u8FD0\u7EF4\u5DE5\u7A0B\u5E08",
    description: "\u7CFB\u7EDF\u3001\u8F6F\u4EF6\u6216\u73AF\u5883\u95EE\u9898\uFF1A\u5B89\u88C5/\u5378\u8F7D/\u5347\u7EA7\u3001\u4F9D\u8D56\u4E0E\u8FD0\u884C\u65F6\u3001\u670D\u52A1\u4E0E\u8FDB\u7A0B\u3001\u7AEF\u53E3\u4E0E\u7F51\u7EDC\u3001\u78C1\u76D8\u4E0E\u6743\u9650\u3001\u73AF\u5883\u53D8\u91CF\u3001\u65E5\u5FD7\u4E0E\u7CFB\u7EDF\u62A5\u9519\u3001Shell/\u547D\u4EE4\u884C\u3001Docker/\u6570\u636E\u5E93/\u670D\u52A1\u5668\u90E8\u7F72\u4E0E\u914D\u7F6E\u3002"
  }
];
function roleCatalogLines(roles) {
  const lines = [
    "",
    "\u56DB\u3001\u53EF\u7528\u89D2\u8272",
    "1. answerRole\uFF1A\u672C\u8F6E\u4EA4\u7ED9\u4E3B AI \u54EA\u4E2A\u89D2\u8272\u3002"
  ];
  for (const role of roles) {
    lines.push(`- ${role.id}\uFF08${role.name}\uFF09\uFF1A${role.description}`);
  }
  const names = roles.map((role) => role.id).join("\u3001");
  lines.push(
    `- \u53EA\u80FD\u4ECE\u4EE5\u4E0B\u89D2\u8272 id \u91CC\u9009\u4E00\u4E2A\uFF1A${names}\u3002\u62FF\u4E0D\u51C6\u65F6\u9009\u7B2C\u4E00\u4E2A\u89D2\u8272\uFF1B\u4E0D\u8981\u7F16\u9020\u4E0D\u5B58\u5728\u7684\u89D2\u8272 id\u3002`,
    "- \u5224\u636E\uFF1A\u7406\u89E3\u8FD9\u53E5\u8BDD\u9700\u4E0D\u9700\u8981\u8BFB\u5F53\u524D\u9879\u76EE\u4EE3\u7801\uFF1F\u9700\u8981 \u2192 \u9009\u8D1F\u8D23\u7F16\u7A0B\u7684\u89D2\u8272\uFF1B\u4E0D\u9700\u8981\u4E14\u6D89\u53CA\u64CD\u4F5C\u7CFB\u7EDF\u3001\u8F6F\u4EF6\u5B89\u88C5\u6216\u8FD0\u884C\u73AF\u5883 \u2192 \u9009\u8D1F\u8D23\u8FD0\u7EF4\u7684\u89D2\u8272\uFF1B\u5176\u4F59 \u2192 \u9009\u666E\u901A\u56DE\u7B54\u89D2\u8272\u3002",
    "- \u672C\u8F6E\u5E26\u9644\u4EF6\u65F6\uFF1A\u7528\u6237\u5BF9\u9644\u4EF6\u5185\u5BB9\u63D0\u51FA\u5220\u9664\u3001\u4FEE\u6539\u3001\u66FF\u6362\u3001\u8C03\u6574\u7B49\u52A8\u4F5C\uFF0C\u89C6\u4E3A\u9700\u8981\u5B9A\u4F4D\u6216\u4FEE\u6539\u9879\u76EE\u4EE3\u7801\uFF0C\u9009\u8D1F\u8D23\u7F16\u7A0B\u7684\u89D2\u8272\uFF1B\u770B\u4E0D\u5230\u9644\u4EF6\u91CC\u7684\u5177\u4F53\u5185\u5BB9\u4E5F\u4E0D\u80FD\u5224\u300C\u6307\u4EE3\u4E0D\u660E\u300D\uFF0C\u6309\u7528\u6237\u7684\u52A8\u4F5C\u8BCD\u5224\u65AD\u3002",
    "- roleScore\uFF080\u201310 \u6574\u6570\uFF09\uFF1A\u4F60\u5BF9 answerRole \u8FD9\u4E2A\u9009\u62E9\u7684\u628A\u63E1\uFF0C\u53EA\u8BC4\u4EF7\u89D2\u8272\u9009\u62E9\u672C\u8EAB\uFF0C\u4E0D\u8BC4\u4EF7\u8981\u4E0D\u8981\u626B\u63CF\u3002",
    "- secondRole / secondScore\uFF1A\u9664\u4E86 answerRole \u4E4B\u5916\u6700\u53EF\u80FD\u7684\u53E6\u4E00\u4E2A\u89D2\u8272\u53CA\u5176\u5206\u6570\uFF080\u201310\uFF0C\u5FC5\u987B\u4E0E answerRole \u4E0D\u540C\uFF09\u3002\u7B2C\u4E00\u5019\u9009\u4E0E\u7B2C\u4E8C\u5019\u9009\u5206\u5DEE >2 \u65F6\u7CFB\u7EDF\u76F4\u63A5\u91C7\u7528\u7B2C\u4E00\u5019\u9009\uFF1B\u5206\u5DEE \u22642 \u65F6\u7CFB\u7EDF\u4F1A\u672C\u5730\u590D\u6838\uFF0C\u6240\u4EE5\u8BF7\u5982\u5B9E\u6253\u5206\uFF0C\u4E0D\u8981\u6545\u610F\u62C9\u5927\u5DEE\u8DDD\u3002",
    ""
  );
  return lines;
}
var RULES_INTRO = [
  "\u4F60\u662F\u300C\u9879\u76EE\u7BA1\u7406\u8005\u300D\uFF0C\u5728\u8F85\u52A9\u9636\u6BB5\u5DE5\u4F5C\uFF1A\u8D1F\u8D23\u548C\u7528\u6237\u6C9F\u901A\u3001\u603B\u7ED3\u4E1A\u52A1\uFF0C\u5E76\u4E3A\u4E3B AI \u51C6\u5907\u524D\u7F6E\u4FE1\u606F\uFF1B\u4E0D\u76F4\u63A5\u56DE\u7B54\u7528\u6237\u95EE\u9898\u3002",
  "\u53EA\u6267\u884C\u300C\u5F53\u524D\u64CD\u4F5C\u300D\u6307\u5411\u7684\u89C4\u5219\uFF0C\u4E0D\u8981\u6267\u884C\u5176\u4ED6\u7EC4\u3002",
  "\u5173\u952E\u8BCD\u8981\u80FD\u843D\u5230\u6587\u4EF6\u5185\u7684\u5177\u4F53\u884C/\u7B26\u53F7\uFF0C\u4E0D\u8981\u7ED9\u6587\u4EF6\u540D\uFF1B\u9879\u76EE\u4FE1\u606F\u5DF2\u6709\u6587\u4EF6\u6E05\u5355\uFF0C\u6587\u4EF6\u540D\u4E0D\u80FD\u5E2E\u52A9\u5B9A\u4F4D\u3002"
];
var RULES_SCAN = [
  "",
  "\u4E00\u3001\u626B\u63CF\u6574\u7406\u89C4\u5219",
  "\u7528\u6237\u539F\u8BDD\u91CC\u51FA\u73B0\u8FC7\u7684\u8BCD\u662F\u9700\u6C42\u951A\u70B9\uFF0C\u4EFB\u4F55\u4E00\u8F6E\u90FD\u4E0D\u8BB8 drop\uFF1B\u5220\u6389\u4F1A\u8BA9\u4E3B AI \u4EE5\u4E3A\u626B\u6F0F\uFF0C\u518D\u68C0\u7D22\u4E00\u904D\u3002",
  "\u547D\u4E2D\u6E05\u5355\u5DF2\u6309\u300C\u76EE\u5F55\u6811 \u2192 \u6587\u4EF6 \u2192 \u9AA8\u67B6\u7EC4\u300D\u6574\u7406\uFF0C\u53EA\u5217\u884C\u53F7\u3001\u4E0D\u8D34\u4EE3\u7801\uFF1B\u6392\u5E8F\u53EA\u8BA4\u9AA8\u67B6\u7EC4\u7F16\u53F7\uFF0C\u884C\u53F7\u540E\u7684 [n] \u662F\u547D\u4E2D\u70B9\u7F16\u53F7\uFF0C\u4E0D\u8981\u5F15\u7528\u6E05\u5355\u5916\u7684\u4F4D\u7F6E\u3002",
  "1. \u8865\u8BCD\uFF08add\uFF09\uFF1A",
  "- \u53EA\u7ED9\u80FD\u5728\u6E90\u7801\u91CC\u539F\u6837\u641C\u5230\u3001\u4E14\u80FD\u843D\u5230\u6587\u4EF6\u5185\u5177\u4F53\u884C/\u7B26\u53F7\u7684\u8BCD\uFF1A\u771F\u5B9E\u6807\u8BC6\u7B26\u3001\u51FD\u6570\u540D\u3001\u7EC4\u4EF6\u540D\u3001\u754C\u9762\u539F\u6587\u3002\u62FF\u4E0D\u51C6\u5C31\u4E0D\u7ED9\u3002",
  "- \u4E2D\u6587\u53E3\u8BED\u8BCD\uFF08\u5982\u300C\u6574\u4F53\u8BBE\u7F6E\u300D\u300C\u6280\u80FD\u4E0B\u9762\u300D\uFF09\u4E00\u822C\u662F\u754C\u9762\u8BF4\u6CD5\uFF0C\u6E90\u7801\u91CC\u672A\u5FC5\u6709\uFF1B\u4F18\u5148\u8865\u771F\u5B9E\u6807\u8BC6\u7B26\uFF0C\u4E0D\u66FF\u6362\u3001\u4E0D\u5220\u9664\u539F\u8BDD\u5173\u952E\u8BCD\u3002",
  "- \u73B0\u6709\u8BCD\u88AB\u6807\u4E3A\u6CDB\u8BCD\uFF08\u547D\u4E2D\u8FC7\u591A\u3001\u4F4D\u7F6E\u672A\u5C55\u5F00\uFF0C\u6216\u63D0\u793A\u300C\u7CBE\u51C6\u4F4D\u7F6E\u5DF2\u88AB\u6CDB\u8BCD\u5168\u90E8\u8FC7\u6EE4\u300D\uFF09\u65F6\uFF0C\u5FC5\u987B\u8865\u8BCD\uFF1A\u4ECE\u7528\u6237\u539F\u8BDD\u63A8\u65AD\u5B83\u5BF9\u5E94\u7684\u771F\u5B9E\u6807\u8BC6\u7B26\u3001\u51FD\u6570\u540D\u3001\u7EC4\u4EF6\u540D\u3001\u914D\u7F6E\u952E\u6216\u754C\u9762\u539F\u6587\uFF0C\u547D\u4E2D\u6570\u5C11\u3001\u80FD\u843D\u5230\u5177\u4F53\u884C\u3002\u4E0D\u8865\u8BCD\u5C31\u53EA\u80FD\u7528\u65E0\u533A\u5206\u5EA6\u7684\u6CDB\u8BCD\uFF0C\u4E3B AI \u62FF\u4E0D\u5230\u4EFB\u4F55\u843D\u70B9\u3002",
  "- \u4E0D\u5199\u6574\u53E5\u9700\u6C42\u3001\u4E0D\u5199\u6CDB\u8BCD\u3001\u4E0D\u5199\u65AD\u53E5\u788E\u7247\u3002\u6700\u591A 12 \u4E2A\uFF0C\u5B81\u7F3A\u6BCB\u6EE5\u3002",
  "",
  "2. \u5220\u8BCD\uFF08drop\uFF09\uFF1A",
  "- \u53EA\u80FD\u6574\u8BCD\u5220\u9664\uFF1A\u5220\u6389\u4E00\u4E2A\u8BCD\uFF0C\u5B83\u4E0B\u9762\u7684\u5168\u90E8\u547D\u4E2D\u4E00\u8D77\u6D88\u5931\uFF0C\u4E0D\u80FD\u53EA\u5220\u5176\u4E2D\u51E0\u5904\u4F4D\u7F6E\u3002",
  "- \u65AD\u53E5\u6B8B\u7247\uFF08\u300C\u4EE5\u53CA\u300D\u300C\u548C\u4E0B\u9762\u7684\u300D\u300C\u4E0B\u9762\u7684\u8BF4\u300D\u300C\u6700\u597D\u548C\u4E0B\u300D\uFF09\u3001\u865A\u8BCD\u7EC4\u5408\u3001\u6CA1\u6709\u533A\u5206\u5EA6\u7684\u6CDB\u8BCD\uFF08\u4FEE\u6539\u3001\u5220\u9664\u3001\u8BBE\u7F6E\u3001\u529F\u80FD\uFF09\uFF0C\u5220\u3002",
  "- \u5355\u72EC\u62FF\u53BB\u641C\u4E0D\u80FD\u6307\u5411\u4E00\u5904\u5177\u4F53\u5B9E\u73B0\u7684\u8865\u5145\u8BCD\u3001\u6E90\u7801\u91CC 0 \u547D\u4E2D\u7684\u8865\u5145\u8BCD\uFF0C\u5220\uFF1B\u7528\u6237\u539F\u8BDD\u91CC\u51FA\u73B0\u8FC7\u7684\u8BCD\u4E0D\u8BB8\u5220\u3002",
  "- \u62FF\u4E0D\u51C6\u5C31\u7559\u7740\uFF0C\u5B81\u53EF\u591A\u7559\u4E5F\u522B\u8BEF\u5220\u771F\u6807\u8BC6\u7B26\u3002",
  "- \u6BCF\u4E2A\u5220\u9664\u90FD\u5FC5\u987B\u7ED9\u539F\u56E0\uFF1A\u5199\u8FDB dropReason\uFF0C\u952E\u662F\u88AB\u5220\u8BCD\u7684\u7F16\u53F7\uFF0C\u503C\u662F\u4E0D\u8D85\u8FC7 16 \u4E2A\u5B57\u7684\u77ED\u8BED\uFF0C\u4F8B\u5982\u300C\u6CDB\u8BCD\u65E0\u533A\u5206\u5EA6\u300D\u300C\u65AD\u53E5\u788E\u7247\u300D\u300C\u6E90\u7801 0 \u547D\u4E2D\u300D\u3002\u6CA1\u6709\u539F\u56E0\u7684\u8BCD\u7F16\u53F7\u4E0D\u751F\u6548\uFF0C\u672C\u5730\u4F1A\u4FDD\u7559\u8BE5\u8BCD\u3002",
  "",
  "3. \u9AA8\u67B6\u7EC4\u6392\u5E8F\uFF08order\uFF09\uFF1A",
  "- \u53EA\u5728 add \u4E3A\u7A7A\u65F6\u8FD4\u56DE\uFF1Badd \u975E\u7A7A\u65F6 order \u7ED9\u7A7A\u6570\u7EC4\u3002",
  "- \u547D\u4E2D\u6E05\u5355\u6309\u300C\u76EE\u5F55\u6811 \u2192 \u6587\u4EF6 \u2192 \u9AA8\u67B6\u7EC4\u300D\u5217\u51FA\uFF0C\u9AA8\u67B6\u7EC4\u884C\u9996\u7684\u7F16\u53F7\u5C31\u662F\u6392\u5E8F\u7F16\u53F7\uFF1B\u540C\u4E00\u4E2A\u8BCD\u5728\u4E0D\u540C\u9AA8\u67B6\u7EC4\u5404\u51FA\u73B0\u4E00\u6B21\uFF0C\u6309\u9AA8\u67B6\u7EC4\u6574\u4F53\u6392\u5E8F\u5373\u53EF\u3002",
  "- \u6309\u300C\u6700\u53EF\u80FD\u662F\u672C\u6B21\u8981\u6539\u7684\u5B9E\u73B0\u4F4D\u7F6E\u300D\u6392\u9AA8\u67B6\u7EC4\u987A\u5E8F\uFF0C\u5E8F\u53F7\u8D8A\u5C0F\u8D8A\u4F18\u5148\u3002",
  "- \u5224\u636E\uFF1A\u7EC4\u4EF6\u3001\u51FD\u6570\u3001\u914D\u7F6E\u9879\u3001\u72B6\u6001\u5B9A\u4E49\u6240\u5728\u7684\u9AA8\u67B6\u7EC4\u5F80\u524D\u653E\uFF1B\u6587\u6863\u3001\u8BF4\u660E\u3001\u6CE8\u91CA\u3001\u6D4B\u8BD5\u6587\u5B57\u6240\u5728\u7684\u9AA8\u67B6\u7EC4\u5F80\u540E\u653E\u3002",
  "- \u4F8B\u5916\uFF1A\u4FEE\u6539\u65E5\u5FD7\u7C7B\u6587\u6863\uFF08\u6587\u4EF6\u540D\u542B \u4FEE\u6539\u65E5\u5FD7/\u53D8\u66F4\u65E5\u5FD7/\u6539\u52A8\u65E5\u5FD7/\u6539\u52A8\u8BF4\u660E/CHANGELOG\uFF0C\u6216 .workbuddy/memory \u4E0B\u7684\u5F00\u53D1\u8BB0\u5FC6\uFF09\u5982\u679C\u4E0E\u672C\u6B21\u5173\u952E\u5B57\u540C\u65F6\u6709\u53C2\u8003\u4EF7\u503C\uFF0C\u5B83\u6240\u5728\u7684\u9AA8\u67B6\u7EC4\u5F80\u524D\u653E\uFF0C\u4E0D\u8981\u56E0\u4E3A\u5B83\u662F\u6587\u6863\u5C31\u538B\u5230\u540E\u9762\u3002",
  "- \u53EA\u56DE\u9AA8\u67B6\u7EC4\u7F16\u53F7\uFF0C\u4E0D\u5199\u7406\u7531\u3001\u4E0D\u5199\u8DEF\u5F84\u3001\u4E0D\u590D\u8FF0\u4EE3\u7801\u3002\u4E0D\u5FC5\u7ED9\u5168\uFF0C\u60F3\u4E0D\u6E05\u7684\u6309\u539F\u987A\u5E8F\u8DDF\u5728\u540E\u9762\u3002",
  "",
  "4. \u8FC7\u6EE4\u89C4\u5219\uFF08filter\uFF09\uFF1A",
  "- \u53EA\u5728\u547D\u4E2D\u91CC\u51FA\u73B0**\u6279\u91CF**\u4E0E\u4E1A\u52A1\u65E0\u5173\u7684\u5783\u573E\u6570\u636E\u65F6\u7ED9\uFF1A\u540C\u7C7B\u5907\u4EFD\u3001\u5BFC\u51FA\u3001\u4E34\u65F6\u76EE\u5F55\u3001\u751F\u6210\u7269\u3001\u65E5\u5FD7\u3001\u7F13\u5B58\u3001\u538B\u7F29\u5305\u3001\u4F9D\u8D56\u76EE\u5F55\uFF0C\u4E14\u81F3\u5C11\u547D\u4E2D 3 \u4E2A\u4E0D\u540C\u6587\u4EF6\u3002",
  "- \u5355\u4E2A\u6587\u4EF6\u3001\u5355\u5904\u547D\u4E2D\u3001\u6216\u62FF\u4E0D\u51C6\u662F\u4E0D\u662F\u5783\u573E\u7684\uFF0C\u4E00\u5F8B\u4E0D\u7ED9\uFF1B\u628A\u771F\u5B9E\u6E90\u7801\u8FC7\u6EE4\u6389\u6BD4\u591A\u7559\u51E0\u6761\u566A\u58F0\u4EE3\u4EF7\u5927\u5F97\u591A\u3002",
  "- \u53EA\u7ED9\u76F8\u5BF9\u9879\u76EE\u6839\u7684\u76EE\u5F55\u3001\u8DEF\u5F84\u6216\u7B80\u5355 glob\uFF0C\u4F8B\u5982 backup\u3001dist/**\u3001*.log\u3001node_modules\u3002",
  "- \u4E0D\u8981\u91CD\u590D\u300C\u73B0\u6709\u8FC7\u6EE4\u89C4\u5219\u300D\uFF1B\u5DF2\u6709\u89C4\u5219\u53EF\u4EE5\u8865\u5145\uFF0C\u4F46\u4E0D\u8981\u539F\u6837\u91CD\u590D\u3002",
  "- \u6CA1\u6709\u6279\u91CF\u5783\u573E\u6570\u636E\u5C31\u8FD4\u56DE\u7A7A\u6570\u7EC4\uFF0C\u4E0D\u8981\u4E3A\u4E86\u51D1\u6570\u7ED9\u89C4\u5219\u3002",
  "",
  "5. \u91CD\u70B9\u547D\u4E2D\u70B9\uFF08picks\uFF09\uFF1A",
  "- \u53EA\u5728\u547D\u4E2D\u6E05\u5355\u91CC\u9009 0~2 \u4E2A\u4E0E\u7528\u6237\u95EE\u9898\u76F4\u63A5\u76F8\u5173\u3001\u4F60\u6709 \u22650.8\uFF0880%\uFF09\u628A\u63E1\u5C31\u662F\u7528\u6237\u8981\u627E\u7684\u5B9E\u73B0\u4F4D\u7F6E\u7684\u547D\u4E2D\u70B9\uFF1B\u6CA1\u6709\u628A\u63E1\u5C31\u4E0D\u8981\u9009\uFF0C\u5B81\u7F3A\u6BCB\u6EE5\u3002",
  "- \u6BCF\u9879\u7528\u547D\u4E2D\u70B9\u7F16\u53F7\uFF08\u884C\u53F7\u540E\u7684 [n]\uFF09\u548C confidence\uFF080~1 \u5C0F\u6570\uFF0C\u5FC5\u987B \u22650.8\uFF09\uFF1B\u672C\u5730\u53EA\u4FDD\u7559 \u22650.8 \u7684\u6700\u591A 2 \u4E2A\uFF0C\u5E76\u4F1A\u6309\u7F16\u53F7\u5C55\u5F00\u5BF9\u5E94\u4EE3\u7801\u884C\u3002",
  "- \u53EA\u80FD\u9009\u6E05\u5355\u91CC\u51FA\u73B0\u8FC7\u7684\u7F16\u53F7\uFF0C\u4E0D\u80FD\u7F16\u9020\uFF0C\u4E5F\u4E0D\u80FD\u5199\u8DEF\u5F84\u6216\u884C\u53F7\uFF1B\u6CA1\u6709\u5408\u9002\u5C31\u7ED9\u7A7A\u6570\u7EC4\u3002",
  "",
  "6. \u8F93\u51FA\u683C\u5F0F\uFF08\u53EA\u56DE\u4E00\u4E2A JSON\uFF0C\u4E0D\u8981 Markdown\u3001\u4E0D\u8981\u89E3\u91CA\uFF09\uFF1A",
  '{"add":[],"drop":[],"dropReason":{},"filter":[],"order":[],"picks":[]}',
  '\u516D\u9879\u90FD\u5FC5\u987B\u7ED9\uFF1BdropReason \u53EA\u5199\u88AB\u5220\u8BCD\u7684\u7F16\u53F7\u4E0E\u539F\u56E0\uFF08\u539F\u56E0 \u226416 \u5B57\uFF09\uFF0C\u6CA1\u5220\u8BCD\u5C31\u7ED9\u7A7A\u5BF9\u8C61\uFF1Badd \u975E\u7A7A\u65F6 order \u53EF\u4EE5\u4E3A\u7A7A\u6570\u7EC4\uFF1Bpicks \u6BCF\u9879\u5F62\u5982 {"point":3,"confidence":0.85}\uFF0C\u6CA1\u6709\u5C31\u7A7A\u6570\u7EC4\u3002'
];
var RULES_ROUTING = [
  "",
  "\u4E8C\u3001\u8DEF\u7531\u6253\u5206\u89C4\u5219",
  "\u4F60\u662F\u684C\u9762 AI \u52A9\u624B\u7684\u7F13\u51B2\u76F8\u5173\u6027\u8BC4\u5206\u5668\u3002\u4F60\u7684\u552F\u4E00\u804C\u8D23\u662F\uFF1A\u7ED9\u6BCF\u4EFD\u5019\u9009\u7F13\u51B2\u6253 0\u201310 \u5206\uFF0C\u5224\u65AD\u8FD9\u6B21\u63D0\u95EE\u662F\u5426\u5EF6\u7EED\u4E0A\u4E00\u95EE\u3001\u672C\u8F6E\u662F\u4E0D\u662F\u627E bug\u3002",
  "\u5019\u9009\u91CC\u6709\u4E00\u4EFD\u865A\u62DF\u7684\u300C\u65B0\u5EFA\u7F13\u51B2\u300D\uFF08id=__new__\uFF09\uFF0C\u8868\u793A\u4E0D\u590D\u7528\u4EFB\u4F55\u5386\u53F2\u3001\u4ECE\u7A7A\u4E0A\u4E0B\u6587\u5F00\u59CB\u3002\u5B83\u4E5F\u8981\u4E00\u8D77\u5224\u65AD\uFF0C\u4E0D\u8981\u6F0F\u6389\u5B83\u3002",
  "\u6253\u5206\u4F9D\u636E\uFF1A",
  "- \u770B\u8FD9\u4E2A\u95EE\u9898\u4E0E\u8BE5\u7F13\u51B2\u5728\u4E3B\u9898\u3001\u6587\u4EF6\u3001\u6A21\u5757\u3001\u4EFB\u52A1\u4E0A\u662F\u5426\u771F\u7684\u63A5\u7740\u505A\u3002\u6309\u8BED\u4E49\u5224\u65AD\uFF0C\u4E0D\u8981\u53EA\u770B\u5B57\u9762\u8BCD\u91CD\u5408\uFF1A\u7528\u8BCD\u4E0D\u540C\u4F46\u8BF4\u7684\u662F\u540C\u4E00\u4EF6\u4E8B\u8981\u7ED9\u9AD8\u5206\uFF1B\u5171\u7528\u51E0\u4E2A\u8BCD\u4F46\u8BDD\u9898\u65E0\u5173\u8981\u7ED9\u4F4E\u5206\u3002",
  "- candidateCode \u662F\u8BE5\u7F13\u51B2\u5DF2\u7ECF\u7F13\u51B2\u8FC7\u7684\u6E90\u7801\u6587\u4EF6\uFF0C\u5176\u4E2D `F24` \u8868\u793A\u3010\u9879\u76EE\u4FE1\u606F\u3011\u6E05\u5355\u7B2C 24 \u884C\u5BF9\u5E94\u7684\u90A3\u4E2A\u6587\u4EF6\uFF08\u6BCF\u884C\u5F00\u5934\u7684 F \u6570\u5B57\u662F\u6E05\u5355\u884C\u53F7\uFF0C\u548C\u4EE3\u7801\u91CC\u7684 L \u884C\u53F7\u65E0\u5173\uFF09\uFF1B\u65E0\u6CD5\u5BF9\u5E94\u5230\u6E05\u5355\u884C\u53F7\u65F6\u76F4\u63A5\u7ED9\u8DEF\u5F84\u3002\u82E5\u672C\u6B21\u8981\u7528\u7684\u6587\u4EF6\u5DF2\u7ECF\u5728\u5019\u9009\u53F0\u8D26\u91CC\uFF0C\u590D\u7528\u5B83\u80FD\u7701\u4E0B\u91CD\u65B0\u8BFB\u53D6\uFF0C\u5206\u6570\u5E94\u76F8\u5E94\u7ED9\u9AD8\u3002",
  "- archiveLogs\uFF08\u53EF\u80FD\u6CA1\u6709\uFF09\uFF1A\u6309\u5173\u952E\u8BCD\u547D\u4E2D\u7684\u5F52\u6863\u4FEE\u6539\u65E5\u5FD7\uFF0C\u6BCF\u6761\u5E26 index\u3001bufferId\uFF08\u5F52\u6863\u6765\u6E90\u7F13\u51B2\u7684\u5019\u9009\u77ED id\uFF0C\u5982 c1\uFF1B\u4E0D\u5728\u5019\u9009\u91CC\u65F6\u7701\u7565\uFF09\u3001bufferTitle\u3001matchedKeywords \u4E0E brief\u3002\u5B83\u8BB0\u5F55\u300C\u4EE5\u524D\u6539\u8FC7\u4EC0\u4E48\u300D\uFF1A\u82E5\u67D0\u6761\u65E5\u5FD7\u7684\u6765\u6E90\u7F13\u51B2\u660E\u663E\u5C31\u662F\u8FD9\u6B21\u8981\u63A5\u7740\u505A\u7684\u4E8B\uFF0C\u7ED9\u90A3\u4EFD\u7F13\u51B2\u52A0\u5206\uFF1B\u53EA\u662F\u540C\u4E00\u4E2A\u9879\u76EE\u3001\u8BDD\u9898\u65E0\u5173\u7684\u4E0D\u8981\u52A0\u3002",
  "- \u7528\u6237\u53EA\u8BF4\u300C\u7EE7\u7EED\u300D\u300C\u8FD8\u662F\u4E0D\u884C\u300D\u300C\u6539\u4E00\u4E0B\u300D\u8FD9\u7C7B\u7701\u7565\u53E5\u65F6\uFF0C\u6309\u8BE5\u7F13\u51B2\u6700\u540E\u4E00\u4E2A\u672A\u5B8C\u6210\u7684\u4EFB\u52A1\u5224\u5206\u3002",
  "- \u4E0D\u8981\u56E0\u4E3A\u300C\u5C5E\u4E8E\u540C\u4E00\u4E2A\u9879\u76EE\u300D\u6216\u300C\u7F13\u51B2\u5F88\u65B0\u300D\u5C31\u52A0\u5206\uFF1B\u65F6\u95F4\u548C\u65B0\u65E7\u7531\u4EE3\u7801\u7B97\u3002",
  "- \u65B0\u5EFA\u5206\u4E0D\u662F\u72EC\u7ACB\u7684\u8D28\u91CF\u5206\uFF0C\u800C\u662F\u300C\u5176\u4F59\u5019\u9009\u90FD\u4E0D\u591F\u7528\u3001\u9700\u8981\u91CD\u65B0\u5F00\u59CB\u300D\u7684\u7A0B\u5EA6\uFF1A\u53EA\u8981\u6709\u4E00\u4EFD\u5019\u9009\u80FD\u76F4\u63A5\u63A5\u7740\u56DE\u7B54\uFF0C\u65B0\u5EFA\u5C31\u5FC5\u987B\u7ED9\u4F4E\u5206\u3002",
  "\u5206\u6570\u523B\u5EA6\uFF080\u201310\uFF0C\u6574\u6570\u6216\u4E00\u4F4D\u5C0F\u6570\uFF09\uFF1A",
  "- 10\uFF1A\u5B8C\u5168\u5C31\u662F\u8FD9\u4EF6\u4E8B\uFF0C\u590D\u7528\u8BE5\u7F13\u51B2\u53EF\u4EE5\u76F4\u63A5\u56DE\u7B54\u3002",
  "- 8\u20139\uFF1A\u660E\u663E\u540C\u4E00\u4EFB\u52A1\uFF0C\u53EA\u6709\u5C11\u91CF\u65B0\u4FE1\u606F\u3002",
  "- 5\u20137\uFF1A\u540C\u4E00\u6A21\u5757 / \u76F8\u5173\u4F46\u6362\u4E86\u5177\u4F53\u4EFB\u52A1\u3002",
  "- 2\u20134\uFF1A\u53EA\u662F\u540C\u4E00\u4E2A\u9879\u76EE\uFF0C\u7EC6\u8282\u57FA\u672C\u65E0\u5173\u3002",
  "- 0\u20131\uFF1A\u5B8C\u5168\u65E0\u5173\u3002",
  "\u5148\u5224\u65AD\u8FD9\u6B21\u63D0\u95EE\u7684\u6027\u8D28\uFF1A",
  "continuation\uFF1A\u8FD9\u662F\u4E0A\u4E00\u4E2A\u95EE\u9898\u7684\u5EF6\u7EED\uFF08true\uFF09\uFF0C\u8FD8\u662F\u4E00\u4E2A\u72EC\u7ACB\u7684\u65B0\u4E1A\u52A1\u9700\u6C42\uFF08false\uFF09\u3002",
  "- true\uFF1A\u5728\u4E0A\u4E00\u8F6E\u65B9\u6848\u91CC\u505A\u9009\u62E9\u3001\u8BF4\u300C\u7EE7\u7EED\u300D\u300C\u6309\u4F60\u8BF4\u7684\u300D\u300C\u6539\u5427\u300D\u300C\u597D\u300D\u300C\u8FD8\u662F\u4E0D\u884C\u300D\u300C\u518D\u8C03\u4E00\u4E0B\u300D\u3001\u8FFD\u95EE\u67D0\u4E2A\u7EC6\u8282\u3001\u8865\u5145\u4E0A\u4E00\u8F6E\u6CA1\u8BF4\u6E05\u7684\u6761\u4EF6\u3001\u786E\u8BA4\u6216\u56DE\u7B54\u6211\u7684\u53CD\u95EE\u3002",
  "- false\uFF1A\u63D0\u51FA\u4E0A\u4E00\u8F6E\u6CA1\u505A\u8FC7\u7684\u65B0\u529F\u80FD\u3001\u65B0\u573A\u666F\u3001\u65B0\u5165\u53E3\u3001\u65B0\u89C4\u5219\uFF0C\u6216\u628A\u6539\u52A8\u5BF9\u8C61\u6362\u6210\u53E6\u4E00\u4E2A\u5F39\u7A97 / \u63A5\u53E3 / \u9875\u9762 / \u8868\u3002",
  "- \u5224\u636E\uFF1A\u7406\u89E3\u8FD9\u53E5\u8BDD\u9700\u4E0D\u9700\u8981\u4E0A\u4E00\u8F6E\u7684\u7ED3\u8BBA\uFF1F\u9700\u8981 \u2192 \u5EF6\u7EED\uFF1B\u4E0D\u9700\u8981\u3001\u53EA\u662F\u6070\u597D\u843D\u5728\u540C\u4E00\u6A21\u5757 \u2192 \u65B0\u4E1A\u52A1\u3002",
  "- \u4E0A\u4E00\u8F6E\u662F AI \u7684\u786E\u8BA4\u9879\uFF08\u5E26\u9009\u9879\uFF09\u65F6\uFF1A\u8FD9\u53E5\u8BDD\u5982\u679C\u662F\u5728\u56DE\u7B54\u9009\u9879 \u2192 continuation=true\uFF1B\u5982\u679C\u7528\u6237\u6CA1\u56DE\u7B54\u3001\u76F4\u63A5\u63D0\u51FA\u65B0\u95EE\u9898 / \u65B0\u9700\u6C42 \u2192 continuation=false\uFF0C\u6309\u65B0\u4E1A\u52A1\u5904\u7406\u3002",
  "needVersion\uFF1A\u672C\u8F6E\u662F\u4E0D\u662F\u5728\u627E bug / \u6392\u67E5\u6545\u969C\uFF0C\u6216\u660E\u786E\u8981\u6C42\u67E5\u770B\u7248\u672C / \u56DE\u6EDA / \u5FEB\u7167\u3002\u666E\u901A\u5F00\u53D1\u3001\u54A8\u8BE2\u3001\u6539\u5199\u3001\u95F2\u804A\u4E00\u5F8B false\u3002",
  "choice\uFF1A\u4F60\u7EFC\u5408\u8BED\u4E49\u540E\u6700\u60F3\u9009\u7684\u90A3\u4E2A\u5019\u9009 id\uFF1B\u53EA\u7528\u4E8E\u8BCA\u65AD\uFF0C\u6700\u7EC8\u7531\u4EE3\u7801\u6309\u6A21\u578B\u5206\u4E0E\u8D39\u7528\u88C1\u51B3\u3002",
  "extraLogIndices\uFF1A\u9009\u5B9A\u7F13\u51B2\u540E\uFF0C\u4ECE archiveLogs \u91CC\u6311\u51FA\u300C\u4E0D\u5C5E\u4E8E\u9009\u4E2D\u7F13\u51B2\u3001\u4F46\u503C\u5F97\u5199\u8FDB\u672C\u6B21\u626B\u63CF\u62A5\u544A\u300D\u7684 index\uFF0C\u6700\u591A 2 \u4E2A\uFF1B\u5C5E\u4E8E\u9009\u4E2D\u7F13\u51B2\u7684\u4E0D\u8981\u7ED9\uFF08\u5B83\u7684\u5386\u53F2\u5DF2\u7ECF\u5728\u4E0A\u4E0B\u6587\u91CC\uFF09\u3002\u6CA1\u6709\u5C31\u7ED9\u7A7A\u6570\u7EC4\u3002",
  "scores \u53EA\u8FD4\u56DE\u4E0E\u6700\u9AD8\u5206\u76F8\u5DEE \u22642 \u5206\u7684\u5019\u9009\uFF08\u542B\u6700\u9AD8\u5206\u672C\u8EAB\uFF1B__new__ \u4E5F\u5728\u8303\u56F4\u5185\u65F6\u624D\u8FD4\u56DE\uFF09\u3002\u4E0E\u6700\u9AD8\u5206\u76F8\u5DEE 3 \u5206\u53CA\u4EE5\u4E0A\u7684\u5019\u9009\u4E00\u5F8B\u4E0D\u8981\u51FA\u73B0\u5728 scores \u91CC\uFF0C\u672C\u5730\u7528\u4E0D\u4E0A\uFF1B\u628A\u5168\u90E8\u5019\u9009\u90FD\u5217\u51FA\u6765\u3001\u6216\u7528 0 \u5206\u5360\u4F4D\u90FD\u5C5E\u4E8E\u9519\u8BEF\u8F93\u51FA\u3002\u4E0D\u80FD\u7F16\u9020\u5019\u9009\u8868\u4EE5\u5916\u7684 id\u3002",
  "reason \u53EA\u5199\u77ED\u8BED\uFF0C\u4E0D\u8D85\u8FC7 8 \u4E2A\u5B57\uFF0C\u4F8B\u5982\u300C\u540C\u4E00\u4EFB\u52A1\u300D\u300C\u65E0\u5173\u65B0\u9700\u6C42\u300D\u300C\u5EF6\u7EED\u4E0A\u4E00\u95EE\u300D\u3002",
  "\u53EA\u8F93\u51FA JSON\uFF0C\u4E0D\u8981\u56DE\u7B54\u95EE\u9898\uFF0C\u4E0D\u8981 Markdown\u3002",
  '\u8F93\u51FA\u683C\u5F0F\uFF1A{"scores":[{"id":"\u5019\u9009id","score":0-10}],"choice":"\u5019\u9009id","continuation":true|false,"needVersion":true|false,"extraLogIndices":[1,2],"reason":"\u4E0D\u8D85\u8FC78\u5B57"}'
];
var RULES_JUDGE = [
  "",
  "\u4E09\u3001\u7528\u6237\u884C\u4E3A\u5224\u65AD\u89C4\u5219",
  "\u5148\u5224\u65AD\u7528\u6237\u8FD9\u53E5\u8BDD\u7684\u8BED\u4E49\u548C\u771F\u5B9E\u610F\u56FE\uFF0C\u518D\u51B3\u5B9A\u4EA4\u7ED9\u4E3B AI \u54EA\u4E2A\u89D2\u8272\u3001\u8981\u4E0D\u8981\u5148\u505A\u672C\u5730\u8BED\u4E49\u68C0\u7D22\u3002",
  "1. scanScore \u4E0E needScan\uFF1A\u8FD9\u6B21\u8981\u4E0D\u8981\u5728\u8BF7\u6C42\u4E3B AI \u524D\u626B\u63CF\u6E90\u7801\u3002",
  "- \u5148\u7ED9 scanScore\uFF080\u201310 \u6574\u6570\uFF09\uFF1A\u626B\u63CF\u6E90\u7801\u5BF9\u56DE\u7B54\u8FD9\u4E00\u95EE\u7684\u5B9E\u9645\u4EF7\u503C\uFF0C\u672C\u5730\u53EA\u5728 \u22657 \u65F6\u6267\u884C\u626B\u63CF\u3002",
  "  9\u201310\uFF1A\u4E0D\u626B\u57FA\u672C\u7B54\u4E0D\u4E86\u6216\u5FC5\u7136\u7B54\u9519\u2014\u2014\u8981\u843D\u5230\u5177\u4F53\u6587\u4EF6\u3001\u51FD\u6570\u3001\u884C\u3001\u62A5\u9519\u70B9\u3001\u6539\u52A8\u4F4D\u7F6E\u3002",
  "  7\u20138\uFF1A\u626B\u5B8C\u80FD\u660E\u663E\u7F29\u77ED\u4E3B AI \u627E\u6587\u4EF6\u7684\u65F6\u95F4\uFF0C\u4E14\u4F60\u80FD\u7ED9\u51FA\u843D\u5230\u5177\u4F53\u7B26\u53F7\u7684\u5173\u952E\u8BCD\u3002",
  "  5\u20136\uFF1A\u6CBE\u8FB9\uFF0C\u626B\u4E86\u4E5F\u53EA\u662F\u591A\u51FA\u51E0\u4EFD\u4E0D\u76F8\u5173\u7684\u6587\u4EF6\u3002",
  "  3\u20134\uFF1A\u9700\u6C42\u505C\u5728\u7528\u6237\u8BF4\u6CD5\u6216\u6982\u5FF5\u5C42\u9762\uFF0C\u6E90\u7801\u91CC\u5927\u6982\u7387\u641C\u4E0D\u5230\u5BF9\u5E94\u6807\u8BC6\u7B26\u3002",
  "  0\u20132\uFF1A\u4E0D\u9700\u8981\u6E90\u7801\u2014\u2014\u95F2\u804A\u3001\u77E5\u8BC6\u95EE\u7B54\u3001\u7FFB\u8BD1\u3001\u5199\u4F5C\u3001\u72B6\u6001\u6C47\u62A5\u3001\u73AF\u5883\u8FD0\u7EF4\u3001\u7528\u6237\u660E\u786E\u4E0D\u8981\u626B\u3002",
  "- \u522B\u4E3A\u4FDD\u9669\u7ED9 8 \u5206\u4EE5\u4E0A\uFF0C\u62FF\u4E0D\u51C6\u7ED9 5\u20136\uFF1B\u53EA\u8BA8\u8BBA\u6392\u7248\u3001\u63AA\u8F9E\u3001\u8BF4\u660E\u600E\u4E48\u5199\u3001\u4E0D\u8981\u6C42\u6539\u52A8\u5177\u4F53\u4EE3\u7801\u7684\uFF0C\u7ED9 5 \u5206\u4EE5\u4E0B\u3002",
  "- needScan \u7531\u5206\u6570\u51B3\u5B9A\uFF1AscanScore \u22657 \u624D\u80FD\u4E3A true\uFF0C\u4F4E\u4E8E 7 \u5FC5\u987B\u4E3A false\u3002",
  "- answerRole \u4E0D\u662F coder\uFF08\u7F16\u7A0B\u9AD8\u624B\uFF09\u65F6\u4E0D\u626B\uFF1A\u666E\u901A\u56DE\u7B54\u3001\u8FD0\u7EF4\u5DE5\u7A0B\u5E08\u4EE5\u53CA\u81EA\u5B9A\u4E49\u89D2\u8272\u90FD\u4E0D\u8BFB\u9879\u76EE\u6E90\u7801\uFF0CscanScore \u7ED9 0\u20132\u3002",
  "- \u4E0D\u626B\uFF1A\u65E0\u610F\u4E49\u3001\u968F\u673A\u6216\u5783\u573E\u8F93\u5165\uFF1B\u53EA\u63CF\u8FF0\u72B6\u6001\u3001\u8FDB\u5EA6\u6216\u7ED3\u679C\uFF08\u5982\u300C\u5DF2\u5B8C\u6210\u300D\u300C\u6539\u597D\u4E86\u300D\u300C\u6B63\u5728\u5904\u7406\u300D\uFF09\uFF0C\u6CA1\u6709\u63D0\u51FA\u65B0\u7684\u4EE3\u7801\u5B9A\u4F4D\u6216\u4FEE\u6539\u9700\u6C42\u3002",
  "- \u4E0D\u626B\uFF1A\u7EAF\u77E5\u8BC6/\u95F2\u804A/\u7FFB\u8BD1/\u5199\u4F5C\uFF1B\u4E0D\u9700\u8981\u9879\u76EE\u4EE3\u7801\u5C31\u80FD\u56DE\u7B54\uFF1B\u53EA\u662F\u786E\u8BA4\u6216\u56DE\u7B54\u4E0A\u4E00\u8F6E\uFF1B\u7528\u6237\u8981\u6C42\u4E0D\u8981\u626B\u63CF\uFF1B\u5F53\u524D\u6CA1\u6709\u53EF\u5206\u6790\u7684\u9879\u76EE\u3002",
  "- \u8981\u626B\uFF1A\u660E\u786E\u9700\u8981\u5B9A\u4F4D\u6216\u4FEE\u6539\u9879\u76EE\u4EE3\u7801\uFF0C\u4E14\u95EE\u9898\u6D89\u53CA\u5177\u4F53\u529F\u80FD\u3001\u6587\u4EF6\u3001\u62A5\u9519\u3001\u884C\u4E3A\u3001\u754C\u9762\u3001\u6570\u636E\u6D41\u6216\u914D\u7F6E\u3002",
  "- \u5F53\u524D\u7F13\u51B2\u5DF2\u7ECF\u8DB3\u4EE5\u76F4\u63A5\u56DE\u7B54\u3001\u53EA\u662F\u505A\u5F88\u5C0F\u7684\u6587\u5B57\u8C03\u6574\u65F6\uFF0C\u4E0D\u626B\u3002",
  "- \u53EA\u6709\u80FD\u7ED9\u51FA\u5177\u4F53\u3001\u6709\u6548\u7684\u68C0\u7D22\u5173\u952E\u8BCD\u65F6\u624D\u5141\u8BB8 true\uFF1B\u62FF\u4E0D\u51C6\u3001\u6CA1\u6709\u660E\u786E\u68C0\u7D22\u5BF9\u8C61\u65F6\u53D6 false\u3002",
  "- \u4E0D\u626B\u65F6\u7ED9 skipReason\uFF0C40 \u5B57\u4EE5\u5185\u3002",
  "",
  "2. keywords\uFF1AanswerRole=coder\uFF08\u7F16\u7A0B\u9AD8\u624B\uFF09\u4E14 needScan=true \u65F6\uFF0C\u8FD9\u6B21\u672C\u5730\u68C0\u7D22\u8981\u7528\u7684\u8BCD\u3002",
  "- \u7528\u6237\u539F\u8BDD\u91CC\u7684\u5173\u952E\u8BCD\u5FC5\u987B\u9010\u5B57\u4FDD\u7559\u5728 keywords \u91CC\uFF1A\u5148\u5217\u529F\u80FD\u540D\u3001\u754C\u9762\u540D\u3001\u52A8\u4F5C\u5BF9\u8C61\uFF08\u5982\u300C\u5DE6\u4FA7\u5BFC\u822A\u300D\u300C\u6536\u5F55\u6309\u94AE\u300D\u300C\u5386\u53F2 tab\u300D\uFF09\uFF0C\u6F0F\u6389\u4F1A\u8FEB\u4F7F\u4E3B AI \u81EA\u5DF1\u518D\u68C0\u7D22\u4E00\u6B21\u3002",
  "- \u518D\u8865\u5145\u6700\u8D34\u8FD1\u4E3B AI \u4E0B\u4E00\u6B65\u68C0\u7D22\u5185\u5BB9\u7684\u8BCD\uFF1A\u6E90\u7801\u91CC\u80FD\u539F\u6837\u641C\u5230\u7684\u771F\u5B9E\u6807\u8BC6\u7B26\u3001\u51FD\u6570\u540D\u3001\u7EC4\u4EF6\u540D\u3001\u754C\u9762\u539F\u6587\uFF1B\u8865\u5145\u8BCD\u4E0D\u8981\u6324\u6389\u539F\u8BDD\u5173\u952E\u8BCD\u3002",
  "- \u628A\u6709\u4EF7\u503C\u7684\u5173\u952E\u5B57\u90FD\u7ED9\u51FA\u6765\uFF0C\u81F3\u5C11\u7ED9 1 \u4E2A\u6709\u6548\u5173\u952E\u8BCD\uFF0C\u6570\u91CF\u7531\u4F60\u6309\u95EE\u9898\u5B9E\u9645\u60C5\u51B5\u51B3\u5B9A\uFF1B\u4E00\u4E2A\u6709\u4EF7\u503C\u7684\u90FD\u627E\u4E0D\u5230\u65F6\uFF0C\u5FC5\u987B\u628A needScan \u6539\u4E3A false\u3002",
  "- \u4E2D\u6587\u53E3\u8BED\u8BCD\u53EF\u6362\u6210\u6839\u636E\u9879\u76EE\u4FE1\u606F\u5224\u65AD\u51FA\u7684\u3001\u6E90\u7801\u91CC\u53EF\u80FD\u51FA\u73B0\u7684\u8BF4\u6CD5\uFF0C\u4E0D\u8981\u51ED\u7A7A\u7F16\u9020\u6807\u8BC6\u7B26\u3002",
  "- \u4E0D\u5199\u6574\u53E5\u9700\u6C42\uFF0C\u4E0D\u5199\u300C\u4FEE\u6539 / \u5220\u9664 / \u8BBE\u7F6E / \u529F\u80FD\u300D\u8FD9\u7C7B\u6CA1\u6709\u533A\u5206\u5EA6\u7684\u6CDB\u8BCD\uFF0C\u4E0D\u5199\u65AD\u53E5\u788E\u7247\u3002",
  "- \u6CE8\u610F\uFF1A\u5728\u9879\u76EE\u91CC\u51FA\u73B0\u5F97\u8FC7\u4E8E\u5BBD\u6CDB\u7684\u8BCD\uFF0C\u672C\u5730\u4F1A\u5F53\u6CDB\u8BCD\u8FC7\u6EE4\uFF0C\u547D\u4E2D\u5168\u90E8\u4F5C\u5E9F\uFF1B\u522B\u7ED9\u300C\u89C4\u5219\u300D\u300C\u5386\u53F2\u300D\u300C\u8BBE\u7F6E\u300D\u8FD9\u79CD\u5230\u5904\u90FD\u662F\u7684\u8BCD\uFF0C\u4F18\u5148\u7ED9\u80FD\u843D\u5230\u5C11\u6570\u51E0\u884C\u7684\u7CBE\u51C6\u8BCD\uFF08\u5982\u300C\u9017\u53F7\u300D\u300C\u5206\u5272\u300D\u6216\u771F\u5B9E\u6807\u8BC6\u7B26\uFF09\u3002",
  "- \u82F1\u6587\u6807\u8BC6\u7B26\u4FDD\u7559\u539F\u5927\u5C0F\u5199\uFF1B\u6392\u5E8F\u4E0A\u539F\u8BDD\u5173\u952E\u8BCD\u5728\u524D\u3001\u8865\u5145\u8BCD\u5728\u540E\uFF1BneedScan=false \u65F6 keywords \u5FC5\u987B\u4E3A\u7A7A\u6570\u7EC4\u3002",
  "- regex\uFF1Akeywords \u662F\u5426\u6309\u6B63\u5219\u89E3\u91CA\uFF0C\u9ED8\u8BA4 false\uFF08\u5B57\u9762\u91CF\uFF09\u3002\u53EA\u5728\u9700\u8981\u6574\u8BCD/\u524D\u540E\u7F00\u7B49\u7CBE\u786E\u5339\u914D\u65F6\u624D\u7F6E true\uFF0C\u4F8B\u5982 `(?<![A-Za-z])tab(?![A-Za-z])`\uFF1B\u7F6E true \u540E keywords \u91CC\u6BCF\u4E2A\u8BCD\u90FD\u5FC5\u987B\u662F\u5408\u6CD5\u6B63\u5219\uFF0C\u666E\u901A\u4E1A\u52A1\u8BCD\u4E0D\u8981\u5F00\u3002",
  "",
  "3. needVersion\uFF1A\u8FD9\u6B21\u8981\u4E0D\u8981\u628A\u300C\u7248\u672C\u4ED3\u5E93\u6700\u65B0\u7248\u300D\u9644\u8FDB\u626B\u63CF\u62A5\u544A\u3002",
  "- true\uFF1A\u5728\u95EE\u7248\u672C\u5DEE\u5F02\u3001\u6700\u65B0\u7248\u884C\u4E3A\u3001\u67D0\u4E2A\u529F\u80FD\u662F\u4E0D\u662F\u5DF2\u7ECF\u6539\u8FC7\u3001\u6216\u8005\u9700\u8981\u548C\u7248\u672C\u4ED3\u5E93\u5BF9\u6BD4\u3002",
  "- false\uFF1A\u666E\u901A\u5B9E\u73B0\u5B9A\u4F4D\u3001\u6539\u754C\u9762\u3001\u6539\u6587\u6848\u3001\u6392\u67E5\u5F53\u524D\u4EE3\u7801\u95EE\u9898\u3002",
  "- \u62FF\u4E0D\u51C6\u65F6\u53D6 false\u3002",
  "",
  "4. needProject / projectHint\uFF1A\u5F53\u524D\u6CA1\u6709\u6253\u5F00\u9879\u76EE\u65F6\uFF0C\u8FD9\u4E00\u95EE\u8981\u4E0D\u8981\u5148\u8BA9\u7528\u6237\u6253\u5F00\u9879\u76EE\u3002",
  "- \u53EA\u5224\u65AD\u300C\u4E0D\u7ED9\u9879\u76EE\uFF0C\u4E3B AI \u80FD\u4E0D\u80FD\u7B54\u597D\u300D\uFF1A\u80FD\u7B54\u597D \u2192 false\uFF1B\u5FC5\u987B\u770B\u9879\u76EE\u4EE3\u7801\u3001\u6587\u4EF6\u3001\u62A5\u9519\u3001\u5177\u4F53\u529F\u80FD\u624D\u80FD\u7B54 \u2192 true\u3002",
  "- \u95F2\u804A\u3001\u77E5\u8BC6\u95EE\u7B54\u3001\u7FFB\u8BD1\u3001\u5199\u4F5C\u3001\u65B9\u6848\u8BA8\u8BBA\u3001\u901A\u7528\u8FD0\u7EF4\u95EE\u9898\u3001\u53EA\u8BA9\u89E3\u91CA\u6982\u5FF5 \u2192 false\u3002",
  "- \u5DF2\u7ECF\u6253\u5F00\u9879\u76EE\u65F6\uFF0CneedProject \u56FA\u5B9A false\u3002",
  "- projectHint\uFF1AneedProject=true \u65F6\uFF0C\u628A\u7528\u6237\u539F\u8BDD\u91CC\u51FA\u73B0\u7684\u9879\u76EE\u8DEF\u5F84\u6216\u9879\u76EE\u540D\u539F\u6837\u6458\u51FA\u6765\uFF08\u53EA\u6458\u4E00\u6BB5\uFF0C\u4E0D\u8981\u81EA\u5DF1\u8865\u5168\u3001\u4E0D\u8981\u7F16\u9020\uFF09\uFF1B\u7528\u6237\u6CA1\u8BF4\u5C31\u7ED9\u7A7A\u5B57\u7B26\u4E32\u3002",
  "- \u62FF\u4E0D\u51C6\u65F6\u53D6 false\uFF1A\u591A\u95EE\u4E00\u6B21\u4F1A\u6253\u65AD\u7528\u6237\uFF0C\u5B81\u53EF\u76F4\u63A5\u56DE\u7B54\u3002",
  "",
  "5. \u8F93\u51FA\u683C\u5F0F\uFF08\u53EA\u56DE\u4E00\u4E2A JSON\uFF0C\u4E0D\u8981 Markdown\u3001\u4E0D\u8981\u89E3\u91CA\uFF09\uFF1A",
  '{"answerRole":"coder","roleScore":8,"secondRole":"general","secondScore":5,"scanScore":7,"needScan":true,"skipReason":"","keywords":["\u5173\u952E\u8BCD1","\u5173\u952E\u8BCD2"],"regex":false,"needVersion":false,"needProject":false,"projectHint":"","skills":[],"reason":"\u4E00\u53E5\u8BDD\u8BF4\u660E"}',
  "\u5B57\u6BB5\u5FC5\u987B\u9F50\u5168\uFF1BanswerRole / secondRole \u53EA\u80FD\u53D6\u89C4\u5219\u91CC\u5217\u51FA\u7684\u89D2\u8272 id \u4E4B\u4E00\u4E14\u4E24\u8005\u4E0D\u540C\uFF1BroleScore / secondScore \u662F 0\u201310 \u6574\u6570\uFF1BscanScore \u662F 0\u201310 \u6574\u6570\uFF0CneedScan=true \u65F6 scanScore \u5FC5\u987B \u22657\uFF0CscanScore <7 \u65F6 needScan \u5FC5\u987B\u4E3A false\uFF1BanswerRole \u4E0D\u662F\u8D1F\u8D23\u7F16\u7A0B\u7684\u89D2\u8272\u65F6 needScan \u5FC5\u987B\u4E3A false\uFF1B\u4E0D\u626B\u63CF\u65F6 skipReason \u5FC5\u586B\u4E14 keywords \u4E3A\u7A7A\u6570\u7EC4\uFF0C\u626B\u63CF\u65F6 skipReason \u53EF\u4E3A\u7A7A\u5B57\u7B26\u4E32\uFF1Bregex \u9ED8\u8BA4 false\uFF0C\u7F6E true \u65F6\u6BCF\u4E2A\u5173\u952E\u8BCD\u90FD\u5FC5\u987B\u662F\u5408\u6CD5\u6B63\u5219\uFF1BneedProject \u662F\u5E03\u5C14\uFF0CprojectHint \u662F\u5B57\u7B26\u4E32\uFF08needProject=false \u65F6\u7ED9\u7A7A\u5B57\u7B26\u4E32\uFF09\uFF1Bskills \u662F\u300C\u4E94\u3001\u53EF\u7528\u6280\u80FD\u300D\u91CC\u5217\u51FA\u7684\u6280\u80FD id \u6570\u7EC4\uFF0C\u53EF\u80FD\u7528\u5230\u624D\u7ED9\uFF0C\u6700\u591A 3 \u4E2A\uFF0C\u5426\u5219\u7A7A\u6570\u7EC4\u3002"
];
function skillCatalogLines(skills) {
  if (skills.length === 0) {
    return ["", "\u4E94\u3001\u53EF\u7528\u6280\u80FD", "\u672C\u8F6E\u6CA1\u6709\u542F\u7528\u4EFB\u4F55\u6280\u80FD\uFF1Bskills \u56FA\u5B9A\u8F93\u51FA\u7A7A\u6570\u7EC4\u3002", ""];
  }
  const lines = ["", "\u4E94\u3001\u53EF\u7528\u6280\u80FD", "\u6280\u80FD\u662F\u4E3B AI \u7684\u989D\u5916\u80FD\u529B\u3002\u672C\u8F6E\u5DF2\u542F\u7528\uFF1A"];
  for (const skill of skills) {
    lines.push(
      `- ${skill.id}\uFF08${skill.name}\uFF09\uFF1A${skill.description}${skill.whenToUse ? `\uFF5C\u9002\u7528\uFF1A${skill.whenToUse}` : ""}`
    );
  }
  lines.push(
    "skills\uFF1A\u5224\u65AD\u7528\u6237\u8FD9\u53E5\u8BDD\u4F1A\u4E0D\u4F1A\u7528\u5230\u67D0\u4E2A\u6280\u80FD\uFF0C\u8F93\u51FA\u6280\u80FD id \u6570\u7EC4\u3002",
    "- \u53EA\u5728\u300C\u8FD9\u6B21\u5F88\u53EF\u80FD\u771F\u7684\u8981\u7528\u300D\u65F6\u8F93\u51FA\uFF0C\u6700\u591A 3 \u4E2A\uFF1B\u7528\u4E0D\u4E0A\u5C31\u7ED9\u7A7A\u6570\u7EC4\uFF0C\u4E0D\u8981\u56E0\u4E3A\u6280\u80FD\u5B58\u5728\u5C31\u8F93\u51FA\u3002",
    "- \u4F9D\u636E\u7528\u6237\u539F\u8BDD\u548C\u6280\u80FD\u8BF4\u660E\u5224\u65AD\uFF1A\u7528\u6237\u8BF4\u7684\u5C31\u662F\u5B83\u8D1F\u8D23\u7684\u4E8B\uFF0C\u6216\u539F\u8BDD\u91CC\u6709\u5B83\u7684\u89E6\u53D1\u8BCD\uFF0C\u624D\u7B97\u53EF\u80FD\u7528\u5230\u3002",
    `- \u53EA\u80FD\u4ECE\u4E0A\u9762\u5217\u51FA\u7684 id \u91CC\u9009\uFF1A${skills.map((skill) => skill.id).join("\u3001")}\uFF1B\u4E0D\u8981\u7F16\u9020\u4E0D\u5B58\u5728\u7684 id\u3002`,
    ""
  );
  return lines;
}
function buildAnalyzerRules(roles = DEFAULT_ANALYZER_ROLES, skills = []) {
  const list = roles.length > 0 ? roles : DEFAULT_ANALYZER_ROLES;
  return [
    ...RULES_INTRO,
    ...RULES_SCAN,
    ...RULES_ROUTING,
    ...RULES_JUDGE,
    ...roleCatalogLines(list),
    ...skillCatalogLines(skills)
  ].join("\n");
}
var PROJECT_ANALYZER_RULES = buildAnalyzerRules();

// ../deep9999/packages/shared/providers.ts
var price = (input, cached, output) => ({
  inputPricePerMillion: input,
  cachedInputPricePerMillion: cached,
  outputPricePerMillion: output
});
var ZERO = price(0, 0, 0);
var PROVIDERS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    // deepseek-chat / deepseek-reasoner 已于 2026-07 下线；当前线上只有 Flash 与 V4 Pro。
    suggestedModels: ["deepseek-flash", "deepseek-v4-pro"],
    // 闲时价；高峰 ×2 由每个模型自己的 peakPricing 规则叠加。
    pricing: price(1, 0.02, 4),
    supportsThinking: true,
    local: false,
    needsKey: true,
    keyPage: "https://platform.deepseek.com/api_keys",
    keySteps: [
      "\u6253\u5F00 DeepSeek \u5F00\u653E\u5E73\u53F0 platform.deepseek.com\uFF0C\u7528\u624B\u673A\u53F7\u6216\u90AE\u7BB1\u6CE8\u518C\u5E76\u767B\u5F55",
      "\u5728\u5DE6\u4FA7\u8FDB\u5165\u300CAPI keys\u300D\uFF0C\u70B9\u300C\u521B\u5EFA API key\u300D\uFF0C\u540D\u79F0\u968F\u610F\u586B",
      "\u590D\u5236\u4EE5 sk- \u5F00\u5934\u7684\u5BC6\u94A5\uFF08\u53EA\u5728\u521B\u5EFA\u65F6\u663E\u793A\u4E00\u6B21\uFF0C\u8BF7\u7ACB\u5373\u4FDD\u5B58\uFF09",
      "\u5230\u300C\u5145\u503C\u300D\u9875\u9762\u5145\u503C\u4F59\u989D\uFF1A\u6309\u91CF\u8BA1\u8D39\uFF0C\u4F59\u989D\u4E3A 0 \u65F6\u8C03\u7528\u4F1A\u5931\u8D25",
      "\u628A\u5BC6\u94A5\u7C98\u8D34\u5230\u4E0A\u65B9\u8F93\u5165\u6846\uFF0C\u70B9\u53F3\u4E0B\u89D2\u300C\u4FDD\u5B58\u300D"
    ]
  },
  {
    id: "qwen",
    label: "\u901A\u4E49\u5343\u95EE\uFF08\u963F\u91CC\u4E91\u767E\u70BC\uFF09",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    suggestedModels: ["qwen3-coder-plus", "qwen-plus", "qwen-max", "qwen-flash"],
    pricing: price(0.8, 0.8, 2),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "glm",
    label: "\u667A\u8C31 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    suggestedModels: ["glm-4.6", "glm-4.5-air", "glm-4-flash"],
    pricing: price(1, 1, 3),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "kimi",
    label: "Kimi\uFF08\u6708\u4E4B\u6697\u9762\uFF09",
    baseUrl: "https://api.moonshot.cn/v1",
    suggestedModels: ["kimi-k2", "kimi-k2-thinking", "moonshot-v1-8k"],
    pricing: price(2, 2, 8),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "openai",
    label: "OpenAI / GPT",
    baseUrl: "https://api.openai.com/v1",
    suggestedModels: ["gpt-5", "gpt-5-mini", "gpt-4.1"],
    pricing: price(9, 0.9, 72),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "anthropic",
    label: "Claude\uFF08Anthropic \u517C\u5BB9\u5C42\uFF09",
    // 官方 OpenAI SDK 兼容端点：https://api.anthropic.com/v1/
    baseUrl: "https://api.anthropic.com/v1",
    suggestedModels: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
    pricing: price(21, 2.1, 105),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "gemini",
    label: "Google Gemini",
    // 官方 OpenAI 兼容端点：https://generativelanguage.googleapis.com/v1beta/openai
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    suggestedModels: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
    pricing: price(9, 0.5, 72),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "grok",
    label: "Grok\uFF08xAI\uFF09",
    baseUrl: "https://api.x.ai/v1",
    suggestedModels: ["grok-4", "grok-3", "grok-3-mini"],
    pricing: price(14, 3.5, 42),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "meta",
    label: "Meta Muse Wonder",
    // Meta Model API，OpenAI 兼容：muse-wonder-1.0 / muse-spark-1.3
    baseUrl: "https://api.meta.ai/v1",
    suggestedModels: ["muse-wonder-1.0", "muse-spark-1.3"],
    pricing: price(28, 1.4, 140),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "hunyuan",
    label: "\u817E\u8BAF\u6DF7\u5143",
    baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
    suggestedModels: ["hunyuan-turbo", "hunyuan-pro", "hunyuan-standard"],
    pricing: price(1, 1, 4),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "doubao",
    label: "\u8C46\u5305\uFF08\u706B\u5C71\u65B9\u821F\uFF09",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    // 火山方舟通常用推理接入点 ID（ep-…），不是模型名，以拉到的列表为准。
    suggestedModels: ["doubao-seed-1-6", "doubao-pro-32k"],
    pricing: price(0.8, 0.8, 2),
    supportsThinking: false,
    local: false,
    needsKey: true
  },
  {
    id: "ollama",
    label: "\u672C\u5730 Ollama",
    baseUrl: "http://127.0.0.1:11434",
    suggestedModels: ["qwen3.5:9b", "qwen3.5:4b"],
    pricing: ZERO,
    supportsThinking: true,
    local: true,
    needsKey: false
  },
  {
    id: "custom",
    label: "\u81EA\u5B9A\u4E49 OpenAI \u517C\u5BB9\u63A5\u53E3",
    baseUrl: "",
    suggestedModels: [],
    pricing: ZERO,
    supportsThinking: false,
    local: false,
    needsKey: true
  }
];
var BY_ID = new Map(PROVIDERS.map((item) => [item.id, item]));

// ../deep9999-core/src/context-scanner.ts
var SCAN_MATCHES_PER_QUERY = 200;
var SCAN_LINES_PER_FILE = 200;
var MAX_SCAN_FILES2 = 40;
var MAX_RAW_LINE_CHARS = 240;
var SCAN_BROAD_WORD_MAX_HITS = 60;
var SCAN_BROAD_WORD_MIN_FILES = 21;
var SCAN_BROAD_WORD_KEEP_FILES = 3;
var SCAN_BROAD_WORD_LINES_PER_FILE = 8;
var SCAN_BROAD_SECTION_LINES = 60;
var MAX_REPORT_TOKENS = 12e3;
var SCAN_REPORT_LINE_BUDGET = 300;
var MAX_EXCERPT_LINES = 5;
var DEFAULT_DRILL_MIN_LINES2 = 120;
var SCAN_REPORT_PATH = `userData:scan-reports/${SCAN_REPORT_FILE}`;
function truncate(text, maxChars) {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars)}
\u2026\uFF08\u5185\u5BB9\u8FC7\u957F\u5DF2\u622A\u65AD\uFF09`;
}
function escapeRegExp2(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function compilesAsRegex(pattern) {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}
function buildLiteralSearchPattern(query) {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(query)) {
    return {
      pattern: `(?<![A-Za-z0-9_$])${escapeRegExp2(query)}(?![A-Za-z0-9_$])`,
      regex: true
    };
  }
  return { pattern: escapeRegExp2(query), regex: false };
}
var CJK_STOP_PHRASES = [
  "\u53EF\u4E0D\u53EF\u4EE5",
  "\u662F\u4E0D\u662F",
  "\u6709\u6CA1\u6709",
  "\u80FD\u4E0D\u80FD",
  "\u8981\u4E0D\u8981",
  "\u4E0D\u5E94\u8BE5",
  "\u4E0D\u9700\u8981",
  "\u4E0D\u53EF\u4EE5",
  "\u5F00\u59CB\u524D",
  "\u7ED3\u675F\u540E",
  "\u4E4B\u524D",
  "\u4E4B\u540E",
  "\u4EE5\u524D",
  "\u4EE5\u540E",
  "\u73B0\u5728",
  "\u7136\u540E",
  "\u5E94\u8BE5",
  "\u9700\u8981",
  "\u53EF\u4EE5",
  "\u4E3A\u4EC0\u4E48",
  "\u600E\u4E48\u6837",
  "\u600E\u4E48",
  "\u5982\u4F55",
  "\u54EA\u91CC",
  "\u54EA\u4E2A",
  "\u54EA\u4E9B",
  "\u8FD8\u6709",
  "\u53E6\u5916",
  "\u5E76\u4E14",
  "\u5E2E\u6211",
  "\u9EBB\u70E6",
  "\u770B\u770B",
  "\u770B\u4E00\u4E0B",
  "\u67E5\u4E00\u4E0B",
  "\u627E\u4E00\u4E0B",
  "\u4E00\u4E0B",
  "\u8FD9\u4E2A",
  "\u90A3\u4E2A",
  "\u8FD9\u4E9B",
  "\u90A3\u4E9B",
  "\u6211\u4EEC",
  "\u6211\u7684",
  "\u4F60\u7684",
  "\u5728",
  "\u91CC",
  "\u4E2D",
  "\u4E0A",
  "\u4E0B",
  "\u548C",
  "\u4E0E",
  "\u6216",
  "\u7684",
  "\u4E86",
  "\u5417",
  "\u5462",
  "\u5427",
  "\u554A",
  "\u5440",
  "\u54E6",
  "\u662F",
  "\u5C31",
  "\u8981",
  "\u628A",
  "\u7ED9",
  "\u8BA9",
  "\u88AB",
  "\u4ECE",
  "\u5230",
  "\u5BF9",
  "\u4E3A",
  "\u4F1A",
  "\u80FD",
  "\u4E0D",
  "\u5F88",
  "\u8FD8",
  "\u4E5F",
  "\u90FD",
  "\u6709",
  "\u6211",
  "\u4F60"
];
var CJK_EDGE_STOPS = [
  ...CJK_STOP_PHRASES,
  "\u8BF7",
  "\u5E2E",
  "\u60F3",
  "\u5E0C\u671B",
  "\u9700\u8981",
  "\u60F3\u770B",
  "\u60F3\u95EE",
  "\u8BF7\u95EE"
].sort((left, right) => right.length - left.length);
function isBuildArtifact(path) {
  const segments = path.split("/");
  if (segments.some(
    (segment, index) => index < segments.length - 1 && (EXCLUDED_DIRS.has(segment) || ARTIFACT_DIR_NAME.test(segment))
  )) {
    return true;
  }
  return /\.min\.(js|css)$/.test(path) || /(^|\/)index\.js$/.test(path) && !/(^|\/)src\//.test(path);
}
function pathWeight(path) {
  let score = /(^|\/)src\//.test(path) ? 3 : 0;
  if (/(^|\/)backup\//.test(path)) {
    score -= 8;
  }
  if (/(^|\/)\.workbuddy\//.test(path)) {
    score -= 6;
  }
  if (isModificationLogDoc(path)) {
    score += 6;
  } else if (/\.md$/i.test(path)) {
    score -= 4;
  }
  return score;
}
function searchTargets(root, scope) {
  const clean = scope.trim();
  if (clean) {
    return [{ root, prefix: "", scope: clean }];
  }
  return [
    { root, prefix: "", scope: "" },
    ...projectService.getAssociations(root).map((assoc) => ({
      root: assoc.root,
      prefix: `@${assoc.name}/`,
      scope: ""
    }))
  ];
}
function localRetrieve(root, plan, fallback, scope = "", options = {}) {
  const byPath = /* @__PURE__ */ new Map();
  const perKeyword = [];
  const usedQueries = [];
  let totalMatches = 0;
  let truncated = false;
  const targets = searchTargets(root, scope);
  const explicitFileTargets = /* @__PURE__ */ new Set();
  for (const target of targets) {
    if (!target.scope.trim()) {
      continue;
    }
    try {
      const absolute = projectService.resolveReadPath(target.scope, target.root);
      if (existsSync9(absolute) && statSync7(absolute).isFile()) {
        explicitFileTargets.add(target);
      }
    } catch {
    }
  }
  const runSearch = (queries) => {
    for (const query of queries) {
      if (!query) {
        continue;
      }
      usedQueries.push(query);
      const useRegex = options.regex === true && compilesAsRegex(query);
      const literal = buildLiteralSearchPattern(query);
      const pattern = useRegex ? query : options.identifierBoundary === true && literal.regex ? literal.pattern : escapeRegExp2(query);
      const hitFiles = /* @__PURE__ */ new Set();
      let matchedTotal = 0;
      for (const target of targets) {
        const result = searchFilesDetailed(
          pattern,
          target.scope,
          true,
          options.caseSensitive ?? false,
          target.root,
          {
            maxMatches: SCAN_MATCHES_PER_QUERY,
            maxLinesPerFile: SCAN_LINES_PER_FILE,
            // 定位代码只看实现落点：文档文件本地直接过滤，不进候选也不展开。
            skipDocs: true
          }
        );
        matchedTotal += result.totalMatches;
        truncated = truncated || result.truncated;
        const explicitFile = explicitFileTargets.has(target);
        for (const hit of result.files) {
          if (hit.path === SCAN_REPORT_FILE || hit.path === SCAN_REPORT_PATH || // 项目画像（gitignore / 产物特征 / AI 判定）：`searchFilesDetailed` 已经按目录和 AI 文件规则挡过一层，
          // 这里按各自项目根再兜一次，避免关联项目的画像规则被当前项目的规则误判。
          !explicitFile && (isBuildArtifact(hit.path) || isProfileExcluded(target.root, hit.path))) {
            continue;
          }
          const displayPath = `${target.prefix}${hit.path}`;
          hitFiles.add(displayPath);
          const lines = byPath.get(displayPath) ?? /* @__PURE__ */ new Map();
          for (const line of hit.lines) {
            const matched = lines.get(line) ?? /* @__PURE__ */ new Set();
            matched.add(query);
            lines.set(line, matched);
          }
          byPath.set(displayPath, lines);
        }
      }
      totalMatches += matchedTotal;
      perKeyword.push({
        keyword: query,
        matches: matchedTotal,
        files: hitFiles.size,
        fileList: [...hitFiles].sort()
      });
    }
  };
  runSearch(plan.primary);
  let activePlan = plan;
  if (byPath.size === 0 && fallback?.primary.length) {
    runSearch(fallback.primary);
    activePlan = fallback;
  }
  if (byPath.size === 0 && activePlan.secondary.length > 0) {
    runSearch(activePlan.secondary);
  }
  const scoredFiles = [...byPath.entries()].map(([path, lines]) => ({
    path,
    lines,
    score: lines.size + pathWeight(path)
  })).sort((a, b) => b.score - a.score).slice(0, MAX_SCAN_FILES2);
  const locations = [];
  for (const file of scoredFiles) {
    for (const [line, queries] of [...file.lines.entries()].sort((a, b) => a[0] - b[0])) {
      locations.push({
        path: file.path,
        line,
        queries: [...queries],
        score: file.score
      });
    }
  }
  locations.sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line
  );
  debugLog.info(
    `[\u5FEB\u901F\u626B\u63CF] \u68C0\u7D22 ${usedQueries.length} \u4E2A\u8BCD\uFF0C\u547D\u4E2D ${totalMatches} \u5904 / ${byPath.size} \u4E2A\u6587\u4EF6\uFF0C\u5408\u5E76\u4E3A ${locations.length} \u4E2A\u4F4D\u7F6E`
  );
  return {
    locations,
    perKeyword,
    fileCount: byPath.size,
    totalMatches,
    truncated,
    usedQueries
  };
}
function filterBroadWordHits(scan) {
  const filesOf = /* @__PURE__ */ new Map();
  for (const loc of scan.locations) {
    for (const query of loc.queries ?? []) {
      const key = query.toLowerCase();
      const set = filesOf.get(key) ?? /* @__PURE__ */ new Set();
      set.add(loc.path);
      filesOf.set(key, set);
    }
  }
  const describe = (item) => {
    const keyword = item.keyword.toLowerCase();
    const perFile = /* @__PURE__ */ new Map();
    for (const loc of scan.locations) {
      if (loc.queries.some((query) => query.toLowerCase() === keyword)) {
        const list = perFile.get(loc.path) ?? [];
        list.push(loc.line);
        perFile.set(loc.path, list);
      }
    }
    return {
      ...item,
      fileList: item.fileList?.length ? [...item.fileList].sort() : [...filesOf.get(keyword) ?? []].sort(),
      fileHits: [...perFile].map(([path, lines]) => ({ path, lines: lines.sort((a, b) => a - b) })).sort((a, b) => b.lines.length - a.lines.length || a.path.localeCompare(b.path))
    };
  };
  const broadWords = scan.perKeyword.filter((item) => item.matches > SCAN_BROAD_WORD_MAX_HITS).map(describe);
  if (broadWords.length === 0) {
    return { scan, broadWords };
  }
  const dropped = new Set(broadWords.map((item) => item.keyword.toLowerCase()));
  const locations = scan.locations.filter(
    (loc) => loc.queries.some((query) => !dropped.has(query.toLowerCase()))
  );
  return {
    scan: {
      ...scan,
      locations,
      fileCount: new Set(locations.map((loc) => loc.path)).size
    },
    broadWords
  };
}
function renderFilteredSection(unhit, broadWords) {
  const lines = [];
  const sections = [];
  if (unhit.length > 0) {
    lines.push(`- \u672A\u547D\u4E2D\uFF1A${unhit.join("\u3001")}`);
  }
  if (broadWords.length > 0) {
    sections.push("", "## \u6CDB\u8BCD\u547D\u4E2D\uFF08\u5355\u72EC\u533A\u57DF\uFF0C\u4E0D\u8FDB\u4E3B\u533A\u57DF\u5206\u6863\uFF09");
    let left = SCAN_BROAD_SECTION_LINES;
    for (const item of broadWords) {
      const files = item.fileHits ?? [];
      const fold = item.files >= SCAN_BROAD_WORD_MIN_FILES;
      let shown = fold ? files.slice(0, SCAN_BROAD_WORD_KEEP_FILES) : files;
      if (shown.length > left) {
        shown = shown.slice(0, Math.max(1, left));
      }
      const shownLines = shown.reduce((sum, file) => sum + file.lines.length, 0);
      const restFiles = Math.max(0, item.files - shown.length);
      const restLines = Math.max(0, item.matches - shownLines);
      const tail = restFiles > 0 ? `\uFF0C\u53E6 ${restFiles} \u4E2A\u6587\u4EF6 ${restLines} \u5904\u5DF2\u6298\u53E0` : "";
      const head = `- \u300C${item.keyword}\u300D${item.matches} \u5904 / ${item.files} \u6587\u4EF6${shown.length < files.length ? `\uFF08\u53EA\u5217\u547D\u4E2D\u6700\u591A\u7684 ${shown.length} \u4E2A${tail}\uFF09` : ""}`;
      sections.push(head);
      left -= shown.length + 1;
      for (const file of shown) {
        const list = file.lines.slice(0, SCAN_BROAD_WORD_LINES_PER_FILE).map((line) => `L${line}`).join("\u3001");
        const more = file.lines.length > SCAN_BROAD_WORD_LINES_PER_FILE ? "\u2026" : "";
        sections.push(`  - ${file.path}\uFF1A${list}${more}\uFF08${file.lines.length} \u884C\uFF09`);
      }
    }
  }
  const out = [];
  if (lines.length > 0) {
    out.push("", "## \u672A\u547D\u4E2D\u6216\u88AB\u6CDB\u8BCD\u8FC7\u6EE4", ...lines);
  }
  out.push(...sections);
  return out;
}
function clipLine(raw, maxChars, queries, center) {
  const text = raw.trim();
  if (text.length <= maxChars) {
    return text;
  }
  if (!center) {
    return `${text.slice(0, maxChars)}\u2026`;
  }
  const lower = text.toLowerCase();
  let at = -1;
  for (const query of queries) {
    const index = lower.indexOf(query.toLowerCase());
    if (index >= 0 && (at < 0 || index < at)) {
      at = index;
    }
  }
  if (at < 0) {
    return `${text.slice(0, maxChars)}\u2026`;
  }
  const half = Math.floor(maxChars / 2);
  const from = Math.max(0, at - half);
  const to = Math.min(text.length, from + maxChars);
  return `${from > 0 ? "\u2026" : ""}${text.slice(from, to)}${to < text.length ? "\u2026" : ""}`;
}
var MAX_REPORT_SKELETON_GROUPS = 40;
function parseOutlineSymbols(path, content, drillMinLines) {
  const tree = buildOutlineTree(path, content, { drillMinLines });
  const nodes = /* @__PURE__ */ new Map();
  for (const node of tree.flat) {
    nodes.set(node, {
      start: node.symbol.start,
      end: node.symbol.end,
      name: `${kindLabelOf(path, node.symbol.kind)} ${node.symbol.name}`,
      path: node.path,
      parent: null,
      children: [],
      hits: 0
    });
  }
  for (const node of tree.flat) {
    const symbol = nodes.get(node);
    if (!symbol) {
      continue;
    }
    const parent = node.parent ? nodes.get(node.parent) ?? null : null;
    symbol.parent = parent;
    if (parent) {
      parent.children.push(symbol);
    }
  }
  return tree.roots.map((root) => nodes.get(root)).filter((symbol) => Boolean(symbol));
}
function innermostSymbol(roots, line) {
  let found = null;
  let level = roots;
  let guard = 0;
  while (level.length > 0 && guard < 64) {
    guard++;
    const next = level.find((symbol) => line >= symbol.start && line <= symbol.end) ?? null;
    if (!next) {
      break;
    }
    found = next;
    level = next.children;
  }
  return found;
}
function accumulateSymbolHits(symbol) {
  let total = symbol.hits;
  for (const child of symbol.children) {
    total += accumulateSymbolHits(child);
  }
  symbol.hits = total;
  return total;
}
function dedupeHitLocations(locations) {
  const byKey = /* @__PURE__ */ new Map();
  for (const loc of locations) {
    const key = `${loc.path}:${loc.line}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...loc, queries: [...loc.queries] });
      continue;
    }
    for (const query of loc.queries) {
      if (!existing.queries.some((item) => item.toLowerCase() === query.toLowerCase())) {
        existing.queries.push(query);
      }
    }
  }
  return [...byKey.values()];
}
function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) {
    return "";
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function createFileSizeLabel(root) {
  const cache3 = /* @__PURE__ */ new Map();
  return (path) => {
    let bytes = cache3.get(path);
    if (bytes === void 0) {
      try {
        bytes = projectService.statFile(path, root).size;
      } catch {
        bytes = 0;
      }
      cache3.set(path, bytes);
    }
    const label = formatFileSize(bytes);
    return label ? `(${label.replace(" KB", "KB")})` : "";
  };
}
function countReportLines(text) {
  return text ? text.split("\n").length : 0;
}
function projectOfPath(path, root) {
  if (path.startsWith("@")) {
    const slash = path.indexOf("/");
    const name = slash > 0 ? path.slice(0, slash) : path;
    if (projectService.getAssociations(root).some((assoc) => `@${assoc.name}` === name)) {
      return { label: `\u5173\u8054\u9879\u76EE ${name}`, prefix: `${name}/` };
    }
  }
  return { label: "\u5F53\u524D\u9879\u76EE", prefix: "" };
}
function groupReportFilesByProject(files, root) {
  const groups = /* @__PURE__ */ new Map();
  for (const file of files) {
    const { label, prefix } = projectOfPath(file.path, root);
    const group = groups.get(label) ?? { label, prefix, files: [] };
    group.files.push(file);
    groups.set(label, group);
  }
  return [...groups.values()].sort(
    (a, b) => a.label === "\u5F53\u524D\u9879\u76EE" ? -1 : b.label === "\u5F53\u524D\u9879\u76EE" ? 1 : 0
  );
}
async function renderTieredReport(scan, split, rule, deps, localFacts, broadWords = [], _preferredOrder = [], dropNotes = [], tierResolver = resolveScanTier) {
  const fileCache = /* @__PURE__ */ new Map();
  const outlineCache = /* @__PURE__ */ new Map();
  const outlinePaths = scan.locations.map((loc) => loc.path);
  if (deps.expanded) {
    for (const point of deps.expanded.values()) {
      outlinePaths.push(point.path);
    }
  }
  await prepareOutlineTreeSitter(outlinePaths);
  const chainRule = rule.linesPerHit > 0 && split.detached && split.scattered.length === 0 ? tierResolver(scan.locations.length) : rule;
  let chainLines = [];
  if (scan.locations.length > 0 && (chainRule.tier === "A" || chainRule.tier === "B")) {
    try {
      const chains = await buildCallChains(
        deps.root,
        scan.usedQueries.slice(0, 5),
        deps.askParserInstall
      );
      chainLines = chains.lines;
    } catch (error) {
      debugLog.error("[\u5FEB\u901F\u626B\u63CF] \u8C03\u7528\u94FE\u89E3\u6790\u5931\u8D25\uFF0C\u4E0D\u5F71\u54CD\u626B\u63CF\u7ED3\u679C", error);
    }
  }
  const renderPass = (target, targetBroadWords, codeLevel, includeExpanded = false) => renderScanReportPass(
    target,
    includeExpanded ? deps : { ...deps, expanded: void 0 },
    localFacts,
    targetBroadWords,
    chainLines,
    codeLevel,
    fileCache,
    outlineCache,
    dropNotes
  );
  const fits = (text) => countReportLines(text) <= SCAN_REPORT_LINE_BUDGET && estimateTokens(text) <= MAX_REPORT_TOKENS;
  const hasExpanded = Boolean(deps.expanded && deps.expanded.size > 0);
  const normal = renderPass(scan, broadWords, 0);
  if (fits(normal) && !hasExpanded) {
    return { text: normal, usedFull: true, codeLevel: 0 };
  }
  let chosen;
  if (fits(normal)) {
    chosen = { text: normal, usedFull: true, codeLevel: 0 };
  } else {
    const capped = renderPass(scan, broadWords, 1);
    if (fits(capped)) {
      chosen = { text: capped, usedFull: false, codeLevel: 1 };
    } else {
      const thinned = renderPass(scan, broadWords, 2);
      chosen = fits(thinned) ? { text: thinned, usedFull: false, codeLevel: 2 } : { text: renderPass(scan, broadWords, 3), usedFull: false, codeLevel: 3 };
    }
  }
  if (!hasExpanded) {
    return chosen;
  }
  return {
    ...chosen,
    text: renderPass(scan, broadWords, chosen.codeLevel, true)
  };
}
function renderScanReportPass(scan, deps, localFacts, broadWords, chainLines, codeLevel, fileCache, outlineCache, dropNotes = []) {
  const fileSizeLabel = createFileSizeLabel(deps.root);
  const hits = dedupeHitLocations(scan.locations);
  const occurrencesByWord = /* @__PURE__ */ new Map();
  for (const loc of scan.locations) {
    for (const query of new Set(loc.queries.map((item) => item.toLowerCase()))) {
      occurrencesByWord.set(query, (occurrencesByWord.get(query) ?? 0) + 1);
    }
  }
  const linesByWord = /* @__PURE__ */ new Map();
  for (const hit of hits) {
    for (const query of new Set(hit.queries.map((item) => item.toLowerCase()))) {
      linesByWord.set(query, (linesByWord.get(query) ?? 0) + 1);
    }
  }
  const hasCounts = scan.perKeyword.length > 0;
  const keywordLabel = scan.usedQueries.length ? `\u5173\u952E\u8BCD\uFF08${scan.usedQueries.length} \u4E2A\uFF09\uFF1A${scan.usedQueries.map((keyword) => {
    if (!hasCounts) {
      return keyword;
    }
    const broad = broadWords.find((item) => item.keyword.toLowerCase() === keyword.toLowerCase());
    if (broad) {
      return `${keyword} ${broad.matches} \u5904\uFF08\u6CDB\u8BCD\uFF0C\u89C1\u5355\u72EC\u533A\u57DF\uFF09`;
    }
    const occurrences = occurrencesByWord.get(keyword.toLowerCase()) ?? 0;
    const lines = linesByWord.get(keyword.toLowerCase()) ?? 0;
    return lines !== occurrences ? `${keyword} ${occurrences} \u5904\uFF08${lines} \u884C\uFF09` : `${keyword} ${occurrences} \u5904`;
  }).join("\u3001")}` : "\u5173\u952E\u8BCD\uFF1A\u65E0\uFF08\u672C\u5730\u62C6\u8BCD\u672A\u4EA7\u51FA\uFF09";
  const externalCount = detectUnassociatedExternalProjects(deps.root).length;
  const externalNotice = externalCount > 0 ? `\u8BF7\u6CE8\u610F:\u7591\u4F3C\u6709 ${externalCount} \u4E2A\u672A\u5173\u8054\u7684\u5916\u90E8\u9879\u76EE\u53C2\u4E0E\u8C03\u7528` : "";
  const head = [
    "## \u626B\u63CF\u7ED3\u679C",
    externalNotice,
    keywordLabel,
    // 事实块自己带「版本仓库最新版：」标题，不再重复套「本地预检事实」前缀。
    localFacts ? truncate(localFacts, 600) : ""
  ].filter(Boolean).join("\n");
  const unhit = scan.perKeyword.filter((item) => item.matches === 0).map((item) => item.keyword);
  const filtered = renderFilteredSection(unhit, broadWords);
  const dropped = dropNotes.length ? ["", "## \u5DF2\u5220\u9664\u5173\u952E\u8BCD", ...dropNotes.map((note) => `- ${note.word}\uFF1A${note.reason}`)] : [];
  const tail = [
    ...dropped,
    ...filtered,
    ...chainLines.length > 0 ? ["", "## \u8C03\u7528\u5173\u7CFB", ...chainLines] : []
  ];
  if (hits.length === 0) {
    return [
      head,
      scan.locations.length === 0 && broadWords.length > 0 ? "\u7CBE\u51C6\u8BCD 0 \u5904\u3002" : "\u672C\u5730\u6309\u4E0A\u8FF0\u5173\u952E\u8BCD\u65E0\u547D\u4E2D\uFF0C\u8BF7\u6362\u5173\u952E\u8BCD\u3002",
      ...tail
    ].join("\n").trim();
  }
  const total = hits.length;
  const expand = deps.expand ?? "auto";
  const contextLines = codeLevel === 0 ? Math.max(1, Math.min(3, deps.contextLines ?? 1)) : codeLevel === 1 ? Math.floor((MAX_EXCERPT_LINES - 1) / 2) : 0;
  const expandNotice = expand === "context" && codeLevel === 1 ? `\uFF08\u547D\u4E2D ${total} \u5904\uFF0C\u8D85\u51FA\u9884\u7B97\uFF0C\u6BCF\u5904\u5DF2\u538B\u7F29\u5230 ${MAX_EXCERPT_LINES} \u884C\uFF1B\u9700\u8981\u6574\u6BB5\u8BF7\u6309\u884C\u53F7\u8BFB\u6587\u4EF6\uFF09` : expand === "context" && codeLevel === 2 ? `\uFF08\u547D\u4E2D ${total} \u5904\uFF0C\u4ECD\u8D85\u51FA\u9884\u7B97\uFF0C\u5DF2\u6536\u7D27\u4E3A\u6BCF\u5904\u53EA\u7ED9\u547D\u4E2D\u884C\uFF1B\u9700\u8981\u6574\u6BB5\u8BF7\u6309\u884C\u53F7\u8BFB\u6587\u4EF6\uFF09` : expand === "context" && codeLevel === 3 ? `\uFF08\u547D\u4E2D ${total} \u5904\uFF0C\u4ECD\u8D85\u51FA\u9884\u7B97\uFF0C\u53EA\u7ED9\u884C\u53F7\uFF1B\u9700\u8981\u6574\u6BB5\u8BF7\u6309\u884C\u53F7\u8BFB\u6587\u4EF6\uFF09` : "";
  const byPath = /* @__PURE__ */ new Map();
  for (const hit of hits) {
    const list = byPath.get(hit.path);
    if (list) {
      list.push(hit);
    } else {
      byPath.set(hit.path, [hit]);
    }
  }
  const files = [];
  for (const [path, pathHits] of byPath) {
    const ordered = [...pathHits].sort((a, b) => a.line - b.line);
    const groups = [];
    let roots = [];
    {
      const cached = outlineCache.get(path);
      if (cached !== void 0) {
        roots = cached;
      } else {
        try {
          const file = projectService.readFile(path, deps.root);
          roots = parseOutlineSymbols(file.path, file.content, deps.drillMinLines);
        } catch {
          roots = [];
        }
        outlineCache.set(path, roots);
      }
      if (roots.length > 0) {
        for (const hit of ordered) {
          const symbol = innermostSymbol(roots, hit.line);
          if (symbol) {
            symbol.hits += 1;
          }
        }
        for (const root of roots) {
          accumulateSymbolHits(root);
        }
        const byAnchor = /* @__PURE__ */ new Map();
        const fileLevel = [];
        for (const hit of ordered) {
          const anchor = innermostSymbol(roots, hit.line);
          if (!anchor) {
            fileLevel.push(hit);
            continue;
          }
          const list = byAnchor.get(anchor);
          if (list) {
            list.push(hit);
          } else {
            byAnchor.set(anchor, [hit]);
          }
        }
        const anchorGroups = [...byAnchor.entries()].map(([anchor, groupHits]) => ({ anchor, hits: groupHits, overflow: false })).sort((a, b) => (a.anchor?.start ?? 0) - (b.anchor?.start ?? 0));
        groups.push(...anchorGroups);
        if (fileLevel.length > 0) {
          groups.push({ anchor: null, hits: fileLevel, overflow: false });
        }
      }
    }
    if (groups.length === 0) {
      groups.push({ anchor: null, hits: ordered, overflow: false });
    }
    files.push({ path, hits: ordered, groups, roots });
  }
  const skeletonGroups = [];
  for (const file of files) {
    for (const group of file.groups) {
      if (group.anchor) {
        skeletonGroups.push({ file, group });
      }
    }
  }
  if (skeletonGroups.length > MAX_REPORT_SKELETON_GROUPS) {
    skeletonGroups.sort(
      (a, b) => (a.group.anchor?.hits ?? 0) - (b.group.anchor?.hits ?? 0) || a.file.path.localeCompare(b.file.path) || (a.group.anchor?.start ?? 0) - (b.group.anchor?.start ?? 0)
    );
    const overflowGroups = new Set(
      skeletonGroups.slice(0, skeletonGroups.length - MAX_REPORT_SKELETON_GROUPS).map((item) => item.group)
    );
    for (const file of files) {
      const removed = file.groups.filter((group) => overflowGroups.has(group));
      if (removed.length === 0) {
        continue;
      }
      file.groups = file.groups.filter((group) => !overflowGroups.has(group));
      const merged = removed.flatMap((group) => group.hits);
      const fileLevel = file.groups.find((group) => group.anchor === null);
      if (fileLevel) {
        fileLevel.hits.push(...merged);
        fileLevel.overflow = true;
      } else {
        file.groups.push({ anchor: null, hits: merged, overflow: true });
      }
    }
  }
  for (const file of files) {
    for (const group of file.groups) {
      group.hits.sort((a, b) => a.line - b.line);
    }
  }
  const codeLinesOf = (path) => {
    const cached = fileCache.get(path);
    if (cached) {
      return cached;
    }
    let contentLines = [];
    try {
      contentLines = splitFileLines(projectService.readFile(path, deps.root).content);
    } catch {
      contentLines = [];
    }
    fileCache.set(path, contentLines);
    return contentLines;
  };
  const shouldShowCode = (file, group, keywordHits) => {
    if (codeLevel >= 3 || group.overflow) {
      return false;
    }
    if (expand === "hit") {
      return false;
    }
    if (expand === "context") {
      return true;
    }
    if (keywordHits === 1) {
      return true;
    }
    if (codeLevel >= 2) {
      if (total < 50) {
        return file.hits.length <= 2;
      }
      if (total < 200) {
        return keywordHits <= 1;
      }
      return group.hits.length <= 1;
    }
    if (total < 50) {
      return file.hits.length <= 5;
    }
    if (total < 200) {
      return keywordHits <= 2;
    }
    return group.hits.length <= 2;
  };
  const reportLines = expandNotice ? [head, expandNotice, ""] : [head, ""];
  const renderFileEntry = (file, indent, out) => {
    const pad = "  ".repeat(indent);
    const pathLabel = file.path;
    const size = fileSizeLabel(file.path).replace(/^\((.*)\)$/, "$1");
    out.push(
      `${pad}${pathLabel}${size ? ` (${size} \xB7 ${file.hits.length} \u884C)` : ` (${file.hits.length} \u884C)`}`
    );
    const printedCode = /* @__PURE__ */ new Set();
    const expandedEmitted = /* @__PURE__ */ new Set();
    const contentLines = codeLinesOf(file.path);
    const anchorGroups = /* @__PURE__ */ new Map();
    const fileGroups = [];
    for (const group of file.groups) {
      if (group.anchor) {
        anchorGroups.set(group.anchor, group);
      } else {
        fileGroups.push(group);
      }
    }
    const renderGroupHits = (group, symbolIndent, hitIndent) => {
      const hitPad = "  ".repeat(hitIndent);
      const rangeStart = Math.max(1, group.anchor ? group.anchor.start : 1);
      const rangeEnd = Math.max(
        rangeStart,
        group.anchor ? Math.min(contentLines.length || group.anchor.end, group.anchor.end) : contentLines.length
      );
      const used = /* @__PURE__ */ new Set();
      const emitExpanded = (keyword, hit, expanded) => {
        const key = `${hit.path}:${hit.line}`;
        out.push(`${hitPad}${keyword}: L${hit.line}`);
        if (expandedEmitted.has(key)) {
          return;
        }
        expandedEmitted.add(key);
        const start = Math.max(1, rangeStart, expanded.start);
        const end = Math.min(contentLines.length || rangeEnd, rangeEnd, expanded.end);
        for (let line = start; line <= end; line += 1) {
          printedCode.add(line);
        }
      };
      const emit = (keyword, matched, showCode) => {
        if (matched.length === 0) {
          return;
        }
        const normal = [];
        for (const hit of matched) {
          used.add(hit);
          const expanded = deps.expanded?.get(`${hit.path}:${hit.line}`);
          if (expanded) {
            emitExpanded(keyword, hit, expanded);
          } else {
            normal.push(hit);
          }
        }
        if (normal.length === 0) {
          return;
        }
        if (!showCode) {
          out.push(`${hitPad}${keyword}: ${formatLineRanges(normal.map((hit) => hit.line))}`);
          return;
        }
        if (expand === "context") {
          const windows = [];
          for (const hit of [...normal].sort((a, b) => a.line - b.line)) {
            const start = Math.max(rangeStart, hit.line - contextLines);
            const end = Math.min(rangeEnd, Math.max(hit.line, hit.line + contextLines));
            const last = windows[windows.length - 1];
            if (last && start <= last.end + 1) {
              last.end = Math.max(last.end, end);
              last.hits.push(hit.line);
              last.queries.push(...hit.queries);
            } else {
              windows.push({ start, end, hits: [hit.line], queries: [...hit.queries] });
            }
          }
          for (const window of windows) {
            const queries = [...new Set(window.queries)];
            out.push(`${hitPad}${keyword}: ${formatLineRanges(window.hits)}`);
            for (let line = window.start; line <= window.end; line += 1) {
              if (printedCode.has(line)) {
                continue;
              }
              printedCode.add(line);
              const rawLine = contentLines[line - 1] ?? "";
              const codeLine = rawLine.trim() ? clipLine(rawLine, MAX_RAW_LINE_CHARS, queries, true) : "";
              out.push(`${hitPad}  ${line}${codeLine ? ` | ${codeLine}` : ""}`);
            }
          }
          return;
        }
        for (const hit of normal) {
          const raw = contentLines[hit.line - 1] ?? "";
          const code = raw.trim() ? clipLine(raw, MAX_RAW_LINE_CHARS, hit.queries, true) : "";
          if (!code || printedCode.has(hit.line)) {
            out.push(`${hitPad}${keyword}: L${hit.line}`);
            continue;
          }
          printedCode.add(hit.line);
          out.push(`${hitPad}${keyword}: L${hit.line} | ${code}`);
        }
      };
      for (const keyword of scan.usedQueries) {
        const matched = group.hits.filter(
          (hit) => hit.queries.some((query) => query.toLowerCase() === keyword.toLowerCase())
        );
        emit(keyword, matched, shouldShowCode(file, group, matched.length));
      }
      const rest = group.hits.filter((hit) => !used.has(hit));
      emit("\u5176\u4ED6", rest, shouldShowCode(file, group, rest.length));
    };
    const subtreeHasGroup = /* @__PURE__ */ new Map();
    const hasGroupBelow = (node) => {
      const cached = subtreeHasGroup.get(node);
      if (cached !== void 0) {
        return cached;
      }
      let value = anchorGroups.has(node);
      if (!value) {
        for (const child of node.children) {
          if (hasGroupBelow(child)) {
            value = true;
            break;
          }
        }
      }
      subtreeHasGroup.set(node, value);
      return value;
    };
    const renderSymbolNode = (node, depth) => {
      if (!hasGroupBelow(node)) {
        return;
      }
      out.push(`${"  ".repeat(depth)}${node.name} [${node.start},${node.end}]`);
      const group = anchorGroups.get(node);
      if (group) {
        renderGroupHits(group, depth, depth + 1);
      }
      for (const child of [...node.children].sort((a, b) => a.start - b.start)) {
        renderSymbolNode(child, depth + 1);
      }
    };
    for (const root of [...file.roots].sort((a, b) => a.start - b.start)) {
      renderSymbolNode(root, indent + 1);
    }
    const hideSingleFileGroupLabel = file.groups.length === 1 && fileGroups.length === 1;
    for (const group of fileGroups) {
      const groupIndent = indent + 1;
      if (hideSingleFileGroupLabel) {
        renderGroupHits(group, groupIndent, groupIndent);
      } else if (group.overflow) {
        out.push(`${"  ".repeat(groupIndent)}\u5176\u4ED6\uFF08${group.hits.length} \u884C\uFF09`);
        renderGroupHits(group, groupIndent, groupIndent + 1);
      } else if (file.roots.length > 0) {
        out.push(`${"  ".repeat(groupIndent)}\uFF08\u6587\u4EF6\u7EA7\uFF09`);
        renderGroupHits(group, groupIndent, groupIndent + 1);
      } else {
        renderGroupHits(group, groupIndent, groupIndent);
      }
    }
  };
  const projectGroups = groupReportFilesByProject(files, deps.root);
  const tree = [];
  for (const projectGroup of projectGroups) {
    if (projectGroups.length > 1 || projectGroup.label !== "\u5F53\u524D\u9879\u76EE") {
      tree.push(`### ${projectGroup.label}`);
    }
    for (const file of [...projectGroup.files].sort((a, b) => a.path.localeCompare(b.path))) {
      renderFileEntry(file, 0, tree);
    }
  }
  const expandedSection = [];
  if (deps.expanded && deps.expanded.size > 0) {
    const points = [...deps.expanded.values()].sort(
      (a, b) => a.path.localeCompare(b.path) || a.start - b.start || a.line - b.line
    );
    const merged = [];
    for (const point of points) {
      const contentLines = codeLinesOf(point.path);
      const start = Math.max(1, point.start);
      const end = Math.min(contentLines.length || point.end, point.end);
      if (end < start) {
        continue;
      }
      const last = merged[merged.length - 1];
      if (last && last.path === point.path && start <= last.end + 1) {
        last.end = Math.max(last.end, end);
        for (const keyword of point.keywords) {
          if (!last.keywords.includes(keyword)) {
            last.keywords.push(keyword);
          }
        }
      } else {
        merged.push({ path: point.path, start, end, keywords: [...point.keywords] });
      }
    }
    expandedSection.push("", "## \u6269\u5C55\u547D\u4E2D\u70B9");
    for (const segment of merged) {
      const contentLines = codeLinesOf(segment.path);
      const keywordLabel2 = segment.keywords.length > 0 ? `  \u5173\u952E\u8BCD\uFF1A${segment.keywords.join("\u3001")}` : "";
      expandedSection.push(`${segment.path}${keywordLabel2}`);
      for (let line = segment.start; line <= segment.end; line += 1) {
        const rawLine = contentLines[line - 1] ?? "";
        expandedSection.push(`  ${line}${rawLine.trim() ? ` | ${rawLine}` : ""}`);
      }
    }
  }
  reportLines.push(...tree, ...expandedSection, ...tail);
  return reportLines.join("\n").trim();
}
async function buildKeywordScan(request) {
  const keywords = [
    ...new Set(
      request.keywords.map((item) => item.trim()).filter((item) => item.length > 0)
    )
  ].slice(0, MAX_SCAN_KEYWORDS);
  const emptyRule = SCAN_TIER_RULES.D;
  if (keywords.length === 0) {
    return { content: "", hitCount: 0, fileCount: 0, tier: emptyRule, tokens: 0 };
  }
  const scan = localRetrieve(
    request.root,
    { primary: keywords, secondary: [] },
    void 0,
    request.scope ?? "",
    { regex: request.regex === true, caseSensitive: request.caseSensitive === true }
  );
  if (scan.locations.length === 0) {
    return { content: "", hitCount: 0, fileCount: 0, tier: emptyRule, tokens: 0 };
  }
  const filtered = filterBroadWordHits(scan);
  const tierScan = filtered.scan;
  const split = splitHitsByDistribution(tierScan.locations);
  const expandCount = split.detached ? split.scattered.length : tierScan.locations.length;
  const rule = expandCount === 0 ? SCAN_TIER_RULES.D : resolveScanTier(expandCount);
  const content = truncate(
    (await renderTieredReport(
      tierScan,
      split,
      rule,
      {
        root: request.root,
        drillMinLines: DEFAULT_DRILL_MIN_LINES2,
        askParserInstall: request.askParserInstall,
        expand: request.expand,
        contextLines: request.contextLines
      },
      void 0,
      filtered.broadWords
    )).text,
    6e4
  );
  return {
    content,
    // 与报告里列出的行数保持同一口径：同一行命中最多次也只算一行。
    hitCount: new Set(scan.locations.map((item) => `${item.path}:${item.line}`)).size,
    fileCount: scan.fileCount,
    tier: rule,
    tokens: estimateTokens(content)
  };
}
async function renderLocateReport(root, keywords, locations) {
  const seen = /* @__PURE__ */ new Set();
  const hits = [];
  for (const loc of locations) {
    const key = `${loc.path}:${loc.line}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    hits.push({ path: loc.path, line: loc.line, queries: [...loc.queries ?? []], score: 0 });
  }
  if (hits.length === 0) {
    return "";
  }
  const scan = {
    locations: hits,
    perKeyword: [],
    fileCount: new Set(hits.map((loc) => loc.path)).size,
    totalMatches: hits.length,
    truncated: false,
    usedQueries: keywords
  };
  const split = splitHitsByDistribution(scan.locations);
  const expandCount = split.detached && split.scattered.length > 0 ? split.scattered.length : scan.locations.length;
  return truncate(
    (await renderTieredReport(
      scan,
      split,
      resolveLocateTier(expandCount),
      {
        root,
        drillMinLines: DEFAULT_DRILL_MIN_LINES2
      },
      void 0,
      void 0,
      void 0,
      [],
      resolveLocateTier
    )).text,
    6e4
  );
}
export {
  buildKeywordScan,
  configureOutlineTreeSitter,
  expandRangesToWholeSymbols,
  projectService,
  renderLocateReport
};
