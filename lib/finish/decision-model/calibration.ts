const EPSILON = 1e-9

function clampProbability(value: number): number {
  return Math.min(1 - EPSILON, Math.max(EPSILON, value))
}

function logit(probability: number): number {
  const clamped = clampProbability(probability)
  return Math.log(clamped / (1 - clamped))
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value))
  const exp = Math.exp(value)
  return exp / (1 + exp)
}

// ---------------------------------------------------------------------------
// Confidence semantics. Providers report different things under one word.
// ---------------------------------------------------------------------------

/** D3-Ultra style: 1 - H(p)/log(K). For (0.8, 0.2) this is about 0.2781. */
export function normalizedEntropyConfidence(probabilities: readonly number[]): number {
  const count = probabilities.length
  if (count <= 1) return 1
  let entropy = 0
  for (const probability of probabilities) {
    if (probability > 0) entropy -= probability * Math.log(probability)
  }
  return Math.min(1, Math.max(0, 1 - entropy / Math.log(count)))
}

/** Gemini Decision 2 style for choice and yes/no: the winning (larger) probability. For (0.8, 0.2) this is 0.8. */
export function winningProbabilityConfidence(probabilities: readonly number[]): number {
  return probabilities.length === 0 ? 0 : Math.max(...probabilities)
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export function brierScore(probabilities: readonly number[], labels: ReadonlyArray<0 | 1 | boolean>): number {
  assertParallel(probabilities.length, labels.length)
  if (probabilities.length === 0) return 0
  let total = 0
  for (let index = 0; index < probabilities.length; index += 1) {
    const error = probabilities[index]! - Number(labels[index])
    total += error * error
  }
  return total / probabilities.length
}

export function logLoss(probabilities: readonly number[], labels: ReadonlyArray<0 | 1 | boolean>): number {
  assertParallel(probabilities.length, labels.length)
  if (probabilities.length === 0) return 0
  let total = 0
  for (let index = 0; index < probabilities.length; index += 1) {
    const probability = clampProbability(probabilities[index]!)
    total -= Number(labels[index]) ? Math.log(probability) : Math.log(1 - probability)
  }
  return total / probabilities.length
}

/** Equal-width-bin expected calibration error of positive-class probabilities. */
export function expectedCalibrationError(
  probabilities: readonly number[],
  labels: ReadonlyArray<0 | 1 | boolean>,
  bins = 10,
): number {
  assertParallel(probabilities.length, labels.length)
  if (probabilities.length === 0) return 0
  const sums = Array.from({ length: bins }, () => ({ count: 0, probability: 0, positive: 0 }))
  for (let index = 0; index < probabilities.length; index += 1) {
    const probability = Math.min(1, Math.max(0, probabilities[index]!))
    const bin = sums[Math.min(bins - 1, Math.floor(probability * bins))]!
    bin.count += 1
    bin.probability += probability
    bin.positive += Number(labels[index])
  }
  let error = 0
  for (const bin of sums) {
    if (bin.count === 0) continue
    error += (bin.count / probabilities.length) * Math.abs(bin.positive / bin.count - bin.probability / bin.count)
  }
  return error
}

/** Mean negative log likelihood of the true class in K-way distributions. */
export function multiclassLogLoss(distributions: ReadonlyArray<readonly number[]>, labels: readonly number[]): number {
  assertParallel(distributions.length, labels.length)
  if (distributions.length === 0) return 0
  let total = 0
  for (let index = 0; index < distributions.length; index += 1) {
    total -= Math.log(clampProbability(distributions[index]![labels[index]!] ?? 0))
  }
  return total / distributions.length
}

function assertParallel(left: number, right: number): void {
  if (left !== right) throw new RangeError(`Probabilities and labels differ in length (${left} vs ${right}).`)
}

// ---------------------------------------------------------------------------
// Logistic calibration for binary (noul) answers
// ---------------------------------------------------------------------------

export type LogisticCalibration = {
  kind: 'logistic'
  /** Slope on the logit of the raw probability. */
  slope: number
  intercept: number
  sample_count: number
  /** False when there was too little or one-sided data, so the model is the identity. */
  fitted: boolean
}

export type LabeledProbability = { probability: number; label: 0 | 1 | boolean }

export type FitLogisticOptions = {
  /** Ridge pull toward the identity map. */
  l2?: number
  min_samples?: number
  max_iterations?: number
}

export const IDENTITY_LOGISTIC: LogisticCalibration = Object.freeze({
  kind: 'logistic', slope: 1, intercept: 0, sample_count: 0, fitted: false,
})

/** Platt-style logistic calibration on logit(p), regularized toward the identity. */
export function fitLogisticCalibration(samples: readonly LabeledProbability[], options: FitLogisticOptions = {}): LogisticCalibration {
  const l2 = options.l2 ?? 1e-2
  const minSamples = options.min_samples ?? 20
  const positives = samples.filter((sample) => Number(sample.label) === 1).length
  if (samples.length < minSamples || positives === 0 || positives === samples.length) {
    return { ...IDENTITY_LOGISTIC, sample_count: samples.length }
  }
  const xs = samples.map((sample) => logit(sample.probability))
  const ys = samples.map((sample) => Number(sample.label))
  const loss = (slope: number, intercept: number): number => {
    let total = 0
    for (let index = 0; index < xs.length; index += 1) {
      const z = slope * xs[index]! + intercept
      // log(1 + exp(z)) - y*z, evaluated stably
      total += Math.max(z, 0) + Math.log1p(Math.exp(-Math.abs(z))) - ys[index]! * z
    }
    return total + (l2 / 2) * ((slope - 1) ** 2 + intercept ** 2)
  }
  let slope = 1
  let intercept = 0
  for (let iteration = 0; iteration < (options.max_iterations ?? 100); iteration += 1) {
    let gradientSlope = l2 * (slope - 1)
    let gradientIntercept = l2 * intercept
    let hessianSlopeSlope = l2
    let hessianSlopeIntercept = 0
    let hessianInterceptIntercept = l2
    for (let index = 0; index < xs.length; index += 1) {
      const x = xs[index]!
      const p = sigmoid(slope * x + intercept)
      const residual = p - ys[index]!
      const weight = p * (1 - p)
      gradientSlope += residual * x
      gradientIntercept += residual
      hessianSlopeSlope += weight * x * x
      hessianSlopeIntercept += weight * x
      hessianInterceptIntercept += weight
    }
    const determinant = hessianSlopeSlope * hessianInterceptIntercept - hessianSlopeIntercept ** 2
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-18) break
    const stepSlope = (hessianInterceptIntercept * gradientSlope - hessianSlopeIntercept * gradientIntercept) / determinant
    const stepIntercept = (hessianSlopeSlope * gradientIntercept - hessianSlopeIntercept * gradientSlope) / determinant
    const current = loss(slope, intercept)
    let scale = 1
    while (scale > 1e-6 && loss(slope - scale * stepSlope, intercept - scale * stepIntercept) > current + 1e-12) scale /= 2
    const movement = Math.abs(scale * stepSlope) + Math.abs(scale * stepIntercept)
    slope -= scale * stepSlope
    intercept -= scale * stepIntercept
    if (movement < 1e-10) break
  }
  return { kind: 'logistic', slope, intercept, sample_count: samples.length, fitted: true }
}

