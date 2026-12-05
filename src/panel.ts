import React from 'react'

import { translate } from './i18n.ts'
import { StatusPanel } from './status.ts'
import {
  buildSrcdoc,
  MAX_TABS,
  STATUS_TAB_ID,
  tabStore,
  titleFromFileName,
  type TabsSnapshot,
} from './tabs.ts'

const t = (str: string): string => translate(typeof window === 'undefined' ? undefined : window, str)

/**
 * poi's plugin panel: a tab bar over the status panel (the first tab, which
 * cannot be closed) and the pages agents open with poi_tab_show.
 *
 * Every tab stays mounted and is hidden with `display: none` rather than
 * unmounted, so switching away does not throw out an edited connect command,
 * or restart a page's scripts. Class component with createElement, for the
 * same React-version reason as src/status.ts.
 */

/**
 * `allow-scripts` without `allow-same-origin` gives the page an opaque origin:
 * it cannot reach `parent`, and poi's renderer has node integration, so that is
 * the line between an agent's page and the filesystem. No `allow-modals`, since
 * an alert would block poi's whole renderer. See TAB_CSP for the network side.
 */
const FRAME_SANDBOX = 'allow-scripts'

const TAB_BUTTON = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 10px',
  background: 'none',
  border: 'none',
  borderBottom: '2px solid transparent',
  color: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const ACTIVE_TAB_BUTTON = { ...TAB_BUTTON, borderBottom: '2px solid #48aff0' }

const CLOSE_BUTTON = {
  padding: '0 2px',
  background: 'none',
  border: 'none',
  color: 'inherit',
  cursor: 'pointer',
  opacity: 0.6,
  fontSize: 14,
  lineHeight: 1,
}

