import { pixelChannel, pixelChannels } from './channels.js'

export default function (ctx, sdk) {
  const s = ctx.canvasSession, view = ctx.canvasUI, { el, button, refresh } = view
  for (const channel of pixelChannels) {
    const original = channel === pixelChannel, title = original ? '图片服务' : channel.label
    const settings = el('dialog', { class: 'studio-dialog', 'aria-label': title + '设置' })
    const serviceUrl = el('input', { 'aria-label': original ? '图片接口地址' : title + ' 接口地址' })
    const model = el('select', { 'aria-label': channel.label + ' 默认模型' })
    const key = el('input', { type: 'password', autocomplete: 'new-password', 'aria-label': original ? '图片 API Key' : title + ' API Key', placeholder: '留空保留已配置 Key' })
    const status = el('p')
    settings.append(el('h2', {}, title), status, el('label', {}, '接口地址'), serviceUrl, el('label', {}, '默认模型'), model,
      el('small', {}, '生成卡片可单独选择模型，未指定时使用这里的默认模型。'), el('label', {}, 'API Key'), key,
      button(original ? '保存设置' : '保存 ' + title + ' 设置', async () => {
        await sdk.request(channel.configPath, 'POST', { baseUrl: serviceUrl.value, model: model.value, apiKey: key.value })
        key.value = ''; settings.close(); await refresh(); view.render()
      }, 'studio-primary'), button('取消', () => { key.value = ''; settings.close() }))
    settings.addEventListener('close', () => { key.value = '' })
    const entry = button('⚙ ' + title, () => {
      const provider = (s.state.providers || []).find(p => p.id === channel.id)
      serviceUrl.value = provider?.baseUrl || channel.baseUrl
      const choices = provider?.models || channel.models
      model.replaceChildren(...choices.map(item => el('option', { value: item.id }, item.label)))
      model.value = provider?.model || channel.defaultModel
      status.textContent = channel.label + (provider?.hasKey ? ' · 已配置 Key' : ' · 未配置 Key') + ' · Key 仅存储在本机服务端'
      key.value = ''; settings.showModal()
    }, 'studio-settings')
    view.side.append(entry); view.root.append(settings)
    ctx.effect(() => () => { entry.remove(); settings.remove() })
  }
}
