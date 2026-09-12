import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

register('./test-path-alias-hook.mjs', pathToFileURL(`${import.meta.dirname}/`))
