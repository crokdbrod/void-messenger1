import { finalizeEvent } from 'nostr-tools/pure';
import type { LocalIdentity } from '../types/messenger';
import { decryptText, deriveRoomKey, encryptText, hashRoomTag } from './crypto';
import {
  DIRECT_SIGNAL_TAG,
  getOrCreatePersistentNostrIdentity,
  type NostrSignalEnvelope,
} from './nostrSignaling';

const SIGNAL_EVENT_KIND = 1;
const CONTENT_PREFIX = 'void1:';
const PAIR_BC_CHANNEL = 'void_pair_reconnect_v1';
const DIRECT_INBOX_BC_CHANNEL = 'void_nostr_direct_inbox_v1';
const RECONNECT_RETRY_INTERVAL_MS = 18_000;
const PEER_ACTIVITY_THROTTLE_MS = 5_000;
const FRESH_ACTIVITY_WINDOW_MS = 60_000;

export type PairTargetMode = 'direct' | 'room' | 'pair';

export interface PairWatchTarget {
  peerId: string;
  mode: PairTargetMode;
  pairSecret: string;
  peerPubkey?: string;
  roomCode?: string;
}

interface DerivedPairTopic extends PairWatchTarget {
  roomTag: string;
  roomKey: CryptoKey;
}

interface SignedNostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface PairAutoReconnectCallbacks {
  isPairConnected: (pairSecret: string, peerId: string) => boolean;
  onSignal: (target: PairWatchTarget, envelope: NostrSignalEnvelope) => void;
  onReconnectTick: (target: PairWatchTarget) => void;
  onPeerNostrActivity: (target: PairWatchTarget, senderPubkey: string) => void;
  onRelayOpen?: (url: string) => void;
}

export class PairAutoReconnectEngine {
  private sockets = new Map<string, WebSocket>();
  private openRelays = new Set<string>();
  private relayOpenWaiters: Array<(opened: boolean) => void> = [];
  private reconnectTimers = new Map<string, number>();
  private relayCooldownUntil = new Map<string, number>();
  private seenIds = new Set<string>();
  private topicsBySecret = new Map<string, DerivedPairTopic>();
  private topicsByTag = new Map<string, DerivedPairTopic>();
  private topicsByPubkey = new Map<string, DerivedPairTopic>();
  private lastActivityEmitByPubkey = new Map<string, number>();
  private relays: string[] = [];
  private identity: LocalIdentity | null = null;
  private localChannel: BroadcastChannel | null = null;
  private retryTimer: number | null = null;
  private initialWaveTimer: number | null = null;
  private initialWaveDispatched = false;
  private running = false;
  private subIdTags = `vpair_t_${Math.random().toString(36).slice(2, 9)}`;
  private subIdDirect = `vpair_p_${Math.random().toString(36).slice(2, 9)}`;
  private subIdAuthors = `vpair_a_${Math.random().toString(36).slice(2, 9)}`;

  constructor(private callbacks: PairAutoReconnectCallbacks) {}

  public get myPubkey(): string {
    return getOrCreatePersistentNostrIdentity().pubkey;
  }