const LABEL_BUTTON = {
  ...CLOSE_BUTTON,
  opacity: 1,
  fontSize: 13,
  maxWidth: 200,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

type PickedFile = { name: string; text(): Promise<string> }
type FileInput = { click(): void; value: string; files: ArrayLike<PickedFile> | null }

/** Why the last file the user picked did not open; cleared by the next pick. */
type PanelState = TabsSnapshot & { openError?: string }

type Observer = { observe(el: unknown): void; disconnect(): void }
type ObserverCtor = new (
  callback: (entries: { contentRect: { width: number; height: number } }[]) => void,
) => Observer

export class PluginPanel extends React.Component<Record<string, unknown>, PanelState> {
  private unsubscribe: (() => void) | undefined
  private observer: Observer | undefined
  private fileInput: FileInput | null = null

  constructor(props: Record<string, unknown>) {
    super(props)
    this.state = tabStore.snapshot()
  }

  componentDidMount(): void {
    this.unsubscribe = tabStore.subscribe(() => this.setState(tabStore.snapshot()))
    this.setState(tabStore.snapshot())
  }

  componentWillUnmount(): void {
    this.unsubscribe?.()
    this.observer?.disconnect()
  }

  /**
   * The content area is what a page gets, so that is what is measured and
   * reported to agents — not the window, which includes the tab bar and
   * whatever poi lays out around the panel.
   */
  private measure = (el: unknown) => {
    this.observer?.disconnect()
    this.observer = undefined
    const Ctor = (globalThis as { ResizeObserver?: ObserverCtor }).ResizeObserver
    if (el === null || Ctor === undefined) {
      return
    }
    this.observer = new Ctor((entries) => {
      for (const entry of entries) {
        tabStore.setViewport(entry.contentRect)
      }
    })
    this.observer.observe(el)
  }

  /**
   * The user's way to open a page: a local .html file, opened as a tab exactly
   * like one an agent shows, under the same sandbox and the same limits. Its
   * relative links (stylesheets, images beside it) do not load — the frame has
   * no network, file:// included — so a page has to be self-contained.
   */
  private openFile = (event: { target: FileInput }) => {
    const input = event.target
    const file = input.files?.[0]
    // Cleared so picking the same file again still fires a change.
    input.value = ''
    if (file === undefined) {
      return
    }
    file.text().then(
      (html) => {
        const result = tabStore.show({ title: titleFromFileName(file.name), html })
        this.setState({ openError: result.ok ? undefined : result.error })
      },
      (e: unknown) => this.setState({ openError: e instanceof Error ? e.message : String(e) }),
    )
  }

  private renderOpenButton(full: boolean): unknown {
    const label = full ? t('Too many tabs; close one first') : t('Open an HTML file')
    return React.createElement(
      'div',
      { key: '+', style: { display: 'flex', alignItems: 'center' } },
      React.createElement('input', {
        ref: (el: FileInput | null) => {
          this.fileInput = el
        },
        type: 'file',
        accept: '.html,.htm,text/html',
        onChange: this.openFile,
        style: { display: 'none' },
      }),
      React.createElement(
        'button',
        {
          title: label,
          'aria-label': label,
          disabled: full,
          onClick: () => this.fileInput?.click(),
          style: { ...CLOSE_BUTTON, padding: '4px 10px', fontSize: 16, opacity: full ? 0.3 : 0.7 },
        },
        '+',
      ),
    )
  }

  private renderTabButton(id: string, title: string, closable: boolean): unknown {
    const active = this.state.active === id
    return React.createElement(
      'div',
      { key: id, style: active ? ACTIVE_TAB_BUTTON : TAB_BUTTON },
      React.createElement(
        'button',
        {
          role: 'tab',
          'aria-selected': active,
          title,
          onClick: () => tabStore.activate(id),
          style: LABEL_BUTTON,
        },
        title,
      ),
      closable
        ? React.createElement(
            'button',
            {
              title: t('Close'),
              'aria-label': `${t('Close')} ${title}`,
              onClick: () => tabStore.close(id),
              style: CLOSE_BUTTON,
            },
            '×',
          )
        : null,
    )
  }

  render(): unknown {
    const { tabs, active, openError } = this.state
    const pane = (id: string, child: unknown, scroll: boolean) =>
      React.createElement(
        'div',
        {
          key: id,
          role: 'tabpanel',
          style: {
            display: active === id ? 'block' : 'none',
            position: 'absolute',
            inset: 0,
            overflow: scroll ? 'auto' : 'hidden',
          },
        },
        child,
      )

    return React.createElement(
      'div',
      { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
      React.createElement(
        'div',
        {
          role: 'tablist',
          style: {
            display: 'flex',
            flexShrink: 0,
            overflowX: 'auto',
            borderBottom: '1px solid rgba(128, 128, 128, 0.3)',
            fontFamily: 'system-ui, sans-serif',
          },
        },
        this.renderTabButton(STATUS_TAB_ID, t('Status'), false),
        ...tabs.map((tab) => this.renderTabButton(tab.id, tab.title, true)),
        this.renderOpenButton(tabs.length >= MAX_TABS),
      ),
      openError === undefined
        ? null
        : React.createElement(
            'div',
            {
              role: 'alert',
              style: {
                display: 'flex',
                gap: 8,
                flexShrink: 0,
                padding: '4px 10px',
                background: 'rgba(255, 115, 115, 0.15)',
                color: '#ff7373',
                fontFamily: 'system-ui, sans-serif',
                fontSize: 12,
              },
            },
            React.createElement('span', { style: { flex: 1 } }, openError),
            React.createElement(
              'button',
              {
                'aria-label': t('Close'),
                onClick: () => this.setState({ openError: undefined }),
                style: CLOSE_BUTTON,
              },
              '×',
            ),
          ),
      React.createElement(
        'div',
        { ref: this.measure, style: { position: 'relative', flex: 1, minHeight: 0 } },
        pane(STATUS_TAB_ID, React.createElement(StatusPanel), true),
        ...tabs.map((tab) =>
          pane(
            tab.id,
            React.createElement('iframe', {
              title: tab.title,
              sandbox: FRAME_SANDBOX,
              srcDoc: buildSrcdoc(tab.html),
              style: { width: '100%', height: '100%', border: 0, display: 'block', background: '#fff' },
            }),
            false,
          ),
        ),
      ),
    )
  }
}
