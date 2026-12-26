import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import sharp from 'sharp'
import { createNodeRegistry } from './registry.js'
import { applyOperation, applyOperations, validateBoard, invalid, string } from './model.js'
import { videoMetadata } from './video.js'
import { copySelection } from './copy.js'

export const newBoard = title => ({ id: randomUUID(), title, revision: 0, viewport: { x: 60, y: 60, zoom: 1 }, nodes: [], edges: [] })
export async function createStore(directory, writeSnapshot, types = createNodeRegistry()) {
  await mkdir(join(directory, 'images'), { recursive: true })
  await mkdir(join(directory, 'videos'), { recursive: true })
  const file = join(directory, 'studio.json')
  let instance = randomUUID()
  const smallImageJobs = new Map()
  const posterJobs = new Map()
  function posterPath(id) {
    if (!/^[a-f0-9-]{36}$/.test(id) || state.assets[id]?.kind !== 'video') throw Object.assign(Error('视频不存在'), { status: 404 })
    return join(directory, 'videos', id + '.last.webp')
  }
  let state, revision = 0
  try { state = JSON.parse(await readFile(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; state = { version: 1, boards: [newBoard('我的灵感画板')], assets: {}, jobs: [] } }
  if (state.version !== 1 || !Array.isArray(state.boards) || !state.assets || !Array.isArray(state.jobs)) throw Error('画布数据无效，原文件已保留')
  for (const board of state.boards) validateBoard(board, state.assets, types)
  await writeSnapshot(file, JSON.stringify(state, null, 2))
  async function writeThumbnail(path, bytes) {
    const tmp = path + '.' + randomUUID() + '.tmp'
    try { await writeFile(tmp, bytes); await rename(tmp, path) }
    finally { await rm(tmp, { force: true }) }
  }
  async function smallImage(id, sourcePath = join(directory, 'images', id + '.webp')) {
    let task = smallImageJobs.get(id)
    if (!task) {
      task = (async () => {
        const path = sourcePath.replace(/\.webp$/, '.small.webp')
        try { return await readFile(path) }
        catch (error) { if (error.code !== 'ENOENT') throw error }
        const source = await readFile(sourcePath)
        const bytes = await sharp(source).resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer()
        await writeThumbnail(path, bytes)
        return bytes
      })()
      smallImageJobs.set(id, task)
    }
    try { return await task }
    finally { if (smallImageJobs.get(id) === task) smallImageJobs.delete(id) }
  }
  let queue = Promise.resolve()
  const enqueue = action => {
    const task = queue.then(action)
    queue = task.catch(() => {})
    return task
  }
  // Only publish change stamps after a successful atomic write. Keep one stamp
  // per asset/job, not prior snapshots; job slots preserve chronological order.
  const assetStamps = new Map(), jobStamps = [], extensionStamps = new Map()
  const jobsById = new Map(), jobsByStatus = new Map()
  function indexJobs() {
    jobsById.clear(); jobsByStatus.clear()
    for (const job of state.jobs) {
      jobsById.set(job.id, job)
      if (!jobsByStatus.has(job.status)) jobsByStatus.set(job.status, [])
      jobsByStatus.get(job.status).push(job)
    }
  }
  indexJobs()
  async function commit(next, { assets = [], extensions = [], reset = false } = {}) {
    await writeSnapshot(file, JSON.stringify(next, null, 2))
    const previous = state
    state = next; revision++
    if (reset) {
      instance = randomUUID(); assetStamps.clear(); jobStamps.length = 0; extensionStamps.clear()
    } else {
      for (const id of assets) assetStamps.set(id, revision)
      for (const name of extensions) extensionStamps.set(name, revision)
      if (previous.jobs !== next.jobs) {
        jobStamps.length = next.jobs.length
        next.jobs.forEach((job, i) => { if (!isDeepStrictEqual(job, previous.jobs[i])) jobStamps[i] = revision })
      }
    }
    if (previous.jobs !== next.jobs) indexJobs()
  }
  const cursor = () => ({ instance, revision })
  function delta(since, boards) {
    if (since?.instance !== instance || !Number.isSafeInteger(since.revision) || since.revision < 0 || since.revision > revision) return null
    const changed = {
      boards: state.boards.filter(board => boards?.[board.id] !== board.revision),
      boardIds: state.boards.map(board => board.id),
      assets: [], removed: [], jobs: [], jobCount: state.jobs.length, extensions: {},
    }
    for (const [id, stamp] of assetStamps) if (stamp > since.revision) {
      if (state.assets[id]) changed.assets.push(state.assets[id]); else changed.removed.push(id)
    }
    jobStamps.forEach((stamp, i) => { if (stamp > since.revision) changed.jobs.push([i, state.jobs[i]]) })
    for (const [name, stamp] of extensionStamps) if (stamp > since.revision) changed.extensions[name] = state.extensions?.[name] ?? []
    return structuredClone(changed)
  }
  const addAsset = asset => enqueue(() => commit({ ...state, assets: { ...state.assets, [asset.id]: structuredClone(asset) } }, { assets: [asset.id] }))
  const store = {
    directory, types, revision: () => `${instance}:${revision}`,
    cursor, delta,
    asset: id => structuredClone(state.assets[id]),
    assets: () => structuredClone(state.assets),
    board: id => structuredClone(state.boards.find(board => board.id === id)),
    job: id => structuredClone(jobsById.get(id)),
    jobsByStatus: statuses => structuredClone(statuses.flatMap(status => jobsByStatus.get(status) || [])),
    read: () => structuredClone(state),
    change(fn) {
      return enqueue(async () => { const next = structuredClone(state), result = await fn(next); await commit(structuredClone(next), { reset: true }); return result })
    },
    flush: () => queue,
    records(namespace) {
      if (!/^[a-z][a-z0-9-]*$/.test(namespace)) throw Error('记录空间无效')
      const jobs = namespace === 'image-generation'
      const read = () => structuredClone(jobs ? state.jobs : state.extensions?.[namespace] || [])
      return {
        read,
        change: callback => enqueue(async () => {
          const next = { ...state, boards: state.boards.slice() }
          let open = true
          const tx = {
            records: read(),
            board: id => structuredClone(next.boards.find(b => b.id === id)),
            edit(id, operations) {
              if (!open) invalid('文档事务已结束')
              const index = next.boards.findIndex(b => b.id === id)
              if (index < 0) invalid('画板不存在')
              let board = next.boards[index]
              for (const op of operations) board = applyOperation(board, op, next.assets, types).board
              next.boards[index] = board
            },
          }
          let result
          try { result = callback(tx) } finally { open = false }
          if (result?.then) throw Error('文档事务不能执行异步操作')
          const output = structuredClone(result)
          if (jobs) next.jobs = structuredClone(tx.records)
          else next.extensions = { ...state.extensions, [namespace]: structuredClone(tx.records) }
          await commit(next, { extensions: jobs ? [] : [namespace] })
          return output
        }),
      }
    },
    async edit(boardId, expectedRevision, operations, requestId) {
      if (!Array.isArray(operations) || !operations.length || operations.length > 100) invalid('一次需要 1–100 个操作')
      if (requestId !== undefined && !/^[a-f0-9-]{36}$/.test(requestId)) invalid('编辑请求 ID 无效')
      const frozen = structuredClone(operations)
      const signature = requestId && createHash('sha256').update(JSON.stringify([boardId, expectedRevision, frozen])).digest('hex')
      return enqueue(async () => {
        const index = state.boards.findIndex(b => b.id === boardId)
        if (index < 0) invalid('画板不存在')
        const receipt = requestId && state.editReceipts?.find(item => item.id === requestId)
        if (receipt) {
          if (receipt.signature !== signature) throw Object.assign(Error('编辑请求 ID 已用于其他操作'), { status: 409 })
          return { board: structuredClone(state.boards[index]), inverse: [], replayed: true }
        }
        if (state.boards[index].revision !== expectedRevision) throw Object.assign(Error('画布已变化，请重新读取；本次操作未写入'), { status: 409, code: 'CANVAS_REVISION_CONFLICT' })
        // Only the edited board is mutable. Unrelated boards, assets and jobs
        // remain shared until the complete JSON snapshot has been saved.
        const result = applyOperations(state.boards[index], frozen, state.assets, types, { validateEach: true })
        const next = { ...state, boards: state.boards.slice() }
        next.boards[index] = result.board
        if (requestId) next.editReceipts = [...(state.editReceipts || []), { id: requestId, signature }].slice(-256)
        await commit(next)
        return { board: structuredClone(result.board), inverse: structuredClone(result.inverse), cursor: cursor() }
      })
    },
    async addBoard(title) {
      string(title, 120, '画板名称')
      return enqueue(async () => {
        if (state.boards.length >= 50) invalid('最多创建 50 个画板')
        const board = newBoard(title || '新的画板')
        await commit({ ...state, boards: [...state.boards, board] })
        return structuredClone(board)
      })
    },
    async duplicateBoard(boardId) {
      return enqueue(async () => {
        if (state.boards.length >= 50) invalid('最多创建 50 个画板')
        const source = state.boards.find(board => board.id === boardId)
        if (!source) invalid('画板不存在')
        const nodes = source.nodes.filter(node => !(node.sourceNodeId && !node.assetId))
        const operations = nodes.length ? copySelection(source, nodes.map(node => node.id), types, state.assets, { offset: 0, limit: 3000 }).operations : []
        let title = (source.title + ' 副本').slice(0, 120), suffix = 2
        while (state.boards.some(board => board.title === title)) {
          const ending = ' 副本 ' + suffix++
          title = source.title.slice(0, 120 - ending.length) + ending
        }
        let board = newBoard(title)
        for (const operation of operations) board = applyOperation(board, operation, state.assets, types).board
        await commit({ ...state, boards: [...state.boards, board] })
        return structuredClone(board)
      })
    },
    async addImage(bytes, name = '图片') {
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 20 * 1024 * 1024) invalid('图片需小于 20 MB')
      const input = sharp(bytes, { limitInputPixels: 50_000_000 })
      const meta = await input.metadata().catch(() => invalid('无法读取图片，仅支持 PNG、JPEG、WebP'))
      if (!['png', 'jpeg', 'webp'].includes(meta.format)) invalid('仅支持 PNG、JPEG、WebP 图片')
      const id = randomUUID(), encoded = await input.rotate().png().toBuffer({ resolveWithObject: true })
      if (encoded.data.length > 40 * 1024 * 1024) invalid('解码后的图片过大')
      await writeFile(join(directory, 'images', id + '.png'), encoded.data)
      await sharp(encoded.data).resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(join(directory, 'images', id + '.webp'))
      await smallImage(id)
      const asset = { id, kind: 'image', mimeType: 'image/png', name: String(name).slice(0, 120), width: encoded.info.width, height: encoded.info.height, createdAt: Date.now() }
      await addAsset(asset); return asset
    },
    async image(id, thumbnail = false) {
      if (!state.assets[id] || state.assets[id].kind === 'video' || !/^[a-f0-9-]{36}$/.test(id)) throw Object.assign(Error('图片不存在'), { status: 404 })
      if (thumbnail === 'small') return smallImage(id)
      return readFile(join(directory, 'images', id + (thumbnail ? '.webp' : '.png')))
    },
    async addVideo(bytes, name = '视频') {
      const info = videoMetadata(bytes), id = randomUUID()
      await writeFile(join(directory, 'videos', id + '.' + info.extension), bytes)
      const asset = { id, kind: 'video', name: String(name).slice(0, 120), ...info, size: bytes.length, createdAt: Date.now() }
      await addAsset(asset); return asset
    },
    async videoPoster(id, small = false) {
      const path = posterPath(id)
      try { return await (small ? smallImage(id, path) : readFile(path)) }
      catch (error) { if (error.code !== 'ENOENT') throw error; return null }
    },
    async saveVideoPoster(id, bytes) {
      const path = posterPath(id)
      if (posterJobs.has(id)) return posterJobs.get(id)
      const job = (async () => {
        if (await store.videoPoster(id)) return
        const image = sharp(bytes, { limitInputPixels: 640 * 640 })
        const meta = await image.metadata().catch(() => invalid('封面格式无效'))
        if (meta.format !== 'webp' || meta.width > 640 || meta.height > 640 || meta.pages > 1) invalid('封面需为不超过 640 像素的静态 WebP 图片')
        await image.raw().toBuffer().catch(() => invalid('封面解码失败'))
        await writeThumbnail(path, bytes)
      })()
      posterJobs.set(id, job)
      try { await job } finally { posterJobs.delete(id) }
    },
    mediaFile(id) {
      const asset = state.assets[id]
      if (!asset || !/^[a-f0-9-]{36}$/.test(id)) throw Object.assign(Error('素材不存在'), { status: 404 })
      if (asset.kind !== 'video') return { path: join(directory, 'images', id + '.png'), mimeType: 'image/png' }
      if (!['mp4', 'webm'].includes(asset.extension)) invalid('视频格式无效')
      return { path: join(directory, 'videos', id + '.' + asset.extension), mimeType: asset.mimeType }
    },
    async media(id) { return readFile(store.mediaFile(id).path) },
    async purgeAssets(ids, libraryRevision) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) invalid('永久删除素材参数无效')
      const targets = new Set(ids)
      const removed = await enqueue(async () => {
        const next = { ...state, assets: { ...state.assets }, extensions: structuredClone(state.extensions) }
        const library = next.extensions?.['asset-library']?.[0]
        if (!library || library.revision !== libraryRevision) throw Object.assign(Error('素材库已更新，请重试'), { status: 409 })
        const referenced = new Set()
        const scan = value => {
          if (typeof value === 'string') { if (targets.has(value)) referenced.add(value) }
          else if (Array.isArray(value)) value.forEach(scan)
          else if (value && typeof value === 'object') Object.values(value).forEach(scan)
        }
        scan(next.boards); scan(next.jobs)
        for (const [namespace, records] of Object.entries(next.extensions || {})) if (!['asset-library', 'asset-favorites'].includes(namespace)) scan(records)
        if (referenced.size) invalid('所选素材仍被画板、生成记录或扩展引用，不能永久删除；可以继续保留在回收站')
        const assets = ids.map(id => {
          if (!next.assets[id] || !library.data.items[id]?.trashedAt) invalid('只能永久删除回收站中的素材')
          return next.assets[id]
        })
        for (const id of ids) { delete next.assets[id]; delete library.data.items[id] }
        for (const collection of library.data.collections) collection.assetIds = collection.assetIds.filter(id => !targets.has(id))
        if (next.extensions['asset-favorites']) next.extensions['asset-favorites'] = next.extensions['asset-favorites'].filter(item => !targets.has(item.assetId))
        library.undo = []; library.redo = []; library.revision++
        await commit(next, { assets: targets, extensions: ['asset-library', 'asset-favorites'] })
        return assets
      })
      const warnings = []
      for (const asset of removed) {
        await smallImageJobs.get(asset.id)?.catch(() => {})
        await posterJobs.get(asset.id)?.catch(() => {})
        const files = asset.kind === 'video' ? ['mp4', 'webm', 'last.webp', 'last.small.webp'].map(ext => join(directory, 'videos', asset.id + '.' + ext)) : ['png', 'webp', 'small.webp'].map(ext => join(directory, 'images', asset.id + '.' + ext))
        for (const path of files) try { await rm(path, { force: true }) } catch { warnings.push('部分文件清理失败：' + asset.name) }
      }
      return { removed: removed.map(asset => asset.id), warnings }
    },
  }
  return store
}
