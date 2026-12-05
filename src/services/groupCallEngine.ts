import { peerAudioPrefs } from '../core/peerAudioPrefs';
import { roomManager } from '../core/roomManager';
import { translate } from '../i18n';
import type {
  GroupCallPeerState,
  GroupCallSignalFrame,
  LocalIdentity,
  UserProfile,
} from '../types/messenger';
import { callSignaling } from './callSignaling';
import { mediaManager } from './mediaManager';
import { soundEffects } from './soundEffects';

/**
 * React-agnostic Full-Mesh Group Call & Server Voice Channel Engine.
 *
 * WebView2 / Chromium Audio Guardrails:
 * 1. Remote WebRTC audio is NEVER routed through AudioContext.destination.
 *    Each remote participant's MediaStream is rendered by a dedicated <audio>
 *    element in CallStage (controlling audio.volume, audio.muted, and setSinkId).
 * 2. A single shared AudioContext attaches MediaStreamAudioSourceNode -> AnalyserNode
 *    (unconnected to destination) strictly for passive Voice Activity Detection (VAD).
 * 3. Mutual exclusion with 1-to-1 calls via callSignaling.bindExternalBridge().
 */

export interface GroupCallParticipant {
  peerId: string;
  name: string;
  avatar: string | null;
  isLocal: boolean;
  stream: MediaStream | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  speaking: boolean;
  volume: number; // 0..200 (%) local playback volume for remote peers
  localMuted: boolean; // local mute override for remote peers
  joinedAt: number;
}

export interface GroupCallSnapshot {
  active: boolean;
  roomId: string | null;
  roomName: string;
  channelId: string | null;
  channelName: string | null;
  startedAt: number | null;
  localStream: MediaStream | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  error: string | null;
  participants: GroupCallParticipant[];
}

export interface JoinGroupCallOptions {
  roomId: string;
  roomName: string;
  channelId?: string | null;
  channelName?: string | null;
  audio?: boolean;
  video?: boolean;
}

type GroupCallListener = (snapshot: GroupCallSnapshot) => void;

interface VadNodeEntry {
  streamId: string;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Uint8Array<ArrayBuffer>;
}

const VAD_POLL_INTERVAL_MS = 120;
const VAD_RMS_THRESHOLD = 0.032;

const INITIAL_GROUP_CALL: GroupCallSnapshot = {
  active: false,
  roomId: null,
  roomName: '',
  channelId: null,
  channelName: null,
  startedAt: null,
  localStream: null,
  audioEnabled: true,
  videoEnabled: false,
  screenSharing: false,
  error: null,
  participants: [],
};

class GroupCallEngineService {
  private active = false;
  private roomId: string | null = null;
  private roomName = '';
  private channelId: string | null = null;
  private channelName: string | null = null;
  private startedAt: number | null = null;

  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private audioEnabled = true;
  private videoEnabled = false;
  private screenSharing = false;
  private error: string | null = null;

  private identity: LocalIdentity | null = null;
  private profile: UserProfile | null = null;

  private remoteParticipants = new Map<string, GroupCallParticipant>();
  private speakingMap = new Map<string, boolean>();
  private listeners = new Set<GroupCallListener>();

  // Passive VAD only — NEVER connected to destination!
  private vadCtx: AudioContext | null = null;
  private vadEntries = new Map<string, VadNodeEntry>();
  private vadTimer: number | null = null;

  // Monotonic operation token to prevent race conditions during join/leave
  private opSeq = 0;

  constructor() {
    roomManager.bindCallMediaHooks({
      onCallSignal: (roomId, frame) => {
        this.handleIncomingCallSignal(roomId, frame);
      },
      onRemoteStream: (roomId, peerId, stream) => {
        this.handleRemoteStream(roomId, peerId, stream);
      },
      onPeerDisconnected: (roomId, peerId) => {
        this.handlePeerDisconnected(roomId, peerId);
      },
      getLocalCallStateForRoom: (roomId) => {
        if (!this.active || this.roomId !== roomId) {
          return { peerState: null, localStream: null };
        }
        return {
          peerState: this.buildLocalPeerState(),
          localStream: this.localStream,
        };
      },
    });

    callSignaling.bindExternalBridge({
      isBusyInGroupCall: () => this.active,
      leaveGroupCall: () => {
        void this.leaveGroupCall(true);
      },
    });

    peerAudioPrefs.subscribe(() => {
      if (this.active) {
        this.notify();
      }
    });
  }

