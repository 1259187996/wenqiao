export type LeaveGuard = () => boolean
export class NavigationGuards {
  private readonly guards = new Set<LeaveGuard>()
  register(guard: LeaveGuard): () => void { this.guards.add(guard); return () => { this.guards.delete(guard) } }
  request(action: () => void): boolean {
    for (const guard of this.guards) if (!guard()) return false
    action(); return true
  }
}