  public hasOpenRelay(): boolean {
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  public hasTopic(pairSecret: string): boolean {
    return this.topicsBySecret.has(pairSecret);
  }

  public hasPeer(peerId: string): boolean {
    for (const topic of this.topicsBySecret.values()) {
      if (topic.peerId === peerId) return true;
    }
    return false;
  }

  public getTopicBySecret(pairSecret: string): PairWatchTarget | null {
    const topic = this.topicsBySecret.get(pairSecret);
    return topic ? this.toPublicTarget(topic) : null;
  }

  public waitForOpenRelay(timeoutMs = 8000): Promise<boolean> {
    if (!this.running) return Promise.resolve(false);
    if (this.hasOpenRelay()) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (opened: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const idx = this.relayOpenWaiters.indexOf(done);
        if (idx >= 0) this.relayOpenWaiters.splice(idx, 1);
        resolve(opened);
      };
      const timer = window.setTimeout(() => done(this.hasOpenRelay()), timeoutMs);
      this.relayOpenWaiters.push(done);
    });
  }

  private resolveOpenWaiters(opened: boolean): void {
    if (this.relayOpenWaiters.length === 0) return;
    const waiters = this.relayOpenWaiters.splice(0);
    for (const fn of waiters) {
      fn(opened);
    }
  }

  private toPublicTarget(topic: DerivedPairTopic): PairWatchTarget {
    return {
      peerId: topic.peerId,
      mode: topic.mode,
      pairSecret: topic.pairSecret,
      peerPubkey: topic.peerPubkey,
      roomCode: topic.roomCode,
    };
  }

  public async syncTargets(
    targets: PairWatchTarget[],
    identity: LocalIdentity,
    relays: string[]
  ): Promise<void> {
    this.identity = identity;

    const normalizedRelays = Array.from(
      new Set(
        relays
          .map((r) => r.trim())
          .filter((r) => r.startsWith('wss://') || r.startsWith('ws://'))
      )
    );

    const validTargets = targets.filter(
      (t) => typeof t.pairSecret === 'string' && t.pairSecret.trim().length > 0
    );

    if (validTargets.length === 0 || normalizedRelays.length === 0) {
      this.stop();
      return;
    }

    const nextSecrets = new Set(validTargets.map((t) => t.pairSecret));
    let topicsChanged = false;

    for (const [secret, topic] of Array.from(this.topicsBySecret.entries())) {
      if (!nextSecrets.has(secret)) {
        this.topicsBySecret.delete(secret);
        this.topicsByTag.delete(topic.roomTag);
        if (topic.peerPubkey && this.topicsByPubkey.get(topic.peerPubkey) === topic) {
          this.topicsByPubkey.delete(topic.peerPubkey);
        }
        topicsChanged = true;
      }
    }

    const newlyAddedTopics: DerivedPairTopic[] = [];
    for (const target of validTargets) {
      const normalizedPeerPubkey = target.peerPubkey?.trim().toLowerCase() || undefined;
      const existing = this.topicsBySecret.get(target.pairSecret);
      if (existing) {
        existing.peerId = target.peerId || existing.peerId;
        existing.mode = target.mode;
        existing.roomCode = target.roomCode ?? existing.roomCode;
        if (normalizedPeerPubkey && existing.peerPubkey !== normalizedPeerPubkey) {
          if (existing.peerPubkey && this.topicsByPubkey.get(existing.peerPubkey) === existing) {
            this.topicsByPubkey.delete(existing.peerPubkey);
          }
          existing.peerPubkey = normalizedPeerPubkey;
          this.topicsByPubkey.set(normalizedPeerPubkey, existing);
          topicsChanged = true;
        }
        continue;
      }

      const [roomKey, roomTag] = await Promise.all([
        deriveRoomKey(target.pairSecret),
        hashRoomTag(target.pairSecret),
      ]);
      const topic: DerivedPairTopic = {
        peerId: target.peerId,
        mode: target.mode,
        pairSecret: target.pairSecret,
        peerPubkey: normalizedPeerPubkey,
        roomCode: target.roomCode,
        roomTag,
        roomKey,
      };
      this.topicsBySecret.set(target.pairSecret, topic);
      this.topicsByTag.set(roomTag, topic);
      if (normalizedPeerPubkey) {
        this.topicsByPubkey.set(normalizedPeerPubkey, topic);
      }
      newlyAddedTopics.push(topic);
      topicsChanged = true;
    }

    const relaysChanged =
      !this.running ||
      normalizedRelays.length !== this.relays.length ||
      normalizedRelays.some((r, idx) => this.relays[idx] !== r);

    if (relaysChanged) {
      this.stopSocketsOnly();
      this.relays = normalizedRelays;
      this.running = true;
      this.initialWaveDispatched = false;
      this.initLocalChannel();
      for (const url of this.relays) {
        this.openRelay(url);
      }
      this.startRetryLoop();
    } else if (topicsChanged) {
      this.resubscribeOpenSockets();
      if (newlyAddedTopics.length > 0 && this.hasOpenRelay()) {
        window.setTimeout(() => {
          if (!this.running || !this.hasOpenRelay()) return;
          for (const topic of newlyAddedTopics) {
            if (!this.callbacks.isPairConnected(topic.pairSecret, topic.peerId)) {
              this.callbacks.onReconnectTick(this.toPublicTarget(topic));
            }
          }
        }, 250);
      }
    }
  }

  public removePeer(peerId: string): void {
    let changed = false;
    for (const [secret, topic] of Array.from(this.topicsBySecret.entries())) {
      if (topic.peerId === peerId) {
        this.topicsBySecret.delete(secret);
        this.topicsByTag.delete(topic.roomTag);
        if (topic.peerPubkey && this.topicsByPubkey.get(topic.peerPubkey) === topic) {
          this.topicsByPubkey.delete(topic.peerPubkey);
        }
        changed = true;
      }
    }
    if (this.topicsBySecret.size === 0) {
      this.stop();
    } else if (changed && this.running) {
      this.resubscribeOpenSockets();
    }
  }

  public async pingPairNow(pairSecret: string): Promise<void> {
    if (!this.running || !this.topicsBySecret.has(pairSecret)) return;
    if (!this.hasOpenRelay()) {
      const opened = await this.waitForOpenRelay(5000);
      if (!opened || !this.running) return;
    }
    const topic = this.topicsBySecret.get(pairSecret);
    if (!topic) return;
    this.callbacks.onReconnectTick(this.toPublicTarget(topic));
  }

  public async publish(
    pairSecret: string,
    kind: NostrSignalEnvelope['kind'],
    options?: { sdp?: string; targetPubkey?: string; candidates?: RTCIceCandidateInit[] }
  ): Promise<boolean> {
    if (!this.running || !this.identity) return false;
    const topic = this.topicsBySecret.get(pairSecret);
    if (!topic) return false;

    const nostrId = getOrCreatePersistentNostrIdentity();
    const resolvedTargetPubkey =
      options?.targetPubkey || (topic.mode === 'direct' ? topic.peerPubkey : undefined);

    const envelope: NostrSignalEnvelope = {
      kind,
      nostrPubkey: nostrId.pubkey,
      targetPubkey: resolvedTargetPubkey,
      senderFingerprint: this.identity.fingerprint,
      alias: this.identity.alias,
      ecdhPublicJwk: this.identity.ecdhPublicJwk,
      sdp: options?.sdp,
      candidates: options?.candidates,
      nonce: crypto.randomUUID(),
      ts: Date.now(),
    };

    const encrypted = await encryptText(topic.roomKey, JSON.stringify(envelope));
    const content = `${CONTENT_PREFIX}${JSON.stringify({
      iv: encrypted.iv,
      ct: encrypted.ciphertext,
    })}`;

    const nowSec = Math.floor(Date.now() / 1000);
    const tags: string[][] = [
      ['t', topic.roomTag],
      ['expiration', String(nowSec + 180)],
    ];
    if (topic.mode === 'direct') {
      tags.push(['t', DIRECT_SIGNAL_TAG]);
    }
    if (resolvedTargetPubkey) {
      tags.push(['p', resolvedTargetPubkey]);
    }

    const signedEvent = finalizeEvent(
      {
        kind: SIGNAL_EVENT_KIND,
        created_at: nowSec,
        tags,
        content,
      },
      nostrId.secretKey
    ) as SignedNostrEvent;

    this.seenIds.add(signedEvent.id);

    this.localChannel?.postMessage({
      id: signedEvent.id,
      pubkey: nostrId.pubkey,
      roomTag: topic.roomTag,
      content,
    });

    if (
      topic.mode === 'direct' &&
      resolvedTargetPubkey &&
      typeof BroadcastChannel !== 'undefined'
    ) {
      try {
        const directCh = new BroadcastChannel(DIRECT_INBOX_BC_CHANNEL);
        directCh.postMessage({
          id: signedEvent.id,
          pubkey: nostrId.pubkey,
          targetPubkey: resolvedTargetPubkey,
          content,
        });
        directCh.close();
      } catch {
        // Ignore BroadcastChannel unavailability
      }
    }

    const frame = JSON.stringify(['EVENT', signedEvent]);
    const now = Date.now();
    let sentCount = 0;
    for (const [url, ws] of this.sockets.entries()) {
      if (ws.readyState === WebSocket.OPEN) {
        const cooldown = this.relayCooldownUntil.get(url) || 0;
        if (now < cooldown) continue;
        try {
          ws.send(frame);
          sentCount += 1;
        } catch {
          // Ignore individual socket failure
        }
      }
    }
    return sentCount > 0;
  }

  public stop(): void {
    this.running = false;
    this.initialWaveDispatched = false;
    this.resolveOpenWaiters(false);
    if (this.retryTimer !== null) {
      window.clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.initialWaveTimer !== null) {
      window.clearTimeout(this.initialWaveTimer);
      this.initialWaveTimer = null;
    }
    this.stopSocketsOnly();
    this.topicsBySecret.clear();
    this.topicsByTag.clear();
    this.topicsByPubkey.clear();
    this.lastActivityEmitByPubkey.clear();
    this.seenIds.clear();
    this.relayCooldownUntil.clear();
  }

  private stopSocketsOnly(): void {
    this.openRelays.clear();
    for (const timer of this.reconnectTimers.values()) {
      window.clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(['CLOSE', this.subIdTags]));
          ws.send(JSON.stringify(['CLOSE', this.subIdDirect]));
          ws.send(JSON.stringify(['CLOSE', this.subIdAuthors]));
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

  private initLocalChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.localChannel = new BroadcastChannel(PAIR_BC_CHANNEL);
      this.localChannel.onmessage = (ev) => {
        const data = ev.data as
          | { id?: string; pubkey?: string; roomTag?: string; content?: string }
          | undefined;
        if (data?.id && data?.content && data.pubkey !== this.myPubkey) {
          void this.handleIncomingRelayEvent({
            id: data.id,
            pubkey: data.pubkey || '',
            created_at: Math.floor(Date.now() / 1000),
            kind: SIGNAL_EVENT_KIND,
            tags: data.roomTag ? [['t', data.roomTag]] : [],
            content: data.content,
            sig: '',
          });
        }
      };
    } catch {
      this.localChannel = null;
    }
  }

  private runDisconnectedWave(): void {
    if (!this.running || !this.hasOpenRelay()) return;
    for (const topic of this.topicsBySecret.values()) {
      if (!this.callbacks.isPairConnected(topic.pairSecret, topic.peerId)) {
        this.callbacks.onReconnectTick(this.toPublicTarget(topic));
      }
    }
  }

  private scheduleInitialWaveAfterRelayOpen(): void {
    if (!this.running || this.initialWaveDispatched || this.initialWaveTimer !== null) return;
    this.initialWaveTimer = window.setTimeout(() => {
      this.initialWaveTimer = null;
      if (!this.running || !this.hasOpenRelay()) return;
      this.initialWaveDispatched = true;
      this.runDisconnectedWave();
    }, 250);
  }

  private startRetryLoop(): void {
    if (this.retryTimer !== null) {
      window.clearInterval(this.retryTimer);
    }
    this.retryTimer = window.setInterval(() => {
      this.runDisconnectedWave();
    }, RECONNECT_RETRY_INTERVAL_MS);
  }

  private sendSubscriptions(ws: WebSocket): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    const allTags = Array.from(this.topicsByTag.keys());
    const watchedPubkeys = Array.from(this.topicsByPubkey.keys());

    const sinceSignals = Math.floor(Date.now() / 1000) - 90;
    const sinceAuthors = Math.floor(Date.now() / 1000) - 30;

    try {
      if (allTags.length > 0) {
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdTags,
            {
              kinds: [SIGNAL_EVENT_KIND],
              '#t': allTags,
              since: sinceSignals,
              limit: 80,
            },
          ])
        );
      }

      ws.send(
        JSON.stringify([
          'REQ',
          this.subIdDirect,
          {
            kinds: [SIGNAL_EVENT_KIND],
            '#p': [this.myPubkey],
            since: sinceSignals,
            limit: 50,
          },
        ])
      );

      if (watchedPubkeys.length > 0) {
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdAuthors,
            {
              authors: watchedPubkeys,
              since: sinceAuthors,
              limit: 30,
            },
          ])
        );
      } else {
        ws.send(JSON.stringify(['CLOSE', this.subIdAuthors]));
      }
    } catch {
      // Ignore transient socket error
    }
  }

  private resubscribeOpenSockets(): void {
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        this.sendSubscriptions(ws);
      }
    }
  }

  private openRelay(url: string): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.onopen = () => {
        if (!this.running) {
          ws.close();
          return;
        }
        this.openRelays.add(url);
        this.sendSubscriptions(ws);
        this.resolveOpenWaiters(true);
        this.callbacks.onRelayOpen?.(url);
        this.scheduleInitialWaveAfterRelayOpen();
      };

      ws.onmessage = (event) => {
        if (!this.running || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as unknown[];
          if (!Array.isArray(parsed) || parsed.length < 2) return;
          const msgType = parsed[0];
          if (msgType === 'EVENT' && parsed[2]) {
            const ev = parsed[2] as Partial<SignedNostrEvent>;
            if (ev.id && ev.pubkey && ev.pubkey !== this.myPubkey) {
              void this.handleIncomingRelayEvent(ev as SignedNostrEvent);
            }
          } else if (msgType === 'OK' && !Boolean(parsed[2])) {
            const reason = typeof parsed[3] === 'string' ? parsed[3] : '';
            if (/rate[- ]?limit|slow|too fast/i.test(reason)) {
              this.relayCooldownUntil.set(url, Date.now() + 20_000);
            }
          } else if (msgType === 'NOTICE' && typeof parsed[1] === 'string') {
            if (/rate[- ]?limit|slow|too fast/i.test(parsed[1])) {
              this.relayCooldownUntil.set(url, Date.now() + 20_000);
            }
          }
        } catch {
          // Ignore malformed relay message
        }
      };

      const scheduleReconnect = () => {
        if (!this.running || this.sockets.get(url) !== ws) return;
        this.sockets.delete(url);
        this.openRelays.delete(url);
        if (this.reconnectTimers.has(url)) return;
        const timer = window.setTimeout(() => {
          this.reconnectTimers.delete(url);
          if (this.running) {
            this.openRelay(url);
          }
        }, 9000);
        this.reconnectTimers.set(url, timer);
      };

      ws.onerror = scheduleReconnect;
      ws.onclose = scheduleReconnect;
    } catch {
      // Ignore invalid relay URL
    }
  }

  private rememberSeenId(eventId: string): void {
    this.seenIds.add(eventId);
    if (this.seenIds.size > 600) {
      const iter = this.seenIds.values();
      for (let i = 0; i < 200; i++) {
        const val = iter.next().value;
        if (val) this.seenIds.delete(val);
      }
    }
  }

  private async handleIncomingRelayEvent(ev: SignedNostrEvent): Promise<void> {
    if (!this.running || !ev.id || this.seenIds.has(ev.id)) return;
    const senderPubkey = (ev.pubkey || '').toLowerCase();
    if (!senderPubkey || senderPubkey === this.myPubkey.toLowerCase()) return;

    const roomTags = Array.isArray(ev.tags)
      ? ev.tags.filter((t) => t[0] === 't' && typeof t[1] === 'string').map((t) => t[1])
      : [];

    if (typeof ev.content === 'string' && ev.content.startsWith(CONTENT_PREFIX)) {
      const candidateTopics: DerivedPairTopic[] = [];
      const seenTopicKeys = new Set<string>();

      for (const tag of roomTags) {
        const matched = this.topicsByTag.get(tag);
        if (matched && !seenTopicKeys.has(matched.pairSecret)) {
          seenTopicKeys.add(matched.pairSecret);
          candidateTopics.push(matched);
        }
      }

      const byPubkey = this.topicsByPubkey.get(senderPubkey);
      if (byPubkey && !seenTopicKeys.has(byPubkey.pairSecret)) {
        seenTopicKeys.add(byPubkey.pairSecret);
        candidateTopics.push(byPubkey);
      }

      if (candidateTopics.length > 0) {
        try {
          const parsedBody = JSON.parse(ev.content.slice(CONTENT_PREFIX.length)) as {
            iv?: string;
            ct?: string;
          };
          if (parsedBody.iv && parsedBody.ct) {
            for (const topic of candidateTopics) {
              try {
                const plaintext = await decryptText(topic.roomKey, parsedBody.iv, parsedBody.ct);
                const envelope = JSON.parse(plaintext) as NostrSignalEnvelope;
                if (!envelope || envelope.nostrPubkey === this.myPubkey) continue;
                if (Date.now() - envelope.ts > 120_000) continue;
                if (envelope.targetPubkey && envelope.targetPubkey !== this.myPubkey) continue;
                if (
                  senderPubkey &&
                  envelope.nostrPubkey &&
                  senderPubkey !== envelope.nostrPubkey.toLowerCase()
                ) {
                  continue;
                }

                this.rememberSeenId(ev.id);
                this.callbacks.onSignal(this.toPublicTarget(topic), envelope);
                return;
              } catch {
                // Different room key — try next candidate
              }
            }
          }
        } catch {
          // Malformed JSON body — fall through to fresh peer activity check
        }
      }
    }

    const createdAtMs =
      typeof ev.created_at === 'number' && Number.isFinite(ev.created_at)
        ? ev.created_at * 1000
        : Date.now();
    if (Date.now() - createdAtMs > FRESH_ACTIVITY_WINDOW_MS) {
      return;
    }

    const watchedTopic = this.topicsByPubkey.get(senderPubkey);
    if (!watchedTopic) return;

    this.rememberSeenId(ev.id);
    if (this.callbacks.isPairConnected(watchedTopic.pairSecret, watchedTopic.peerId)) {
      return;
    }

    const now = Date.now();
    const lastEmitted = this.lastActivityEmitByPubkey.get(senderPubkey) || 0;
    if (now - lastEmitted < PEER_ACTIVITY_THROTTLE_MS) {
      return;
    }
    this.lastActivityEmitByPubkey.set(senderPubkey, now);
    this.callbacks.onPeerNostrActivity(this.toPublicTarget(watchedTopic), senderPubkey);
  }
}