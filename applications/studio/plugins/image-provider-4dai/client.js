import { baseUrl as defaultBaseUrl, channels, configPath } from './channels.js'

export default function (ctx, sdk) {
  for (const channel of channels) renderSettings(ctx, sdk, channel)
}

function renderSettings(ctx, sdk, channel) {
  const s = ctx.canvasSession, view = ctx.canvasUI, { el, button, refresh } = view
  const { id, label, settingsLabel } = channel
  const settings = el('dialog', { class: 'studio-dialog', 'aria-label': settingsLabel + ' 图片模型设置' })
  const baseUrl = el('input', { 'aria-label': settingsLabel + ' 接口地址', placeholder: defaultBaseUrl })
  const model = el('select', { 'aria-label': settingsLabel + ' 模型' })
  const key = el('input', { type: 'password', autocomplete: 'new-password', 'aria-label': settingsLabel + ' API Key', placeholder: '留空保留已配置 Key' })
  const state = el('p')
  settings.append(el('h2', {}, label), state, el('label', {}, '接口地址'), baseUrl, el('label', {}, '模型'), model, el('label', {}, 'API Key'), key,
    el('small', {}, '支持文生图和参考图编辑。Key 仅存储在本机服务端；留空保存会保留当前 Key。'),
    button('保存 ' + settingsLabel + ' 设置', async () => { await sdk.request(configPath(channel), 'POST', { baseUrl: baseUrl.value, model: model.value, apiKey: key.value }); key.value = ''; settings.close(); await refresh(); view.render() }, 'studio-primary'),
    button('取消', () => { key.value = ''; settings.close() }))
  settings.addEventListener('close', () => { key.value = '' })
  const entry = button('⚙ ' + settingsLabel, () => {
    const provider = (s.state.providers || []).find(item => item.id === id), choices = provider?.models || channel.models
    baseUrl.value = provider?.baseUrl || defaultBaseUrl; key.value = ''
    model.replaceChildren(...choices.map(item => el('option', { value: item.id }, item.label)))
    model.value = provider?.model || choices[0].id
    state.textContent = provider?.hasKey ? '已配置 Key · 留空保存会继续使用当前 Key' : '尚未配置 API Key'
    settings.showModal()
  }, 'studio-settings')
  view.side.append(entry); view.root.append(settings)
  ctx.effect(() => () => { entry.remove(); settings.remove() })
}
