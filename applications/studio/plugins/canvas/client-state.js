import { createHash } from 'node:crypto'

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')

export function clientVersion(store, snapshots, at = store.cursor()) {
  const config = hash([store.types.list().map(({ id, label, fields, accepts, output }) => ({ id, label, fields, accepts, output })), snapshots.list().map(item => [item.id, item.revision ? item.revision() : item.read()])])
  const cursor = { ...at, config }
  return { cursor, stateRevision: hash(cursor) }
}

export function clientStateRevision(store, snapshots) {
  return clientVersion(store, snapshots).stateRevision
}

export function serializeChanges(store, snapshots, input) {
  const version = clientVersion(store, snapshots)
  const delta = input?.cursor?.config === version.cursor.config && store.delta(input.cursor, input.boards)
  if (!delta) return { reset: serializeClientState(store, snapshots) }
  delta.boards = delta.boards.map(board => serializeClientBoard(board, store.types))
  return { ...delta, ...version }
}

export function serializeClientBoard(board, types) {
  const result = structuredClone(board)
  for (const node of result.nodes) {
    delete node.resolvedOutput
    const type = types.get(node.type)
    if (!type?.resolve) continue
    let value
    try { value = type.resolve(structuredClone(node)) } catch { continue }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const output = {}
    if (typeof value.text === 'string') output.text = value.text
    if (typeof value.assetId === 'string') output.assetId = value.assetId
    if (value.kind === 'image' || value.kind === 'video') output.kind = value.kind
    if (Object.keys(output).length) node.resolvedOutput = output
  }
  return result
}

export function serializeClientState(store, snapshots) {
  const state = {
    ...store.read(),
    ...Object.assign({}, ...snapshots.list().map(item => item.read())),
    types: store.types.list().map(({ id, label, fields, accepts, output, defaults }) => ({ id, label, fields, accepts, output, defaults: defaults() })),
    ...clientVersion(store, snapshots),
  }
  state.boards = state.boards.map(board => serializeClientBoard(board, store.types))
  return state
}
