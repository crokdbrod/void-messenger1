import { inflateSync, unzlibSync, zlibSync } from 'fflate';
import { translate } from '../i18n';
import type {
  LocalIdentity,
  ManualInvitePayload,
  RoomInviteData,
  RoomType,
  ServerChannelKind,
} from '../types/messenger';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.trim().replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const hash = await crypto.subtle.digest('SHA-256', buf as BufferSource);
  return bytesToHex(new Uint8Array(hash));
}

export async function fingerprintFromPublicJwk(jwk: JsonWebKey): Promise<string> {
  const canonical = `${jwk.crv || 'P-256'}:${jwk.x || ''}:${jwk.y || ''}`;
  const hex = (await sha256Hex(encoder.encode(canonical))).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

export async function computeIdentitySafetyCode(jwk: JsonWebKey): Promise<string> {
  const canonical = `${jwk.crv || 'P-256'}:${jwk.x || ''}:${jwk.y || ''}`;
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(`void-identity-sas-v1:${canonical}`))
  );
  const partA = ((digest[0] << 8) | digest[1]) % 1000;
  const partB = ((digest[2] << 8) | digest[3]) % 1000;
  return `${String(partA).padStart(3, '0')} ${String(partB).padStart(3, '0')}`;
}

export async function generateLocalIdentity(alias: string): Promise<LocalIdentity> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );

  const ecdhPublicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const ecdhPrivateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const fingerprint = await fingerprintFromPublicJwk(ecdhPublicJwk);
  const shortSafetyCode = await computeIdentitySafetyCode(ecdhPublicJwk);

  return {
    id: 'primary',
    alias: alias.trim() || translate('common.nodeDefault'),
    bio: '',
    avatarDataUrl: null,
    fingerprint,
    shortSafetyCode,
    ecdhPublicJwk,
    ecdhPrivateJwk,
    createdAt: Date.now(),
  };
}

export async function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(translate('errors.fileReadFailed')));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error(translate('profile.imageDecodeError')));
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error(translate('profile.canvasUnavailable')));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export async function deriveSessionAesKey(
  localPrivateJwk: JsonWebKey,
  remotePublicJwk: JsonWebKey
): Promise<CryptoKey> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    localPrivateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );

  const publicKey = await crypto.subtle.importKey(
    'jwk',
    remotePublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('kordon-p2p-session-salt-v1'),
      info: encoder.encode('kordon-e2ee-aes256gcm'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function computeSafetyNumber(
  jwkA: JsonWebKey,
  jwkB: JsonWebKey
): Promise<string> {
  const strA = `${jwkA.x || ''}:${jwkA.y || ''}`;
  const strB = `${jwkB.x || ''}:${jwkB.y || ''}`;
  const ordered = [strA, strB].sort().join('|');
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(`kordon-sas-v1:${ordered}`))
  );

  const groups: string[] = [];
  for (let i = 0; i < 4; i++) {
    const val = ((digest[i * 2] << 8) | digest[i * 2 + 1]) % 1000;
    groups.push(String(val).padStart(3, '0'));
  }
  return groups.join(' ');
}

export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array
): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext as BufferSource
  );
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptBytes(
  key: CryptoKey,
  ivB64: string,
  ciphertextB64: string
): Promise<Uint8Array> {
  const iv = base64ToBytes(ivB64);
  const ciphertext = base64ToBytes(ciphertextB64);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );
  return new Uint8Array(decrypted);
}

export async function encryptText(
  key: CryptoKey,
  plaintext: string
): Promise<{ iv: string; ciphertext: string }> {
  return encryptBytes(key, encoder.encode(plaintext));
}

export async function decryptText(
  key: CryptoKey,
  ivB64: string,
  ciphertextB64: string
): Promise<string> {
  const bytes = await decryptBytes(key, ivB64, ciphertextB64);
  return decoder.decode(bytes);
}

