export type UpdateAction = "show" | "hide" | "skip-waiting" | "reload"

/**
 * State machine for the update toast. Acceptance is bound to the specific
 * waiting ServiceWorker so that:
 * - only the tab that accepted gets reloaded when that worker takes control,
 * - a stale toast (worker already activated by another tab) turns "更新"
 *   into an explicit reload instead of a silent no-op, and
 * - a cleared waiting/accepted pair can never reload a later generation the
 *   user never approved on this tab.
 */
export class UpdatePromptController {
  private waitingSw: ServiceWorker | null = null
  private acceptedSw: ServiceWorker | null = null
  private visible = false

  get isVisible(): boolean {
    return this.visible
  }

  onWaiting(sw: ServiceWorker | null): UpdateAction[] {
    this.waitingSw = sw
    this.visible = true
    return ["show"]
  }

  accept(): UpdateAction[] {
    if (this.waitingSw) {
      this.acceptedSw = this.waitingSw
      return ["skip-waiting"]
    }
    // The pending worker is already gone — the update has landed elsewhere,
    // so the tap becomes an explicit reload of this tab.
    this.visible = false
    return ["hide", "reload"]
  }

  dismiss(): UpdateAction[] {
    this.visible = false
    return ["hide"]
  }

  onControlling(controller: ServiceWorker | null): UpdateAction[] {
    if (this.acceptedSw && controller === this.acceptedSw) {
      return ["reload"]
    }
    // The new controller was not accepted on this tab (another tab applied
    // the update, or a different generation took control). Clear any stale
    // state so acceptance can never carry over to a newer worker.
    this.waitingSw = null
    this.acceptedSw = null
    this.visible = false
    return ["hide"]
  }
}
