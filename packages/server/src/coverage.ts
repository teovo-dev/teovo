// What the app's screens can do against what its assistant can do (decision 0007). It reads the config only. Call
// `teovo.coverage()` in a test, or `npx teovo coverage <module>`, which exits 1 when there is a gap.
import type { AssistantConfig } from './assistant.js'

export interface CoverageFinding {
  /** 'gap': a screen's action has no tool and isn't marked onScreen. 'check': worth a look, maybe fine. */
  level: 'gap' | 'check'
  /** A short, stable name, e.g. 'action-without-tool'. */
  rule: string
  /** What was found and what to do, in one sentence or two. */
  message: string
  /** The screen's path. */
  screen?: string
  /** The action's label, or the tool's name. */
  subject?: string
}

export function coverageOf(config: Pick<AssistantConfig<any>, 'screens' | 'tools'>): CoverageFinding[] {
  const out: CoverageFinding[] = []
  const screens = config.screens ?? []
  const linked = new Set<string>()
  for (const s of screens) {
    if (!s.actions) {
      out.push({ level: 'check', rule: 'screen-without-actions', screen: s.path, message: `Screen ${s.title} (${s.path}) lists no actions: the model doesn't know what its buttons do. List them in actions, each with its tool or onScreen: true.` })
      continue
    }
    for (const a of s.actions) {
      if (a.tool) linked.add(a.tool)
      else if (!a.onScreen) out.push({ level: 'gap', rule: 'action-without-tool', screen: s.path, subject: a.label, message: `"${a.label}" on ${s.title} (${s.path}) can't be done from the chat. Give it the tool that does it, or onScreen: true if it belongs on the screen only.` })
    }
  }
  if (screens.length) {
    for (const t of config.tools.filter((x) => x.kind === 'propose' && !linked.has(x.name))) {
      out.push({ level: 'check', rule: 'tool-on-no-screen', subject: t.name, message: `Propose tool "${t.name}" is no screen's action. Add it to the actions of the screen whose button does the same, so the list stays whole.` })
    }
  }
  return out
}