export function applyLogisticCalibration(model: LogisticCalibration, probability: number): number {
  return sigmoid(model.slope * logit(probability) + model.intercept)
}

// ---------------------------------------------------------------------------
// Temperature scaling for choice distributions
// ---------------------------------------------------------------------------

export type TemperatureCalibration = {
  kind: 'temperature'
  /** > 1 flattens an overconfident distribution; < 1 sharpens an underconfident one. */
  temperature: number
  sample_count: number
  fitted: boolean
}

export type LabeledDistribution = { probabilities: readonly number[]; label: number }

export type FitTemperatureOptions = { min_samples?: number; min_temperature?: number; max_temperature?: number }

export const IDENTITY_TEMPERATURE: TemperatureCalibration = Object.freeze({
  kind: 'temperature', temperature: 1, sample_count: 0, fitted: false,
})

export function applyTemperatureScaling(temperature: number, probabilities: readonly number[]): number[] {
  if (probabilities.length === 0) return []
  const scaled = probabilities.map((probability) => Math.log(clampProbability(probability)) / temperature)
  const peak = Math.max(...scaled)
  const exps = scaled.map((value) => Math.exp(value - peak))
  const total = exps.reduce((sum, value) => sum + value, 0)
  return exps.map((value) => value / total)
}

/** Fits one temperature by minimizing validation negative log likelihood (golden-section search on log T). */
export function fitTemperatureScaling(samples: readonly LabeledDistribution[], options: FitTemperatureOptions = {}): TemperatureCalibration {
  const minSamples = options.min_samples ?? 20
  if (samples.length < minSamples) return { ...IDENTITY_TEMPERATURE, sample_count: samples.length }
  const nll = (logTemperature: number): number => {
    const temperature = Math.exp(logTemperature)
    return multiclassLogLoss(
      samples.map((sample) => applyTemperatureScaling(temperature, sample.probabilities)),
      samples.map((sample) => sample.label),
    )
  }
  let low = Math.log(options.min_temperature ?? 0.05)
  let high = Math.log(options.max_temperature ?? 20)
  const ratio = (Math.sqrt(5) - 1) / 2
  let left = high - ratio * (high - low)
  let right = low + ratio * (high - low)
  let leftLoss = nll(left)
  let rightLoss = nll(right)
  for (let iteration = 0; iteration < 80 && high - low > 1e-7; iteration += 1) {
    if (leftLoss < rightLoss) {
      high = right
      right = left
      rightLoss = leftLoss
      left = high - ratio * (high - low)
      leftLoss = nll(left)
    } else {
      low = left
      left = right
      leftLoss = rightLoss
      right = low + ratio * (high - low)
      rightLoss = nll(right)
    }
  }
  return { kind: 'temperature', temperature: Math.exp((low + high) / 2), sample_count: samples.length, fitted: true }
}

