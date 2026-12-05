import assert from 'node:assert/strict'
import { test, describe } from 'node:test'

import {
  buildSrcdoc,
  MAX_HTML_BYTES,
  MAX_TABS,
  STATUS_TAB_ID,
  TAB_CSP,
  TabStore,
  titleFromFileName,
} from '../src/tabs.ts'

const ok = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  assert.ok(result.ok, result.ok ? '' : result.error)
  return result.data
}

describe('TabStore', () => {
  test('starts on the status tab with no pages', () => {
    const store = new TabStore()
    assert.deepEqual(store.snapshot(), { tabs: [], active: STATUS_TAB_ID })
  })

  test('show without an id creates a tab, switches to it, and notifies', () => {
    const store = new TabStore()
    let calls = 0
    store.subscribe(() => calls++)
    const data = ok(store.show({ title: ' Fleet ', html: '<p>hi</p>' }))
    assert.equal(data.created, true)
    assert.equal(store.snapshot().active, data.id)
    assert.equal(store.snapshot().tabs[0]?.title, 'Fleet')
    assert.ok(calls > 0)
  })

  test('show with an id replaces that tab in place', () => {
    const store = new TabStore()
    const first = ok(store.show({ title: 'A', html: 'a' })).id
    ok(store.show({ title: 'B', html: 'b' }))
    const data = ok(store.show({ id: first, title: 'A2', html: 'a2' }))
    assert.equal(data.created, false)
    const { tabs, active } = store.snapshot()
    assert.deepEqual(tabs.map((tab) => [tab.title, tab.html]), [['A2', 'a2'], ['B', 'b']])
    assert.equal(active, first)
  })

  test('refuses an unknown id instead of creating it', () => {
    const store = new TabStore()
    assert.equal(store.show({ id: 'tab-9', title: 'x', html: '' }).ok, false)
    assert.equal(store.snapshot().tabs.length, 0)
  })

  test('refuses an empty or overlong title and oversized html', () => {
    const store = new TabStore()
    assert.equal(store.show({ title: '  ', html: '' }).ok, false)
    assert.equal(store.show({ title: 'x'.repeat(41), html: '' }).ok, false)
    assert.equal(store.show({ title: 'x', html: 'x'.repeat(MAX_HTML_BYTES + 1) }).ok, false)
  })

  test('caps the number of tabs', () => {
    const store = new TabStore()
    for (let i = 0; i < MAX_TABS; i++) {
      ok(store.show({ title: `t${i}`, html: '' }))
    }
    assert.equal(store.show({ title: 'one more', html: '' }).ok, false)
  })

  test('closing the showing tab falls back to status; status cannot be closed', () => {
    const store = new TabStore()
    const id = ok(store.show({ title: 'A', html: '' })).id
    ok(store.close(id))
    assert.deepEqual(store.snapshot(), { tabs: [], active: STATUS_TAB_ID })
    assert.equal(store.close(STATUS_TAB_ID).ok, false)
    assert.equal(store.close(id).ok, false)
  })

  test('activate ignores ids that are not tabs', () => {
    const store = new TabStore()
    store.activate('tab-404')
    assert.equal(store.snapshot().active, STATUS_TAB_ID)
  })

  test('reports the measured viewport, ignoring a hidden 0×0 panel', () => {
    const store = new TabStore()
    assert.equal(ok(store.list()).viewport, undefined)
    store.setViewport({ width: 800.4, height: 600.6 })
    store.setViewport({ width: 0, height: 0 })
    assert.deepEqual(ok(store.list()).viewport, { width: 800, height: 601 })
    assert.deepEqual(ok(store.show({ title: 'A', html: '' })).viewport, { width: 800, height: 601 })
  })

  test('list omits html', () => {
    const store = new TabStore()
    ok(store.show({ title: 'A', html: '<b>secret-ish</b>' }))
    assert.ok(!JSON.stringify(ok(store.list())).includes('secret-ish'))
  })
})

describe('buildSrcdoc', () => {
  test('puts the doctype and the policy ahead of the page', () => {
    const doc = buildSrcdoc('<!DOCTYPE html><p>x</p>')
    assert.ok(doc.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"'))
    assert.ok(doc.includes(TAB_CSP))
    assert.ok(doc.endsWith('<p>x</p>'))
  })

  test('the policy blocks the network', () => {
    assert.match(TAB_CSP, /default-src 'none'/)
    assert.doesNotMatch(TAB_CSP, /connect-src|https?:/)
  })
})

describe('titleFromFileName', () => {
  test('drops the extension', () => {
    assert.equal(titleFromFileName('fleet report.html'), 'fleet report')
  })

  test('cuts a long name to fit instead of refusing it', () => {
    assert.equal(titleFromFileName(`${'x'.repeat(60)}.html`).length, 40)
  })

  test('keeps a dotfile name, and never yields an empty title', () => {
    assert.equal(titleFromFileName('.html'), '.html')
    assert.equal(titleFromFileName(''), 'HTML')
  })
})
