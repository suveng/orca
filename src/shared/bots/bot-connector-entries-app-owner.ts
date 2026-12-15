// Whether an app row's fix is the owner's: signing in again, a missing key, or a server that won't start.
import type { BotToolProblem } from '../bot-tools'

export function botToolAppNeedsOwner(input: {
  tool: { signIn?: { state: 'signed-in' | 'signed-out' | 'lost' }; keyMissing?: true }
  problem: BotToolProblem | undefined
}): boolean {
  const { tool, problem } = input
  if (tool.signIn) {
    return tool.signIn.state !== 'signed-in'
  }
  if (tool.keyMissing) {
    return true
  }
  return problem?.kind === 'sign-in' || problem?.kind === 'failed'
}