  public setIdentityContext(identity: LocalIdentity | null, profile: UserProfile | null): void {
    this.identity = identity;
    this.profile = profile;
    if (this.active && this.roomId) {
      const localPeer = this.buildLocalPeerState();
      if (localPeer) {
        roomManager.setLocalActiveCallPeer(this.roomId, localPeer);
      }
      this.notify();
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSnapshot(): GroupCallSnapshot {
    if (!this.active || !this.roomId) {
      return { ...INITIAL_GROUP_CALL };
    }

    const myId = this.identity?.fingerprint || 'local';
    const myName = this.profile?.nickname || this.identity?.alias || translate('common.you');
    const myAvatar = this.profile?.avatar ?? null;

    const localParticipant: GroupCallParticipant = {
      peerId: myId,
      name: myName,
      avatar: myAvatar,
      isLocal: true,
      stream: this.localStream,
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
      screenSharing: this.screenSharing,
      speaking: this.audioEnabled && Boolean(this.speakingMap.get(myId)),
      volume: 100,
      localMuted: false,
      joinedAt: this.startedAt || Date.now(),
    };

    const remotes = Array.from(this.remoteParticipants.values())
      .map((p) => {
        const pref = peerAudioPrefs.getPeerPref(p.peerId);
        return {
          ...p,
          volume: pref.volume,
          localMuted: pref.muted,
          speaking: p.audioEnabled && !pref.muted && Boolean(this.speakingMap.get(p.peerId)),
        };
      })
      .sort((a, b) => a.joinedAt - b.joinedAt);

    return {
      active: true,
      roomId: this.roomId,
      roomName: this.roomName,
      channelId: this.channelId,
      channelName: this.channelName,
      startedAt: this.startedAt,
      localStream: this.localStream,
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
      screenSharing: this.screenSharing,
      error: this.error,
      participants: [localParticipant, ...remotes],
    };
  }

  public subscribe(listener: GroupCallListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private buildLocalPeerState(): GroupCallPeerState | null {
    if (!this.active || !this.identity) return null;
    return {
      peerId: this.identity.fingerprint,
      name: this.profile?.nickname || this.identity.alias,
      avatar: this.profile?.avatar ?? null,
      channelId: this.channelId,
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
      screenSharing: this.screenSharing,
      joinedAt: this.startedAt || Date.now(),
    };
  }

  private broadcastLocalState(type: 'group-call-start' | 'group-call-join' | 'group-call-state'): void {
    if (!this.active || !this.roomId || !this.identity) return;
    const frame: GroupCallSignalFrame = {
      type,
      roomId: this.roomId,
      channelId: this.channelId,
      peerId: this.identity.fingerprint,
      name: this.profile?.nickname || this.identity.alias,
      avatar: this.profile?.avatar ?? null,
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
      screenSharing: this.screenSharing,
      ts: Date.now(),
    };
    void roomManager.broadcastCallSignal(this.roomId, frame);
  }

  // ==================== JOIN / LEAVE ====================

  public async joinGroupCall(options: JoinGroupCallOptions): Promise<void> {
    if (!this.identity) return;
    const targetChannel = options.channelId ?? null;

    // If already in the exact same room + voice channel, no-op
    if (this.active && this.roomId === options.roomId && this.channelId === targetChannel) {
      return;
    }

    // If switching from another group/voice room, leave cleanly first
    if (this.active) {
      await this.leaveGroupCall(true);
    }

    // Mutual exclusion: terminate any active/ringing 1-to-1 call
    callSignaling.terminateForExternalCall();

    const myOp = ++this.opSeq;
    const wantsAudio = options.audio ?? true;
    const wantsVideo = options.video ?? false;

    let stream: MediaStream | null = null;
    let audioOk = wantsAudio;
    let videoOk = wantsVideo;
    let initError: string | null = null;

    try {
      stream = await mediaManager.acquireCallStream({
        audio: wantsAudio,
        video: wantsVideo,
      });
    } catch (firstErr) {
      // Fallback: if video camera failed, try audio-only
      if (wantsVideo && wantsAudio) {
        try {
          stream = await mediaManager.acquireAudioStream();
          videoOk = false;
          initError = translate('calls.cameraUnavailableAudioOnly');
        } catch (audioErr) {
          stream = new MediaStream();
          audioOk = false;
          videoOk = false;
          initError =
            audioErr instanceof Error
              ? translate('calls.micDeniedListenOnlyWithErr', { err: audioErr.message })
              : translate('calls.micDeniedListenOnly');
        }
      } else {
        stream = new MediaStream();
        audioOk = false;
        videoOk = false;
        initError =
          firstErr instanceof Error
            ? translate('calls.micDeniedListenOnlyWithErr', { err: firstErr.message })
            : translate('calls.micDeniedListenOnly');
      }
    }

    // Abort if user already canceled/switched while awaiting getUserMedia
    if (myOp !== this.opSeq) {
      mediaManager.stopStream(stream);
      return;
    }

    const existingRemoteCallPeers =
      roomManager
        .getSnapshot()
        .activeCallPeersByRoom[options.roomId]?.filter(
          (p) => p.peerId !== this.identity?.fingerprint && (p.channelId ?? null) === targetChannel
        ) || [];

    this.active = true;
    this.roomId = options.roomId;
    this.roomName = options.roomName;
    this.channelId = targetChannel;
    this.channelName = options.channelName ?? null;
    this.startedAt = Date.now();
    this.localStream = stream;
    this.audioEnabled = audioOk && stream.getAudioTracks().length > 0;
    this.videoEnabled = videoOk && stream.getVideoTracks().length > 0;
    this.screenSharing = false;
    this.error = initError;
    this.remoteParticipants.clear();
    this.speakingMap.clear();

    // Hydrate already-active remote peers in the room/voice channel
    for (const p of existingRemoteCallPeers) {
      const pref = peerAudioPrefs.getPeerPref(p.peerId);
      this.remoteParticipants.set(p.peerId, {
        peerId: p.peerId,
        name: p.name,
        avatar: p.avatar ?? null,
        isLocal: false,
        stream: null,
        audioEnabled: p.audioEnabled,
        videoEnabled: p.videoEnabled,
        screenSharing: p.screenSharing,
        speaking: false,
        volume: pref.volume,
        localMuted: pref.muted,
        joinedAt: p.joinedAt,
      });
    }

    const localPeer = this.buildLocalPeerState();
    if (localPeer) {
      roomManager.setLocalActiveCallPeer(options.roomId, localPeer);
    }

    this.syncVadStream(this.identity.fingerprint, this.localStream);
    this.startVadLoop();
    this.notify();

    void soundEffects.play('join');

    const signalType: 'group-call-start' | 'group-call-join' =
      existingRemoteCallPeers.length > 0 ? 'group-call-join' : 'group-call-start';
    this.broadcastLocalState(signalType);

    if (this.localStream && this.localStream.getTracks().length > 0) {
      await roomManager.attachLocalCallStream(options.roomId, this.localStream);
    }
  }

  public async leaveGroupCall(silent = false): Promise<void> {
    this.opSeq++;
    if (!this.active || !this.roomId) return;

    const prevRoomId = this.roomId;
    const prevChannelId = this.channelId;
    const myId = this.identity?.fingerprint;

    if (myId) {
      void roomManager.broadcastCallSignal(prevRoomId, {
        type: 'group-call-leave',
        roomId: prevRoomId,
        channelId: prevChannelId,
        peerId: myId,
        ts: Date.now(),
      });
    }

    roomManager.setLocalActiveCallPeer(prevRoomId, null);
    await roomManager.detachLocalCallStream(prevRoomId);

    this.stopScreenStreamOnly();
    mediaManager.stopStream(this.localStream);
    this.stopAllVad();

    this.active = false;
    this.roomId = null;
    this.roomName = '';
    this.channelId = null;
    this.channelName = null;
    this.startedAt = null;
    this.localStream = null;
    this.audioEnabled = true;
    this.videoEnabled = false;
    this.screenSharing = false;
    this.error = null;
    this.remoteParticipants.clear();
    this.speakingMap.clear();

    if (!silent) {
      void soundEffects.play('leave');
    }
    this.notify();
  }

  // ==================== LOCAL MEDIA CONTROLS ====================

  public async toggleAudio(): Promise<void> {
    if (!this.active || !this.roomId) return;
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }

    const audioTracks = this.localStream.getAudioTracks();
    if (audioTracks.length === 0) {
      try {
        const fresh = await mediaManager.acquireAudioStream();
        const track = fresh.getAudioTracks()[0];
        if (!track) return;
        this.localStream.addTrack(track);
        await roomManager.replaceLocalCallTrack(this.roomId, 'audio', track, this.localStream);
        this.audioEnabled = true;
        this.error = null;
        if (this.identity) {
          this.syncVadStream(this.identity.fingerprint, this.localStream);
        }
      } catch (err) {
        this.error = err instanceof Error ? err.message : translate('calls.micUnavailable');
        this.notify();
        return;
      }
    } else {
      const next = !this.audioEnabled;
      audioTracks.forEach((t) => {
        t.enabled = next;
      });
      this.audioEnabled = next;
    }

    this.syncLocalStateUpdate();
  }

  public async toggleVideo(): Promise<void> {
    if (!this.active || !this.roomId) return;
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }

    if (this.videoEnabled) {
      // Turn off camera cleanly
      this.localStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      this.videoEnabled = false;
      this.screenSharing = false;
      this.stopScreenStreamOnly();
      await roomManager.replaceLocalCallTrack(this.roomId, 'video', null, this.localStream);
      this.syncLocalStateUpdate();
      return;
    }

    try {
      this.stopScreenStreamOnly();
      const camStream = await mediaManager.acquireVideoStream();
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;

      this.localStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      this.localStream.addTrack(newTrack);
      this.videoEnabled = true;
      this.screenSharing = false;
      this.error = null;

      await roomManager.replaceLocalCallTrack(this.roomId, 'video', newTrack, this.localStream);
      this.syncLocalStateUpdate();
    } catch (err) {
      this.error = err instanceof Error ? err.message : translate('calls.cameraEnableError');
      this.notify();
    }
  }

  public async toggleScreen(): Promise<void> {
    if (!this.active || !this.roomId) return;
    if (!this.localStream) {
      this.localStream = new MediaStream();
    }

    if (this.screenSharing) {
      this.stopScreenStreamOnly();
      this.screenSharing = false;
      this.videoEnabled = false;
      this.localStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      await roomManager.replaceLocalCallTrack(this.roomId, 'video', null, this.localStream);
      this.syncLocalStateUpdate();
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      this.error = translate('calls.screenUnsupportedEnv');
      this.notify();
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24 } },
        audio: false,
      });
      const track = display.getVideoTracks()[0];
      if (!track) return;

      this.screenStream = display;
      this.localStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      this.localStream.addTrack(track);
      this.screenSharing = true;
      this.videoEnabled = true;
      this.error = null;

      track.onended = () => {
        if (this.screenSharing) {
          void this.toggleScreen();
        }
      };

      await roomManager.replaceLocalCallTrack(this.roomId, 'video', track, this.localStream);
      this.syncLocalStateUpdate();
    } catch (err) {
      this.error = err instanceof Error ? err.message : translate('calls.screenCanceled');
      this.notify();
    }
  }

  /**
   * Hot-switches the active microphone track during a live group call without dropping connections.
   */
  public async hotSwitchAudio(): Promise<void> {
    if (!this.active || !this.roomId || !this.localStream) return;
    const prevEnabled = this.audioEnabled;
    try {
      const nextStream = await mediaManager.acquireAudioStream();
      const newTrack = nextStream.getAudioTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = prevEnabled;

      this.localStream.getAudioTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      this.localStream.addTrack(newTrack);
      await roomManager.replaceLocalCallTrack(this.roomId, 'audio', newTrack, this.localStream);
      if (this.identity) {
        this.syncVadStream(this.identity.fingerprint, this.localStream);
      }
      this.notify();
    } catch (err) {
      this.error = err instanceof Error ? err.message : translate('calls.micSwitchError');
      this.notify();
    }
  }

  /**
   * Hot-switches the active webcam track during a live group call without dropping connections.
   */
  public async hotSwitchVideo(): Promise<void> {
    if (!this.active || !this.roomId || !this.localStream || !this.videoEnabled || this.screenSharing) {
      return;
    }
    try {
      const nextStream = await mediaManager.acquireVideoStream();
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;

      this.localStream.getVideoTracks().forEach((t) => {
        t.stop();
        this.localStream?.removeTrack(t);
      });
      this.localStream.addTrack(newTrack);
      await roomManager.replaceLocalCallTrack(this.roomId, 'video', newTrack, this.localStream);
      this.notify();
    } catch (err) {
      this.error = err instanceof Error ? err.message : translate('calls.cameraToggleError');
      this.notify();
    }
  }

  // ==================== PER-PEER LOCAL VOLUME & MUTE ====================

  public setPeerVolume(peerId: string, volume: number): void {
    peerAudioPrefs.setPeerVolume(peerId, volume);
  }

  public togglePeerLocalMute(peerId: string): void {
    peerAudioPrefs.togglePeerMute(peerId);
  }

  public resetPeerAudio(peerId: string): void {
    peerAudioPrefs.resetPeerAudio(peerId);
  }

  // ==================== REMOTE SIGNAL & STREAM HANDLERS ====================

  private handleIncomingCallSignal(roomId: string, frame: GroupCallSignalFrame): void {
    if (!this.active || this.roomId !== roomId) return;
    if (frame.peerId === this.identity?.fingerprint) return;

    const frameChannel = frame.channelId ?? null;

    if (frame.type === 'group-call-leave') {
      const existed = this.remoteParticipants.delete(frame.peerId);
      this.removeVadStream(frame.peerId);
      this.speakingMap.delete(frame.peerId);
      if (existed) {
        void soundEffects.play('leave');
        this.notify();
      }
      return;
    }

    // If peer moved to a different voice channel inside the same server, remove them from our current stage
    if (frameChannel !== this.channelId) {
      const existed = this.remoteParticipants.delete(frame.peerId);
      this.removeVadStream(frame.peerId);
      this.speakingMap.delete(frame.peerId);
      if (existed) {
        this.notify();
      }
      return;
    }

    const existing = this.remoteParticipants.get(frame.peerId);
    const pref = peerAudioPrefs.getPeerPref(frame.peerId);

    const nextParticipant: GroupCallParticipant = {
      peerId: frame.peerId,
      name: frame.name || existing?.name || translate('calls.participantFallback'),
      avatar: frame.avatar !== undefined ? frame.avatar : existing?.avatar ?? null,
      isLocal: false,
      stream: existing?.stream ?? null,
      audioEnabled: frame.audioEnabled,
      videoEnabled: frame.videoEnabled,
      screenSharing: frame.screenSharing,
      speaking: existing?.speaking ?? false,
      volume: pref.volume,
      localMuted: pref.muted,
      joinedAt: existing?.joinedAt ?? frame.ts,
    };

    this.remoteParticipants.set(frame.peerId, nextParticipant);

    if (!existing && (frame.type === 'group-call-join' || frame.type === 'group-call-start')) {
      void soundEffects.play('join');
      // Reply with our current state so the newly joined peer has full metadata immediately
      this.broadcastLocalState('group-call-state');
      // Ensure media tracks are attached & negotiated with newly joined peer
      if (this.localStream && this.localStream.getTracks().length > 0) {
        void roomManager.attachLocalCallStream(roomId, this.localStream);
      }
    }

    this.notify();
  }

  private handleRemoteStream(roomId: string, peerId: string, stream: MediaStream): void {
    if (!this.active || this.roomId !== roomId) return;
    const existing = this.remoteParticipants.get(peerId);
    const pref = peerAudioPrefs.getPeerPref(peerId);
    const room = roomManager.getRoomById(roomId);
    const member = room?.members.find((m) => m.id === peerId);

    const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live');
    const participant: GroupCallParticipant = {
      peerId,
      name: existing?.name || member?.name || translate('calls.participantFallback'),
      avatar: existing?.avatar ?? member?.avatar ?? null,
      isLocal: false,
      stream,
      audioEnabled: existing?.audioEnabled ?? stream.getAudioTracks().length > 0,
      videoEnabled: existing ? existing.videoEnabled || hasVideo : hasVideo,
      screenSharing: existing?.screenSharing ?? false,
      speaking: existing?.speaking ?? false,
      volume: pref.volume,
      localMuted: pref.muted,
      joinedAt: existing?.joinedAt ?? Date.now(),
    };

    this.remoteParticipants.set(peerId, participant);
    this.syncVadStream(peerId, stream);
    this.notify();
  }

  private handlePeerDisconnected(roomId: string, peerId: string): void {
    if (!this.active || this.roomId !== roomId) return;
    const existed = this.remoteParticipants.delete(peerId);
    this.removeVadStream(peerId);
    this.speakingMap.delete(peerId);
    if (existed) {
      void soundEffects.play('leave');
      this.notify();
    }
  }

  private syncLocalStateUpdate(): void {
    if (!this.active || !this.roomId) return;
    const localPeer = this.buildLocalPeerState();
    if (localPeer) {
      roomManager.setLocalActiveCallPeer(this.roomId, localPeer);
    }
    this.broadcastLocalState('group-call-state');
    this.notify();
  }

  private stopScreenStreamOnly(): void {
    if (this.screenStream) {
      mediaManager.stopStream(this.screenStream);
      this.screenStream = null;
    }
  }

  // ==================== PASSIVE VAD (ANALYSERNODE ONLY, NEVER CONNECTED TO DESTINATION) ====================

  private ensureVadContext(): AudioContext | null {
    if (this.vadCtx) {
      if (this.vadCtx.state === 'suspended') {
        void this.vadCtx.resume().catch(() => undefined);
      }
      return this.vadCtx;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.vadCtx = new AudioCtx();
      return this.vadCtx;
    } catch {
      return null;
    }
  }

  private syncVadStream(peerId: string, stream: MediaStream | null): void {
    if (!stream || stream.getAudioTracks().length === 0) {
      this.removeVadStream(peerId);
      return;
    }

    const existing = this.vadEntries.get(peerId);
    if (existing && existing.streamId === stream.id) {
      return;
    }
    this.removeVadStream(peerId);

    const ctx = this.ensureVadContext();
    if (!ctx) return;

    try {
      // Strictly passive branch: source -> analyser ONLY (never connected to ctx.destination!)
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      this.vadEntries.set(peerId, {
        streamId: stream.id,
        source,
        analyser,
        samples: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
      });
    } catch {
      // Ignore if MediaStream audio track is not readable yet
    }
  }

  private removeVadStream(peerId: string): void {
    const entry = this.vadEntries.get(peerId);
    if (!entry) return;
    try {
      entry.source.disconnect();
    } catch {
      // Ignore
    }
    try {
      entry.analyser.disconnect();
    } catch {
      // Ignore
    }
    this.vadEntries.delete(peerId);
  }

  private startVadLoop(): void {
    if (this.vadTimer !== null) return;
    this.vadTimer = window.setInterval(() => {
      if (!this.active) return;
      let changed = false;

      for (const [peerId, entry] of this.vadEntries.entries()) {
        try {
          entry.analyser.getByteTimeDomainData(entry.samples);
          let sumSquares = 0;
          for (let i = 0; i < entry.samples.length; i++) {
            const norm = (entry.samples[i] - 128) / 128;
            sumSquares += norm * norm;
          }
          const rms = Math.sqrt(sumSquares / entry.samples.length);
          const isSpeaking = rms >= VAD_RMS_THRESHOLD;
          const prev = Boolean(this.speakingMap.get(peerId));
          if (prev !== isSpeaking) {
            this.speakingMap.set(peerId, isSpeaking);
            changed = true;
          }
        } catch {
          // Ignore transient analyser error
        }
      }

      if (changed) {
        this.notify();
      }
    }, VAD_POLL_INTERVAL_MS);
  }

  private stopAllVad(): void {
    if (this.vadTimer !== null) {
      window.clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
    for (const peerId of Array.from(this.vadEntries.keys())) {
      this.removeVadStream(peerId);
    }
    if (this.vadCtx) {
      const ctx = this.vadCtx;
      this.vadCtx = null;
      void ctx.close().catch(() => undefined);
    }
  }
}

export const groupCallEngine = new GroupCallEngineService();
