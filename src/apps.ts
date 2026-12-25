// The apps whose sessions can connect.

/** The tools act as one of these, never as you. */
export const APPS = ['claude', 'codex'] as const;
export type AppKind = (typeof APPS)[number];
export const APP_LABEL: Record<AppKind, string> = { claude: 'Claude app', codex: 'Codex app' };
export const isApp = (v: unknown): v is AppKind => APPS.includes(v as AppKind);
