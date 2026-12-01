import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const BUNDLE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const WORKBENCH_UI = readFileSync(new URL('../templates/workbench-ui.js', import.meta.url), 'utf8')
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function createMiniEnv({ withHostPrimitives = false, throwStorage = false } = {}) {
  const storage = new Map()
  const listeners = new Map()
  const dispatched = []
  const primitiveCalls = { Button: 0, Input: 0, Checkbox: 0, Menu: 0, Modal: 0, Switch: 0 }
  const portalOverlays = []

  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type
      this.detail = init.detail
    }
  }

  const document = {
    baseURI: 'http://127.0.0.1:8181/',
    fullscreenElement: null,
    activeElement: null,
    body: { append() {} },
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      return { tag, setAttribute() {}, click() {}, remove() {}, style: {} }
    },
    querySelectorAll(selector) {
      if (selector.includes('[data-dsh-portal-synced]')) return portalOverlays
      return []
    },
  }

  const window = {
    CustomEvent,
    document,
    localStorage: {
      getItem(key) {
        if (throwStorage) throw new Error('storage blocked')
        return storage.has(key) ? storage.get(key) : null
      },
      setItem(key, value) {
        if (throwStorage) throw new Error('storage blocked')
        storage.set(key, String(value))
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent(event) {
      dispatched.push(event)
      for (const fn of listeners.get(event.type) || []) fn(event)
      return true
    },
    confirm: () => true,
    __ModuleLoader__: { load() {} },
  }

  const hookStores = new Map()
  let activeStore = { states: [], cursor: 0 }
  let idCounter = 0
  const effects = []

  const React = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false && child !== true)
      return { type, props: { ...(props || {}), children: flat.length <= 1 ? flat[0] : flat }, children: flat }
    },
    cloneElement(element, extraProps, ...children) {
      const flat = children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false && child !== true)
      return {
        type: element.type,
        props: { ...element.props, ...(extraProps || {}), children: flat.length ? (flat.length === 1 ? flat[0] : flat) : element.props.children },
        children: flat.length ? flat : element.children,
      }
    },
    forwardRef(render) {
      return function ForwardRef(props) { return render(props, props?.ref || null) }
    },
    useState(initial) {
      const store = activeStore
      const idx = store.cursor++
      if (!(idx in store.states)) store.states[idx] = typeof initial === 'function' ? initial() : initial
      const set = next => { store.states[idx] = typeof next === 'function' ? next(store.states[idx]) : next }
      return [store.states[idx], set]
    },
    useRef(initial) {
      const store = activeStore
      const idx = store.cursor++
      if (!(idx in store.states)) store.states[idx] = { current: initial }
      return store.states[idx]
    },
    useMemo(fn) {
      return fn()
    },
    useCallback(fn) {
      return fn
    },
    useId() {
      return 'id-' + (++idCounter)
    },
    useEffect(fn) {
      effects.push(fn)
    },
    useLayoutEffect(fn) {
      effects.push(fn)
    },
  }

  const hostPrimitives = {
    Button({ variant = 'ghost', size = 'md', icon, className, children, ...rest }) {
      primitiveCalls.Button++
      return React.createElement('button', { 'data-host-primitive': 'Button', 'data-host-variant': variant, 'data-host-size': size, className, ...rest }, icon, children)
    },
    Input({ icon, className, ...rest }) {
      primitiveCalls.Input++
      return React.createElement('span', { 'data-host-primitive': 'Input', className }, icon, React.createElement('input', rest))
    },
    Checkbox({ checked, onChange, label, disabled, className }) {
      primitiveCalls.Checkbox++
      return React.createElement('label', { 'data-host-primitive': 'Checkbox', className },
        React.createElement('input', { type: 'checkbox', checked, disabled, onChange: e => onChange?.(Boolean(e?.target?.checked)) }),
        React.createElement('span', null, label))
    },
    Switch({ checked, onChange, label, disabled, className }) {
      primitiveCalls.Switch++
      return React.createElement('button', { 'data-host-primitive': 'Switch', role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, className, onClick: () => onChange?.(!checked) })
    },
    Menu({ open, anchor, items = [], children, selectedId, onSelect, onClose, className }) {
      primitiveCalls.Menu++
      return React.createElement('div', { 'data-host-primitive': 'Menu', className },
        anchor,
        open ? React.createElement('div', { role: 'menu', 'data-selected-id': selectedId },
          items.map(item => React.createElement('button', { key: item.id, role: 'menuitemradio', 'aria-checked': item.id === selectedId, onClick: () => { onSelect?.(item.id); onClose?.() } }, item.label)),
          children) : null)
    },
    Modal({ open, children, title, onClose, className }) {
      primitiveCalls.Modal++
      if (!open) return null
      return React.createElement('div', { 'data-host-primitive': 'Modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, className, onClose }, children)
    },
  }

  function expand(node, path = '0') {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, path + '.' + idx))
    if (typeof node.type === 'function') {
      const key = path + ':' + (node.props?.key ?? '') + ':' + (node.type.name || 'fn')
      let store = hookStores.get(key)
      if (!store) {
        store = { states: [], cursor: 0 }
        hookStores.set(key, store)
      }
      store.cursor = 0
      const prevStore = activeStore
      activeStore = store
      let rendered
      try {
        rendered = node.type(node.props || {})
      } finally {
        activeStore = prevStore
      }
      return expand(rendered, path)
    }
    const expandedChildren = (node.children || []).map((child, idx) => expand(child, path + '.' + idx)).flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true)
    if (typeof node.props?.ref === 'function') {
      const attrs = new Map()
      const portalDialog = {
        attrs: new Map(),
        setAttribute(k, v) { this.attrs.set(k, String(v)) },
        hasAttribute(k) { return this.attrs.has(k) },
        getAttribute(k) { return this.attrs.get(k) ?? null },
      }
      portalOverlays.push(portalDialog)
      const domNode = {
        attrs,
        setAttribute(k, v) { attrs.set(k, String(v)) },
        hasAttribute(k) { return attrs.has(k) },
        closest(sel) { return sel.includes('dialog') ? portalDialog : null },
      }
      node.props.ref(domNode)
      node.syncedDom = { domNode, portalDialog }
    }
    return { ...node, children: expandedChildren }
  }

  function render(Component, props = {}) {
    idCounter = 0
    effects.length = 0
    return expand(React.createElement(Component, props))
  }

  function findAll(node, predicate, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, predicate, out)
      return out
    }
    if (predicate(node)) out.push(node)
    for (const child of node.children || []) findAll(child, predicate, out)
    return out
  }

  let loaded
  window.__ModuleLoader__.load = entry => { loaded = entry }
  runInNewContext(BUNDLE, {
    window,
    document,
    CustomEvent,
    Event: CustomEvent,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, value: { projects: [], archivedProjects: [], environment: { ready: true, hint: 'Ready' }, templates: [{ id: 'title', zh: '标题卡', en: 'Title card' }], jobs: [] } }),
    }),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    URL,
    URLSearchParams,
  })

  let primitivesRequested = 0
  const plugin = loaded.factory(name => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      primitivesRequested++
      if (withHostPrimitives) return hostPrimitives
    }
    throw new Error('Module not mounted: ' + name)
  })

  return { window, document, storage, dispatched, primitiveCalls, primitivesRequested: () => primitivesRequested, portalOverlays, React, plugin, render, findAll, effects }
}

