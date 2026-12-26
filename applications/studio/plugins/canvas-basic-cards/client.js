import { renderPending, pendingLabel } from './pending.js'
import { clipboardImages } from './clipboard.js'
import { createLibraryBrowser } from './library-browser.js'

const ASSET_DRAG_TYPE = 'application/x-cordis-studio-asset'

export default function (ctx, sdk) {
  const s = ctx.canvasSession, view = ctx.canvasUI
  const { el, button, safe, edit, imageUrl, position, coordinates, stage, add, board } = view
  const api = (path, body) => sdk.request('/api/studio' + path, body === undefined ? 'GET' : 'POST', body)
  const { rememberAsset, mediaKind, mediaUrl, uploadMedia } = s, uuid = () => crypto.randomUUID()
  let lightweightOverview = sdk.storage.local.getItem('studio-light-overview') !== '0'
  view.setOverviewEnabled(lightweightOverview)
  const overviewTitle = () => lightweightOverview ? '缩小到 32% 以下时自动简化卡片；放大到 38% 后恢复完整卡片' : '开启低倍率简化卡片'
  function syncLightweightButton() {
    const control = view.root.querySelector('.studio-light-overview-toggle')
    if (!control) return
    control.textContent = lightweightOverview ? '轻量总览：开' : '轻量总览：关'
    control.setAttribute('aria-pressed', String(lightweightOverview))
    control.title = overviewTitle()
  }
  const posterRequests = new WeakMap()
  function loadVideo(player) {
    if (!player?.dataset.src) return
    player.preload = 'metadata'; player.src = player.dataset.src; delete player.dataset.src
  }
  function watchVideo(player, asset) {
    if (!player || !asset) return
    player.dataset.src = mediaUrl(asset)
    if (!player.poster && !document.hidden) posterRequests.set(player, s.watchVideoPoster(player, asset))
  }
  function releaseVideo(player) {
    posterRequests.get(player)?.(); posterRequests.delete(player)
    player.pause()
    if (player.hasAttribute('src')) { player.removeAttribute('src'); player.load() }
  }
  function clearMedia(container) {
    for (const player of container.querySelectorAll('video')) {
      releaseVideo(player)
    }
    for (const preview of container.querySelectorAll('img')) {
      preview.removeAttribute('src')
    }
    container.replaceChildren()
  }
  const mediaRenderKey = node => [s.state.assets[node.assetId], !node.assetId ? [s.job(node.jobId), s.state.providers, s.actions.list().map(action => action.id)] : null, view.isOverview()]
  const overviewMediaKey = node => [s.state.assets[node.assetId], s.job(node.jobId)?.status, Boolean(s.actions.get('generate'))]
  const MEDIA_BORDER = 4, MEDIA_LAYOUT_FIELDS = ['frameWidth', 'frameHeight', 'mediaWidth'], RESIZE_DIRECTIONS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
  let mediaResize = null, mediaResizeDrag = null, opacityPanel = null, opacityState = null, opacityCleanup = null
  const normalizeOpacity = node => Number.isFinite(node.opacity) ? Math.max(0, Math.min(1, node.opacity)) : 1
  function previewMediaOpacity(card, content, value) {
    const opacity = Math.max(0, Math.min(1, value)), transparent = opacity < 1
    content.style.opacity = transparent ? String(opacity) : ''
    card.classList.toggle('has-media-opacity', transparent)
    // 直接清掉卡片、显示框和媒体自身的底色，避免主题或图片默认背景挡住后方卡片。
    for (const element of [card, content.parentElement, content]) if (element) element.style.backgroundColor = transparent ? 'transparent' : ''
    for (const media of card.querySelectorAll('img,video')) media.style.backgroundColor = transparent ? 'transparent' : ''
  }
  function applyMediaOpacity(node, card, content) { previewMediaOpacity(card, content, normalizeOpacity(node)) }
  function placeOpacityPanel(card) {
    if (!opacityPanel) return
    const rect = card.getBoundingClientRect(), width = opacityPanel.offsetWidth || 230, height = opacityPanel.offsetHeight || 150
    const viewportWidth = window.innerWidth || 1280, viewportHeight = window.innerHeight || 800
    const left = rect.right + 12 + width <= viewportWidth ? rect.right + 12 : Math.max(12, rect.left - width - 12)
    const top = Math.max(12, Math.min(rect.top, viewportHeight - height - 12))
    Object.assign(opacityPanel.style, { left: Math.round(left) + 'px', top: Math.round(top) + 'px' })
  }
  function ensureOpacityPanel() {
    if (opacityPanel) return opacityPanel
    const panel = el('section', { class: 'studio-media-opacity-panel', hidden: true, role: 'dialog', 'aria-label': '素材透明度' })
    const head = el('div', { class: 'studio-media-opacity-head' }), output = el('output', { class: 'studio-media-opacity-value' }, '100%')
    const close = button('×', () => closeOpacityPanel(), 'studio-media-opacity-close')
    close.setAttribute('aria-label', '关闭透明度设置')
    const slider = el('input', { type: 'range', min: '0', max: '100', step: '1', 'aria-label': '素材透明度', value: '100' })
    const reset = button('恢复 100%', () => { slider.value = '100'; slider.oninput(); slider.onchange() }, 'studio-media-opacity-reset')
    head.append(el('strong', {}, '素材透明度'), output, close)
    panel.append(head, slider, reset, el('small', {}, '调整后立即保存，可撤销。'))
    slider.oninput = () => {
      if (!opacityState) return
      const value = Number(slider.value) / 100
      output.textContent = Math.round(value * 100) + '%'
      previewMediaOpacity(opacityState.card, opacityState.content, value)
    }
    slider.onchange = () => { if (opacityState) void saveOpacity(Number(slider.value) / 100) }
    view.root.append(panel)
    opacityPanel = panel
    opacityPanel.slider = slider; opacityPanel.output = output; opacityPanel.reset = reset
    return panel
  }
  function closeOpacityPanel() {
    opacityCleanup?.(); opacityCleanup = null
    if (opacityState) {
      const node = view.board().nodes.find(item => item.id === opacityState.nodeId)
      if (node) previewMediaOpacity(opacityState.card, opacityState.content, normalizeOpacity(node))
    }
    if (opacityPanel) opacityPanel.hidden = true
    opacityState = null
  }
  async function saveOpacity(value) {
    const state = opacityState
    if (!state) return
    if (state.boardId !== s.boardId) { closeOpacityPanel(); return }
    const node = view.board().nodes.find(item => item.id === state.nodeId)
    if (!node) { closeOpacityPanel(); return }
    const next = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100
    previewMediaOpacity(state.card, state.content, next)
    if (opacityPanel) { opacityPanel.slider.value = String(Math.round(next * 100)); opacityPanel.output.textContent = Math.round(next * 100) + '%' }
    try {
      const unset = next >= 1 ? ['opacity'] : []
      await view.edit([{ type: 'update', id: node.id, patch: next >= 1 ? {} : { opacity: next }, ...(unset.length ? { unset } : {}) }], { repaint: false })
      view.syncRenderedNode(node.id, { opacity: next >= 1 ? undefined : next })
    } catch (error) {
      previewMediaOpacity(state.card, state.content, normalizeOpacity(node))
      if (opacityPanel) { opacityPanel.slider.value = String(Math.round(normalizeOpacity(node) * 100)); opacityPanel.output.textContent = Math.round(normalizeOpacity(node) * 100) + '%' }
      sdk.toast(error.message)
    }
  }
  function syncOpacityPanel(node, card) {
    if (!opacityState || opacityState.nodeId !== node.id) return
    const content = card.querySelector('.studio-media-content')
    if (!content) return
    opacityState.card = card; opacityState.content = content
    const value = normalizeOpacity(node)
    if (opacityPanel) {
      opacityPanel.slider.value = String(Math.round(value * 100)); opacityPanel.output.textContent = Math.round(value * 100) + '%'
      opacityPanel.hidden = false; placeOpacityPanel(card)
    }
  }
  function openOpacityPanel(node) {
    const card = view.cards.querySelector(`[data-node="${node.id}"]`)
    if (!card) return
    const content = card.querySelector('.studio-media-content')
    if (!content) return
    if (opacityState?.nodeId === node.id && opacityPanel && !opacityPanel.hidden) { closeOpacityPanel(); return }
    closeOpacityPanel()
    const panel = ensureOpacityPanel(), value = normalizeOpacity(node)
    opacityState = { nodeId: node.id, boardId: s.boardId, card, content }
    panel.slider.value = String(Math.round(value * 100)); panel.output.textContent = Math.round(value * 100) + '%'
    panel.hidden = false; placeOpacityPanel(card); panel.slider.focus()
    const onKey = event => { if (event.key === 'Escape') { event.preventDefault(); closeOpacityPanel() } }
    const onPointer = event => {
      if (event.target?.closest?.('.studio-media-opacity-panel, [data-action-id="media-opacity"]')) return
      closeOpacityPanel()
    }
    opacityCleanup = () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onPointer, true) }
    window.addEventListener('keydown', onKey, true)
    const opened = opacityState
    setTimeout(() => { if (opacityState === opened) document.addEventListener('pointerdown', onPointer, true) }, 0)
  }
  const hasMediaLayout = node => MEDIA_LAYOUT_FIELDS.every(key => Number.isFinite(node[key]))
  // Include space for the card heading, media controls/footer and borders before mounting.
  const estimateMediaSize = node => hasMediaLayout(node) ? { width: Math.round(node.frameWidth + MEDIA_BORDER), height: Math.round(node.frameHeight) + 120 } : undefined
  function applyMediaLayout(node, card, frame, content) {
    if (!hasMediaLayout(node)) {
      card.style.width = ''
      frame.classList.remove('is-custom')
      frame.style.height = ''
      content.style.width = ''
      return
    }
    card.style.width = Math.round(node.frameWidth + MEDIA_BORDER) + 'px'
    frame.classList.add('is-custom')
    frame.style.height = Math.round(node.frameHeight) + 'px'
    content.style.width = Math.round(node.mediaWidth) + 'px'
  }
  function placeResizeOverlay(card, frame, overlay) {
    Object.assign(overlay.style, { left: frame.offsetLeft + 'px', top: frame.offsetTop + 'px', width: frame.offsetWidth + 'px', height: frame.offsetHeight + 'px' })
  }
  function syncMediaResizeOverlay(node, card) {
    if (!mediaResize || mediaResize.nodeId !== node.id) return
    const frame = card.querySelector('.studio-media-frame'), content = frame?.querySelector('.studio-media-content'), media = content?.querySelector('img,video')
    if (!frame || !content || !media) return
    Object.assign(mediaResize, { card, frame, content, media })
    if (!card.contains(mediaResize.overlay)) card.append(mediaResize.overlay)
    card.classList.add('is-media-resizing', 'is-media-resize-' + mediaResize.mode)
    placeResizeOverlay(card, frame, mediaResize.overlay)
  }
  function stopMediaResize() {
    if (!mediaResize) return
    mediaResizeDrag?.cancel?.()
    const { card, overlay, cleanup } = mediaResize
    cleanup?.()
    overlay.remove()
    card.classList.remove('is-media-resizing', 'is-media-resize-scale', 'is-media-resize-frame', 'is-media-resize-dragging')
    mediaResize = null; mediaResizeDrag = null
  }
  function mediaRatio(media, asset) {
    const width = Number(media?.naturalWidth || media?.videoWidth || asset?.width)
    const height = Number(media?.naturalHeight || media?.videoHeight || asset?.height)
    return width > 0 && height > 0 ? width / height : 1
  }
  function mediaMetrics(node, card, frame, media) {
    const ratio = mediaRatio(media, s.state.assets[node.assetId])
    const frameWidth = Number(node.frameWidth) || frame.clientWidth || Math.max(80, card.offsetWidth - MEDIA_BORDER)
    let frameHeight = Number(node.frameHeight) || frame.clientHeight
    if (!frameHeight) frameHeight = Math.min(390, frameWidth / ratio)
    let mediaWidth = Number(node.mediaWidth)
    if (!mediaWidth) {
      const boxWidth = media.offsetWidth || frameWidth, boxHeight = media.offsetHeight || frameHeight
      mediaWidth = boxWidth && boxHeight ? Math.min(boxWidth, boxHeight * ratio) : frameWidth
    }
    return { x: Number(node.x) || 0, y: Number(node.y) || 0, frameWidth, frameHeight, mediaWidth }
  }
  function previewMediaResize(values) {
    if (!mediaResize) return
    const { card, frame, content, overlay } = mediaResize
    card.style.width = Math.round(values.frameWidth + MEDIA_BORDER) + 'px'
    card.style.left = Math.round(values.x) + 'px'
    card.style.top = Math.round(values.y) + 'px'
    frame.classList.add('is-custom')
    frame.style.height = Math.round(values.frameHeight) + 'px'
    content.style.width = Math.round(values.mediaWidth) + 'px'
    placeResizeOverlay(card, frame, overlay)
  }
  function resizeValues(drag, event) {
    const { mode, dir, start } = drag, zoom = s.viewport.zoom || 1
    const dx = (event.clientX - start.clientX) / zoom, dy = (event.clientY - start.clientY) / zoom
    if (mode === 'scale') {
      const horizontal = dir.includes('e') ? dx : dir.includes('w') ? -dx : 0
      const vertical = dir.includes('s') ? dy : dir.includes('n') ? -dy : 0
      const factors = []
      if (horizontal) factors.push((start.frameWidth + horizontal) / start.frameWidth)
      if (vertical) factors.push((start.frameHeight + vertical) / start.frameHeight)
      let factor = factors.length === 2 ? Math.abs(factors[0] - 1) >= Math.abs(factors[1] - 1) ? factors[0] : factors[1] : factors[0] || 1
      const minimum = Math.max(80 / start.frameWidth, 60 / start.frameHeight, 40 / start.mediaWidth)
      const maximum = Math.min(3000 / start.frameWidth, 6000 / start.frameHeight, 8000 / start.mediaWidth)
      factor = Math.max(minimum, Math.min(maximum, factor))
      const frameWidth = start.frameWidth * factor, frameHeight = start.frameHeight * factor
      return { frameWidth, frameHeight, mediaWidth: start.mediaWidth * factor, x: start.x - (dir.includes('w') ? frameWidth - start.frameWidth : 0), y: start.y - (dir.includes('n') ? frameHeight - start.frameHeight : 0) }
    }
    const frameWidth = Math.max(80, Math.min(3000, start.frameWidth + (dir.includes('e') ? dx : dir.includes('w') ? -dx : 0)))
    const frameHeight = Math.max(60, Math.min(6000, start.frameHeight + (dir.includes('s') ? dy : dir.includes('n') ? -dy : 0)))
    return { frameWidth, frameHeight, mediaWidth: start.mediaWidth, x: start.x - (dir.includes('w') ? frameWidth - start.frameWidth : 0), y: start.y - (dir.includes('n') ? frameHeight - start.frameHeight : 0) }
  }
  async function startResizeDrag(event, dir) {
    if (event.button !== 0 || !mediaResize || mediaResizeDrag) return
    event.preventDefault(); event.stopPropagation()
    const { nodeId, mode, card, frame, media } = mediaResize, clientX = event.clientX, clientY = event.clientY
    const release = view.beginInteraction(), targetBoard = s.boardId
    const drag = mediaResizeDrag = { nodeId, mode, dir, start: null, moved: false, values: null }
    card.classList.add('is-media-resize-dragging')
    const move = event => {
      if (mediaResizeDrag !== drag || !drag.start) return
      if (s.boardId !== targetBoard) { cancel(); return }
      drag.values = resizeValues(drag, event)
      drag.moved = true
      previewMediaResize(drag.values)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', cancel)
      card.classList.remove('is-media-resize-dragging')
    }
    const restore = () => {
      const node = s.state.boards.find(board => board.id === targetBoard)?.nodes.find(item => item.id === nodeId)
      if (node && mediaResize?.nodeId === nodeId) { applyMediaLayout(node, card, frame, mediaResize.content); card.style.left = node.x + 'px'; card.style.top = node.y + 'px'; placeResizeOverlay(card, frame, mediaResize.overlay) }
    }
    const finish = async () => {
      if (mediaResizeDrag !== drag) return
      cleanup()
      try {
        const values = drag.values
        if (!drag.moved || !values || s.boardId !== targetBoard) return
        await view.edit([{ type: 'update', id: drag.nodeId, patch: { x: Math.round(values.x), y: Math.round(values.y), frameWidth: Math.round(values.frameWidth), frameHeight: Math.round(values.frameHeight), mediaWidth: Math.round(values.mediaWidth) } }], { repaint: false, targetBoard, expectedRevision: drag.revision })
      } catch (error) {
        sdk.toast(error.message)
        release()
        await view.refresh().catch(() => {})
      } finally {
        if (mediaResizeDrag === drag) mediaResizeDrag = null
        release(); restore(); view.refreshCardLayout(); view.render()
      }
    }
    const cancel = () => {
      if (mediaResizeDrag !== drag) return
      cleanup()
      mediaResizeDrag = null
      release(); restore(); view.refreshCardLayout(); view.render()
    }
    drag.cancel = cancel
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    try {
      await view.prepareEdit()
      if (mediaResizeDrag !== drag) return
      if (mediaResize?.nodeId !== nodeId || s.boardId !== targetBoard) { cancel(); return }
      const node = view.board().nodes.find(item => item.id === nodeId)
      if (!node) { stopMediaResize(); return }
      drag.start = { ...mediaMetrics(node, card, frame, media), clientX, clientY }
      drag.revision = view.board().revision
    } catch (error) { cancel(); sdk.toast(error.message) }
  }
  function buildResizeOverlay(mode) {
    const overlay = el('div', { class: 'studio-resize-overlay is-' + mode, role: 'group', 'aria-label': mode === 'scale' ? '等比缩放素材' : '调整显示范围' })
    for (const dir of RESIZE_DIRECTIONS) {
      const handle = el('span', { class: 'studio-resize-handle', role: 'button', tabIndex: -1, 'aria-label': `向 ${dir} 调整` })
      handle.dataset.dir = dir
      handle.onpointerdown = event => { void startResizeDrag(event, dir) }
      overlay.append(handle)
    }
    return overlay
  }
  function startMediaResize(node, mode) {
    if (mediaResize?.nodeId === node.id && mediaResize.mode === mode) { stopMediaResize(); return }
    stopMediaResize()
    const card = view.cards.querySelector(`[data-node="${node.id}"]`)
    if (!card) return
    const frame = card.querySelector('.studio-media-frame'), content = frame?.querySelector('.studio-media-content'), media = content?.querySelector('img,video')
    if (!frame || !content || !media) return
    const overlay = buildResizeOverlay(mode)
    mediaResize = { nodeId: node.id, mode, card, frame, content, media, overlay }
    syncMediaResizeOverlay(node, card)
    const onKey = event => { if (event.key === 'Escape') { event.preventDefault(); stopMediaResize() } }
    const onPointer = event => {
      if (event.target?.closest?.('.studio-resize-handle, [data-action-id^="media-resize"]')) return
      stopMediaResize()
    }
    mediaResize.cleanup = () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onPointer, true) }
    window.addEventListener('keydown', onKey, true)
    setTimeout(() => { if (mediaResize?.overlay === overlay) document.addEventListener('pointerdown', onPointer, true) }, 0)
    sdk.toast(mode === 'scale' ? '拖拽素材边缘等比缩放，Esc 退出' : '拖拽显示框边缘裁剪，Esc 退出')
  }
  function hasCustomMediaDisplay(node) { return MEDIA_LAYOUT_FIELDS.some(key => node[key] !== undefined) || node.opacity !== undefined }
  async function resetMediaDisplay(node) {
    const keys = [...MEDIA_LAYOUT_FIELDS.filter(key => node[key] !== undefined), ...(node.opacity !== undefined ? ['opacity'] : [])]
    if (!keys.length) return
    if (mediaResize?.nodeId === node.id) stopMediaResize()
    await edit([{ type: 'update', id: node.id, patch: {}, unset: keys }], { repaint: false })
    const current = view.board().nodes.find(item => item.id === node.id)
    if (current) {
      view.syncRenderedNode(node.id, Object.fromEntries(keys.map(key => [key, undefined])))
      const card = view.cards.querySelector(`[data-node="${node.id}"]`)
      if (card) {
        const frame = card.querySelector('.studio-media-frame'), content = card.querySelector('.studio-media-content')
        if (frame && content) {
          applyMediaLayout(current, card, frame, content)
          applyMediaOpacity(current, card, content)
          syncOpacityPanel(current, card)
        }
      }
      view.refreshCardLayout()
    }
  }
  function mediaSelectionActions(nodes, type) {
    if (view.isOverview() || nodes.length !== 1 || nodes[0].type !== type || !s.state.assets[nodes[0].assetId]) return []
    const node = nodes[0]
    return [
      { id: 'media-resize-scale', label: '缩放素材', title: '拖拽边缘等比放大或缩小图片、视频', run: () => startMediaResize(node, 'scale') },
      { id: 'media-resize-frame', label: '调整显示框', title: '拖拽边缘调整显示范围，素材保持原大小并居中裁剪', run: () => startMediaResize(node, 'frame') },
      { id: 'media-opacity', label: '透明度', title: '调整图片或视频透明度，让后面的内容透出来', run: () => openOpacityPanel(node) },
      { id: 'media-reset', label: '重置显示', title: '恢复默认缩放、显示框和透明度', disabled: !hasCustomMediaDisplay(node), run: () => resetMediaDisplay(node) },
    ]
  }
  async function storeAsset(file, targetBoard = s.boardId, options = {}) {
    const uploaded = await uploadMedia(file, sdk.signal)
    if (sdk.signal?.aborted) throw Error('图片卡片插件已停止')
    return { targetBoard, asset: rememberAsset(uploaded, options) }
  }
  async function upload(file, extra = {}) {
    const { targetBoard, asset } = await storeAsset(file)
    await edit([{ type: 'add', node: { id: uuid(), type: mediaKind(asset), title: file.name, assetId: asset.id, ...position(), ...extra } }], { targetBoard })
    return asset
  }
  // 多图粘贴一次性提交，避免上传期间逐张出现、删除后又被后一张占回原位。
  async function pasteFiles(files, anchor, targetBoard) {
    if (files.length > 100) throw Error('一次最多粘贴 100 张图片')
    const uploaded = []
    for (const file of files) uploaded.push({ asset: (await storeAsset(file, targetBoard)).asset, name: file.name || '粘贴的图片.png' })
    const target = s.state.boards.find(board => board.id === targetBoard)
    if (!target) throw Error('粘贴目标画板已不存在')
    const occupied = target.nodes.map(node => ({ x: node.x, y: node.y })), base = anchor
    const operations = uploaded.map(({ asset, name }) => {
      const point = { x: Math.round(base.x), y: Math.round(base.y) }
      while (occupied.some(node => Math.abs(node.x - point.x) < 300 && Math.abs(node.y - point.y) < 280)) point.x += 340
      point.x = Math.max(-100000, Math.min(100000, point.x))
      point.y = Math.max(-100000, Math.min(100000, point.y))
      occupied.push({ ...point })
      return { type: 'add', node: { id: uuid(), type: mediaKind(asset), title: name, assetId: asset.id, ...point } }
    })
    await edit(operations, { targetBoard })
  }
  let pasteQueue = Promise.resolve()
  const queuePaste = work => {
    const task = pasteQueue.then(work, work)
    pasteQueue = task.catch(() => {})
    return task
  }
  const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true, hidden: true })
  fileInput.onchange = safe(async () => { for (const file of fileInput.files) await upload(file); fileInput.value = '' })
  const videoInput = el('input', { type: 'file', accept: 'video/mp4,video/webm', multiple: true, hidden: true })
  videoInput.onchange = safe(async () => { for (const file of videoInput.files) await upload(file); videoInput.value = '' })
  const assetInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,video/mp4,video/webm', multiple: true, hidden: true })
  assetInput.onchange = safe(async () => { for (const file of assetInput.files) await storeAsset(file); assetInput.value = '' })
  sdk.listen(stage, 'dragover', event => event.preventDefault())
  sdk.listen(stage, 'drop', safe(async event => {
    event.preventDefault()
    const multiple = event.dataTransfer.getData('application/x-cordis-studio-assets')
    if (multiple) {
      const ids = JSON.parse(multiple), point = coordinates(event)
      if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => !s.state.assets[id])) throw Error('一次最多拖入 100 份有效素材')
      await edit(ids.map((id, index) => ({ type: 'add', node: { id: uuid(), type: mediaKind(s.state.assets[id]), assetId: id, title: s.state.assets[id].name, x: Math.round(point.x + (index % 5) * 320), y: Math.round(point.y + Math.floor(index / 5) * 400) } })))
      return
    }
    const asset = s.state.assets[event.dataTransfer.getData(ASSET_DRAG_TYPE)]
    if (asset) {
      const point = coordinates(event)
      await add(mediaKind(asset), { assetId: asset.id, title: asset.name, ...point }, { fit: false })
      return
    }
    let offset = 0
    for (const file of event.dataTransfer.files) { await upload(file, { ...coordinates(event), y: coordinates(event).y + offset }); offset += 50 }
  }))
  sdk.listen(window, 'paste', event => {
    if (event.defaultPrevented || event.target?.closest?.('input,textarea,[contenteditable="true"]')) return
    const files = clipboardImages(event.clipboardData)
    if (!files.length) return
    event.preventDefault()
    const point = { ...(view.pointer() || position()) }, targetBoard = s.boardId
    // 连续 Ctrl+V 也按批次排队，位置在上一批写入后再计算，避免叠在一起。
    void safe(() => queuePaste(() => pasteFiles(files, point, targetBoard)))(event)
  })

  view.root.append(fileInput, videoInput, assetInput)
  sdk.listen(document, 'visibilitychange', () => {
    for (const player of view.cards.querySelectorAll('video')) {
      if (document.hidden) {
        if (player.hasAttribute('src')) player.dataset.src = player.getAttribute('src')
        releaseVideo(player)
      } else watchVideo(player, s.state.assets[player.dataset.assetId])
    }
  })
  view.menu(ctx, { id: 'text', label: '＋ 文字', order: 10, run: () => add('text') })
  view.menu(ctx, { id: 'image', label: '↑ 图片', order: 20, run: () => fileInput.click() })
  view.menu(ctx, { id: 'video', label: '↑ 视频', order: 40, run: () => videoInput.click() })
  view.menu(ctx, { id: 'lightweight-overview', label: () => lightweightOverview ? '轻量总览：开' : '轻量总览：关', title: overviewTitle, pressed: () => lightweightOverview, order: 50, className: 'studio-light-overview-toggle', run: () => {
    lightweightOverview = !lightweightOverview
    sdk.storage.local.setItem('studio-light-overview', lightweightOverview ? '1' : '0')
    syncLightweightButton(); view.setOverviewEnabled(lightweightOverview)
  } })
  syncLightweightButton()
  view.register(ctx, { id: 'text', label: '文字灵感', icon: 'T', output: true, height: 230,
    renderKey: () => null,
    renderOverview(node, card) { card.append(el('div', { class: 'studio-overview-summary' }, node.text || '文字灵感')) },
    actions: [{ label: '编辑文字', run: node => view.cards.querySelector(`[data-node="${node.id}"] textarea`)?.focus() }],
    render(node, card) { card.append(view.field(node, 'text', true)) },
  })
  view.register(ctx, { id: 'image', label: '图片', icon: '▧', output: true, height: 360,
    estimateSize: estimateMediaSize,
    renderKey: mediaRenderKey,
    overviewKey: overviewMediaKey,
    selectionActions: nodes => mediaSelectionActions(nodes, 'image'),
    attachCard(node, card) { syncMediaResizeOverlay(node, card); syncOpacityPanel(node, card) },
    renderOverview(node, card) {
      if (!s.state.assets[node.assetId]) { card.append(el('div', { class: 'studio-overview-placeholder' }, node.jobId ? pendingLabel(node, s) : '图片不可用')); return }
      const image = el('img', { class: 'studio-overview-image', src: imageUrl(node.assetId, 'small'), alt: node.title, draggable: false, loading: 'lazy' })
      image.ondblclick = event => { event.stopPropagation(); view.openMedia(node.assetId) }
      card.append(image)
    },
    actions: [{ label: '预览图片', run: node => view.openMedia(node.assetId) }],
    render(node, card) {
      if (renderPending(node, card, view, s)) return
      const asset = s.state.assets[node.assetId], image = el('img', { src: imageUrl(node.assetId), alt: node.title, draggable: false, loading: 'lazy' })
      image.title = '双击放大预览'
      image.ondblclick = event => { event.stopPropagation(); view.openMedia(node.assetId) }
      const foot = el('div', { class: 'studio-image-foot' }), frame = el('div', { class: 'studio-media-frame' }), content = el('div', { class: 'studio-media-content' })
      content.append(image); frame.append(content); applyMediaLayout(node, card, frame, content); applyMediaOpacity(node, card, content)
      foot.append(el('small', {}, asset ? `${asset.width} × ${asset.height}` : '素材不可用'), button('预览', () => view.openMedia(node.assetId)), el('a', { href: imageUrl(node.assetId, false), download: (asset?.name || '图片') + '.png' }, '下载'))
      card.append(frame, foot)
    },
  })
  view.register(ctx, { id: 'video', label: '视频', icon: '▷', output: true, height: 300, preserveDOM: node => Boolean(node.assetId),
    estimateSize: estimateMediaSize,
    renderKey: mediaRenderKey,
    overviewKey: overviewMediaKey,
    selectionActions: nodes => mediaSelectionActions(nodes, 'video'),
    renderOverview(node, card) {
      const asset = s.state.assets[node.assetId], preview = el('div', { class: 'studio-overview-placeholder studio-overview-video' })
      if (asset) {
        const cover = el('img', { class: 'studio-overview-video-cover', alt: (asset.name || '视频') + ' 封面', draggable: false, loading: 'lazy', decoding: 'async' })
        preview.append(cover, el('small', {}, Number(asset.duration || 0).toFixed(1) + 's · 双击预览'))
        posterRequests.set(cover, s.watchVideoPoster(cover, asset, 'small'))
        preview.ondblclick = event => { event.stopPropagation(); view.openMedia(node.assetId) }
      } else preview.append(el('span', {}, '▶'), el('small', {}, node.jobId ? pendingLabel(node, s) : '视频不可用'))
      card.append(preview)
    },
    attachCard(node, card) { watchVideo(card.querySelector('video'), s.state.assets[node.assetId]); syncMediaResizeOverlay(node, card); syncOpacityPanel(node, card) },
    detachCard(node, card) {
      const cover = card.querySelector('.studio-overview-video-cover')
      posterRequests.get(cover)?.(); posterRequests.delete(cover)
      const player = card.querySelector('video'); if (player) releaseVideo(player)
    },
    render(node, card) {
      const unplayed = !!node.sourceNodeId && node.played !== true, head = card.querySelector('.studio-card-head');
      card.classList.toggle('is-unplayed', unplayed);
      head.querySelector('.studio-video-unplayed')?.remove();
      if (unplayed) head.insertBefore(el('span', { class: 'studio-video-unplayed' }, '未播放'), head.lastElementChild);
      if (renderPending(node, card, view, s)) return
      const asset = s.state.assets[node.assetId], player = el('video', { preload: 'none', playsInline: true, draggable: false, 'aria-label': node.title + ' 视频播放' })
      // The card surface handles input; native floating controls would cover the frame.
      player.dataset.assetId = node.assetId
      player.setAttribute('disablepictureinpicture', '')
      player.setAttribute('disableremoteplayback', '')
      player.setAttribute('controlslist', 'noremoteplayback nofullscreen')
      const surface = el('div', { class: 'studio-video-surface studio-media-frame', title: '单击播放或暂停，按住拖动卡片' }), content = el('div', { class: 'studio-media-content' }), overlay = el('span', { class: 'studio-video-overlay', 'aria-hidden': 'true' }, '▶'), controls = el('div', { class: 'studio-video-controls' })
      const play = button('▶', () => togglePlay(), 'studio-video-play')
      const progress = el('input', { type: 'range', min: '0', max: '1000', step: '1', value: '0', 'aria-label': '视频进度' })
      const time = el('span', { class: 'studio-video-time' }, '0:00 / 0:00')
      const mute = button('🔊', () => { player.muted = !player.muted; syncPlayer() }, 'studio-video-mute')
      const volume = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: '1', 'aria-label': '音量' })
      const progressWrap = el('div', { class: 'studio-video-progress' })
      const markerA = el('span', { class: 'studio-video-loop-marker is-a', 'aria-hidden': 'true' }), markerB = el('span', { class: 'studio-video-loop-marker is-b', 'aria-hidden': 'true' })
      progressWrap.append(progress, markerA, markerB)
      const pointsPanel = el('div', { class: 'studio-video-loop-panel', hidden: true, role: 'group', 'aria-label': '两点循环' }), pointsStatus = el('small', { class: 'studio-video-loop-status' }), pointActions = el('div', { class: 'studio-video-loop-actions' })
      const setA = button('设 A 当前', () => setPointA(), 'studio-video-point-a'), setB = button('设 B 当前', () => setPointB(), 'studio-video-point-b'), clearPoints = button('清除', () => clearLoopPoints(), 'studio-video-point-clear')
      pointActions.append(setA, setB, clearPoints)
      pointsPanel.append(el('strong', {}, '两点循环'), pointsStatus, pointActions)
      const pointsButton = button('A-B', () => {
        pointsPanel.hidden = !pointsPanel.hidden
        pointsButton.setAttribute('aria-expanded', String(!pointsPanel.hidden))
      }, 'studio-video-loop-points')
      pointsButton.setAttribute('aria-expanded', 'false')
      pointsButton.setAttribute('aria-label', '两点循环设置')
      const loop = button('循环', async () => {
        const previous = node.loop, next = !previous
        node.loop = next; applyLoopMode(); if (next) normalizeLoopPosition(); syncPlayer()
        try {
          await edit([{ type: 'update', id: node.id, patch: { loop: next } }], { repaint: false })
          view.syncRenderedNode(node.id, { loop: next })
        } catch (error) { node.loop = previous; applyLoopMode(); syncPlayer(); throw error }
      }, 'studio-video-loop')
      let seeking = false, pendingSeek = null
      const durationOf = () => Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Number(asset?.duration) || 0
      let playedPending = false, loopFrame = null
      const format = value => {
        const seconds = Math.max(0, Math.floor(Number(value) || 0)), minutes = Math.floor(seconds / 60)
        return minutes + ':' + String(seconds % 60).padStart(2, '0')
      }
      const hasLoopPoints = () => Number.isFinite(node.loopA) || Number.isFinite(node.loopB)
      function loopRange() {
        if (!hasLoopPoints()) return null
        const start = node.loopA ?? 0, end = node.loopB ?? (durationOf() || Infinity)
        return end > start ? { start, end } : null
      }
      function stopLoopFrame() { if (loopFrame !== null) { window.cancelAnimationFrame?.(loopFrame); loopFrame = null } }
      function checkLoop() {
        if (!node.loop || seeking || player.paused || player.ended) return
        normalizeLoopPosition()
      }
      function loopFrameTick() {
        loopFrame = null; checkLoop(); startLoopFrame()
      }
      function startLoopFrame() {
        if (loopFrame === null && node.loop && hasLoopPoints() && !player.paused && !player.ended && typeof window.requestAnimationFrame === 'function') loopFrame = window.requestAnimationFrame(loopFrameTick)
      }
      function applyLoopMode() {
        player.loop = node.loop === true && !hasLoopPoints()
        if (!node.loop || player.loop) stopLoopFrame()
        else startLoopFrame()
      }
      function normalizeLoopPosition() {
        const range = loopRange()
        if (node.loop && range && (player.currentTime < range.start - .02 || player.currentTime >= range.end - .01)) player.currentTime = range.start
      }
      async function saveLoopPoints(patch, unset = []) {
        const keys = [...Object.keys(patch), ...unset], before = Object.fromEntries(keys.map(key => [key, node[key]]))
        Object.assign(node, patch); for (const key of unset) delete node[key]
        applyLoopMode(); syncPlayer()
        try {
          await edit([{ type: 'update', id: node.id, patch, ...(unset.length ? { unset } : {}) }], { repaint: false })
          view.syncRenderedNode(node.id, { ...patch, ...Object.fromEntries(unset.map(key => [key, undefined])) })
        } catch (error) {
          for (const key of keys) { if (before[key] === undefined) delete node[key]; else node[key] = before[key] }
          applyLoopMode(); syncPlayer(); throw error
        }
      }
      async function setPointA() {
        const duration = Number(player.duration) || 0
        let value = Math.max(0, Number(player.currentTime) || 0)
        if (duration > 0) value = Math.min(value, Math.max(0, duration - .05))
        value = Math.round(value * 1000) / 1000
        const unset = Number.isFinite(node.loopB) && node.loopB <= value ? ['loopB'] : []
        await saveLoopPoints({ loop: true, loopA: value }, unset)
      }
      async function setPointB() {
        const duration = Number(player.duration) || 0
        let value = Math.max(0, Number(player.currentTime) || 0)
        if (duration > 0) value = Math.min(value, duration)
        value = Math.round(value * 1000) / 1000
        if (value <= (node.loopA ?? 0) + .02) { sdk.toast(node.loopA === undefined ? 'B 点需要晚于视频开头' : 'B 点需要晚于 A 点'); return }
        await saveLoopPoints({ loop: true, loopB: value })
      }
      async function clearLoopPoints() { await saveLoopPoints({}, ['loopA', 'loopB']) }
      function syncPlayer() {
        const playing = !player.paused && !player.ended, range = loopRange(), duration = durationOf()
        play.textContent = playing ? 'Ⅱ' : '▶'; play.setAttribute('aria-label', playing ? '暂停视频' : '播放视频')
        surface.classList.toggle('is-playing', playing)
        mute.textContent = player.muted || player.volume === 0 ? '🔇' : '🔊'; mute.setAttribute('aria-label', player.muted ? '取消静音' : '静音')
        volume.value = String(player.muted ? 0 : player.volume)
        loop.classList.toggle('is-active', node.loop === true); loop.setAttribute('aria-pressed', String(node.loop === true))
        loop.title = node.loop ? range ? '关闭两点循环' : '关闭整段循环' : range ? '开启两点循环' : '开启整段循环'
        const startLabel = Number.isFinite(node.loopA) ? 'A ' + format(node.loopA) : '开头'
        const endLabel = Number.isFinite(node.loopB) ? 'B ' + format(node.loopB) : '循环到结尾'
        pointsButton.classList.toggle('is-active', !!range); pointsButton.setAttribute('aria-pressed', String(!!range))
        pointsStatus.textContent = range ? startLabel + ' · ' + endLabel : '设置 A 或 B 点后自动循环'
        pointsButton.title = range ? '两点循环：' + pointsStatus.textContent : '设置两点循环'
        clearPoints.disabled = !range
        markerA.hidden = !Number.isFinite(node.loopA) || !duration; markerB.hidden = !Number.isFinite(node.loopB) || !duration
        if (!markerA.hidden) markerA.style.left = Math.max(0, Math.min(100, node.loopA / duration * 100)) + '%'
        if (!markerB.hidden) markerB.style.left = Math.max(0, Math.min(100, node.loopB / duration * 100)) + '%'
        if (!seeking && pendingSeek === null) progress.value = duration ? String(player.currentTime / duration * 1000) : '0'
        time.textContent = format(pendingSeek === null ? player.currentTime : pendingSeek * duration) + ' / ' + format(duration)
      }
      function togglePlay() { loadVideo(player); if (player.paused || player.ended) void player.play().catch(() => {}); else player.pause() }
      async function markPlayed() {
        if (playedPending || !node.sourceNodeId || node.played === true) return
        playedPending = true
        try {
          await edit([{ type: 'update', id: node.id, patch: { played: true } }], { repaint: false })
          node.played = true
          card.classList.remove('is-unplayed')
          card.querySelector('.studio-video-unplayed')?.remove()
          view.syncRenderedNode(node.id, { played: true })
        } finally { playedPending = false }
      }
      applyLoopMode()
      player.onplay = () => { normalizeLoopPosition(); syncPlayer(); startLoopFrame(); void safe(markPlayed)() }
      player.onpause = () => { stopLoopFrame(); syncPlayer() }
      player.onended = () => {
        stopLoopFrame()
        const range = loopRange()
        if (node.loop && range) { player.currentTime = range.start; void player.play()?.catch(() => {}) }
        syncPlayer()
      }
      function applySeek() {
        if (pendingSeek === null || !Number.isFinite(player.duration) || player.duration <= 0) return
        player.currentTime = pendingSeek * player.duration; pendingSeek = null
      }
      player.onloadedmetadata = () => { applySeek(); syncPlayer(); applyLoopMode() }
      player.onemptied = () => { pendingSeek = null; seeking = false; syncPlayer() }
      player.ontimeupdate = () => { checkLoop(); syncPlayer() }
      player.onvolumechange = syncPlayer
      progress.oninput = () => { seeking = true; pendingSeek = Number(progress.value) / 1000; loadVideo(player); applySeek(); syncPlayer() }
      progress.onchange = () => { seeking = false; syncPlayer() }
      volume.oninput = () => { player.muted = Number(volume.value) === 0; player.volume = Number(volume.value); syncPlayer() }
      controls.append(play, progressWrap, time, mute, volume, pointsButton, loop)
      content.append(player, overlay)
      surface.append(content, controls, pointsPanel)
      applyMediaLayout(node, card, surface, content)
      applyMediaOpacity(node, card, content)
      surface.onclick = event => { if (!event.target.closest('button,input,.studio-video-loop-panel')) togglePlay() }
      const foot = el('div', { class: 'studio-image-foot' })
      foot.append(el('small', {}, asset ? `${asset.width} × ${asset.height} · ${Number(asset.duration || 0).toFixed(1)} 秒` : '素材不可用'), el('a', { href: asset ? mediaUrl(asset) : '', download: (asset?.name || '视频') + '.' + (asset?.extension || 'mp4') }, '下载视频'))
      card.append(surface, foot); syncPlayer()
    },
  })

  createLibraryBrowser(ctx, sdk, view, s, storeAsset)
  ctx.effect(() => () => { fileInput.remove(); videoInput.remove(); assetInput.remove() })
  view.extend(ctx, 'media-resize', {
    refresh() {
      if (!mediaResize) return
      if (!view.board().nodes.some(node => node.id === mediaResize.nodeId)) stopMediaResize()
    },
    dispose: stopMediaResize,
  })
  view.extend(ctx, 'media-opacity', {
    refresh() {
      if (opacityState && !view.board().nodes.some(node => node.id === opacityState.nodeId)) closeOpacityPanel()
    },
    dispose() { closeOpacityPanel(); opacityPanel?.remove(); opacityPanel = null },
  })
}
