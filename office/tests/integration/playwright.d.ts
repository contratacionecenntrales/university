// Playwright está instalado globalmente (no como dependencia del proyecto): tipos mínimos para el compilador.
declare module "playwright" {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  export type Browser = any;
  export type BrowserContext = any;
  export type Page = any;
  export const chromium: any;
}
