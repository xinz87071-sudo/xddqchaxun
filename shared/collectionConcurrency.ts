/** Per-run collection workers. Omission preserves the deployment's configured defaults. */
export const updateConcurrencyLimits = { union: 64, member: 64, rating: 64 } as const
export type UpdateKind = keyof typeof updateConcurrencyLimits

export function validUpdateConcurrency(kind: UpdateKind, value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= 1 && value <= updateConcurrencyLimits[kind]
}
