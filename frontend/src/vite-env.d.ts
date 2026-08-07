/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEV_BEARER_TOKEN?: string
  readonly VITE_ALLOWED_HOSTS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
