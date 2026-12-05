export type RuntimePlatform = 'windows-tauri' | 'android-tauri' | 'android-browser' | 'desktop-browser';

interface TauriInternals {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function getTauriInternals(): TauriInternals | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

export function isTauriRuntime(): boolean {
  return getTauriInternals() !== null;
}

export function detectRuntimePlatform(): RuntimePlatform {
  const ua = navigator.userAgent.toLowerCase();
  const isAndroid = ua.includes('android');
  const tauri = isTauriRuntime();

  if (tauri && isAndroid) return 'android-tauri';
  if (tauri) return 'windows-tauri';
  if (isAndroid) return 'android-browser';
  return 'desktop-browser';
}

export function canUseWebDisplayMedia(): boolean {
  const platform = detectRuntimePlatform();
  // Android WebView does not expose navigator.mediaDevices.getDisplayMedia natively
  if (platform === 'android-tauri' || platform === 'android-browser') {
    return false;
  }
  return Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
}

export async function invokeNativeScreenCapture(): Promise<MediaStream | null> {
  const internals = getTauriInternals();
  if (!internals?.invoke) {
    return null;
  }
  try {
    // Bridges to the custom Kotlin MediaProjection Tauri v2 plugin when built for Android
    await internals.invoke('plugin:screen-capture|request_projection');
    return null;
  } catch {
    return null;
  }
}

export async function saveFileLocally(blob: Blob, filename: string): Promise<void> {
  const internals = getTauriInternals();
  if (internals?.invoke) {
    try {
      const buffer = new Uint8Array(await blob.arrayBuffer());
      await internals.invoke('save_received_file', {
        filename,
        bytes: Array.from(buffer),
      });
      return;
    } catch {
      // Fallback to browser download link inside WebView
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
