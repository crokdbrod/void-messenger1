import * as nip44 from 'nostr-tools/nip44';
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { soundEffects } from '../services/soundEffects';
import type {
  ContactRequestRecord,
  DirectoryUserRecord,
  UserProfile,
} from '../types/messenger';
import { bytesToHex } from './crypto';
import { getOrCreatePersistentNostrIdentity } from './nostrSignaling';
import {
  PROFILE_BIO_MAX,
  PROFILE_NICKNAME_MAX,
  sanitizeAvatarDataUrl,
  sanitizeStoredUsername,
} from './profileManager';

const CONTACT_REQ_EVENT_KIND = 1;
const CONTACT_REQ_TAG = 'void-contact-req';
const CONTACT_REQ_PREFIX = 'voidcreq1:';
const CONTACT_REQ_STORAGE_KEY = 'void_contact_requests_v1';
const CONTACT_REQ_BROADCAST_CHANNEL = 'void_contact_req_v1';
const MAX_STORED_REQUESTS = 80;

export interface ContactRequestWirePayload {
  type: 'contact-request';
  fromPubkey: string;
  fromFingerprint?: string;
  fromUsername?: string;
  fromNickname: string;
  fromBio?: string;
  fromAvatar: string | null;
  pairSecret: string;
  timestamp: number;
}

export interface ContactAcceptWirePayload {
  type: 'contact-accept';
  fromPubkey: string;
  fromFingerprint?: string;
  fromUsername?: string;
  fromNickname: string;
  fromBio?: string;
  fromAvatar: string | null;
  pairSecret: string;
  accepted: true;
  timestamp: number;
}

export interface ContactDeclineWirePayload {
  type: 'contact-decline';
  fromPubkey: string;
  pairSecret: string;
  timestamp: number;
}

export type ContactWireEvent =
  | ContactRequestWirePayload
  | ContactAcceptWirePayload
  | ContactDeclineWirePayload;

export interface ApprovedContactPayload {
  peerPubkey: string;
  peerFingerprint?: string;
  peerUsername?: string;
  peerNickname: string;
  peerBio?: string;
  peerAvatar: string | null;
  pairSecret: string;
}

export interface ContactRequestsSnapshot {
  incoming: ContactRequestRecord[];
  outgoing: ContactRequestRecord[];
  pendingIncomingCount: number;
}

type RequestsListener = (snapshot: ContactRequestsSnapshot) => void;
type ApprovedListener = (approved: ApprovedContactPayload) => void;

interface SignedNostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

function generatePairSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `vpair_${bytesToHex(bytes)}`;
}

function safeLoadRequests(): ContactRequestRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(CONTACT_REQ_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is ContactRequestRecord =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ContactRequestRecord).id === 'string' &&
          typeof (item as ContactRequestRecord).peerPubkey === 'string' &&
          typeof (item as ContactRequestRecord).pairSecret === 'string' &&
          ((item as ContactRequestRecord).direction === 'incoming' ||
            (item as ContactRequestRecord).direction === 'outgoing')
      )
      .slice(0, MAX_STORED_REQUESTS);
  } catch {
    return [];
  }
}

function safeSaveRequests(records: ContactRequestRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      CONTACT_REQ_STORAGE_KEY,
      JSON.stringify(records.slice(0, MAX_STORED_REQUESTS))
    );
  } catch {
    // Ignore storage quota restrictions
  }
}

class ContactRequestManagerSingleton {
  private records: ContactRequestRecord[] = safeLoadRequests();
  private listeners = new Set<RequestsListener>();
  private approvedListeners = new Set<ApprovedListener>();
  private sockets = new Map<string, WebSocket>();
  private reconnectTimers = new Map<string, number>();
  private relays: string[] = [];
  private seenEventIds = new Set<string>();
  private localChannel: BroadcastChannel | null = null;
  private running = false;
  private soundEnabled = true;
  private subId = `vcreq_${Math.random().toString(36).slice(2, 9)}`;

