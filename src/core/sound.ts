export function playSubtleChime(kind: 'message' | 'call' = 'message'): void {
  try {
    const AudioCtx =
      globalThis.AudioContext ||
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(kind === 'call' ? 660 : 520, ctx.currentTime);
    if (kind === 'call') {
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    }

    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (kind === 'call' ? 0.25 : 0.14));

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'call' ? 0.26 : 0.15));
    osc.onended = () => {
      void ctx.close();
    };
  } catch {
    // Ignore audio context autoplay restrictions
  }
}

export function showSystemNotification(title: string, body: string): void {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'granted' && document.hidden) {
    try {
      new Notification(title, { body });
    } catch {
      // Ignore notification errors in restricted WebViews
    }
  }
}