export async function deriveRoomKey(roomSecret: string): Promise<CryptoKey> {
  const normalized = roomSecret.trim().toLowerCase();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(normalized),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: encoder.encode('kordon-nostr-signaling-v1'),
      iterations: 60000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function hashRoomTag(roomSecret: string): Promise<string> {
  const normalized = roomSecret.trim().toLowerCase();
  const hex = await sha256Hex(encoder.encode(`kordon-room-tag-v1:${normalized}`));
  return `voidp2p_${hex.slice(0, 24)}`;
}

/**
 * Strips whitespace, line breaks, and invisible Unicode characters (zero-width spaces, BOM, soft hyphens)
 * commonly inserted by chat apps when copying/pasting long invite strings.
 */
function stripInvisibleAndSpaces(input: string): string {
  return input.replace(/[\s\u200B-\u200D\uFEFF\u00AD\u2060]+/g, '');
}

/**
 * Decodes both standard Base64 (+, /, =) and URL-safe Base64 (-, _, unpadded)
 * with explicit validation so truncated or corrupted strings produce actionable errors.
 */
function decodeFlexibleBase64(input: string): Uint8Array {
  const stripped = stripInvisibleAndSpaces(input);
  if (!stripped) {
    throw new Error('EMPTY_BASE64');
  }
  const normalized = stripped.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
  if (!/^[A-Za-z0-9+/]+$/.test(normalized)) {
    throw new Error('INVALID_BASE64_CHARS');
  }
  if (normalized.length % 4 === 1) {
    throw new Error('TRUNCATED_BASE64');
  }
  const padLen = (4 - (normalized.length % 4)) % 4;
  return base64ToBytes(normalized + '='.repeat(padLen));
}

/**
 * Prunes redundant/bloated ICE candidates (link-local fe80::, APIPA 169.254., duplicate ip:port pairs)
 * from SDP while preserving all mandatory WebRTC DataChannel/DTLS/SCTP attributes and keeping
 * the best relay, srflx, and host candidates so manual invites stay compact and reliable.
 */
export function pruneSdpForInvite(rawSdp: string): string {
  const lines = rawSdp
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  const kept: string[] = [];
  const seenCandidates = new Set<string>();
  let hostCount = 0;
  let srflxCount = 0;
  let relayCount = 0;
  let hasEndOfCandidates = false;

  for (const line of lines) {
    if (line === 'a=end-of-candidates') {
      if (!hasEndOfCandidates) {
        hasEndOfCandidates = true;
        kept.push(line);
      }
      continue;
    }

    if (line.startsWith('a=candidate:')) {
      const parts = line.slice('a=candidate:'.length).trim().split(/\s+/);
      // RFC 5245: foundation component transport priority ip port typ type ...
      if (parts.length >= 8) {
        const transport = parts[2].toLowerCase();
        const ip = parts[4].toLowerCase();
        const port = parts[5];
        const candType = parts[7].toLowerCase();

        // Drop useless link-local IPv6 / APIPA addresses from virtual adapters
        if (ip.startsWith('fe80:') || ip.startsWith('169.254.')) {
          continue;
        }

        const dedupKey = `${transport}:${ip}:${port}:${candType}`;
        if (seenCandidates.has(dedupKey)) {
          continue;
        }

        if (candType === 'relay') {
          if (relayCount >= 6) continue;
          relayCount += 1;
        } else if (candType === 'srflx' || candType === 'prflx') {
          if (srflxCount >= 4) continue;
          srflxCount += 1;
        } else if (candType === 'host') {
          // Prefer UDP host candidates; limit virtual NIC bloat
          if (transport === 'tcp' && hostCount >= 1) continue;
          if (hostCount >= 3) continue;
          hostCount += 1;
        }

        seenCandidates.add(dedupKey);
        kept.push(line);
        continue;
      }
    }

    kept.push(line);
  }

  return `${kept.join('\r\n')}\r\n`;
}

interface CompactInviteWireV2 {
  v: 2;
  t: 'o' | 'a';
  n: string;
  f: string;
  x?: string;
  y?: string;
  s: string;
}

/**
 * Pure synchronous self-contained invite compression via fflate (zlibSync level 9 + Base64url).
 * Does NOT require any external room password/key — safe to share directly across any channel.
 * Zero fetch(), zero Response() — 100% safe inside Tauri v2 WebView2 CSP.
 */
export function compressInviteCode(payload: ManualInvitePayload): string {
  const compactSdp = pruneSdpForInvite(payload.sdp);
  const wire: CompactInviteWireV2 = {
    v: 2,
    t: payload.t === 'offer' ? 'o' : 'a',
    n: (payload.n || 'VOID').slice(0, 32),
    f: payload.f,
    x: payload.k?.x,
    y: payload.k?.y,
    s: compactSdp,
  };
  const jsonBytes = encoder.encode(JSON.stringify(wire));
  try {
    const compressed = zlibSync(jsonBytes, { level: 9 });
    return `KRD2:${toBase64Url(compressed)}`;
  } catch (err) {
    console.error('[VOID Invite] zlib compression failed, falling back to KRD0:', err);
    return `KRD0:${toBase64Url(jsonBytes)}`;
  }
}

/**
 * Extracts and decodes a self-contained manual invite string.
 * Automatically strips spaces, newlines, invisible Unicode characters, and surrounding chat text.
 * Supports both standard Base64 and URL-safe Base64, plus KRD2 (zlib), KRD1 (raw deflate), and KRD0 (JSON).
 */
export function decompressInviteCode(rawInput: string): ManualInvitePayload {
  const cleanedFull = stripInvisibleAndSpaces(rawInput);
  if (!cleanedFull) {
    throw new Error(translate('errors.manualEmptyCode'));
  }

  // Extract KRD2:/KRD1:/KRD0: token even if user pasted extra message text or quotes around it
  const tokenMatch = cleanedFull.match(/(KRD[0-3]:[A-Za-z0-9+/_=-]+)/i);
  const cleaned = tokenMatch ? tokenMatch[1] : cleanedFull;
  const upperPrefix = cleaned.slice(0, 5).toUpperCase();

  let jsonString: string;
  try {
    if (upperPrefix === 'KRD2:') {
      const bytes = decodeFlexibleBase64(cleaned.slice(5));
      try {
        jsonString = decoder.decode(unzlibSync(bytes));
      } catch (zlibErr) {
        // Fallback: try raw deflate in case a KRD2 payload was compressed without zlib wrapper
        try {
          jsonString = decoder.decode(inflateSync(bytes));
        } catch {
          console.error('[VOID Invite] Failed to decompress KRD2 zlib/deflate stream:', zlibErr);
          throw new Error('DECOMPRESS_FAILED');
        }
      }
    } else if (upperPrefix === 'KRD1:' || upperPrefix === 'KRD3:') {
      const bytes = decodeFlexibleBase64(cleaned.slice(5));
      try {
        jsonString = decoder.decode(inflateSync(bytes));
      } catch (inflateErr) {
        console.error('[VOID Invite] Failed to decompress raw deflate stream:', inflateErr);
        throw new Error('DECOMPRESS_FAILED');
      }
    } else if (upperPrefix === 'KRD0:') {
      const bytes = decodeFlexibleBase64(cleaned.slice(5));
      jsonString = decoder.decode(bytes);
    } else if (cleaned.startsWith('{')) {
      jsonString = rawInput.trim();
    } else {
      console.error('[VOID Invite] Missing valid prefix. Input preview:', cleaned.slice(0, 32));
      throw new Error('INVALID_PREFIX');
    }
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    console.error('[VOID Invite] Decode error:', code, err);
    if (code === 'INVALID_PREFIX') {
      throw new Error(translate('errors.manualInvalidPrefix'));
    }
    if (code === 'EMPTY_BASE64') {
      throw new Error(translate('errors.manualMissingData'));
    }
    if (code === 'TRUNCATED_BASE64') {
      throw new Error(translate('errors.manualTruncatedBase64'));
    }
    if (code === 'INVALID_BASE64_CHARS') {
      throw new Error(translate('errors.manualInvalidChars'));
    }
    if (code === 'DECOMPRESS_FAILED') {
      throw new Error(translate('errors.manualDecompressFailed'));
    }
    throw new Error(translate('errors.manualParseError', { code }));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch (jsonErr) {
    console.error('[VOID Invite] Invalid JSON after decompression:', jsonErr);
    throw new Error(translate('errors.manualInvalidJson'));
  }

  if (!parsed || typeof parsed !== 'object') {
    console.error('[VOID Invite] Parsed payload is not an object:', parsed);
    throw new Error(translate('errors.manualExpectedObject'));
  }

  // Handle compact v2 wire format
  const v2Obj = parsed as Partial<CompactInviteWireV2>;
  if (v2Obj.v === 2 && typeof v2Obj.s === 'string') {
    const type: 'offer' | 'answer' | null =
      v2Obj.t === 'o' ? 'offer' : v2Obj.t === 'a' ? 'answer' : null;
    if (!type || !v2Obj.s.includes('v=0')) {
      console.error('[VOID Invite] v2 payload missing valid SDP:', v2Obj);
      throw new Error(translate('errors.manualInvalidSdpV2'));
    }
    const reconstructedJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: v2Obj.x,
      y: v2Obj.y,
      ext: true,
    };
    return {
      v: 1,
      t: type,
      n: v2Obj.n || 'VOID',
      f: v2Obj.f || '',
      k: reconstructedJwk,
      sdp: v2Obj.s,
    };
  }

  // Handle legacy v1 wire format
  const v1Obj = parsed as Partial<ManualInvitePayload>;
  if (
    (v1Obj.t !== 'offer' && v1Obj.t !== 'answer') ||
    typeof v1Obj.sdp !== 'string' ||
    !v1Obj.sdp.includes('v=0')
  ) {
    console.error('[VOID Invite] v1 payload missing valid SDP:', v1Obj);
    throw new Error(translate('errors.manualInvalidSdp'));
  }

  return v1Obj as ManualInvitePayload;
}

export function generateRoomCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(bytes).map((b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

// ==================== CHANNEL ECDSA P-256 SIGNATURES ====================

export async function generateChannelSigningKeyPair(): Promise<{
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  return { publicJwk, privateJwk };
}

function buildCanonicalChannelPayload(payload: {
  id: string;
  roomId: string;
  senderId: string;
  text: string;
  timestamp: number;
}): Uint8Array {
  const canonical = `void-ch-v1|${payload.roomId}|${payload.id}|${payload.senderId}|${payload.timestamp}|${payload.text}`;
  return encoder.encode(canonical);
}

export async function signChannelPost(
  privateJwk: JsonWebKey,
  payload: {
    id: string;
    roomId: string;
    senderId: string;
    text: string;
    timestamp: number;
  }
): Promise<string> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const data = buildCanonicalChannelPayload(payload);
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    data as BufferSource
  );
  return toBase64Url(new Uint8Array(sigBuf));
}

function fromBase64Url(b64u: string): Uint8Array {
  const std = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = std.length % 4 === 0 ? '' : '='.repeat(4 - (std.length % 4));
  return base64ToBytes(std + pad);
}

export async function verifyChannelPostSignature(
  publicJwk: JsonWebKey,
  payload: {
    id: string;
    roomId: string;
    senderId: string;
    text: string;
    timestamp: number;
  },
  signatureB64Url: string
): Promise<boolean> {
  try {
    if (!publicJwk?.x || !publicJwk?.y || !signatureB64Url) return false;
    const cleanJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: publicJwk.x,
      y: publicJwk.y,
      ext: true,
    };
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      cleanJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const data = buildCanonicalChannelPayload(payload);
    const sigBytes = fromBase64Url(signatureB64Url);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      sigBytes as BufferSource,
      data as BufferSource
    );
  } catch {
    return false;
  }
}

