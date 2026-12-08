import "@xterm/xterm"

type Size = { readonly width: number; readonly height: number }

declare module "@xterm/xterm" {
  interface Terminal {
    readonly _core: {
      readonly _renderService: {
        readonly dimensions: { readonly device: { readonly cell: Size }; readonly css: { readonly canvas: Size } }
        _renderRows(start: number, end: number): void
      }
      readonly _oscLinkService: { getLinkData(id: number): { readonly uri: string } | undefined }
    }
  }
}
