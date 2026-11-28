import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { applyTheme, readThemePreference } from './theme.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root missing');
// Apply the selected palette before any visible or hidden workspace content mounts.
applyTheme(readThemePreference());
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
