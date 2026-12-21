import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, mkdir, readFile, rmdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type {
  CheckExecutionStatus,
  CheckResourceEnvelope,
  CheckRunnerAttestation,
} from '@critique/protocol'

const execFileAsync = promisify(execFile)
const CGROUP_FS = '/sys/fs/cgroup'

export type ResourceGovernorKind = 'portable_watchdog' | 'cgroup_v2'

export type ResourceGovernorAttestation = {
  isolation: Extract<CheckRunnerAttestation['isolation'], 'process' | 'cgroup_v2'>
  resources: Pick<CheckRunnerAttestation['resources'], 'cpu_time' | 'memory' | 'process_count' | 'open_files'>
}

/** A real Seam: Linux cgroup v2 and portable process-tree watchdogs are not equivalent. */
export interface ResourceGovernor {
  readonly kind: ResourceGovernorKind
  attestation(): ResourceGovernorAttestation
  attach?(pid: number, resources: CheckResourceEnvelope): Promise<void>
  inspect(rootPid: number, resources: CheckResourceEnvelope): Promise<CheckExecutionStatus | undefined>
  dispose?(): Promise<void>
}

type ProcessRecord = {
  pid: number
  ppid: number
  rssBytes: number
  cpuTimeMs: number
}

function parseCpuTimeToMs(value: string): number {
  const trimmed = value.trim()
  const withDays = trimmed.match(/^(\d+)-(\d+):(\d+):(\d+(?:\.\d+)?)$/)
  if (withDays) {
    return ((Number(withDays[1]) * 86_400) + (Number(withDays[2]) * 3_600) + (Number(withDays[3]) * 60) + Number(withDays[4])) * 1_000
  }
  const hms = trimmed.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/)
  if (hms) return ((Number(hms[1]) * 3_600) + (Number(hms[2]) * 60) + Number(hms[3])) * 1_000
  const minutesSeconds = trimmed.match(/^(\d+):(\d+(?:\.\d+)?)$/)
  if (minutesSeconds) return (Number(minutesSeconds[1]) * 60 + Number(minutesSeconds[2])) * 1_000
  const seconds = Number(trimmed)
  return Number.isFinite(seconds) ? seconds * 1_000 : 0
}

function verdictFor(sample: { processCount: number; rssBytes: number; cpuTimeMs: number }, resources: CheckResourceEnvelope): CheckExecutionStatus | undefined {
  if (sample.processCount > resources.process_limit) return 'process_limit'
  if (sample.rssBytes > resources.memory_mb * 1024 * 1024) return 'memory_limit'
  if (sample.cpuTimeMs > resources.cpu_time_ms) return 'cpu_limit'
  return undefined
}

async function listProcessRecords(): Promise<ProcessRecord[]> {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,rss=,time='], {
    encoding: 'utf8',
    timeout: 2_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  const records: ProcessRecord[] = []
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/)
    if (!match) continue
    records.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssBytes: Number(match[3]) * 1024,
      cpuTimeMs: parseCpuTimeToMs(match[4]),
    })
  }
  return records
}

function treeFor(rootPid: number, records: readonly ProcessRecord[]): ProcessRecord[] {
  const byParent = new Map<number, ProcessRecord[]>()
  for (const record of records) {
    const siblings = byParent.get(record.ppid)
    if (siblings) siblings.push(record)
    else byParent.set(record.ppid, [record])
  }
  const root = records.find((record) => record.pid === rootPid)
  if (!root) return []
  const tree = [root]
  const queue = [rootPid]
  const seen = new Set<number>([rootPid])
  while (queue.length > 0) {
    const pid = queue.shift()!
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child.pid)) continue
      seen.add(child.pid)
      tree.push(child)
      queue.push(child.pid)
    }
  }
  return tree
}

export type ProcessTableRecord = ProcessRecord

/**
 * Single-flight, short-window cache of the host process table. N governed
 * checks sampling concurrently share one `ps` spawn per window instead of
 * spawning N. A snapshot is never older than `window_ms`.
 */
