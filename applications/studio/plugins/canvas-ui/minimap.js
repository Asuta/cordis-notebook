const width = 240, height = 140, pad = 10
const colors = { text: '#ae92ce', generator: '#80ae69', image: '#669dce', video: '#d8a353' }

export function createMinimap({ el, button, stage, s, visibleNodes, storage, size, navigate }) {
  const root = el('aside', { class: 'studio-minimap', 'aria-label': '画布小地图' })
  const toggle = button('小地图', () => {
    setOpen(!open)
    storage.setItem('studio-minimap', open ? '1' : '0')
  }, 'studio-minimap-toggle')
  const map = el('div', { class: 'studio-minimap-map', tabIndex: 0, role: 'group', 'aria-label': '点击或拖动定位，方向键平移画布' })
  const canvas = el('canvas', { width: width * 2, height: height * 2, 'aria-hidden': 'true' })
  const frame = el('div', { class: 'studio-minimap-frame' })
  map.append(canvas, frame); root.append(toggle, map)
  let open, projection, gesture, raf = null, dirty = true, stopped = false

  function setOpen(value) {
    open = value; map.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    toggle.title = open ? '隐藏小地图' : '显示小地图'
    toggle.setAttribute('aria-label', toggle.title)
    if (open) refresh(true)
  }

  // Keep the drawing independent of mounted cards and media. Panning inside
  // the current extent only moves the viewport overlay.
  function draw(view) {
    const board = s.board(), boxes = new Map()
    let left = view.x, top = view.y, right = left + view.w, bottom = top + view.h
    for (const node of visibleNodes()) {
      const { width: w, height: h } = size(node)
      const { x, y, type } = node
      boxes.set(node.id, { x, y, w, h, type })
      left = Math.min(left, x); top = Math.min(top, y)
      right = Math.max(right, x + w); bottom = Math.max(bottom, y + h)
    }
    const k = Math.min((width - pad * 2) / (right - left), (height - pad * 2) / (bottom - top))
    const ox = (width - (left + right) * k) / 2, oy = (height - (top + bottom) * k) / 2
    projection = { k, ox, oy, boardId: board.id, zoom: s.viewport.zoom }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(2, 0, 0, 2, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.beginPath(); ctx.strokeStyle = '#8da48aaa'; ctx.lineWidth = .8
    for (const edge of board.edges) {
      const a = boxes.get(edge.from), b = boxes.get(edge.to)
      if (!a || !b) continue
      ctx.moveTo(ox + (a.x + a.w) * k, oy + (a.y + 40) * k)
      ctx.lineTo(ox + b.x * k, oy + (b.y + 40) * k)
    }
    ctx.stroke()
    for (const box of boxes.values()) {
      ctx.fillStyle = colors[box.type] || '#8f9d95'
      ctx.fillRect(ox + box.x * k, oy + box.y * k, Math.max(2, box.w * k), Math.max(2, box.h * k))
    }
  }

  function paint() {
    raf = null
    if (!open || stopped || !stage.clientWidth || !stage.clientHeight) return
    const { x, y, zoom } = s.viewport
    const view = { x: -x / zoom, y: -y / zoom, w: stage.clientWidth / zoom, h: stage.clientHeight / zoom }
    const p = projection
    if (p?.boardId !== s.boardId) gesture = null
    if (!gesture && (dirty || !p || p.zoom !== zoom || p.boardId !== s.boardId ||
        p.ox + view.x * p.k < 0 || p.oy + view.y * p.k < 0 ||
        p.ox + (view.x + view.w) * p.k > width || p.oy + (view.y + view.h) * p.k > height)) {
      draw(view); dirty = false
    }
    const { ox, oy, k } = projection
    frame.style.left = (ox + (view.x + view.w / 2) * k) / width * 100 + '%'
    frame.style.top = (oy + (view.y + view.h / 2) * k) / height * 100 + '%'
    frame.style.width = view.w * k / width * 100 + '%'
    frame.style.height = view.h * k / height * 100 + '%'
  }
  function refresh(redraw = false) {
    dirty ||= redraw
    if (open && !stopped && raf === null) raf = window.requestAnimationFrame(paint)
  }

  function locate(event) {
    if (gesture?.id !== event.pointerId || projection.boardId !== s.boardId) return
    const { rect } = gesture, { ox, oy, k } = projection
    const x = Math.max(0, Math.min(width, (event.clientX - rect.left) * width / rect.width))
    const y = Math.max(0, Math.min(height, (event.clientY - rect.top) * height / rect.height))
    navigate((x - ox) / k, (y - oy) / k, event.type === 'pointerdown')
  }
  map.onpointerdown = event => {
    if (gesture || event.button !== 0 || projection?.boardId !== s.boardId || s.held) return
    event.preventDefault(); event.stopPropagation()
    gesture = { id: event.pointerId, rect: map.getBoundingClientRect() }
    map.setPointerCapture(event.pointerId); locate(event)
  }
  map.onpointermove = event => { event.stopPropagation(); if (gesture) locate(event) }
  map.onpointerup = map.onpointercancel = map.onlostpointercapture = event => {
    event.stopPropagation()
    if (event.pointerId !== gesture?.id) return
    gesture = null; refresh()
  }
  map.onwheel = event => { event.stopPropagation(); event.preventDefault() }
  map.onkeydown = event => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!dir) return
    event.preventDefault(); event.stopPropagation()
    const { x, y, zoom } = s.viewport
    navigate((stage.clientWidth * (.5 + dir[0] / 3) - x) / zoom, (stage.clientHeight * (.5 + dir[1] / 3) - y) / zoom, !event.repeat)
  }
  setOpen(storage.getItem('studio-minimap') !== '0')
  return { root, refresh, dispose() { stopped = true; if (raf !== null) window.cancelAnimationFrame(raf) } }
}