test('Save and continue uses the same field validation as the editor', async () => {
  const env = createMiniEnv()
  const registrations = []
  const locale = { getSnapshot: () => ({ active: 'zh' }) }
  env.plugin.apply({ locale, slots: { inject(_name, fn) { fn() }, register(meta, component) { registrations.push({ meta, component }); return () => {} } } })
  const view = registrations.find(item => item.meta.name === 'main').component
  const render = () => env.render(view, { workbench: true, locale })
  let tree = render()
  for (const effect of [...env.effects]) await effect()
  await new Promise(resolve => setImmediate(resolve))
  tree = render()
  const find = predicate => env.findAll(tree, predicate)[0]
  const button = label => find(node => node.type === 'button' && node.children.includes(label))
  await button('新建视频').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  tree = render()
  find(node => node.props?.['data-director-mode'] === 'form').props.onClick()
  tree = render()
  const change = (suffix, value) => {
    find(node => node.type === 'input' && node.props.id?.endsWith(suffix)).props.onChange({ target: { value } })
    tree = render()
  }
  for (const [title, duration, valid] of [['', '12', false], ['关于春天', '31', false], ['关于春天', '', false], ['关于春天', '12', true]]) {
    change('-title', title)
    change('-duration', duration)
    assert.equal(Boolean(button('保存工程').props.disabled), !valid)
    button('返回项目').props.onClick()
    tree = render()
    assert.equal(Boolean(button('保存后继续').props.disabled), !valid)
    assert.equal(Boolean(button('放弃修改并继续').props.disabled), false)
    button('留在当前').props.onClick()
    tree = render()
  }
})

test('Workbench UI v2 integrates @deepseek-ai/dsh-client-ui-primitives lazily and falls back cleanly in standalone DOM', async () => {
  const hostEnv = createMiniEnv({ withHostPrimitives: true })
  assert.equal(hostEnv.primitivesRequested(), 0, 'must not require ui-primitives eagerly during module load')

  const registrations = []
  hostEnv.plugin.apply({
    locale: { getSnapshot: () => ({ active: 'zh' }) },
    slots: {
      inject(_name, fn) { fn() },
      register(meta, component) { registrations.push({ meta, component }); return () => {} },
    },
  })
  assert.equal(hostEnv.primitivesRequested(), 0, 'must not require ui-primitives eagerly during slot registration')

  const main = registrations.find(row => row.meta.name === 'main')
  let tree = hostEnv.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  for (const effect of [...hostEnv.effects]) await effect()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  tree = hostEnv.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })

  assert.ok(hostEnv.primitivesRequested() > 0, 'ui-primitives should resolve lazily on component render')
  assert.ok(hostEnv.primitiveCalls.Button > 0, 'host Button primitive should be used')
  assert.ok(hostEnv.primitiveCalls.Menu > 0, 'host Menu primitive should be used by header StyleSwitcher')

  const rootSection = hostEnv.findAll(tree, n => n.type === 'section' && n.props?.['data-dsh-style'])[0]
  assert.ok(rootSection, 'workbench root section carries data-dsh-style')
  assert.equal(rootSection.props['data-dsh-style'], 'harness')
  assert.equal(rootSection.props['data-dsh-font'], 'auto')
  assert.equal(rootSection.props['data-main'], 'true')

  // Switch to New video view and verify host Input primitive is used
  const newBtn = hostEnv.findAll(tree, n => n.type === 'button' && n.props?.['data-host-primitive'] === 'Button' && JSON.stringify(n.children).includes('新建视频'))[0]
  assert.ok(newBtn, 'New video button rendered via host Button primitive')
  await newBtn.props.onClick()
  tree = hostEnv.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.ok(hostEnv.primitiveCalls.Input > 0, 'host Input primitive used for video studio fields')

  // Verify standalone fallback mode when @deepseek-ai/dsh-client-ui-primitives is unavailable
  const fallbackEnv = createMiniEnv({ withHostPrimitives: false, throwStorage: true })
  const fallbackRegs = []
  fallbackEnv.plugin.apply({
    locale: { getSnapshot: () => ({ active: 'en' }) },
    slots: {
      inject(_name, fn) { fn() },
      register(meta, component) { fallbackRegs.push({ meta, component }); return () => {} },
    },
  })
  const fallbackComp = fallbackRegs.find(r => r.meta.name === 'main').component
  fallbackEnv.render(fallbackComp, { workbench: true, locale: { getSnapshot: () => ({ active: 'en' }) } })
  for (const effect of [...fallbackEnv.effects]) await effect()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  const fallbackTree = fallbackEnv.render(fallbackComp, { workbench: true, locale: { getSnapshot: () => ({ active: 'en' }) } })
  const fallbackRoot = fallbackEnv.findAll(fallbackTree, n => n.type === 'section' && n.props?.['data-dsh-style'])[0]
  assert.equal(fallbackRoot.props['data-dsh-style'], 'harness')
  assert.equal(fallbackRoot.props['data-dsh-font'], 'auto')
  const icons = fallbackEnv.findAll(fallbackTree, n => n.type === 'svg' && n.props?.['data-dsh-icon'])
  assert.ok(icons.some(svg => svg.props['data-dsh-icon'] === 'plus'))
  assert.ok(icons.some(svg => svg.props['data-dsh-icon'] === 'refresh'))
  assert.ok(icons.some(svg => svg.props['data-dsh-icon'] === 'down'))
})

