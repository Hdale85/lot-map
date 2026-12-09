// Synthetic input for the Codex panel screenshot and browser tests.
import { mountPanel } from '../codex/ui/panel.ts'

function syntheticBoard(now) {
  const activity = [
    ['you', 'New request', -52_000, -52_000, 'inbound'],
    ['model', 'Model step', -51_400, -44_800, 'core'],
    ['files', 'Read project files', -40_500, -38_200, 'core'],
    ['shell', 'Run format check', -34_700, -31_250, 'core'],
    ['skills', 'Load review skill', -28_000, -27_800, 'core'],
    ['agents', 'Start review agent', -23_600, -22_200, 'core'],
    ['model', 'Model step', -17_600, -8_400, 'core'],
    ['shell', 'Preview check', -4_300, -2_600, 'core', 'err'],
    ['web', 'Read reference docs', -1_450, undefined, 'core'],
    ['files', 'Review example', -330, undefined, 'agents'],
  ]
  return {
    entries: activity.map(([station, label, start, end, from, status], index) => ({
      id: `example-${index}`, station, label, startedAt: now + start, from,
      ...(end === undefined ? {} : { endedAt: now + end }),
      ...(from === 'agents' ? { agentId: 'example-reviewer' } : {}),
      status: status ?? (end === undefined ? 'run' : 'ok'),
    })),
    counts: { you: 1, model: 9, files: 11, shell: 4, skills: 1, agents: 2, web: 3 },
    faults: { shell: 1 },
    agents: ['example-reviewer', 'example-checker'],
    context: 73,
    model: 'gpt-5.4',
    codex: {
      state: 'active',
      startedAt: now - 52_000,
      observedAt: now - 330,
      agents: [
        { id: 'example-reviewer', state: 'active' },
        { id: 'example-checker', state: 'active', parentId: 'example-reviewer' },
      ],
      tokenUsage: { totalTokens: 29_460, inputTokens: 24_600, outputTokens: 4860 },
    },
  }
}

const board = syntheticBoard(Date.now())
const panel = mountPanel(document.getElementById('lot-map'))
panel.status('Synthetic activity')
panel.update(board)
globalThis.lotMapDemo = { panel, board }
