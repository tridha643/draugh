export type Following = {
  /** The Draugh MCP server this session uses, as its tools' names spell it. */
  server: string
  /** Each board this session changed, with where to read its next review from. Null starts from now. */
  cursors: Record<string, string | null>
}

declare module 'claude-code' {
  interface PluginState {
    draugh: { following: Following }
  }
}
