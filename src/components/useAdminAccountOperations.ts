import { useEffect, useRef, useState } from 'react'
import type { SafeCrossAccount } from '../localData/types'
import { loginTaskTarget } from './adminLoginTaskTarget'
import type { ManualRatingRange } from './adminGuildAccountManualRating'

export type AccountJobAction = 'mumu-login' | 'collect-data' | 'manual-rating'
type Operation = AccountJobAction | 'scope' | 'login-method' | 'remove'
type Progress = { phase?: string; range?: ManualRatingRange; message?: string }
type CardState = Progress & { targetKey: string; operation?: Operation; failed?: boolean }
type Reservation = { operation: Operation; timer?: ReturnType<typeof setTimeout> }

/** Account ids own writes. A role snapshot owns captions and results, never a display name. */
export function useAdminAccountOperations() {
  const [states, setStates] = useState(new Map<string, CardState>())
  const reservations = useRef(new Map<string, Reservation>())
  useEffect(() => {
    const pending = reservations.current
    return () => {
      for (const entry of pending.values()) clearTimeout(entry.timer)
      pending.clear()
    }
  }, [])

  function isBusy(id: string) { return reservations.current.has(id) }
  function setCard(id: string, next?: CardState) {
    setStates(previous => {
      const updated = new Map(previous)
      if (next) updated.set(id, next)
      else updated.delete(id)
      return updated
    })
  }
  function clearNotice(id: string) {
    if (!isBusy(id)) setCard(id)
  }
  function reportError(account: SafeCrossAccount, message: string) {
    if (!isBusy(account.id)) setCard(account.id, { targetKey: loginTaskTarget(account).key, message, failed: true })
  }
  function begin(account: SafeCrossAccount, operation: Operation) {
    const { id } = account
    const pending = reservations.current
    if (pending.has(id)) return
    // The current emulator is a single physical source, even across cards.
    if (operation === 'mumu-login' && [...pending.values()].some(item => item.operation === operation)) return
    const entry: Reservation = { operation }
    pending.set(id, entry)
    const target = loginTaskTarget(account)
    const targetKey = target.key
    const current = () => pending.get(id) === entry
    setCard(id, { targetKey, operation })
    return {
      target, current,
      progress(info: Progress) {
        if (current()) setCard(id, { ...info, targetKey, operation })
      },
      schedule(next: () => void) {
        if (current()) entry.timer = setTimeout(() => { if (current()) next() }, 2000)
      },
      finish(message?: string, failed = false) {
        if (!current()) return
        clearTimeout(entry.timer)
        pending.delete(id)
        setCard(id, message ? { targetKey, message, failed } : undefined)
      },
    }
  }

  const deviceBusy = [...states.values()].some(state => state.operation === 'mumu-login')
  return { states, deviceBusy, isBusy, begin, clearNotice, reportError }
}

export type CardOperation = NonNullable<ReturnType<ReturnType<typeof useAdminAccountOperations>['begin']>>
