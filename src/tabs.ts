import type { ToolResult } from './tools.ts'

/**
 * Pages an agent puts on the plugin panel, one per tab, next to the built-in
 * status tab.
 *
 * This is the second thing the server writes, and like poi_hensei_save it is
 * narrow on purpose: it changes only this plugin's own panel — never the store,
 * the game, or disk. Tabs live in memory and are gone when the plugin reloads,
 * which is the right lifetime for something an agent drew for the moment.
 *
 * One store is shared by the MCP tools (which write it) and the panel (which
 * renders it and lets the user close tabs), so it also owns which tab is
 * showing: an agent that shows a page means for it to be seen, and closing the
 * showing tab has to fall back somewhere.
 */

export type Tab = { id: string; title: string; html: string; updatedAt: number }

/** The built-in tab. Not a Tab: it has no html and can never be closed. */
export const STATUS_TAB_ID = 'status'

/** Enough for any dashboard; past it the tab bar stops being usable. */
export const MAX_TABS = 12
export const MAX_TITLE_LENGTH = 40
/** Well under the server's 1 MiB request body cap, which bounds it anyway. */
export const MAX_HTML_BYTES = 512 * 1024

export type ShowArgs = { id?: string; title: string; html: string }
/**
 * The content area's size in CSS pixels, as the panel last measured it, so an
 * agent can lay a page out for the space it will get. `undefined` until poi
 * has shown the panel once — a hidden panel measures 0×0, which says nothing.
 */
export type Viewport = { width: number; height: number }

export type ShowData = { id: string; created: boolean; viewport?: Viewport }

export type TabsSnapshot = { tabs: Tab[]; active: string }

export class TabStore {
  private tabs: Tab[] = []
  private active = STATUS_TAB_ID
  private nextId = 1
  private viewport: Viewport | undefined
  private listeners = new Set<() => void>()

  snapshot(): TabsSnapshot {
    return { tabs: this.tabs, active: this.active }
  }

  /** Called by the panel on resize. Not emitted: nothing renders from it. */
  setViewport(size: Viewport): void {
    if (size.width > 0 && size.height > 0) {
      this.viewport = { width: Math.round(size.width), height: Math.round(size.height) }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Creates a tab when `id` is omitted, replaces one when it is given. An
   * unknown id is refused rather than created: ids are handed out here, so an
   * unknown one is a stale or invented id, and creating it would hide that.
   */
  show(args: ShowArgs): ToolResult<ShowData> {
    const title = args.title.trim()
    if (title.length === 0) {
      return { ok: false, error: 'title must not be empty' }
    }
    if (title.length > MAX_TITLE_LENGTH) {
      return { ok: false, error: `title is longer than ${MAX_TITLE_LENGTH} characters` }
    }
    if (Buffer.byteLength(args.html, 'utf8') > MAX_HTML_BYTES) {
      return { ok: false, error: `html is larger than ${MAX_HTML_BYTES} bytes` }
    }

    const tab = { title, html: args.html, updatedAt: Date.now() }
    if (args.id === undefined) {
      if (this.tabs.length >= MAX_TABS) {
        return {
          ok: false,
          error: `there are already ${MAX_TABS} tabs; replace or close one first`,
        }
      }
      const id = `tab-${this.nextId++}`
      this.tabs = [...this.tabs, { id, ...tab }]
      this.activate(id)
      return { ok: true, data: { id, created: true, viewport: this.viewport } }
    }

    const { id } = args
    if (!this.tabs.some((existing) => existing.id === id)) {
      return { ok: false, error: `no tab with id "${id}"; omit id to create one` }
    }
    this.tabs = this.tabs.map((existing) => (existing.id === id ? { id, ...tab } : existing))
    this.activate(id)
    return { ok: true, data: { id, created: false, viewport: this.viewport } }
  }

  close(id: string): ToolResult<{ id: string }> {
    if (id === STATUS_TAB_ID) {
      return { ok: false, error: 'the status tab cannot be closed' }
    }
    if (!this.tabs.some((tab) => tab.id === id)) {
      return { ok: false, error: `no tab with id "${id}"` }
    }
    this.tabs = this.tabs.filter((tab) => tab.id !== id)
    if (this.active === id) {
      this.active = STATUS_TAB_ID
    }
    this.emit()
    return { ok: true, data: { id } }
  }

  /** Ignores an id that is not a tab, which a stale click can produce. */
  activate(id: string): void {
    if (id !== STATUS_TAB_ID && !this.tabs.some((tab) => tab.id === id)) {
      return
    }
    this.active = id
    this.emit()
  }

  /** What an agent needs to pick an id: not the html, which it wrote itself. */
  list(): ToolResult<{
    tabs: { id: string; title: string; updatedAt: number }[]
    active: string
    viewport?: Viewport
  }> {
    return {
      ok: true,
      data: {
        tabs: this.tabs.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
        active: this.active,
        viewport: this.viewport,
      },
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

/**
 * A tab title for a file the user opened: its name without the extension, cut
 * to fit rather than refused, since the user did not choose it as a title.
 */
export const titleFromFileName = (name: string): string => {
  const base = name.replace(/\.[^.]*$/, '').trim() || name.trim() || 'HTML'
  return base.slice(0, MAX_TITLE_LENGTH)
}

/** The one store poi's panel and server share. Tests make their own. */
export const tabStore = new TabStore()

/**
 * The policy every tab's page runs under, prepended ahead of the agent's html.
 *
 * The frame is already sandboxed without `allow-same-origin`, so its script
 * cannot reach poi's renderer — which has node integration, and so would
 * otherwise be a path from an agent-written page to the filesystem. What the
 * sandbox does not stop is the network: this policy does, so a page cannot
 * send what it was given anywhere. A meta policy cannot be loosened by a later
 * one, so nothing the agent writes after it can undo it.
 */
export const TAB_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  'img-src data: blob:; font-src data:; media-src data: blob:'

/**
 * Our doctype comes first, so the page renders in standards mode; a second one
 * from the agent is a harmless parse error.
 */
export const buildSrcdoc = (html: string): string =>
  `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${TAB_CSP}">${html}`
