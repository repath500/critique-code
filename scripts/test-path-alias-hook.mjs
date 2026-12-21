import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs']

function resolveFilePath(basePath) {
  if (fs.existsSync(basePath)) {
    const stat = fs.statSync(basePath)
    if (stat.isFile()) return pathToFileURL(basePath).href
    if (stat.isDirectory()) {
      for (const ext of EXTENSIONS) {
        const index = path.join(basePath, `index${ext}`)
        if (fs.existsSync(index)) return pathToFileURL(index).href
      }
    }
  }

  for (const ext of EXTENSIONS) {
    const withExt = `${basePath}${ext}`
    if (fs.existsSync(withExt)) return pathToFileURL(withExt).href
  }

  return null
}

function resolveSpecifierToFile(specifier, parentURL) {
  let basePath = null

  if (specifier.startsWith('@/')) {
    basePath = path.join(root, specifier.slice(2))
    const direct = resolveFilePath(basePath)
    if (direct) return direct

    // Keep the native test runner aligned with the compatibility aliases in
    // tsconfig after the legacy surface relocation. Active modules can still
    // import shared legacy primitives through their stable public specifiers.
    for (const topLevel of ['lib', 'components']) {
      const prefix = path.join(root, topLevel) + path.sep
      if (basePath.startsWith(prefix)) {
        const legacyPath = path.join(root, topLevel, '_legacy', basePath.slice(prefix.length))
        const legacy = resolveFilePath(legacyPath)
        if (legacy) return legacy
      }
    }
  } else if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(fileURLToPath(parentURL)), specifier)
  }

  if (!basePath) return null
  return resolveFilePath(basePath)
}

/** Resolve `@/` and extensionless TypeScript imports for Node's native test runner. */
export async function resolve(specifier, context, nextResolve) {
  // Next bundles `server-only` as a virtual package, but the native Node test
  // runner does not see that bundler alias. Treat it as a marker in tests so
  // server-side persistence adapters can be exercised against a test database.
  if (specifier === 'server-only') {
    return { url: 'data:text/javascript,export default undefined', shortCircuit: true }
  }
  const mapped = resolveSpecifierToFile(specifier, context.parentURL)
  if (mapped) return nextResolve(mapped, context)
  return nextResolve(specifier, context)
}
