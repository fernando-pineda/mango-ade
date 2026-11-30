import "@xterm/xterm"

type Size = { readonly width: number; readonly height: number }

declare module "@xterm/xterm" {
  interface Terminal {
    readonly _core: {
      readonly _renderService: {
        readonly dimensions: { readonly css: { readonly cell: Size; readonly canvas: Size } }
        _renderRows(start: number, end: number): void
      }
    }
  }
}
