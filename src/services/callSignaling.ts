import { showSystemNotification } from '../core/sound';
import { formatCallHistoryText, translate } from '../i18n';
import type {
  CallEndReason,
  CallMediaType,
  CallPhase,
  CallSignalPacket,
} from '../types/messenger';
import { soundEffects } from './soundEffects';

/**
 * Isolated Call Lifecycle State Machine & Signaling Coordinator (React-agnostic).
 * States: idle | outgoing | incoming | connecting | active | ended
 * Designed with clean transport boundaries for seamless future Rust / Tauri migration.
 */

export interface CallLifecycleState {
  phase: CallPhase;
  callId: string | null;
  direction: 'outgoing' | 'incoming' | null;
  callType: CallMediaType;
  peerId: string | null;
  peerName: string;
  peerAvatar: string | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  remoteHasVideo: boolean;
  remoteAudioEnabled: boolean;
  ringingStartedAt: number | null;
  connectedStartedAt: number | null;
  endReason: CallEndReason | null;
  endMessage: string | null;
  error: string | null;
}

export interface CallHistoryEntry {
  peerId: string;
  direction: 'outgoing' | 'incoming';
  callType: CallMediaType;
  reason: CallEndReason;
  durationSec: number;
  text: string;
}

export interface CallTransportAdapter {
  sendSignal: (packet: CallSignalPacket) => void;
  startMedia: (
    options: { audio: boolean; video: boolean; screen?: boolean },
    initiateOffer: boolean
  ) => Promise<void>;
  stopMedia: (notifyPeer: boolean, callId?: string) => void;
  toggleAudio: (enabled: boolean) => void;
  toggleVideo: (enabled: boolean) => Promise<boolean>;
  toggleScreen: (enabled: boolean) => Promise<boolean>;
  getMyIdentity: () => { fingerprint: string; alias: string } | null;
  getPeerMeta: (peerId: string) => { name: string; avatar: string | null };
  isDesktopNotificationsEnabled: () => boolean;
  onHistoryEvent: (entry: CallHistoryEntry) => void;
}

export interface ExternalCallBridge {
  isBusyInGroupCall: () => boolean;
  leaveGroupCall: () => void;
}

type StateListener = (state: CallLifecycleState) => void;

export const OUTGOING_RING_TIMEOUT_MS = 35_000;
const ENDED_BANNER_DURATION_MS = 2_800;

export const INITIAL_CALL_LIFECYCLE: CallLifecycleState = {
  phase: 'idle',
  callId: null,
  direction: null,
  callType: 'audio',
  peerId: null,
  peerName: '',
  peerAvatar: null,
  audioEnabled: true,
  videoEnabled: false,
  screenSharing: false,
  remoteHasVideo: false,
  remoteAudioEnabled: true,
  ringingStartedAt: null,
  connectedStartedAt: null,
  endReason: null,
  endMessage: null,
  error: null,
};

function callTypeLabel(callType: CallMediaType): string {
  if (callType === 'video') return translate('calls.videoCall');
  if (callType === 'screen') return translate('calls.screenShare');
  return translate('calls.audioCall');
}

function buildHistoryText(
  direction: 'outgoing' | 'incoming',
  callType: CallMediaType,
  reason: CallEndReason,
  durationSec: number
): string {
  return formatCallHistoryText({ direction, callType, reason, durationSec });
}

class CallSignalingService {
  private state: CallLifecycleState = { ...INITIAL_CALL_LIFECYCLE };
  private adapter: CallTransportAdapter | null = null;
  private externalBridge: ExternalCallBridge | null = null;
  private listeners: Set<StateListener> = new Set();
  private outgoingTimer: number | null = null;
  private endedTimer: number | null = null;
  private connectingFallbackTimer: number | null = null;
  private joinSoundPlayedForCallId: string | null = null;

  public bindAdapter(adapter: CallTransportAdapter | null): void {
    this.adapter = adapter;
  }

  public bindExternalBridge(bridge: ExternalCallBridge | null): void {
    this.externalBridge = bridge;
  }

  /**
   * Cleanly terminates any active/ringing 1-to-1 call when the user joins
   * a group call or server voice channel (mutual exclusion).
   */
  public terminateForExternalCall(): void {
    if (this.state.phase === 'idle' || this.state.phase === 'ended') return;
    this.endActiveCall();
  }