  public setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
  }

  public getSnapshot(): ContactRequestsSnapshot {
    const incoming = this.records
      .filter((r) => r.direction === 'incoming' && r.status === 'pending')
      .sort((a, b) => b.timestamp - a.timestamp);
    const outgoing = this.records
      .filter((r) => r.direction === 'outgoing' && (r.status === 'pending' || r.status === 'declined'))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    return {
      incoming,
      outgoing,
      pendingIncomingCount: incoming.length,
    };
  }

  public subscribe(listener: RequestsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public onApproved(listener: ApprovedListener): () => void {
    this.approvedListeners.add(listener);
    return () => {
      this.approvedListeners.delete(listener);
    };
  }

  private notify(): void {
    safeSaveRequests(this.records);
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private emitApproved(payload: ApprovedContactPayload): void {
    this.approvedListeners.forEach((fn) => fn(payload));
  }

  public start(relays: string[]): void {
    const normalized = Array.from(
      new Set(
        relays
          .map((r) => r.trim())
          .filter((r) => r.startsWith('wss://') || r.startsWith('ws://'))
      )
    );

    const sameRelays =
      this.running &&
      normalized.length === this.relays.length &&
      normalized.every((r, idx) => this.relays[idx] === r);
    if (sameRelays) return;

    this.stop();
    this.relays = normalized;
    this.running = true;

    // Local same-device multi-tab mirror
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.localChannel = new BroadcastChannel(CONTACT_REQ_BROADCAST_CHANNEL);
        this.localChannel.onmessage = (ev) => {
          const data = ev.data as { event?: SignedNostrEvent } | undefined;
          if (data?.event) {
            void this.handleIncomingEvent(data.event);
          }
        };
      } catch {
        this.localChannel = null;
      }
    }

    for (const url of this.relays) {
      this.openRelay(url);
    }
  }

  public stop(): void {
    this.running = false;
    for (const timer of this.reconnectTimers.values()) {
      window.clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(['CLOSE', this.subId]));
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.sockets.clear();
    this.localChannel?.close();
    this.localChannel = null;
  }

  private openRelay(url: string): void {
    if (!this.running) return;
    const nostrId = getOrCreatePersistentNostrIdentity();

    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.onopen = () => {
        if (!this.running) {
          ws.close();
          return;
        }
        // Subscribe to our personal incoming contact request inbox (#p + #t)
        const since = Math.floor(Date.now() / 1000) - 7 * 24 * 3600;
        try {
          ws.send(
            JSON.stringify([
              'REQ',
              this.subId,
              {
                kinds: [CONTACT_REQ_EVENT_KIND],
                '#p': [nostrId.pubkey],
                '#t': [CONTACT_REQ_TAG],
                since,
                limit: 100,
              },
            ])
          );
        } catch {
          // Ignore send failure
        }
      };

      ws.onmessage = (event) => {
        if (!this.running || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as unknown[];
          if (Array.isArray(parsed) && parsed[0] === 'EVENT' && parsed[2]) {
            const ev = parsed[2] as Partial<SignedNostrEvent>;
            if (ev.id && ev.pubkey && ev.content && ev.sig) {
              void this.handleIncomingEvent(ev as SignedNostrEvent);
            }
          }
        } catch {
          // Ignore malformed relay message
        }
      };

      const scheduleReconnect = () => {
        if (!this.running || this.sockets.get(url) !== ws) return;
        this.sockets.delete(url);
        if (this.reconnectTimers.has(url)) return;
        const timer = window.setTimeout(() => {
          this.reconnectTimers.delete(url);
          if (this.running) {
            this.openRelay(url);
          }
        }, 8000);
        this.reconnectTimers.set(url, timer);
      };

      ws.onerror = scheduleReconnect;
      ws.onclose = scheduleReconnect;
    } catch {
      // Ignore invalid socket URL
    }
  }

  private async publishEncryptedEvent(
    targetPubkey: string,
    payload: ContactWireEvent
  ): Promise<void> {
    const nostrId = getOrCreatePersistentNostrIdentity();
    const convKey = nip44.getConversationKey(nostrId.secretKey, targetPubkey);
    const ciphertext = nip44.encrypt(JSON.stringify(payload), convKey);
    const content = `${CONTACT_REQ_PREFIX}${ciphertext}`;
    const nowSec = Math.floor(Date.now() / 1000);

    const signedEvent = finalizeEvent(
      {
        kind: CONTACT_REQ_EVENT_KIND,
        created_at: nowSec,
        tags: [
          ['p', targetPubkey],
          ['t', CONTACT_REQ_TAG],
          ['expiration', String(nowSec + 14 * 24 * 3600)],
        ],
        content,
      },
      nostrId.secretKey
    ) as SignedNostrEvent;

    this.seenEventIds.add(signedEvent.id);

    // Deliver immediately to same-device tabs via BroadcastChannel
    this.localChannel?.postMessage({ event: signedEvent });

    const frame = JSON.stringify(['EVENT', signedEvent]);
    let sentToOpenSocket = false;
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(frame);
          sentToOpenSocket = true;
        } catch {
          // Ignore individual socket failure
        }
      }
    }

    // If no persistent socket was open yet, publish via temporary one-shot sockets
    if (!sentToOpenSocket && this.relays.length > 0) {
      await Promise.allSettled(
        this.relays.map(
          (url) =>
            new Promise<void>((resolve) => {
              try {
                const ws = new WebSocket(url);
                const timeout = window.setTimeout(() => {
                  try {
                    ws.close();
                  } catch {
                    // Ignore
                  }
                  resolve();
                }, 2500);
                ws.onopen = () => {
                  try {
                    ws.send(frame);
                  } catch {
                    // Ignore
                  }
                  window.setTimeout(() => {
                    window.clearTimeout(timeout);
                    try {
                      ws.close();
                    } catch {
                      // Ignore
                    }
                    resolve();
                  }, 400);
                };
                ws.onerror = () => {
                  window.clearTimeout(timeout);
                  resolve();
                };
              } catch {
                resolve();
              }
            })
        )
      );
    }
  }

  private async handleIncomingEvent(ev: SignedNostrEvent): Promise<void> {
    if (!ev.id || this.seenEventIds.has(ev.id)) return;
    if (!ev.content.startsWith(CONTACT_REQ_PREFIX)) return;

    const nostrId = getOrCreatePersistentNostrIdentity();
    if (ev.pubkey.toLowerCase() === nostrId.pubkey.toLowerCase()) return;

    // Ensure event targets our pubkey
    const targetsMe = Array.isArray(ev.tags)
      ? ev.tags.some((t) => t[0] === 'p' && t[1]?.toLowerCase() === nostrId.pubkey.toLowerCase())
      : false;
    if (!targetsMe) return;

    try {
      if (!verifyEvent(ev as Parameters<typeof verifyEvent>[0])) return;
    } catch {
      return;
    }

    this.seenEventIds.add(ev.id);

    let payload: ContactWireEvent;
    try {
      const ciphertext = ev.content.slice(CONTACT_REQ_PREFIX.length);
      const convKey = nip44.getConversationKey(nostrId.secretKey, ev.pubkey);
      const plaintext = nip44.decrypt(ciphertext, convKey);
      payload = JSON.parse(plaintext) as ContactWireEvent;
    } catch {
      return;
    }

    if (!payload || typeof payload !== 'object') return;
    if (payload.fromPubkey?.toLowerCase() !== ev.pubkey.toLowerCase()) return;

    if (payload.type === 'contact-request') {
      if (!payload.pairSecret || payload.pairSecret.length < 8) return;

      // Ignore if we already have this exact request or an already-accepted/declined record for this pairSecret
      const existingBySecret = this.records.find((r) => r.pairSecret === payload.pairSecret);
      if (existingBySecret) return;

      // Replace older pending incoming request from the same pubkey
      const existingPendingIdx = this.records.findIndex(
        (r) =>
          r.direction === 'incoming' &&
          r.peerPubkey === ev.pubkey.toLowerCase() &&
          r.status === 'pending'
      );

      const newRecord: ContactRequestRecord = {
        id: `in_${ev.id.slice(0, 16)}`,
        direction: 'incoming',
        status: 'pending',
        peerPubkey: ev.pubkey.toLowerCase(),
        peerFingerprint: payload.fromFingerprint?.trim() || undefined,
        peerUsername: sanitizeStoredUsername(payload.fromUsername),
        peerNickname: (payload.fromNickname || payload.fromUsername || 'VOID User').slice(
          0,
          PROFILE_NICKNAME_MAX
        ),
        peerBio: (payload.fromBio || '').slice(0, PROFILE_BIO_MAX),
        peerAvatar: sanitizeAvatarDataUrl(payload.fromAvatar),
        pairSecret: payload.pairSecret,
        timestamp: payload.timestamp || ev.created_at * 1000,
        updatedAt: Date.now(),
      };

      if (existingPendingIdx >= 0) {
        this.records = this.records.map((r, i) => (i === existingPendingIdx ? newRecord : r));
      } else {
        this.records = [newRecord, ...this.records];
      }

      this.notify();

      if (this.soundEnabled) {
        void soundEffects.play('message');
      }
      return;
    }

    if (payload.type === 'contact-accept') {
      const idx = this.records.findIndex(
        (r) =>
          r.direction === 'outgoing' &&
          r.peerPubkey === ev.pubkey.toLowerCase() &&
          (r.pairSecret === payload.pairSecret || r.status === 'pending')
      );

      if (idx >= 0) {
        const prev = this.records[idx];
        if (prev.status === 'accepted') return;
        const updated: ContactRequestRecord = {
          ...prev,
          status: 'accepted',
          peerFingerprint: payload.fromFingerprint || prev.peerFingerprint,
          peerUsername: sanitizeStoredUsername(payload.fromUsername) || prev.peerUsername,
          peerNickname: (payload.fromNickname || prev.peerNickname).slice(0, PROFILE_NICKNAME_MAX),
          peerBio: payload.fromBio !== undefined ? payload.fromBio.slice(0, PROFILE_BIO_MAX) : prev.peerBio,
          peerAvatar: sanitizeAvatarDataUrl(payload.fromAvatar) ?? prev.peerAvatar,
          pairSecret: payload.pairSecret || prev.pairSecret,
          updatedAt: Date.now(),
        };
        this.records = this.records.map((r, i) => (i === idx ? updated : r));
        this.notify();

        if (this.soundEnabled) {
          void soundEffects.play('join');
        }

        this.emitApproved({
          peerPubkey: updated.peerPubkey,
          peerFingerprint: updated.peerFingerprint,
          peerUsername: updated.peerUsername,
          peerNickname: updated.peerNickname,
          peerBio: updated.peerBio,
          peerAvatar: updated.peerAvatar,
          pairSecret: updated.pairSecret,
        });
      }
      return;
    }

    if (payload.type === 'contact-decline') {
      const idx = this.records.findIndex(
        (r) =>
          r.direction === 'outgoing' &&
          r.peerPubkey === ev.pubkey.toLowerCase() &&
          (r.pairSecret === payload.pairSecret || r.status === 'pending')
      );
      if (idx >= 0 && this.records[idx].status === 'pending') {
        this.records = this.records.map((r, i) =>
          i === idx ? { ...r, status: 'declined', updatedAt: Date.now() } : r
        );
        this.notify();
      }
    }
  }

  public async sendRequest(
    target: DirectoryUserRecord,
    myProfile: UserProfile
  ): Promise<ContactRequestRecord> {
    const nostrId = getOrCreatePersistentNostrIdentity();
    const targetPubkey = target.pubkey.toLowerCase();
    const pairSecret = generatePairSecret();
    const now = Date.now();

    const wirePayload: ContactRequestWirePayload = {
      type: 'contact-request',
      fromPubkey: nostrId.pubkey,
      fromFingerprint: myProfile.id,
      fromUsername: myProfile.username,
      fromNickname: myProfile.nickname,
      fromBio: myProfile.bio,
      fromAvatar: myProfile.avatar,
      pairSecret,
      timestamp: now,
    };

    await this.publishEncryptedEvent(targetPubkey, wirePayload);

    const record: ContactRequestRecord = {
      id: `out_${now}_${Math.random().toString(36).slice(2, 8)}`,
      direction: 'outgoing',
      status: 'pending',
      peerPubkey: targetPubkey,
      peerFingerprint: target.fingerprint,
      peerUsername: sanitizeStoredUsername(target.username),
      peerNickname: target.nickname.slice(0, PROFILE_NICKNAME_MAX),
      peerBio: target.bio.slice(0, PROFILE_BIO_MAX),
      peerAvatar: sanitizeAvatarDataUrl(target.avatar),
      pairSecret,
      timestamp: now,
      updatedAt: now,
    };

    // Replace previous outgoing request to same pubkey
    this.records = [
      record,
      ...this.records.filter(
        (r) => !(r.direction === 'outgoing' && r.peerPubkey === targetPubkey)
      ),
    ];
    this.notify();
    return record;
  }

  public async acceptRequest(
    requestId: string,
    myProfile: UserProfile
  ): Promise<ContactRequestRecord | null> {
    const idx = this.records.findIndex(
      (r) => r.id === requestId && r.direction === 'incoming' && r.status === 'pending'
    );
    if (idx < 0) return null;

    const req = this.records[idx];
    const nostrId = getOrCreatePersistentNostrIdentity();

    const wirePayload: ContactAcceptWirePayload = {
      type: 'contact-accept',
      fromPubkey: nostrId.pubkey,
      fromFingerprint: myProfile.id,
      fromUsername: myProfile.username,
      fromNickname: myProfile.nickname,
      fromBio: myProfile.bio,
      fromAvatar: myProfile.avatar,
      pairSecret: req.pairSecret,
      accepted: true,
      timestamp: Date.now(),
    };

    await this.publishEncryptedEvent(req.peerPubkey, wirePayload);

    const accepted: ContactRequestRecord = {
      ...req,
      status: 'accepted',
      updatedAt: Date.now(),
    };

    this.records = this.records.map((r, i) => (i === idx ? accepted : r));
    this.notify();

    this.emitApproved({
      peerPubkey: accepted.peerPubkey,
      peerFingerprint: accepted.peerFingerprint,
      peerUsername: accepted.peerUsername,
      peerNickname: accepted.peerNickname,
      peerBio: accepted.peerBio,
      peerAvatar: accepted.peerAvatar,
      pairSecret: accepted.pairSecret,
    });

    return accepted;
  }

  public async declineRequest(requestId: string): Promise<void> {
    const idx = this.records.findIndex(
      (r) => r.id === requestId && r.direction === 'incoming' && r.status === 'pending'
    );
    if (idx < 0) return;

    const req = this.records[idx];
    const nostrId = getOrCreatePersistentNostrIdentity();

    const wirePayload: ContactDeclineWirePayload = {
      type: 'contact-decline',
      fromPubkey: nostrId.pubkey,
      pairSecret: req.pairSecret,
      timestamp: Date.now(),
    };

    await this.publishEncryptedEvent(req.peerPubkey, wirePayload);

    this.records = this.records.map((r, i) =>
      i === idx ? { ...r, status: 'declined', updatedAt: Date.now() } : r
    );
    this.notify();
  }

  public cancelOutgoingRequest(requestId: string): void {
    this.records = this.records.filter(
      (r) => !(r.id === requestId && r.direction === 'outgoing')
    );
    this.notify();
  }

  public async retryOutgoingRequest(
    requestId: string,
    myProfile: UserProfile
  ): Promise<ContactRequestRecord | null> {
    const existing = this.records.find(
      (r) => r.id === requestId && r.direction === 'outgoing'
    );
    if (!existing) return null;

    return this.sendRequest(
      {
        pubkey: existing.peerPubkey,
        fingerprint: existing.peerFingerprint,
        username: existing.peerUsername || '',
        nickname: existing.peerNickname,
        bio: existing.peerBio || '',
        avatar: existing.peerAvatar,
        updatedAt: existing.updatedAt,
        firstClaimedAt: existing.timestamp,
      },
      myProfile
    );
  }

  public getOutgoingForPubkey(peerPubkey: string): ContactRequestRecord | null {
    const lower = peerPubkey.toLowerCase();
    return (
      this.records.find(
        (r) =>
          r.direction === 'outgoing' &&
          r.peerPubkey === lower &&
          (r.status === 'pending' || r.status === 'declined')
      ) || null
    );
  }

  public clearAll(): void {
    this.records = [];
    this.seenEventIds.clear();
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(CONTACT_REQ_STORAGE_KEY);
      }
    } catch {
      // Ignore
    }
    this.notify();
  }
}

export const contactRequestManager = new ContactRequestManagerSingleton();
