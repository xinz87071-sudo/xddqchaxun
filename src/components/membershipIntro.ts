const MEMBERSHIP_INTRO_KEY_PREFIX = 'wendingtai:membership-intro:'

interface MembershipIntroStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

export function membershipIntroKey(userId: number): string {
  return `${MEMBERSHIP_INTRO_KEY_PREFIX}${userId}`
}

export function shouldShowMembershipIntro(
  userId: number,
  storage: MembershipIntroStorage = window.localStorage,
): boolean {
  try {
    return storage.getItem(membershipIntroKey(userId)) !== 'seen'
  } catch {
    return true
  }
}

export function markMembershipIntroSeen(
  userId: number,
  storage: MembershipIntroStorage = window.localStorage,
): void {
  try {
    storage.setItem(membershipIntroKey(userId), 'seen')
  } catch {
    // Storage may be unavailable in private browsing; the dialog still works.
  }
}