// ==================== COMPACT void://room/... INVITE LINKS ====================

interface CompactRoomInviteWire {
  v: 1;
  t: 'g' | 's' | 'c';
  i: string;
  n: string;
  s: string;
  o: string;
  /** Compact ECDSA P-256 public key coordinates (base64url only) for broadcast channels */
  x?: string;
  y?: string;
  /** Compact server channel tuples: [id, name, 't'|'v'] */
  ch?: Array<[string, string, 't' | 'v']>;
}

const ROOM_LINK_PREFIX = 'void://room/';

export function encodeRoomInviteLink(data: RoomInviteData): string {
  const shortType: 'g' | 's' | 'c' =
    data.type === 'server' ? 's' : data.type === 'channel' ? 'c' : 'g';

  const wire: CompactRoomInviteWire = {
    v: 1,
    t: shortType,
    i: data.id,
    n: data.name.slice(0, 48),
    s: data.roomSecret,
    o: data.ownerId,
  };

  // Embed ONLY minimal base64url (x, y) coordinates for channel signing pubkey
  if (data.type === 'channel' && data.signingPublicJwk?.x && data.signingPublicJwk?.y) {
    wire.x = data.signingPublicJwk.x;
    wire.y = data.signingPublicJwk.y;
  }

  if (data.type === 'server' && data.channels && data.channels.length > 0) {
    wire.ch = data.channels.slice(0, 20).map((c) => [
      c.id,
      c.name.slice(0, 32),
      c.kind === 'voice' ? 'v' : 't',
    ]);
  }

  const raw = encoder.encode(JSON.stringify(wire));
  const compressed = zlibSync(raw, { level: 9 });
  return `${ROOM_LINK_PREFIX}${toBase64Url(compressed)}`;
}