  public getState(): CallLifecycleState {
    return { ...this.state };
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: CallLifecycleState): void {
    this.state = next;
    const snap = { ...this.state };
    this.listeners.forEach((fn) => fn(snap));
  }

  private patchState(patch: Partial<CallLifecycleState>): void {
    this.setState({ ...this.state, ...patch });
  }

  private clearAllTimers(): void {
    if (this.outgoingTimer !== null) {
      window.clearTimeout(this.outgoingTimer);
      this.outgoingTimer = null;
    }
    if (this.endedTimer !== null) {
      window.clearTimeout(this.endedTimer);
      this.endedTimer = null;
    }
    if (this.connectingFallbackTimer !== null) {
      window.clearTimeout(this.connectingFallbackTimer);
      this.connectingFallbackTimer = null;
    }
  }

  private transitionToEnded(
    reason: CallEndReason,
    endMessage: string,
    playLeaveSound = true,
    recordHistory = true,
    errorText: string | null = null
  ): void {
    const prev = this.state;
    this.clearAllTimers();
    soundEffects.stopLoop();
    if (playLeaveSound) {
      void soundEffects.play('leave');
    }

    const durationSec = prev.connectedStartedAt
      ? Math.max(0, Math.floor((Date.now() - prev.connectedStartedAt) / 1000))
      : 0;

    if (recordHistory && prev.peerId && prev.direction) {
      this.adapter?.onHistoryEvent({
        peerId: prev.peerId,
        direction: prev.direction,
        callType: prev.callType,
        reason,
        durationSec,
        text: buildHistoryText(prev.direction, prev.callType, reason, durationSec),
      });
    }

    this.setState({
      ...INITIAL_CALL_LIFECYCLE,
      phase: 'ended',
      peerId: prev.peerId,
      peerName: prev.peerName,
      peerAvatar: prev.peerAvatar,
      callType: prev.callType,
      endReason: reason,
      endMessage,
      error: errorText,
    });

    this.endedTimer = window.setTimeout(() => {
      this.endedTimer = null;
      if (this.state.phase === 'ended') {
        this.setState({ ...INITIAL_CALL_LIFECYCLE });
      }
    }, ENDED_BANNER_DURATION_MS);
  }

  public dismissEndedBanner(): void {
    if (this.state.phase !== 'ended') return;
    this.clearAllTimers();
    this.setState({ ...INITIAL_CALL_LIFECYCLE });
  }

  private promoteToActive(callId: string | null): void {
    if (this.state.phase !== 'connecting') return;
    if (callId && this.state.callId && callId !== this.state.callId) return;

    if (this.connectingFallbackTimer !== null) {
      window.clearTimeout(this.connectingFallbackTimer);
      this.connectingFallbackTimer = null;
    }

    const activeCallId = this.state.callId;
    if (activeCallId && this.joinSoundPlayedForCallId !== activeCallId) {
      this.joinSoundPlayedForCallId = activeCallId;
      void soundEffects.play('join');
    }

    this.patchState({
      phase: 'active',
      connectedStartedAt: this.state.connectedStartedAt || Date.now(),
      error: null,
    });
  }

  // ==================== OUTGOING FLOW ====================

