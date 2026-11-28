import type { CSSProperties } from 'react';
import {
  defaultAppearance,
  type Theme,
  type ThemeFamily,
  type ThemePreference,
  themeFamilies,
  themes,
  themeVariables,
} from '../theme.ts';
import { Icon, type IconName } from './Icon.tsx';

const appearanceOptions: { value: ThemePreference; label: string; description: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', description: 'Always use light surfaces.', icon: 'sun' },
  { value: 'dark', label: 'Dark', description: 'Always use dark surfaces.', icon: 'moon' },
  { value: 'system', label: 'System', description: 'Follow your device appearance.', icon: 'monitor' },
];

function ThemePreview({ family, mode }: { family: ThemeFamily; mode: Theme }) {
  return (
    <span className="theme-preview" aria-hidden="true">
      <span className="theme-preview-window" style={themeVariables(family, mode) as CSSProperties}>
        <span className="theme-preview-nav">
          <span className="theme-preview-brand">
            <span />
            <span />
          </span>
          <span className="theme-preview-nav-item is-active">
            <span />
            <span />
          </span>
          <span className="theme-preview-nav-item">
            <span />
            <span />
          </span>
          <span className="theme-preview-nav-item">
            <span />
            <span />
          </span>
          <span className="theme-preview-nav-item">
            <span />
            <span />
          </span>
        </span>
        <span className="theme-preview-content">
          <span className="theme-preview-top">
            <span />
            <span />
          </span>
          <span className="theme-preview-workspace">
            <span className="theme-preview-title" />
            <span className="theme-preview-subtitle" />
            <span className="theme-preview-stats">
              <span className="theme-preview-stat">
                <span className="theme-preview-stat-label" />
                <span className="theme-preview-stat-value" />
              </span>
              <span className="theme-preview-stat">
                <span className="theme-preview-stat-label" />
                <span className="theme-preview-stat-value" />
              </span>
              <span className="theme-preview-stat">
                <span className="theme-preview-stat-label" />
                <span className="theme-preview-stat-value" />
              </span>
            </span>
            <span className="theme-preview-table">
              <span className="theme-preview-row">
                <span />
                <span />
                <span />
              </span>
              <span className="theme-preview-row">
                <span />
                <span />
                <span />
              </span>
              <span className="theme-preview-row">
                <span />
                <span />
                <span />
              </span>
            </span>
          </span>
        </span>
      </span>
      <span className="theme-preview-caption">{mode === 'light' ? 'Light' : 'Dark'}</span>
    </span>
  );
}

export function Settings({
  family,
  preference,
  resolvedTheme,
  saved,
  onFamilyChange,
  onPreferenceChange,
}: {
  family: ThemeFamily;
  preference: ThemePreference;
  resolvedTheme: Theme;
  saved: boolean | null;
  onFamilyChange: (family: ThemeFamily) => void;
  onPreferenceChange: (preference: ThemePreference) => void;
}) {
  const isDefault = family === defaultAppearance.family && preference === defaultAppearance.preference;
  return (
    <section className="settings-page" aria-labelledby="appearance-heading">
      <div className="settings-section-heading">
        <div className="settings-section-title">
          <span className="settings-section-icon">
            <Icon name="settings" size={21} />
          </span>
          <div>
            <h2 id="appearance-heading">Appearance</h2>
            <p>Make the workspace feel right for you.</p>
          </div>
        </div>
        <span className="settings-save-note" role="status">
          <Icon name={saved === false ? 'alert' : 'info'} size={15} />
          {saved === false
            ? 'Storage unavailable. Preferences may not survive reload.'
            : saved === true
              ? 'Saved in this browser'
              : 'Changes apply immediately'}
        </span>
      </div>
      <fieldset className="settings-fieldset">
        <legend>Color theme</legend>
        <p className="settings-description">Choose a palette. Both appearances are previewed for each theme.</p>
        <div className="settings-theme-grid">
          {themeFamilies.map((key) => (
            <label className="settings-theme-card" key={key}>
              <span className="settings-theme-heading">
                <span className="settings-theme-copy">
                  <span className="settings-option-title" id={`settings-family-${key}`}>
                    {themes[key].label}
                  </span>
                  <span className="settings-option-description" id={`settings-family-${key}-description`}>
                    {themes[key].description}
                  </span>
                </span>
                <input
                  type="radio"
                  name="theme-family"
                  value={key}
                  checked={family === key}
                  aria-labelledby={`settings-family-${key}`}
                  aria-describedby={`settings-family-${key}-description`}
                  onChange={() => onFamilyChange(key)}
                />
              </span>
              <span className="theme-preview-pair">
                <ThemePreview family={key} mode="light" />
                <ThemePreview family={key} mode="dark" />
              </span>
              <span className="settings-theme-footer" aria-hidden="true">
                <span className="settings-swatches">
                  {(['action', 'bg', 'panel', 'text'] as const).map((token) => (
                    <span
                      className="settings-swatch"
                      key={token}
                      style={{ backgroundColor: themes[key][resolvedTheme][token] }}
                    />
                  ))}
                </span>
                {key === defaultAppearance.family ? <span>Default palette</span> : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="settings-fieldset settings-mode-section">
        <legend>Color mode</legend>
        <p className="settings-description">Keep a fixed appearance or match the light/dark setting of your device.</p>
        <div className="settings-mode-grid">
          {appearanceOptions.map((option) => (
            <label className="settings-mode-card" key={option.value}>
              <span className="settings-mode-icon">
                <Icon name={option.icon} size={20} />
              </span>
              <span className="settings-mode-copy">
                <span className="settings-option-title" id={`settings-mode-${option.value}`}>
                  {option.label}
                </span>
                <span className="settings-option-description" id={`settings-mode-${option.value}-description`}>
                  {option.description}
                </span>
              </span>
              <input
                type="radio"
                name="theme-mode"
                value={option.value}
                checked={preference === option.value}
                aria-labelledby={`settings-mode-${option.value}`}
                aria-describedby={`settings-mode-${option.value}-description`}
                onChange={() => onPreferenceChange(option.value)}
              />
            </label>
          ))}
        </div>
        <p className="settings-current-mode">
          Current appearance: <strong>{resolvedTheme === 'dark' ? 'Dark' : 'Light'}</strong>
          {preference === 'system' ? ' · Following your device' : ''}
        </p>
      </fieldset>
      <div className="settings-reset">
        <div>
          <h3>Restore defaults</h3>
          <p>Use Relay and follow your device appearance. Other preferences are unchanged.</p>
        </div>
        <button
          type="button"
          disabled={isDefault}
          onClick={() => {
            onFamilyChange(defaultAppearance.family);
            onPreferenceChange(defaultAppearance.preference);
          }}
        >
          <Icon name="refresh" size={16} />
          Reset appearance
        </button>
      </div>
    </section>
  );
}
