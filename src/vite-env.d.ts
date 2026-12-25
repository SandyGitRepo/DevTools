/// <reference types="vite/client" />
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Set only by `npm run build:live` (docs/analytics.md). */
  readonly VITE_GA_MEASUREMENT_ID?: string;
}

interface Window {
  /** The queue Google's script reads (src/analytics.ts). */
  dataLayer?: IArguments[];
  MonacoEnvironment?: { getWorker(id: string, label: string): Worker };
}
// eslint-disable-next-line no-var
declare var MonacoEnvironment: Window['MonacoEnvironment'];