  public startOutgoingCall(
    peer: { id: string; name: string; avatar?: string | null },
    callType: CallMediaType
  ): void {
    if (!this.adapter) return;
    if (this.state.phase !== 'idle' && this.state.phase !== 'ended') return;

    // Mutual exclusion: exit any active group call / voice channel first
    if (this.externalBridge?.isBusyInGroupCall()) {
      this.externalBridge.leaveGroupCall();
    }

    this.clearAllTimers();
    const callId = crypto.randomUUID();
    const me = this.adapter.getMyIdentity();

    this.setState({
      ...INITIAL_CALL_LIFECYCLE,
      phase: 'outgoing',
      callId,
      direction: 'outgoing',
      callType,
      peerId: peer.id,
      peerName: peer.name,
      peerAvatar: peer.avatar ?? null,
      audioEnabled: true,
      videoEnabled: callType === 'video',
      screenSharing: callType === 'screen',
      ringingStartedAt: Date.now(),
    });

    try {
      this.adapter.sendSignal({
        type: 'call-invite',
        callId,
        callType,
        callerAlias: me?.alias,
      });
    } catch (err) {
      this.transitionToEnded(
        'error',
        translate('calls.noActiveSession'),
        true,
        false,
        err instanceof Error ? err.message : translate('calls.endedSendFailed')
      );
      return;
    }

    void soundEffects.startLoop('ringback');

    // Auto-cancel if peer does not answer within 35 seconds
    this.outgoingTimer = window.setTimeout(() => {
      this.outgoingTimer = null;
      if (this.state.phase !== 'outgoing' || this.state.callId !== callId) return;
      try {
        this.adapter?.sendSignal({ type: 'call-cancel', callId });
      } catch {
        // Ignore send error on timeout
      }
      this.transitionToEnded('timeout', translate('calls.endedNoAnswerTimeout'), true, true);
    }, OUTGOING_RING_TIMEOUT_MS);
  }

  public cancelOutgoingCall(): void {
    const { phase, callId } = this.state;
    if (phase !== 'outgoing' && phase !== 'connecting') return;

    if (phase === 'outgoing' && callId) {
      try {
        this.adapter?.sendSignal({ type: 'call-cancel', callId });
      } catch {
        // Ignore
      }
    } else if (phase === 'connecting') {
      this.adapter?.stopMedia(true, callId || undefined);
    }

    this.transitionToEnded('canceled', translate('calls.callCanceled'), true, true);
  }

  // ==================== INCOMING FLOW ====================

  public async acceptIncomingCall(): Promise<void> {
    if (!this.adapter) return;
    if (this.state.phase !== 'incoming' || !this.state.callId) return;

    // Mutual exclusion: exit any active group call / voice channel before accepting 1-to-1 call
    if (this.externalBridge?.isBusyInGroupCall()) {
      this.externalBridge.leaveGroupCall();
    }

    const callId = this.state.callId;
    const callType = this.state.callType;

    // Immediately stop ringtone before sending accept and initializing hardware
    soundEffects.stopLoop();

    try {
      this.adapter.sendSignal({ type: 'call-accept', callId });
    } catch (err) {
      this.transitionToEnded(
        'error',
        translate('calls.endedConnectionLost'),
        true,
        false,
        err instanceof Error ? err.message : translate('calls.endedSendAcceptFailed')
      );
      return;
    }

    const wantsVideo = callType === 'video';
    this.patchState({
      phase: 'connecting',
      audioEnabled: true,
      videoEnabled: wantsVideo,
      screenSharing: false,
      error: null,
    });

    this.armConnectingFallback(callId);

    try {
      await this.adapter.startMedia({ audio: true, video: wantsVideo, screen: false }, false);
    } catch (firstErr) {
      const currentAfterFail = this.getState();
      // If accepting a video call on a PC without webcam, gracefully fall back to audio-only
      if (wantsVideo && currentAfterFail.callId === callId && currentAfterFail.phase === 'connecting') {
        try {
          await this.adapter.startMedia({ audio: true, video: false, screen: false }, false);
          this.patchState({
            videoEnabled: false,
            error: translate('calls.cameraUnavailableAudioOnly'),
          });
        } catch (audioErr) {
          if (this.getState().callId === callId) {
            this.patchState({
              audioEnabled: false,
              videoEnabled: false,
              error:
                audioErr instanceof Error
                  ? translate('calls.micDeniedListenOnlyWithErr', { err: audioErr.message })
                  : translate('calls.micDeniedListenOnly'),
            });
          }
        }
      } else if (this.getState().callId === callId) {
        this.patchState({
          audioEnabled: false,
          videoEnabled: false,
          error:
            firstErr instanceof Error
              ? translate('calls.micDeniedListenOnlyWithErr', { err: firstErr.message })
              : translate('calls.micDeniedListenOnly'),
        });
      }
    }
  }

  public rejectIncomingCall(): void {
    if (this.state.phase !== 'incoming' || !this.state.callId) return;
    const callId = this.state.callId;

    soundEffects.stopLoop();
    try {
      this.adapter?.sendSignal({ type: 'call-reject', callId });
    } catch {
      // Ignore
    }

    this.transitionToEnded('rejected', translate('calls.historyRejected'), true, true);
  }

