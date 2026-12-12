// Unchanged objects keep their identity so renderers and indexes can reuse them.
export async function readChanges(api, state, forceBoard) {
  if (!state.cursor) return api('')
  const revisions = Object.fromEntries(state.boards.map(b => [b.id, b.id === forceBoard ? -1 : b.revision]))
  const patch = await api('/sync', { cursor: state.cursor, boards: revisions })
  if (patch.reset) return patch.reset
  const boards = new Map(state.boards.map(b => [b.id, b]))
  for (const board of patch.boards) boards.set(board.id, board)
  const next = { ...state, cursor: patch.cursor, stateRevision: patch.stateRevision, boards: patch.boardIds.map(id => boards.get(id)) }
  if (patch.assets.length || patch.removed.length) {
    next.assets = { ...state.assets }
    for (const asset of patch.assets) next.assets[asset.id] = asset
    for (const id of patch.removed) delete next.assets[id]
  }
  if (patch.jobs.length || patch.jobCount !== state.jobs.length) {
    next.jobs = state.jobs.slice(0, patch.jobCount)
    for (const [index, job] of patch.jobs) next.jobs[index] = job
  }
  if (Object.keys(patch.extensions).length) next.extensions = { ...state.extensions, ...patch.extensions }
  return next
}

export function acknowledge(state, response) {
  const before = state.cursor, after = response.cursor
  // Never skip a concurrent asset, job, configuration or other board change.
  if (!before || !after || after.instance !== before.instance || after.config !== before.config || after.revision !== before.revision + 1) return
  state.cursor = after
  state.stateRevision = response.stateRevision
}
