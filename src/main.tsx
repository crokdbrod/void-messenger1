import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { initLocaleFromStorage } from './core/localeStore.ts';
import { initThemeFromStorage } from './core/themeStore.ts';
import './index.css';

// Apply saved custom theme CSS variables & locale synchronously before first paint (zero flash in .exe)
initThemeFromStorage();
initLocaleFromStorage();

createRoot(document.getElementById('root')!).render(<App />);