test('13-preset StyleSwitcher & 8-preset FontSwitcher (default arcade) sync localStorage, custom events, and portaled Dialog overlays', () => {
  const env = createMiniEnv({ withHostPrimitives: false })
  const sandbox = {
    window: env.window,
    document: env.document,
    CustomEvent: env.window.CustomEvent,
    React: env.React,
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', sandbox)
  const W = sandbox.__W
  assert.ok(W.styles.includes(String.raw`.w-tour-layer[popover]:is(:popover-open, .\:popover-open)`), 'evaluated CSS contains .\\:popover-open polyfill selector')

  const expectedStyles = ['harness', 'cream', 'claude', 'pixel8bit', 'mint', 'glass', 'eink', 'blueprint', 'risograph', 'win98', 'songhui', 'frutiger', 'gazette']
  const expectedFonts = ['arcade', 'auto', 'songkai', 'fangsong', 'poster', 'retro98', 'serif', 'modern']
  assert.deepEqual([...W.DSH_STYLES.map(s => s.id)], expectedStyles)
  assert.deepEqual([...W.DSH_FONTS.map(f => f.id)], expectedFonts)
  assert.equal(W.DSH_DEFAULT_FONT, 'auto')
  assert.equal(W.readDshFont(env.window), 'auto')

  function StudioFixture() {
    return env.React.createElement('div', null,
      env.React.createElement(W.Page, { workbench: true, lang: 'zh', icon: PKG.name === 'dsh-hyperframes' ? 'layers' : 'play', title: 'Studio' }, 'content'),
      env.React.createElement(W.Dialog, { title: '导出前检查', closeLabel: '关闭', onClose() {} }, 'dialog-body'))
  }

  let tree = env.render(StudioFixture)
  const rootSection = env.findAll(tree, n => n.type === 'section' && n.props?.['data-dsh-style'])[0]
  assert.equal(rootSection.props['data-dsh-font'], 'auto')

  const trigger = env.findAll(tree, n => n.type === 'button' && n.props?.className?.includes('dsh-style-trigger'))[0]
  assert.ok(trigger, 'StyleSwitcher trigger renders in Page header')
  assert.equal(trigger.props['aria-expanded'], false)

  const fontTrigger = env.findAll(tree, n => n.type === 'button' && n.props?.className?.includes('dsh-font-trigger'))[0]
  assert.ok(fontTrigger, 'FontSwitcher trigger renders beside StyleSwitcher in Page header')
  assert.equal(fontTrigger.props['aria-expanded'], false)

  trigger.props.onClick()
  tree = env.render(StudioFixture)
  const openTrigger = env.findAll(tree, n => n.type === 'button' && n.props?.className?.includes('dsh-style-trigger'))[0]
  assert.equal(openTrigger.props['aria-expanded'], true)
  const menuItems = env.findAll(tree, n => n.type === 'button' && n.props?.role === 'menuitemradio')
  assert.equal(menuItems.length, 13, 'all 13 style presets appear in menu')

  fontTrigger.props.onClick()
  tree = env.render(StudioFixture)
  const openFontTrigger = env.findAll(tree, n => n.type === 'button' && n.props?.className?.includes('dsh-font-trigger'))[0]
  assert.equal(openFontTrigger.props['aria-expanded'], true)
  const fontMenuItems = env.findAll(tree, n => n.type === 'button' && n.props?.role === 'menuitemradio')
  assert.equal(fontMenuItems.length, 8, 'all 8 font presets appear in menu')

  for (const styleId of expectedStyles) {
    W.writeDshStyle(styleId, env.window)
    assert.equal(env.storage.get('dsh-stardust:ui-style'), styleId)
    assert.equal(env.dispatched.at(-1)?.type, 'dsh-stardust-style')
    assert.equal(env.dispatched.at(-1)?.detail?.style, styleId)
    for (const overlay of env.portalOverlays) {
      assert.equal(overlay.getAttribute('data-dsh-style'), styleId, 'portaled dialog receives synced data-dsh-style')
      assert.equal(overlay.getAttribute('data-window-drag-exclude'), '', 'portaled dialog receives data-window-drag-exclude')
    }
  }

  for (const fontId of [...expectedFonts.slice(1), 'arcade']) {
    W.writeDshFont(fontId, env.window)
    assert.equal(env.storage.get('dsh-stardust:ui-font'), fontId)
    assert.equal(env.dispatched.at(-1)?.type, 'dsh-stardust-font')
    assert.equal(env.dispatched.at(-1)?.detail?.font, fontId)
    for (const overlay of env.portalOverlays) {
      assert.equal(overlay.getAttribute('data-dsh-font'), fontId, 'portaled dialog receives synced data-dsh-font')
    }
  }
})

test('v3 13 themes, 8 font pairings, deepened materiality, 48px header, sliding tabs, resizer, skeleton, row actions & update footer are preserved', () => {
  // 1. Never too dark: soft breathable slate in host dark mode, no pitch-black or legacy hardcoded dark chrome
  assert.match(BUNDLE, /body\[data-ds-dark-theme\] \[data-dsh-style="harness"\]/)
  assert.ok(BUNDLE.includes('#1f232b') && BUNDLE.includes('#272c36'), 'soft breathable slate tokens present')
  assert.doesNotMatch(BUNDLE, /background:#000\b|background:#090a0f|background:#0b0d13|background:#14171c|background:#142D39|background:#df5639/i)

  // 2. All 13 switchable [data-dsh-style] presets + zero stale sakura/matcha presets + deepened materiality
  for (const preset of ['harness', 'cream', 'claude', 'pixel8bit', 'mint', 'glass', 'eink', 'blueprint', 'risograph', 'win98', 'songhui', 'frutiger', 'gazette']) {
    assert.ok(BUNDLE.includes('[data-dsh-style="' + preset + '"]'), 'missing theme selector ' + preset)
  }
  assert.doesNotMatch(BUNDLE, /data-dsh-style="(sakura|matcha)"/, 'stale sakura/matcha presets must be removed')
  assert.ok(BUNDLE.includes('3px 3px 0 #ebe3d1'), 'cream stacked paper shadow present')
  assert.ok(BUNDLE.includes('1px dashed var(--dsw-alias-border-l2)'), 'cream dashed row dividers present')
  assert.ok(BUNDLE.includes('data-dsh-serif'), 'claude editorial serif selector present')
  assert.match(BUNDLE, /translate:\s*1px 1px\s*!important/, '8-bit stepped press physics present')
  assert.match(BUNDLE, /box-shadow:\s*2px 2px 0px #1e2826/, '8-bit crisp pixel shadow present')
  assert.ok(BUNDLE.includes('.dsh-pixel-cursor'), '8-bit active cursor present')
  assert.ok(BUNDLE.includes('.dsh-progress-bar'), 'stepped pixel progress bar present')
  assert.ok(BUNDLE.includes('backdrop-filter: blur(24px) saturate(180%)'), 'glass deep frosted backdrop present')
  assert.ok(BUNDLE.includes('#f2f1ec') && BUNDLE.includes('#171716'), 'eink paper & charcoal tokens present')
  assert.ok(BUNDLE.includes('#eaf3fb') && BUNDLE.includes('#0d3b66') && BUNDLE.includes('#e05a2b'), 'blueprint cyanotype tokens present')
  assert.ok(BUNDLE.includes('#faf6ee') && BUNDLE.includes('#ff3e7f') && BUNDLE.includes('#fde047'), 'risograph zine tokens present')
  assert.ok(BUNDLE.includes('#eff1f5') && BUNDLE.includes('#005fb8'), 'win98 Mica Fluent tokens present')
  assert.ok(BUNDLE.includes('#f7f3e8') && BUNDLE.includes('#b83b2a'), 'songhui xuan tokens present')
  assert.ok(BUNDLE.includes('#e4f4ff') && BUNDLE.includes('#0284c7'), 'frutiger aqua crystal tokens present')
  assert.ok(BUNDLE.includes('#f6f3ec') && BUNDLE.includes('#9b1c1c') && BUNDLE.includes('4px double #161514'), 'gazette broadsheet tokens present')

  // 2b. All 8 [data-dsh-font] overrides + dual-layer typography variables
  for (const fontId of ['songkai', 'fangsong', 'poster', 'retro98', 'serif', 'arcade', 'modern']) {
    assert.ok(BUNDLE.includes('[data-dsh-font="' + fontId + '"]'), 'missing font override selector ' + fontId)
  }
  assert.ok(BUNDLE.includes('--dsh-font-display') && BUNDLE.includes('--dsh-font-body') && BUNDLE.includes('--dsh-font-mono'), 'dual-layer font variables present')
  assert.ok(BUNDLE.includes('.dsh-font-trigger') && BUNDLE.includes('.dsh-font-glyph'), 'FontSwitcher chrome selectors present')

  // 3. v3 Layout & Motion primitives
  for (const marker of ['.dsh-header', '.dsh-tab-indicator', '.dsh-split-resizer', '.dsh-skeleton', '.dsh-row-actions']) {
    assert.ok(BUNDLE.includes(marker), 'missing v3 layout primitive ' + marker)
  }

  // 4. Small-button SVG micro-animations + prefers-reduced-motion + forced-colors
  for (const iconAnim of ['data-dsh-icon="play"', 'data-dsh-icon="refresh"', 'data-dsh-icon="plus"', 'data-dsh-icon="close"', 'data-dsh-icon="download"', 'data-dsh-icon="trash"', 'data-dsh-icon="down"']) {
    assert.ok(BUNDLE.includes(iconAnim), 'missing icon micro-animation rule ' + iconAnim)
  }
  assert.match(BUNDLE, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(BUNDLE, /@media\s*\(forced-colors:\s*active\)/)

  // 5. DSH >=0.2.2-rc.3 host clearances, drag exclusions & @stardustlc/dsh-updates footer wrapper
  assert.ok(BUNDLE.includes('--dsh-frame-top-clearance'), 'top clearance token present')
  assert.ok(BUNDLE.includes('--dsh-frame-leading-clearance'), 'leading clearance token present')
  assert.ok(BUNDLE.includes('data-window-drag-exclude'), 'window drag exclusion present')
  assert.ok(BUNDLE.includes('data-plugin-update-footer'), 'plugin update footer selector/hook preserved')
  assert.ok(BUNDLE.includes('__stardustUpdatesInlinePage'), 'build-updates.mjs wrapped W.Page successfully')
})

test('UI v3 primitives: 48px header, sliding tabs, resizable split columns, shimmer skeleton & row hover quick actions', async () => {
  const env = createMiniEnv({ withHostPrimitives: false })
  const sandbox = {
    window: env.window,
    document: env.document,
    CustomEvent: env.window.CustomEvent,
    React: env.React,
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', sandbox)
  const W = sandbox.__W

  // Resizable split hook + SplitResizer keyboard & double-click reset + localStorage
  let latestSplit
  function SplitFixture() {
    latestSplit = W.useResizableSplit({ key: 'dsh-test:split', initial: 272, min: 210, max: 420, win: env.window })
    return env.React.createElement('div', { className: 'dsh-split-pane', style: latestSplit.paneStyle },
      env.React.createElement('div', { className: 'dsh-split-leading' }, 'left'),
      env.React.createElement(W.SplitResizer, { ...latestSplit.resizerProps, label: 'Resize column' }),
      env.React.createElement('div', { className: 'dsh-split-trailing' }, 'right'))
  }
  let splitTree = env.render(SplitFixture)
  const sep = env.findAll(splitTree, n => n.props?.role === 'separator')[0]
  assert.ok(sep, 'SplitResizer renders role="separator"')
  assert.equal(sep.props['aria-valuenow'], 272)
  assert.equal(sep.props['data-window-drag-exclude'], '')
  sep.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  splitTree = env.render(SplitFixture)
  assert.equal(latestSplit.size, 288)
  assert.equal(env.storage.get('dsh-test:split'), '288')
  sep.props.onDoubleClick()
  splitTree = env.render(SplitFixture)
  assert.equal(latestSplit.size, 272)

  // Loading state renders DshSkeleton instead of static text
  const regs = []
  env.plugin.apply({
    locale: { getSnapshot: () => ({ active: 'zh' }) },
    slots: {
      inject(_name, fn) { fn() },
      register(meta, component) { regs.push({ meta, component }); return () => {} },
    },
  })
  const main = regs.find(r => r.meta.name === 'main')
  const loadingTree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.ok(env.findAll(loadingTree, n => n.props?.className?.includes('dsh-skeleton')).length > 0, 'initial loading uses DshSkeleton shimmer')

  // Populated workbench renders 48px .dsh-header with inline sliding tabs, row hover quick actions, and editor SplitResizers
  const projectEnv = createMiniEnv({ withHostPrimitives: false })
  let loaded2
  projectEnv.window.__ModuleLoader__.load = entry => { loaded2 = entry }
  const sampleProject = { id: 'p1', title: '产品发布片', body: '第一行', template: 'title', format: 'landscape', duration: 8, revision: 1, updated: new Date().toISOString(), assets: [], renders: [] }
  runInNewContext(BUNDLE, {
    window: projectEnv.window,
    document: projectEnv.document,
    CustomEvent: projectEnv.window.CustomEvent,
    Event: projectEnv.window.CustomEvent,
    fetch: async (_url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'get') {
        return { ok: true, status: 200, json: async () => ({ ok: true, value: sampleProject }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          value: {
            projects: [sampleProject],
            archivedProjects: [],
            environment: { ready: true, hint: 'Ready' },
            templates: [{ id: 'title', zh: '标题卡', en: 'Title card' }],
            jobs: [],
          },
        }),
      }
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    URL,
    URLSearchParams,
  })
  const plugin2 = loaded2.factory(name => { if (name === 'react') return projectEnv.React; throw new Error(name) })
  const regs2 = []
  plugin2.apply({
    locale: { getSnapshot: () => ({ active: 'zh' }) },
    slots: { inject(_n, fn) { fn() }, register(meta, component) { regs2.push({ meta, component }); return () => {} } },
  })
  const main2 = regs2.find(r => r.meta.name === 'main')
  projectEnv.render(main2.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  for (const eff of [...projectEnv.effects]) await eff()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  let libTree = projectEnv.render(main2.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.ok(projectEnv.findAll(libTree, n => n.type === 'header' && n.props?.className?.includes('dsh-header')).length === 1, 'unified 48px header rendered')
  assert.ok(projectEnv.findAll(libTree, n => n.props?.className?.includes('dsh-tab-indicator')).length === 1, 'sliding tab indicator rendered in header')
  assert.ok(projectEnv.findAll(libTree, n => n.props?.className?.includes('dsh-row-actions')).length >= 1, 'row hover quick-action bar rendered on project row')
  assert.ok(projectEnv.findAll(libTree, n => n.props && Object.hasOwn(n.props, 'data-dsh-serif')).length >= 1, 'editorial serif markers present')

  // Open project -> verify default OP-DSH 导演台 mode (stage monitor, 24-LED matrix, play button without aria-pressed, multi-track timeline), then switch to 表单 mode for 2 SplitResizers
  const rowBtn = projectEnv.findAll(libTree, n => n.type === 'button' && n.props?.className === 'w-row-button')[0]
  assert.ok(rowBtn, 'project row button renders')
  await rowBtn.props.onClick()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  const directorTree = projectEnv.render(main2.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.ok(projectEnv.findAll(directorTree, n => n.props?.['data-director-console'] === 'true').length === 1, 'editor defaults to OP-DSH 导演台 console')
  assert.equal(projectEnv.findAll(directorTree, n => n.props?.className === 'media-led-dot').length, 24, 'stage monitor renders 24-LED render matrix')
  const playBtn = projectEnv.findAll(directorTree, n => n.type === 'button' && n.props?.className === 'media-transport-play')[0]
  assert.ok(playBtn, 'vermilion play/pause button renders')
  assert.equal(playBtn.props['aria-pressed'], undefined, 'play/pause toggle button must not declare aria-pressed (WCAG 2.2.2)')
  assert.ok(JSON.stringify(playBtn.children).includes('播放'), 'play button defaults to paused')
  playBtn.props.onClick()
  const playingTree = projectEnv.render(main2.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  const pauseBtn = projectEnv.findAll(playingTree, n => n.type === 'button' && n.props?.className === 'media-transport-play')[0]
  assert.ok(JSON.stringify(pauseBtn.children).includes('暂停'), 'clicking play toggles label to pause')
  assert.equal(pauseBtn.props['aria-pressed'], undefined, 'pause state must not declare aria-pressed')
  const formToggle = projectEnv.findAll(playingTree, n => n.type === 'button' && n.props?.['data-director-mode'] === 'form')[0]
  assert.ok(formToggle, 'mode toggle includes 表单 button')
  formToggle.props.onClick()
  const editorTree = projectEnv.render(main2.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.equal(projectEnv.findAll(editorTree, n => n.props?.role === 'separator').length, 2, '表单 mode renders 2 DshSplitResizer separators for fields & inspector columns')
  assert.ok(projectEnv.findAll(editorTree, n => n.props?.className?.includes('dsh-tab-indicator')).length === 1, 'editor header retains sliding tab indicator')
})

test('HostMenuWithStyle and HostModalWithStyle sync portaled host Menu and Modal overlays, and apply() cleans up via ctx.effect', async () => {
  const hostEnv = createMiniEnv({ withHostPrimitives: true })
  const sandbox = {
    window: hostEnv.window,
    document: hostEnv.document,
    CustomEvent: hostEnv.window.CustomEvent,
    React: hostEnv.React,
    __W: null,
    requireFn: name => {
      if (name === '@deepseek-ai/dsh-client-ui-primitives') {
        return {
          Button: ({ children, icon, ...rest }) => hostEnv.React.createElement('button', rest, icon, children),
          Menu: ({ open, anchor, items = [], children }) => hostEnv.React.createElement('div', null, anchor, open ? hostEnv.React.createElement('div', { role: 'menu' }, items.map(i => hostEnv.React.createElement('button', { key: i.id }, i.label)), children) : null),
          Modal: ({ open, children }) => open ? hostEnv.React.createElement('div', { role: 'dialog' }, children) : null,
        }
      }
      throw new Error('unexpected')
    },
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React, requireFn);', sandbox)
  const W = sandbox.__W

  function PortalFixture() {
    return hostEnv.React.createElement('div', null,
      hostEnv.React.createElement(W.StyleSwitcher, { lang: 'zh' }),
      hostEnv.React.createElement(W.Dialog, { title: '测试弹窗', closeLabel: '关闭', onClose() {} }, 'body'))
  }

  let tree = hostEnv.render(PortalFixture)
  const trigger = hostEnv.findAll(tree, n => n.type === 'button' && n.props?.className?.includes('dsh-style-trigger'))[0]
  trigger.props.onClick()
  hostEnv.portalOverlays.length = 0
  tree = hostEnv.render(PortalFixture)
  assert.ok(hostEnv.portalOverlays.length >= 2, 'both host Menu and host Modal receive __dsh_portal_sync__ callback refs')
  W.writeDshStyle('pixel8bit', hostEnv.window)
  W.writeDshFont('fangsong', hostEnv.window)
  for (const overlay of hostEnv.portalOverlays) {
    assert.equal(overlay.getAttribute('data-dsh-style'), 'pixel8bit')
    assert.equal(overlay.getAttribute('data-dsh-font'), 'fangsong')
    assert.equal(overlay.getAttribute('data-window-drag-exclude'), '')
  }

  // Verify Cordis 4.1.0 ctx.effect unload cleanup when ctx.on is absent
  const { apply } = await import('../lib/index.js')
  const activeTools = []
  const activeSkills = []
  const effectCleanups = []
  apply({
    tools: { register(t) { activeTools.push(t); return () => activeTools.splice(activeTools.indexOf(t), 1) } },
    skills: { register(s) { activeSkills.push(s); return () => activeSkills.splice(activeSkills.indexOf(s), 1) } },
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') effectCleanups.push(cleanup) },
  })
  assert.ok(activeTools.length >= 3 && activeSkills.length > 0)
  for (const fn of effectCleanups) fn()
  assert.equal(activeTools.length, 0, 'all tools unregistered via ctx.effect cleanup')
  assert.equal(activeSkills.length, 0, 'all skills unregistered via ctx.effect cleanup')
})

test('CoachmarkTour trigger, spotlight popover, directional arrow, 4-step progression, prompt copy, and localStorage persistence work cleanly', async () => {
  assert.ok(BUNDLE.includes(String.raw`.w-tour-layer[popover]:is(:popover-open, .\\:popover-open)`), 'popover-open + polyfill class selector present')
  assert.ok(BUNDLE.includes('.w-tour-spotlight') && BUNDLE.includes('rgba(15, 23, 42, 0.26)'), 'spotlight cutout mask present')
  assert.ok(BUNDLE.includes('.w-tour-card[data-side="bottom"] > .w-tour-arrow'), 'directional arrow positioning CSS present')
  assert.ok(BUNDLE.includes('.w-tour-layer[data-dsh-style="pixel8bit"] .w-tour-card') && BUNDLE.includes('4px 4px 0px #1e2826'), '8-bit tour card adaptation present')

  const env = createMiniEnv({ withHostPrimitives: false })
  const registrations = []
  env.plugin.apply({
    locale: { getSnapshot: () => ({ active: 'zh' }) },
    slots: {
      inject(_name, fn) { fn() },
      register(meta, component) { registrations.push({ meta, component }); return () => {} },
    },
  })
  const main = registrations.find(row => row.meta.name === 'main')
  let tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  for (const effect of [...env.effects]) await effect()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })

  const headerActions = env.findAll(tree, n => n.props?.className === 'w-header-actions')[0]
  assert.ok(headerActions, 'header actions container exists')
  const trigger = env.findAll(headerActions, n => Object.hasOwn(n.props || {}, 'data-wb-tour-trigger'))[0]
  assert.ok(trigger, 'tour trigger renders inside .w-header-actions')
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(trigger.props['aria-haspopup'], undefined, 'tour trigger must not declare aria-haspopup')
  assert.ok(JSON.stringify(trigger.children).includes('? 引导'))

  // Open tour manually via trigger
  trigger.props.onClick()
  tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  const openTrigger = env.findAll(tree, n => Object.hasOwn(n.props || {}, 'data-wb-tour-trigger'))[0]
  assert.equal(openTrigger.props['aria-expanded'], true)

  const layer = env.findAll(tree, n => n.props?.className?.includes('w-tour-layer'))[0]
  assert.ok(layer, 'CoachmarkTour layer renders when open')
  assert.equal(layer.props['data-dsh-style'], 'harness')
  assert.equal(layer.props['data-window-drag-exclude'], '')

  let card = env.findAll(layer, n => n.props?.role === 'dialog' && n.props?.['data-tour-card'])[0]
  assert.ok(card, 'coachmark card exposes role="dialog"')
  assert.equal(card.props['aria-modal'], 'false')
  const titleEl = env.findAll(card, n => n.type === 'h2')[0]
  assert.equal(card.props['aria-labelledby'], titleEl.props.id)
  const arrow = env.findAll(card, n => n.props?.['data-tour-arrow'])[0]
  assert.ok(arrow, 'coachmark card renders directional [data-tour-arrow]')
  assert.equal(env.findAll(card, n => n.props?.className === 'w-tour-step-badge')[0].children[0], '1 / 5')
  assert.equal(env.findAll(card, n => n.props?.className === 'w-tour-dot').length, 5)

  // Step 1 inline 1-click prompt copy
  const expectedPrompt = '帮我制作一段 30 秒的产品亮点展示动画视频，配置好镜头节奏并准备导出 MP4'
  const copyBtn = env.findAll(card, n => n.props?.['data-copy-prompt'] === expectedPrompt)[0]
  assert.ok(copyBtn, 'Step 1 renders inline 1-click prompt copy button')
  await copyBtn.props.onClick()
  for (let i = 0; i < 4; i++) await Promise.resolve()
  tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  card = env.findAll(tree, n => n.props?.['data-tour-card'])[0]
  const copiedBtn = env.findAll(card, n => n.props?.['data-copy-prompt'] === expectedPrompt)[0]
  assert.equal(copiedBtn.props['data-copied'], 'true')

  // Step progression 1 -> 2 -> 3 -> 4 -> 5 -> Done
  for (const expectedStep of ['2 / 5', '3 / 5', '4 / 5', '5 / 5']) {
    const nextBtn = env.findAll(card, n => Object.hasOwn(n.props || {}, 'data-tour-next'))[0]
    nextBtn.props.onClick()
    tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
    card = env.findAll(tree, n => n.props?.['data-tour-card'])[0]
    assert.equal(env.findAll(card, n => n.props?.className === 'w-tour-step-badge')[0].children[0], expectedStep)
  }
  assert.ok(env.findAll(card, n => Object.hasOwn(n.props || {}, 'data-tour-prev'))[0], 'Back button renders on later steps')
  const finishBtn = env.findAll(card, n => Object.hasOwn(n.props || {}, 'data-tour-next'))[0]
  assert.ok(JSON.stringify(finishBtn.children).includes('完成引导'))
  finishBtn.props.onClick()

  tree = env.render(main.component, { workbench: true, locale: { getSnapshot: () => ({ active: 'zh' }) } })
  assert.equal(env.findAll(tree, n => n.props?.className?.includes('w-tour-layer')).length, 0, 'tour closes on Done')
  assert.equal(env.storage.get(PKG.name + '.tour.v1'), 'done', 'localStorage persists done state for ' + PKG.name)

  // Standalone W.CoachmarkTour + W.computeTourLayout + popover promotion
  const standaloneEnv = createMiniEnv({ withHostPrimitives: false })
  const sandbox = {
    window: { ...standaloneEnv.window, innerWidth: 1280, innerHeight: 800 },
    document: standaloneEnv.document,
    CustomEvent: standaloneEnv.window.CustomEvent,
    React: standaloneEnv.React,
    setTimeout,
    clearTimeout,
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', sandbox)
  const W = sandbox.__W
  assert.ok(W.styles.includes(String.raw`.w-tour-layer[popover]:is(:popover-open, .\:popover-open)`), 'evaluated CSS contains .\\:popover-open polyfill selector')

  const flipped = W.computeTourLayout({ getBoundingClientRect: () => ({ left: 200, top: 740, width: 120, height: 32 }) }, 'bottom', { offsetWidth: 320, offsetHeight: 200 })
  assert.equal(flipped.side, 'top', 'flips from bottom to top near viewport bottom edge')
  assert.ok(flipped.spotlight.width > 120 && flipped.arrowX >= 18)
  assert.equal(W.computeTourLayout(null, 'bottom', null).side, 'center')

  let popoverAttr = null
  let showedPopover = false
  let focusedNext = false
  let copiedStandalone = ''
  const standaloneTree = standaloneEnv.render(W.CoachmarkTour, {
    steps: [{ id: 's1', selector: '#t1', side: 'bottom', title: 'Step 1', desc: 'Desc', prompt: 'Prompt X' }],
    step: 0,
    manual: true,
    style: 'pixel8bit',
    lang: 'en',
    onCopyPrompt: async text => { copiedStandalone = text; return true },
  })
  assert.equal(standaloneTree.props['data-dsh-style'], 'pixel8bit')
  standaloneTree.props.ref.current = {
    setAttribute(k, v) { popoverAttr = [k, v] },
    showPopover() { showedPopover = true },
    hidePopover() {},
  }
  const standaloneNext = standaloneEnv.findAll(standaloneTree, n => Object.hasOwn(n.props || {}, 'data-tour-next'))[0]
  standaloneNext.props.ref.current = { focus() { focusedNext = true } }
  for (const eff of [...standaloneEnv.effects]) eff()
  assert.deepEqual(popoverAttr, ['popover', 'manual'], 'promotes layer via setAttribute("popover", "manual")')
  assert.equal(showedPopover, true)
  assert.equal(focusedNext, true, 'focuses Next button when opened manually')
  const standaloneCopy = standaloneEnv.findAll(standaloneTree, n => n.props?.['data-copy-prompt'] === 'Prompt X')[0]
  await standaloneCopy.props.onClick()
  assert.equal(copiedStandalone, 'Prompt X')

  // Verify manual: false does NOT steal focus, and auto-tour closes when a modal dialog opens
  const autoEnv = createMiniEnv({ withHostPrimitives: false })
  const autoSandbox = {
    window: autoEnv.window,
    document: autoEnv.document,
    CustomEvent: autoEnv.window.CustomEvent,
    React: autoEnv.React,
    setTimeout,
    clearTimeout,
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', autoSandbox)
  let autoFocused = false
  const autoTree = autoEnv.render(autoSandbox.__W.CoachmarkTour, {
    steps: [{ id: 's1', selector: '#t1', side: 'bottom', title: 'Auto', desc: 'Desc' }],
    step: 0,
    manual: false,
  })
  autoEnv.findAll(autoTree, n => Object.hasOwn(n.props || {}, 'data-tour-next'))[0].props.ref.current = { focus() { autoFocused = true } }
  for (const eff of [...autoEnv.effects]) eff()
  assert.equal(autoFocused, false, 'auto-opened tour must not steal focus')

  const modalEnv = createMiniEnv({ withHostPrimitives: false })
  let modalPresent = false
  modalEnv.document.querySelectorAll = selector => {
    if (selector === '[role="dialog"]:not([data-tour-card])') return modalPresent ? [{ contains: () => false }] : []
    return []
  }
  const modalSandbox = {
    window: modalEnv.window,
    document: modalEnv.document,
    CustomEvent: modalEnv.window.CustomEvent,
    React: modalEnv.React,
    setTimeout: fn => { fn(); return 0 },
    clearTimeout() {},
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', modalSandbox)
  const ModalW = modalSandbox.__W
  const AutoPage = () => modalEnv.React.createElement(ModalW.Page, {
    workbench: true,
    title: 'Auto Page',
    tourStorageKey: PKG.name + '.auto.test',
    tourSteps: [{ id: 's1', selector: '#x', title: 'T', desc: 'D' }],
  }, 'body')
  modalEnv.render(AutoPage)
  for (const eff of [...modalEnv.effects]) eff()
  let autoOpenTree = modalEnv.render(AutoPage)
  assert.equal(modalEnv.findAll(autoOpenTree, n => n.props?.className?.includes('w-tour-layer')).length, 1, 'auto-tour opens on first workbench visit')
  modalPresent = true
  for (const eff of [...modalEnv.effects]) eff()
  autoOpenTree = modalEnv.render(AutoPage)
  assert.equal(modalEnv.findAll(autoOpenTree, n => n.props?.className?.includes('w-tour-layer')).length, 0, 'auto-tour closes when a modal dialog is open')
})

test('W.Styles mounts a single deduplicated <style> in document.head across Page, Empty and Dialog, and ProjectLibrary uses <search>', () => {
  const env = createMiniEnv({ withHostPrimitives: false })
  const headNodes = new Map()
  const docWithHead = {
    ...env.document,
    head: {
      appendChild(node) { headNodes.set(node.id, node) },
    },
    getElementById(id) { return headNodes.get(id) || null },
    createElement(tag) { return { tag, id: '', textContent: '', setAttribute() {}, click() {}, remove() {}, style: {} } },
  }
  const sandbox = {
    window: { ...env.window, document: docWithHead },
    document: docWithHead,
    CustomEvent: env.window.CustomEvent,
    React: env.React,
    __W: null,
  }
  runInNewContext(WORKBENCH_UI + '\n__W = createWorkbenchUI(React);', sandbox)
  const W = sandbox.__W

  function MultiSurface() {
    return env.React.createElement('div', null,
      env.React.createElement(W.Page, { workbench: true, title: 'S' },
        env.React.createElement(W.Empty, { title: 'Empty' })),
      env.React.createElement(W.Dialog, { title: 'D', closeLabel: 'Close', onClose() {} }, 'body'))
  }
  const tree = env.render(MultiSurface)
  assert.equal(headNodes.size, 1, 'Page + Empty + Dialog share one singleton <style> in document.head')
  assert.ok(headNodes.has('dsh-workbench-ui-v3-styles'))
  assert.equal(env.findAll(tree, n => n.type === 'style').length, 0, 'no duplicate inline <style> nodes in DOM tree')
  assert.ok(BUNDLE.includes("h('search', { className: 'project-library-controls' }"), 'ProjectLibrary uses semantic <search>')
  assert.ok(BUNDLE.includes('SLIDESHOW_DURATION'), 'mediaError translates structured slideshow duration code')
  assert.ok(BUNDLE.includes("prepare: ['init', 'install', 'verify-cli', 'browser']"), 'Remotion uses exact 4-step prepare progress')
})
