// Add a family here to expose it in Settings.
const relayLight = {
  bg: '#f5f6f8',
  panel: '#ffffff',
  'panel-soft': '#f8f9fb',
  text: '#242936',
  muted: '#626b7a',
  border: '#dfe3eb',
  'control-border': '#8994a6',
  accent: '#5146d8',
  'accent-soft': '#eeecfc',
  action: '#5146d8',
  'accent-contrast': '#ffffff',
  success: '#267452',
  warning: '#946008',
  danger: '#b43948',
  claude: '#a95635',
  codex: '#267452',
  human: '#6754b5',
  script: '#8b660c',
  other: '#5d6c80',
  submitted: '#626d80',
  working: '#4963bd',
  'input-required': '#946008',
  completed: '#267452',
  failed: '#b43948',
  canceled: '#626b7a',
  rejected: '#925043',
  edge: '#bac3d2',
  backdrop: '#151b3459',
  shadow: '0 6px 28px #1b25450b',
  'identity-violet': '#6e56b8',
  'identity-teal': '#26766e',
  'identity-blue': '#3f69af',
  'identity-amber': '#966424',
  'identity-rose': '#ac4b76',
  'identity-slate': '#5e6b82',
  'action-hover': '#4338b7',
  'drawer-shadow': '-12px 0 48px #1018281a',
  'floating-shadow': '0 10px 24px #0002',
  'small-shadow': '0 2px 6px #00000008',
  'overlay-shadow': '0 8px 24px #00000014',
  'node-shadow': '0 3px 4px #0000000d',
  'card-shadow': '0 1px 3px #151b3020',
  'drag-shadow': '0 3px 8px #151b3025',
  'drawer-backdrop': '#10182870',
};
export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';
type Palette = Record<keyof typeof relayLight, string>;
const relayDark: Palette = {
  ...relayLight,
  bg: '#15171e',
  panel: '#1c1f29',
  'panel-soft': '#232733',
  text: '#ebedf5',
  muted: '#adb4c5',
  border: '#353b4c',
  'control-border': '#737e96',
  accent: '#b1a9ff',
  'accent-soft': '#302d4b',
  success: '#83d4ac',
  warning: '#e5bd70',
  danger: '#f198a3',
  claude: '#ecab91',
  codex: '#83d4ac',
  human: '#bdabf5',
  script: '#dec283',
  other: '#adbed7',
  submitted: '#b7bdcd',
  working: '#a7b5ff',
  'input-required': '#e5bd70',
  completed: '#83d4ac',
  failed: '#f198a3',
  canceled: '#b3bbcd',
  rejected: '#dfaaa2',
  edge: '#56617a',
  backdrop: '#080a12a6',
  shadow: '0 6px 28px #00000021',
  'identity-violet': '#baa8ed',
  'identity-teal': '#82c9bb',
  'identity-blue': '#91b2e4',
  'identity-amber': '#e0bc87',
  'identity-rose': '#e6a3c0',
  'identity-slate': '#a7b7cf',
};
export const themes = {
  relay: {
    label: 'Relay',
    description: 'The signature iris and graphite palette.',
    light: relayLight,
    dark: relayDark,
  },
  classic: {
    label: 'Classic',
    description: 'The original teal and cool slate palette.',
    light: {
      ...relayLight,
      bg: '#f3f5f6',
      'panel-soft': '#e9eef0',
      text: '#172630',
      muted: '#52636e',
      border: '#cad4da',
      'control-border': '#7b929b',
      accent: '#00674f',
      'accent-soft': '#d9f4e9',
      action: '#00674f',
      success: '#006a4c',
      warning: '#8d5800',
      danger: '#b12d42',
      claude: '#954521',
      codex: '#006b57',
      human: '#5251a1',
      script: '#855800',
      other: '#53616b',
      submitted: '#566577',
      working: '#1261a3',
      'input-required': '#8d5800',
      completed: '#006a4c',
      failed: '#b12d42',
      canceled: '#665968',
      rejected: '#914434',
      edge: '#a5b7c2',
      backdrop: '#17263080',
      'action-hover': '#00513f',
    },
    dark: {
      ...relayDark,
      bg: '#10151b',
      panel: '#161d25',
      'panel-soft': '#202b36',
      text: '#e8edf0',
      muted: '#a0afbc',
      border: '#344452',
      'control-border': '#718797',
      accent: '#71dfb7',
      'accent-soft': '#203e36',
      action: '#00674f',
      success: '#71dfb7',
      warning: '#edcb78',
      danger: '#ff9cac',
      claude: '#efa77c',
      codex: '#71dfb7',
      human: '#bab1f7',
      script: '#edcb78',
      other: '#b4c1ce',
      submitted: '#b4c1ce',
      working: '#8dc6fa',
      'input-required': '#edcb78',
      completed: '#71dfb7',
      failed: '#ff9cac',
      canceled: '#c6b6cb',
      rejected: '#f5b39e',
      edge: '#435968',
      backdrop: '#070c12b3',
      'action-hover': '#00513f',
    },
  },
} satisfies Record<string, { label: string; description: string; light: Palette; dark: Palette }>;
export type ThemeFamily = keyof typeof themes;
export const themeFamilies = Object.keys(themes) as ThemeFamily[];
export const defaultAppearance = { family: 'relay', preference: 'system' } as const;

export function readThemeFamily(): ThemeFamily {
  try {
    const value = localStorage.getItem('agents-pool-theme-family');
    if (value && Object.hasOwn(themes, value)) return value as ThemeFamily;
  } catch {
    // Storage is optional.
  }
  return defaultAppearance.family;
}

export function parseThemePreference(value: string | null): ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system' ? value : defaultAppearance.preference;
}

export function readThemePreference(): ThemePreference {
  try {
    // Existing light/dark values remain valid.
    return parseThemePreference(localStorage.getItem('agents-pool-theme'));
  } catch {
    return defaultAppearance.preference;
  }
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): Theme {
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
}

export function themeVariables(family: ThemeFamily, theme: Theme): Record<string, string> {
  return Object.fromEntries(Object.entries(themes[family][theme]).map(([key, value]) => [`--${key}`, value]));
}

/** Applies the palette even if browser storage is unavailable. Returns whether it was saved. */
export function applyTheme(
  preference: ThemePreference,
  family: ThemeFamily = readThemeFamily(),
  systemDark = matchMedia('(prefers-color-scheme: dark)').matches,
): boolean {
  const root = document.documentElement;
  const theme = resolveTheme(preference, systemDark);
  root.dataset.theme = theme;
  root.dataset.themeFamily = family;
  root.style.colorScheme = theme;
  for (const [key, value] of Object.entries(themeVariables(family, theme))) root.style.setProperty(key, value);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themes[family][theme].bg);
  try {
    localStorage.setItem('agents-pool-theme', preference);
    localStorage.setItem('agents-pool-theme-family', family);
    return true;
  } catch {
    return false;
  }
}
