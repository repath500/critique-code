# CritiqueCode

CritiqueCode is an open-source coding agent that implements a change, then has to survive an independent review and verified-repair loop before it can call the work done.

The author can write code and request checks. It cannot promote its own output to evidence. The controller captures the working-tree change, runs separate review, and records what was checked, what failed, and what remains uncertain.

```bash
npm install --global @critiquedotsh/harness
cd /path/to/your-project
critique-code login
critique-code
```

The published package remains [`@critiquedotsh/harness`](https://www.npmjs.com/package/@critiquedotsh/harness), with the `critique-code` binary. It is not the Critique CLI sidecar (`@critiquedotsh/cli`, binary `critique`).

## What is open here

- the interactive author agent
- local terminal and browser sessions
- the controller-owned review and repair loop
- change-capsule, evidence, preflight, and repository-intelligence code
- the protocol schemas shared by the harness

Critique Inference is a hosted model route, but it is optional. CritiqueCode also supports provider keys configured locally.

## Build from source

Requirements: Node.js 22.19 or newer for live Pi sessions (Node 20.19 runs `help` and `capabilities`), and pnpm 10.

```bash
pnpm install
pnpm build
node packages/critique-code/dist/cli.js help
pnpm test
pnpm test:package
```

For package-level usage and the full command reference, see [the harness README](packages/critique-code/README.md) and [CritiqueCode docs](https://critique.sh/docs/platform/critique-code).

## Repository layout

- `packages/critique-code` — package entrypoint, build, install, and smoke test
- `packages/critique-protocol` — public controller and evidence schemas
- `lib/finish` — author, review, repair, evidence, and repository-intelligence implementation
- `lib/change-capsule` — working-tree capture and redaction
- `lib/inference` and `lib/models` — local model routing metadata

## Contributing

Issues and pull requests are welcome. Keep changes small, include a test or reproducible check, and never commit API keys, model transcripts, customer data, or private repository contents.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

MIT