export class ProcessTableSampler {
  readonly #windowMs: number
  readonly #list: () => Promise<ProcessRecord[]>
  readonly #now: () => number
  #cached?: { at: number; records: ProcessRecord[] }
  #inFlight?: Promise<ProcessRecord[]>
  #spawns = 0

  constructor(options: { window_ms?: number; list?: () => Promise<ProcessRecord[]>; now?: () => number } = {}) {
    this.#windowMs = Math.max(0, Math.min(options.window_ms ?? 50, 1_000))
    this.#list = options.list ?? listProcessRecords
    this.#now = options.now ?? Date.now
  }

  /** Number of underlying process-table listings performed. */
  get spawns(): number { return this.#spawns }

  async snapshot(): Promise<ProcessRecord[]> {
    if (this.#cached && this.#now() - this.#cached.at < this.#windowMs) return this.#cached.records
    if (this.#inFlight) return this.#inFlight
    this.#spawns += 1
    const pending = this.#list().then((records) => {
      this.#cached = { at: this.#now(), records }
      return records
    }).finally(() => {
      if (this.#inFlight === pending) this.#inFlight = undefined
    })
    this.#inFlight = pending
    return pending
  }
}

const sharedProcessTableSampler = new ProcessTableSampler()

async function sampleProcessTree(
  rootPid: number,
  sampler: ProcessTableSampler = sharedProcessTableSampler,
): Promise<{ processCount: number; rssBytes: number; cpuTimeMs: number } | undefined> {
  try {
    const tree = treeFor(rootPid, await sampler.snapshot())
    if (tree.length === 0) return undefined
    return {
      processCount: tree.length,
      rssBytes: tree.reduce((sum, record) => sum + record.rssBytes, 0),
      cpuTimeMs: tree.reduce((sum, record) => sum + record.cpuTimeMs, 0),
    }
  } catch {
    return undefined
  }
}

/**
 * Portable Adapter. It samples the process tree and kills on envelope breach.
 * Sampling can miss a burst, so attestation stays best-effort rather than
 * claiming kernel rlimit or cgroup equivalence.
 */
export class PortableWatchdogResourceGovernor implements ResourceGovernor {
  readonly kind = 'portable_watchdog' as const
  readonly #sampler: ProcessTableSampler

  constructor(options: { sampler?: ProcessTableSampler } = {}) {
    this.#sampler = options.sampler ?? sharedProcessTableSampler
  }

  attestation(): ResourceGovernorAttestation {
    return {
      isolation: 'process',
      resources: {
        cpu_time: 'best_effort',
        memory: 'best_effort',
        process_count: 'best_effort',
        open_files: 'unsupported',
      },
    }
  }

  async inspect(rootPid: number, resources: CheckResourceEnvelope): Promise<CheckExecutionStatus | undefined> {
    const sample = await sampleProcessTree(rootPid, this.#sampler)
    if (!sample) return undefined
    return verdictFor(sample, resources)
  }
}

async function readSelfCgroupDirectory(): Promise<string | undefined> {
  try {
    await readFile(join(CGROUP_FS, 'cgroup.controllers'), 'utf8')
    const self = await readFile('/proc/self/cgroup', 'utf8')
    const line = self.split('\n').find((entry) => entry.startsWith('0::'))
    if (!line) return CGROUP_FS
    const relative = line.slice(3).trim()
    if (!relative || relative === '/') return CGROUP_FS
    return join(CGROUP_FS, relative.replace(/^\//, ''))
  } catch {
    return undefined
  }
}

async function readCgroupValue(directory: string, file: string): Promise<string | undefined> {
  try {
    return (await readFile(join(directory, file), 'utf8')).trim()
  } catch {
    return undefined
  }
}

/**
 * Linux cgroup v2 Adapter. Memory and process caps are kernel-enforced when
 * the controller files are writable. CPU time still uses cgroup accounting
 * plus a kill, which is stronger than process-tree sampling but still not a
 * hard rlimit.
 */
export class LinuxCgroupV2ResourceGovernor implements ResourceGovernor {
  readonly kind = 'cgroup_v2' as const
  readonly #directory: string
  readonly #parent: string

  constructor(directory: string, parent: string) {
    this.#directory = directory
    this.#parent = parent
  }

  static async tryCreate(): Promise<LinuxCgroupV2ResourceGovernor | undefined> {
    const parent = await readSelfCgroupDirectory()
    if (!parent) return undefined
    const directory = join(parent, `critique-check-${randomUUID().slice(0, 8)}`)
    try {
      await mkdir(directory)
      await access(join(directory, 'memory.max'))
      await access(join(directory, 'pids.max'))
      await access(join(directory, 'cpu.stat'))
      return new LinuxCgroupV2ResourceGovernor(directory, parent)
    } catch {
      await rmdir(directory).catch(() => undefined)
      return undefined
    }
  }

  attestation(): ResourceGovernorAttestation {
    return {
      isolation: 'cgroup_v2',
      resources: {
        cpu_time: 'enforced',
        memory: 'enforced',
        process_count: 'enforced',
        open_files: 'unsupported',
      },
    }
  }

  async attach(pid: number, resources: CheckResourceEnvelope): Promise<void> {
    await writeFile(join(this.#directory, 'memory.max'), String(resources.memory_mb * 1024 * 1024))
    await writeFile(join(this.#directory, 'pids.max'), String(resources.process_limit))
    await writeFile(join(this.#directory, 'memory.swap.max'), '0').catch(() => undefined)
    await writeFile(join(this.#directory, 'cgroup.procs'), `${pid}\n`)
  }

  async inspect(rootPid: number, resources: CheckResourceEnvelope): Promise<CheckExecutionStatus | undefined> {
    const [events, pidsText, memoryText, cpuStat] = await Promise.all([
      readCgroupValue(this.#directory, 'memory.events'),
      readCgroupValue(this.#directory, 'pids.current'),
      readCgroupValue(this.#directory, 'memory.current'),
      readCgroupValue(this.#directory, 'cpu.stat'),
    ])
    if (events && /(?:^|\n)oom_kill\s+[1-9]/.test(events)) return 'memory_limit'
    const pids = Number(pidsText)
    const memory = Number(memoryText)
    const usage = Number(cpuStat?.match(/^usage_usec\s+(\d+)/m)?.[1])
    const sample = {
      processCount: Number.isFinite(pids) ? pids : 0,
      rssBytes: Number.isFinite(memory) ? memory : 0,
      cpuTimeMs: Number.isFinite(usage) ? usage / 1_000 : 0,
    }
    const fromCgroup = verdictFor(sample, resources)
    if (fromCgroup) return fromCgroup
    // The cgroup holds the whole process tree, so when its accounting is
    // readable and populated a `ps` walk adds nothing but a spawn per tick.
    // Fall back to the portable watchdog only when the cgroup cannot be read
    // or the process never landed in it.
    const authoritative = pidsText !== undefined && memoryText !== undefined && cpuStat !== undefined
      && Number.isFinite(pids) && pids > 0 && Number.isFinite(memory) && Number.isFinite(usage)
    if (authoritative) return undefined
    return new PortableWatchdogResourceGovernor().inspect(rootPid, resources)
  }

  async dispose(): Promise<void> {
    const leftover = await readCgroupValue(this.#directory, 'cgroup.procs')
    if (leftover) {
      for (const pid of leftover.split('\n').map((value) => value.trim()).filter(Boolean)) {
        await writeFile(join(this.#parent, 'cgroup.procs'), `${pid}\n`).catch(() => undefined)
      }
    }
    await rmdir(this.#directory).catch(() => undefined)
  }
}

/** Selects the strongest Resource Governor the host can actually run. */
export async function createResourceGovernor(): Promise<ResourceGovernor> {
  if (process.platform !== 'linux') return new PortableWatchdogResourceGovernor()
  return await LinuxCgroupV2ResourceGovernor.tryCreate() ?? new PortableWatchdogResourceGovernor()
}