  // ==================== ACTIVE CALL CONTROLS ====================

  public endActiveCall(): void {
    const { phase, callId } = this.state;
    if (phase === 'idle' || phase === 'ended') return;
    if (phase === 'outgoing') {
      this.cancelOutgoingCall();
      return;
    }
    if (phase === 'incoming') {
      this.rejectIncomingCall();
      return;
    }

    this.adapter?.stopMedia(true, callId || undefined);
    this.transitionToEnded('completed', translate('calls.callEnded'), true, true);
  }

  public toggleAudio(): void {
    if (this.state.phase !== 'active' && this.state.phase !== 'connecting') return;
    const next = !this.state.audioEnabled;
    this.adapter?.toggleAudio(next);
    try {
      this.adapter?.sendSignal({
        type: 'call-media-state',
        callId: this.state.callId || undefined,
        audioEnabled: next,
        videoEnabled: this.state.videoEnabled,
      });
    } catch {
      // Ignore transient signaling error
    }
    this.patchState({ audioEnabled: next });
  }

  public async toggleVideo(): Promise<void> {
    if (!this.adapter || (this.state.phase !== 'active' && this.state.phase !== 'connecting')) {
      return;
    }
    try {
      const next = await this.adapter.toggleVideo(!this.state.videoEnabled);
      try {
        this.adapter.sendSignal({
          type: 'call-media-state',
          callId: this.state.callId || undefined,
          audioEnabled: this.state.audioEnabled,
          videoEnabled: next,
        });
      } catch {
        // Ignore
      }
      this.patchState({ videoEnabled: next, error: null });
    } catch (err) {
      this.patchState({
        error: err instanceof Error ? err.message : translate('calls.cameraToggleError'),
      });
    }
  }

  public async toggleScreen(): Promise<void> {
    if (!this.adapter || (this.state.phase !== 'active' && this.state.phase !== 'connecting')) {
      return;
    }
    try {
      const next = await this.adapter.toggleScreen(!this.state.screenSharing);
      this.patchState({ screenSharing: next, error: null });
    } catch (err) {
      this.patchState({
        error: err instanceof Error ? err.message : translate('calls.screenUnavailable'),
      });
    }
  }

  // ==================== REMOTE SIGNALS & MEDIA HOOKS ====================

  private armConnectingFallback(callId: string): void {
    if (this.connectingFallbackTimer !== null) {
      window.clearTimeout(this.connectingFallbackTimer);
    }
    // Safety net: ensure UI never stalls forever in 'connecting' if peer joins listen-only
    this.connectingFallbackTimer = window.setTimeout(() => {
      this.connectingFallbackTimer = null;
      if (this.state.phase === 'connecting' && this.state.callId === callId) {
        this.promoteToActive(callId);
      }
    }, 3200);
  }

