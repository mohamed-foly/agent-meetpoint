import { describe, expect, it } from 'vitest';
import { defaultAppearance, parseThemePreference, resolveTheme, themeFamilies, themes, themeVariables } from './theme.ts';

describe('theme registry', () => {
  it('has the same complete palette for both modes of every family', () => {
    const expected = Object.keys(themes.relay.light).sort();
    for (const family of Object.values(themes)) {
      for (const palette of [family.light, family.dark]) {
        expect(Object.keys(palette).sort()).toEqual(expected);
        expect(Object.values(palette).every(Boolean)).toBe(true);
      }
    }
    expect(themes.relay.light.action).toBe('#5146d8');
    expect(themes.classic.light.action).not.toBe(themes.relay.light.action);
    expect(themeFamilies).toContain(defaultAppearance.family);
  });

  it('uses exactly the same palette tokens for the workspace and previews', () => {
    for (const family of themeFamilies) {
      for (const mode of ['light', 'dark'] as const) {
        const variables = themeVariables(family, mode);
        expect(Object.entries(variables)).toEqual(
          Object.entries(themes[family][mode]).map(([key, value]) => [`--${key}`, value]),
        );
      }
    }
  });

  it('preserves legacy light/dark preferences and defaults unknown values to system', () => {
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference('invalid')).toBe('system');
  });

  it('resolves system appearance but keeps explicit modes independent of device changes', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});