export function decodeRoomInviteLink(rawInput: string): RoomInviteData {
  const cleaned = rawInput
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\s+/g, '')
    .trim();

  if (!cleaned) {
    throw new Error(translate('errors.roomPasteInvite'));
  }

  const lower = cleaned.toLowerCase();
  const body = lower.startsWith(ROOM_LINK_PREFIX)
    ? cleaned.slice(ROOM_LINK_PREFIX.length)
    : cleaned;

  let jsonStr: string;
  try {
    const bytes = fromBase64Url(body);
    const inflated = unzlibSync(bytes);
    jsonStr = decoder.decode(inflated);
  } catch {
    throw new Error(translate('errors.roomInvalidInviteFormat'));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error(translate('errors.roomStructureDamaged'));
  }

  const wire = parsed as Partial<CompactRoomInviteWire>;
  if (
    !wire ||
    wire.v !== 1 ||
    (wire.t !== 'g' && wire.t !== 's' && wire.t !== 'c') ||
    typeof wire.i !== 'string' ||
    typeof wire.s !== 'string' ||
    !wire.i ||
    !wire.s
  ) {
    throw new Error(translate('errors.roomMissingParams'));
  }

  const type: RoomType = wire.t === 's' ? 'server' : wire.t === 'c' ? 'channel' : 'group';

  const result: RoomInviteData = {
    id: wire.i,
    type,
    name:
      typeof wire.n === 'string' && wire.n.trim()
        ? wire.n.trim()
        : translate('rooms.defaultRoomName'),
    roomSecret: wire.s,
    ownerId: typeof wire.o === 'string' ? wire.o : '',
  };

  if (type === 'channel' && typeof wire.x === 'string' && typeof wire.y === 'string') {
    result.signingPublicJwk = {
      kty: 'EC',
      crv: 'P-256',
      x: wire.x,
      y: wire.y,
      ext: true,
    };
  }

  if (type === 'server' && Array.isArray(wire.ch)) {
    result.channels = wire.ch
      .filter((item): item is [string, string, 't' | 'v'] => Array.isArray(item) && item.length >= 3)
      .map(([id, name, kindShort]) => ({
        id: String(id),
        name: String(name),
        kind: (kindShort === 'v' ? 'voice' : 'text') as ServerChannelKind,
      }));
  }

  return result;
}
