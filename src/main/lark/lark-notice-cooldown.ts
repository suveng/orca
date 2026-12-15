// Per-key notice cooldown for the Lark router: one of each notice per sender per chat per hour.

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000

export class LarkNoticeCooldown {
  private readonly sentAt = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  /** Whether this exact notice may go out now; a suppressed notice keeps the earlier slot. */
  claim(key: string): boolean {
    const now = this.now()
    for (const [sent, at] of this.sentAt) {
      if (now - at >= NOTICE_COOLDOWN_MS) {
        this.sentAt.delete(sent)
      }
    }
    if (this.sentAt.has(key)) {
      return false
    }
    this.sentAt.set(key, now)
    return true
  }

  clear(prefix: string): void {
    for (const key of this.sentAt.keys()) {
      if (key.startsWith(prefix)) {
        this.sentAt.delete(key)
      }
    }
  }
}
