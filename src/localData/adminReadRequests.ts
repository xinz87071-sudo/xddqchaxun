export interface AdminReadRequestContext {
  section: string
  generation: number
}

export interface AdminReadError {
  section: string
  generation: number
  message: string
}

export interface AdminReadRequestState {
  activeSection: string
  generations: ReadonlyMap<string, number>
  loadError: AdminReadError | null
}

/** Pure section/generation state for keeping stale read failures off the UI. */
export function createAdminReadRequestState(section: string): AdminReadRequestState {
  return {
    activeSection: section,
    generations: new Map([[section, 0]]),
    loadError: null,
  }
}

export function activateAdminReadSection(
  state: AdminReadRequestState,
  section: string,
): AdminReadRequestState {
  if (state.activeSection === section) return state
  const generations = new Map(state.generations)
  generations.set(section, (generations.get(section) || 0) + 1)
  return { activeSection: section, generations, loadError: null }
}

export function captureAdminReadRequest(
  state: AdminReadRequestState,
  section: string,
): AdminReadRequestContext {
  return { section, generation: state.generations.get(section) || 0 }
}

function isCurrentRequest(
  state: AdminReadRequestState,
  context: AdminReadRequestContext,
): boolean {
  return state.activeSection === context.section
    && state.generations.get(context.section) === context.generation
}

export function failAdminReadRequest(
  state: AdminReadRequestState,
  context: AdminReadRequestContext,
  message: string,
): AdminReadRequestState {
  if (!isCurrentRequest(state, context)) return state
  return { ...state, loadError: { ...context, message } }
}

export function succeedAdminReadRequest(
  state: AdminReadRequestState,
  context: AdminReadRequestContext,
): AdminReadRequestState {
  if (!isCurrentRequest(state, context)) return state
  if (
    state.loadError?.section !== context.section
    || state.loadError.generation !== context.generation
  ) return state
  return { ...state, loadError: null }
}

/** Coalesce concurrent reads by section while allowing a fresh read after settlement. */
export class AdminReadSingleFlight {
  private readonly pending = new Map<string, Promise<unknown>>()

  run<T>(key: string, request: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key)
    if (existing) return existing as Promise<T>

    const pending = Promise.resolve().then(request)
    this.pending.set(key, pending)
    const clear = () => {
      if (this.pending.get(key) === pending) this.pending.delete(key)
    }
    void pending.then(clear, clear)
    return pending
  }
}
