#!/usr/bin/env node

const silent =
  process.env.CI === 'true'
  || process.env.npm_config_loglevel === 'silent'
  || process.env.npm_config_loglevel === 'error'

if (silent) process.exit(0)

process.stderr.write(`
CritiqueCode installed. Binary: critique-code

  cd into a git repo, then:

  critique-code login     connect Critique Inference in the browser (no key paste)
  critique-code           terminal author session
  critique-code web       local browser UI on 127.0.0.1
  critique-code help      commands, /review /repair /ship, voice

  Voice needs the ffmpeg-static install script:
  npm install -g @critiquedotsh/harness --allow-scripts=ffmpeg-static

Docs: https://critique.sh/docs/platform/critique-code

`)
