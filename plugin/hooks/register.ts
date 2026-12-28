import type { EngineInterface, Register } from 'claude-code'
import type { Following } from '../types'

// Brings each review a person sends from Draugh into the session that changed the board, as its next prompt.
// It asks through the session's own Draugh connection, so it needs no token, approval or subscription.

const POLL_MS = 2_000
const RETRY_MS = 30_000
const FOLLOWING = { plugin: 'draugh', key: 'following' } as const
const BOARD_CHANGE =
  /^mcp__(.*draugh.*)__(?:write_card|place_card|fork_card|create_instances|connect_cards|mutate_canvas|canvas_draw|create_note|update_note|add_callout|add_highlight|ack_mark|focus_viewport|explain_with_pen)$/i

type Reviews = { reviews: string[]; cursors: Record<string, string> }

// Boards this session just changed. A board sends its reviews to one session, the last that changed it.
const claims = new Set<string>()

async function follow($: EngineInterface, server: string, boardId: string) {
  const { value, version } = await $.state.get(FOLLOWING)
  if (value?.server === server && boardId in value.cursors) return
  const cursors = value?.server === server ? value.cursors : {}
  const next: Following = { server, cursors: { ...cursors, [boardId]: null } }
  const { isSet } = await $.state.set(FOLLOWING, next, { ifVersion: version, lasts: 'transcript' })
  if (!isSet) await follow($, server, boardId)
}

async function readReviews($: EngineInterface, { server, cursors }: Following): Promise<Reviews> {
  const session = await $.session.id()
  const claimed = [...claims].filter(boardId => boardId in cursors)
  const args = { cursors, session, claims: claimed }
  const { isError, content } = await $.mcp.call(server, 'poll_reviews', args, { asApp: true })
  const { text } = content.at(-1) as { text: string }
  if (isError) throw new Error(text)
  const reviews = JSON.parse(text)
  for (const boardId of claimed) claims.delete(boardId)
  return reviews
}

async function deliver($: EngineInterface) {
  const { value, version } = await $.state.get(FOLLOWING)
  if (value === undefined || Object.keys(value.cursors).length === 0) return
  const { reviews, cursors } = await readReviews($, value)
  $.ui.status(Object.keys(cursors).length ? `watching ${Object.keys(cursors).join(', ')}` : undefined)
  if (JSON.stringify(cursors) === JSON.stringify(value.cursors)) return
  // Saving first means a review arrives once, even when the session reloads while the prompt waits its turn.
  const next: Following = { server: value.server, cursors }
  const { isSet } = await $.state.set(FOLLOWING, next, { ifVersion: version, lasts: 'transcript' })
  if (!isSet) return
  for (const text of reviews)
    void $.prompt.submit({ text }).then(({ drop }) => {
      if (drop !== undefined) $.ui.toast(`A Draugh review did not reach Claude: ${drop}`)
    })
}

let isBusy = false
let waitUntil = 0

async function tick($: EngineInterface) {
  if (isBusy) return
  isBusy = true
  try {
    if ((await $.clock.now()) >= waitUntil) await deliver($)
  } catch {
    waitUntil = (await $.clock.now()) + RETRY_MS
    $.ui.status('reviews paused, retrying')
  } finally {
    isBusy = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    $.clock.every(POLL_MS, () => void tick($))
    return started
  })

  on('tool.call', { tool: BOARD_CHANGE }, async ($, e, next) => {
    const ran = await next(e)
    const server = e.tool.replace(BOARD_CHANGE, '$1')
    const { boardId = 'main' } = e as { boardId?: string }
    if (ran.deny === undefined && ran.isError !== true) {
      claims.add(boardId)
      await follow($, server, boardId)
      waitUntil = 0
      void tick($)
    }
    return ran
  })
}