// ---------------------------------------------------------------------------
// Calibration table keyed by (provider, model_revision, task_family)
// ---------------------------------------------------------------------------

export type CalibrationKey = { provider: string; model_revision: string; task_family: string }

export type CalibrationEntry = {
  /** Identifies the fit, recorded on every decision event. */
  calibration_version: string
  noul?: LogisticCalibration
  choice?: TemperatureCalibration
}

export const UNCALIBRATED_VERSION = 'uncalibrated'

export function calibrationKeyString(key: CalibrationKey): string {
  return JSON.stringify([key.provider, key.model_revision, key.task_family])
}

export class CalibrationTable {
  private readonly entries = new Map<string, CalibrationEntry>()

  set(key: CalibrationKey, entry: CalibrationEntry): void {
    this.entries.set(calibrationKeyString(key), entry)
  }

  get(key: CalibrationKey): CalibrationEntry | undefined {
    return this.entries.get(calibrationKeyString(key))
  }

  has(key: CalibrationKey): boolean {
    return this.entries.has(calibrationKeyString(key))
  }

  /** The version to log for this key; unseen keys report the uncalibrated baseline. */
  versionFor(key: CalibrationKey): string {
    return this.get(key)?.calibration_version ?? UNCALIBRATED_VERSION
  }

  /** Calibrated positive probability. Unseen or unfitted keys return the raw probability unchanged. */
  calibrateNoul(key: CalibrationKey, probability: number): { probability: number; calibrated: boolean } {
    const model = this.get(key)?.noul
    if (!model?.fitted) return { probability, calibrated: false }
    return { probability: applyLogisticCalibration(model, probability), calibrated: true }
  }

  /** Calibrated choice distribution. Unseen or unfitted keys return the raw distribution unchanged. */
  calibrateChoice(key: CalibrationKey, probabilities: readonly number[]): { probabilities: number[]; calibrated: boolean } {
    const model = this.get(key)?.choice
    if (!model?.fitted) return { probabilities: [...probabilities], calibrated: false }
    return { probabilities: applyTemperatureScaling(model.temperature, probabilities), calibrated: true }
  }
}
