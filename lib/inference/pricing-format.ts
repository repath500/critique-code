export function formatUsdPerMtok(value: number) {
  if (value >= 1) return `$${value.toFixed(2)}`
  if (value >= 0.1) return `$${value.toFixed(3)}`
  return `$${value.toFixed(4)}`
}

export function formatInferenceIoRateLabel(inputUsdPerMtok: number, outputUsdPerMtok: number) {
  return `${formatUsdPerMtok(inputUsdPerMtok)} in / ${formatUsdPerMtok(outputUsdPerMtok)} out per 1M`
}
