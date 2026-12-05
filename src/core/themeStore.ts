export interface CustomThemeColors {
  bgPrimary: string;
  bgSecondary: string;
  bgElevated: string;
  accentColor: string;
  textPrimary: string;
  borderColor: string;
}

export type ThemePresetId =
  | 'void-dark'
  | 'cyber-emerald'
  | 'crimson-red'
  | 'midnight-blue'
  | 'minimal-light';

export interface ThemePreset {
  id: ThemePresetId;
  name: string;
  subtitle: string;
  isDark: boolean;
  colors: CustomThemeColors;
}

export interface ThemeState {
  presetId: string; // preset id or 'custom'
  colors: CustomThemeColors;
}

const STORAGE_KEY = 'void_custom_theme_v1';

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'void-dark',
    name: 'Void Dark',
    subtitle: 'OLED black monochrome',
    isDark: true,
    colors: {
      bgPrimary: '#000000',
      bgSecondary: '#0A0A0C',
      bgElevated: '#151518',
      accentColor: '#FFFFFF',
      textPrimary: '#F5F5F7',
      borderColor: '#232328',
    },
  },
  {
    id: 'cyber-emerald',
    name: 'Cyber Emerald',
    subtitle: 'Deep graphite & emerald',
    isDark: true,
    colors: {
      bgPrimary: '#060A09',
      bgSecondary: '#0C1412',
      bgElevated: '#13201C',
      accentColor: '#10B981',
      textPrimary: '#ECFDF5',
      borderColor: '#1D332B',
    },
  },
  {
    id: 'crimson-red',
    name: 'Crimson Red',
    subtitle: 'Charcoal dark & ruby',
    isDark: true,
    colors: {
      bgPrimary: '#0A0607',
      bgSecondary: '#140B0D',
      bgElevated: '#201115',
      accentColor: '#E11D48',
      textPrimary: '#FAF0F2',
      borderColor: '#361B22',
    },
  },
  {
    id: 'midnight-blue',
    name: 'Midnight Blue',
    subtitle: 'Midnight sapphire & cobalt',
    isDark: true,
    colors: {
      bgPrimary: '#060A14',
      bgSecondary: '#0D1426',
      bgElevated: '#15203B',
      accentColor: '#3B82F6',
      textPrimary: '#EEF4FF',
      borderColor: '#223359',
    },
  },
  {
    id: 'minimal-light',
    name: 'Minimal Light',
    subtitle: 'Clean light minimalism',
    isDark: false,
    colors: {
      bgPrimary: '#FFFFFF',
      bgSecondary: '#F6F6F8',
      bgElevated: '#EAEAEF',
      accentColor: '#111114',
      textPrimary: '#0D0D10',
      borderColor: '#DFDFE6',
    },
  },
];

export const DEFAULT_THEME_STATE: ThemeState = {
  presetId: THEME_PRESETS[0].id,
  colors: { ...THEME_PRESETS[0].colors },
};

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 0, g: 0, b: 0 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

export function isColorDark(hex: string): boolean {
  return getRelativeLuminance(hex) < 0.35;
}

export function getReadableForeground(bgHex: string): string {
  return getRelativeLuminance(bgHex) > 0.42 ? '#09090B' : '#FFFFFF';
}

function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const r = Math.round(a.r * (1 - ratioB) + b.r * ratioB);
  const g = Math.round(a.g * (1 - ratioB) + b.g * ratioB);
  const bl = Math.round(a.b * (1 - ratioB) + b.b * ratioB);
  return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function loadThemeState(): ThemeState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_THEME_STATE;
    const parsed = JSON.parse(raw) as Partial<ThemeState>;
    if (!parsed.colors) return DEFAULT_THEME_STATE;
    return {
      presetId: parsed.presetId || 'custom',
      colors: {
        ...DEFAULT_THEME_STATE.colors,
        ...parsed.colors,
      },
    };
  } catch {
    return DEFAULT_THEME_STATE;
  }
}

export function saveThemeState(state: ThemeState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function applyThemeToDocument(state: ThemeState): void {
  const root = document.documentElement;
  const { bgPrimary, bgSecondary, bgElevated, accentColor, textPrimary, borderColor } = state.colors;
  const darkSurface = isColorDark(bgPrimary);

  const textSecondary = mixHex(textPrimary, bgPrimary, 0.42);
  const textMuted = mixHex(textPrimary, bgPrimary, 0.58);
  const computedElevated =
    bgElevated || mixHex(bgSecondary, darkSurface ? '#FFFFFF' : '#000000', 0.06);
  const accentFg = getReadableForeground(accentColor);
  const accentSoft = hexWithAlpha(accentColor, darkSurface ? 0.16 : 0.12);
  const accentBorder = hexWithAlpha(accentColor, darkSurface ? 0.34 : 0.25);

  root.style.setProperty('--bg-primary', bgPrimary);
  root.style.setProperty('--bg-secondary', bgSecondary);
  root.style.setProperty('--bg-elevated', computedElevated);
  root.style.setProperty('--accent-color', accentColor);
  root.style.setProperty('--accent-fg', accentFg);
  root.style.setProperty('--accent-soft', accentSoft);
  root.style.setProperty('--accent-border', accentBorder);
  root.style.setProperty('--text-primary', textPrimary);
  root.style.setProperty('--text-secondary', textSecondary);
  root.style.setProperty('--text-muted', textMuted);
  root.style.setProperty('--border-color', borderColor);

  root.classList.toggle('dark', darkSurface);
  root.style.colorScheme = darkSurface ? 'dark' : 'light';
}

export function initThemeFromStorage(): ThemeState {
  const state = loadThemeState();
  applyThemeToDocument(state);
  return state;
}

export function deriveElevatedFromSecondary(bgSecondary: string, bgPrimary: string): string {
  const dark = isColorDark(bgPrimary);
  return mixHex(bgSecondary, dark ? '#FFFFFF' : '#000000', dark ? 0.06 : 0.05);
}
