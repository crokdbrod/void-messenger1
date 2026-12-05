import type { NetworkSettings } from '../types/messenger';

/**
 * Resilient default STUN servers (Google, Cloudflare, Metered/OpenRelay).
 * Always merged with user-configured STUN entries so defaults are never lost.
 */
export const DEFAULT_STUN_SERVERS: string[] = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun3.l.google.com:19302',
  'stun:stun4.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
  'stun:stun.relay.metered.ca:80',
  'stun:openrelay.metered.ca:80',
];

/**
 * Built-in public TURN fallback relays including TCP (?transport=tcp) and TLS (turns:)
 * on ports 80 and 443 so connections traverse Symmetric NAT / CG-NAT and UDP-blocking firewalls.
 */
export const DEFAULT_PUBLIC_TURN_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'turn:openrelay.metered.ca:80',
      'turn:openrelay.metered.ca:80?transport=tcp',
      'turn:openrelay.metered.ca:443',
      'turn:openrelay.metered.ca:443?transport=tcp',
      'turns:openrelay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: [
      'turn:a.relay.metered.ca:80',
      'turn:a.relay.metered.ca:80?transport=tcp',
      'turn:a.relay.metered.ca:443',
      'turn:a.relay.metered.ca:443?transport=tcp',
      'turns:a.relay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: [
      'turn:global.relay.metered.ca:80',
      'turn:global.relay.metered.ca:80?transport=tcp',
      'turn:global.relay.metered.ca:443',
      'turn:global.relay.metered.ca:443?transport=tcp',
      'turns:global.relay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
];

export function parseCustomTurnUrls(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,]+/)
        .map((u) => u.trim())
        .filter((u) => u.length > 0)
    )
  );
}

export function mergeStunServers(userStuns?: string[]): string[] {
  const cleanedUser = Array.isArray(userStuns)
    ? userStuns.map((u) => u.trim()).filter((u) => u.length > 0)
    : [];
  return Array.from(new Set([...cleanedUser, ...DEFAULT_STUN_SERVERS]));
}

/**
 * Builds the final RTCIceServer list by merging user-configured TURN/STUN servers
 * with built-in STUN and public TCP/UDP TURN fallbacks without overwriting defaults.
 */
export function buildMergedIceServers(settings: NetworkSettings): RTCIceServer[] {
  const iceServers: RTCIceServer[] = [];

  // 1. User-configured custom TURN server(s) take highest priority when enabled
  if (settings.turnServer?.enabled && settings.turnServer.urls.trim()) {
    const customTurnUrls = parseCustomTurnUrls(settings.turnServer.urls);
    if (customTurnUrls.length > 0) {
      iceServers.push({
        urls: customTurnUrls.length === 1 ? customTurnUrls[0] : customTurnUrls,
        username: settings.turnServer.username.trim() || undefined,
        credential: settings.turnServer.credential.trim() || undefined,
      });
    }
  }

  // 2. Merged user + default STUN servers
  iceServers.push({
    urls: mergeStunServers(settings.stunServers),
  });

  // 3. Built-in public TURN relays (UDP + TCP 80/443 + TLS 443) as guaranteed fallback
  for (const relay of DEFAULT_PUBLIC_TURN_SERVERS) {
    iceServers.push({
      urls: Array.isArray(relay.urls) ? [...relay.urls] : relay.urls,
      username: relay.username,
      credential: relay.credential,
    });
  }

  return iceServers;
}

export function buildRtcConfiguration(
  settings: NetworkSettings,
  iceCandidatePoolSize = 6
): RTCConfiguration {
  return {
    iceServers: buildMergedIceServers(settings),
    iceCandidatePoolSize,
  };
}