  public async handleIncomingSignal(
    signal: CallSignalPacket,
    remotePeerId: string
  ): Promise<void> {
    if (!this.adapter) return;

    if (signal.type === 'call-invite') {
      // Auto-reply call-busy if already in a 1-to-1 call, ringing, or in a group call / voice channel
      if (
        this.state.phase === 'active' ||
        this.state.phase === 'connecting' ||
        this.state.phase === 'incoming' ||
        this.externalBridge?.isBusyInGroupCall()
      ) {
        try {
          this.adapter.sendSignal({ type: 'call-busy', callId: signal.callId });
        } catch {
          // Ignore
        }
        return;
      }

      // Simultaneous outgoing call glare resolution
      if (this.state.phase === 'outgoing') {
        const myFp = this.adapter.getMyIdentity()?.fingerprint || '';
        if (myFp > remotePeerId) {
          try {
            this.adapter.sendSignal({ type: 'call-busy', callId: signal.callId });
          } catch {
            // Ignore
          }
          return;
        }
        // Yield to peer's invite cleanly
        this.clearAllTimers();
        soundEffects.stopLoop();
      }

      this.clearAllTimers();
      const meta = this.adapter.getPeerMeta(remotePeerId);
      const callerName = meta.name || signal.callerAlias || translate('calls.peerFallback');

      this.setState({
        ...INITIAL_CALL_LIFECYCLE,
        phase: 'incoming',
        callId: signal.callId,
        direction: 'incoming',
        callType: signal.callType,
        peerId: remotePeerId,
        peerName: callerName,
        peerAvatar: meta.avatar,
        ringingStartedAt: Date.now(),
      });

      void soundEffects.startLoop('ringtone');

      if (this.adapter.isDesktopNotificationsEnabled()) {
        showSystemNotification(
          `VOID · ${callTypeLabel(signal.callType)}`,
          translate('calls.incomingCallFrom', { name: callerName })
        );
      }
      return;
    }

    if (signal.type === 'call-accept') {
      if (this.state.phase !== 'outgoing' || this.state.callId !== signal.callId) return;

      this.clearAllTimers();
      soundEffects.stopLoop();

      const callId = signal.callId;
      const callType = this.state.callType;

      this.patchState({
        phase: 'connecting',
        audioEnabled: true,
        videoEnabled: callType === 'video',
        screenSharing: callType === 'screen',
        error: null,
      });

      this.armConnectingFallback(callId);

      try {
        await this.adapter.startMedia(
          {
            audio: true,
            video: callType === 'video',
            screen: callType === 'screen',
          },
          true
        );
      } catch (err) {
        if (this.state.callId === callId) {
          this.adapter.stopMedia(true, callId);
          this.transitionToEnded(
            'error',
            translate('calls.endedMediaDenied'),
            true,
            true,
            err instanceof Error ? err.message : translate('calls.endedMediaDevicesError')
          );
        }
      }
      return;
    }

    if (signal.type === 'call-reject') {
      if (
        (this.state.phase === 'outgoing' || this.state.phase === 'connecting') &&
        this.state.callId === signal.callId
      ) {
        if (this.state.phase === 'connecting') {
          this.adapter.stopMedia(false);
        }
        this.transitionToEnded('rejected', translate('calls.peerRejected'), true, true);
      }
      return;
    }

    if (signal.type === 'call-busy') {
      if (this.state.phase === 'outgoing' && this.state.callId === signal.callId) {
        this.transitionToEnded('busy', translate('calls.lineBusy'), true, true);
      }
      return;
    }

    if (signal.type === 'call-cancel') {
      if (
        (this.state.phase === 'incoming' || this.state.phase === 'connecting') &&
        this.state.callId === signal.callId
      ) {
        if (this.state.phase === 'connecting') {
          this.adapter.stopMedia(false);
        }
        this.transitionToEnded('canceled', translate('calls.callCanceled'), true, true);
      }
      return;
    }

    if (signal.type === 'call-media-state') {
      if (this.state.phase === 'idle' || this.state.phase === 'ended') return;
      if (signal.callId && this.state.callId && signal.callId !== this.state.callId) return;
      this.patchState({
        remoteAudioEnabled: signal.audioEnabled,
        ...(typeof signal.videoEnabled === 'boolean'
          ? { remoteHasVideo: signal.videoEnabled }
          : {}),
      });
      return;
    }

    if (signal.type === 'call-end') {
      if (this.state.phase === 'idle' || this.state.phase === 'ended') return;
      if (signal.callId && this.state.callId && signal.callId !== this.state.callId) return;

      this.adapter.stopMedia(false);
      this.transitionToEnded('completed', translate('calls.endedPeerEnded'), true, true);
    }
  }

  public notifyMediaNegotiated(): void {
    if (this.state.phase === 'connecting') {
      this.promoteToActive(this.state.callId);
    }
  }

  public notifyRemoteStream(stream: MediaStream): void {
    const hasLiveTracks = stream.getTracks().some((t) => t.readyState === 'live');
    const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live');

    if (this.state.phase === 'connecting' && hasLiveTracks) {
      this.patchState({ remoteHasVideo: hasVideo });
      this.promoteToActive(this.state.callId);
      return;
    }

    if (this.state.phase === 'active') {
      this.patchState({ remoteHasVideo: hasVideo });
    }
  }

  public handleConnectionDropped(): void {
    if (this.state.phase === 'idle' || this.state.phase === 'ended') return;
    this.adapter?.stopMedia(false);
    this.transitionToEnded('completed', translate('calls.connectionDropped'), true, true);
  }
}

export const callSignaling = new CallSignalingService();
