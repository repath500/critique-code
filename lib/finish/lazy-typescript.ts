import { createRequire } from 'node:module'
import type TS from 'typescript'

let loaded: typeof TS | undefined

/**
 * The TypeScript compiler is ~9 MB of JavaScript and costs ~90 ms to evaluate.
 * Only structured edits and repository intelligence need it, so it loads on
 * first use instead of when the CLI starts.
 */
export function loadTypeScript(): typeof TS {
  loaded ??= createRequire(import.meta.url)('typescript') as typeof TS
  return loaded
}
