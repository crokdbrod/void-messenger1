import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { p2pManager } from '../core/p2pManager';
import { translate } from '../i18n';
import {
  callSignaling,
  type CallHistoryEntry,
  type CallLifecycleState,
} from '../services/callSignaling';
import type { CallMediaType, CallState, LocalIdentity, PeerContact } from '../types/messenger';

export interface UseCallStateOptions {
  identity: LocalIdentity | null;
  contacts: PeerContact[];
  desktopNotifications: boolean;
  onHistoryEvent: (entry: CallHistoryEntry) => void;
}

export interface UseCallStateResult {
  lifecycle: CallLifecycleState;
  /** Compatibility adapter for CallStage */
  callStageState: CallState;
  startOutgoingCall: (
    peer: { id: string; name: string; avatar?: string | null },
    callType: CallMediaType
  ) => void;
  cancelOutgoingCall: () => void;
  acceptIncomingCall: () => Promise<void>;
  rejectIncomingCall: () => void;
  endActiveCall: () => void;
  toggleAudio: () => void;
  toggleVideo: () => Promise<void>;
  toggleScreen: () => Promise<void>;
  dismissEndedBanner: () => void;
}

/**
 * React hook binding the isolated CallSignalingService state machine
 * to the active P2PSession transport and UI components.
 */
export function useCallState({
  identity,
  contacts,
  desktopNotifications,
  onHistoryEvent,
}: UseCallStateOptions): UseCallStateResult {
  const [lifecycle, setLifecycle] = useState<CallLifecycleState>(() => callSignaling.getState());

  const identityRef = useRef(identity);
  const contactsRef = useRef(contacts);
  const desktopNotificationsRef = useRef(desktopNotifications);
  const onHistoryEventRef = useRef(onHistoryEvent);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  useEffect(() => {
    desktopNotificationsRef.current = desktopNotifications;
  }, [desktopNotifications]);

  useEffect(() => {
    onHistoryEventRef.current = onHistoryEvent;
  }, [onHistoryEvent]);

  // Bind transport adapter once (uses refs so adapter stays stable across renders)
  useEffect(() => {
    callSignaling.bindAdapter({
      sendSignal: (packet) => {
        const session = p2pManager.getActiveSession();
        if (!session) {
          throw new Error(translate('errors.noActiveP2pForCall'));
        }
        session.sendCallSignal(packet);
      },
      startMedia: async (options, initiateOffer) => {
        const session = p2pManager.getActiveSession();
        if (!session) {
          throw new Error(translate('errors.noActiveP2pForCall'));
        }
        await session.startCall(options, { initiateOffer });
      },
      stopMedia: (notifyPeer, callId) => {
        p2pManager.getActiveSession()?.endCall(notifyPeer, callId);
      },
      toggleAudio: (enabled) => {
        p2pManager.getActiveSession()?.toggleAudioTrack(enabled);
      },
      toggleVideo: async (enabled) => {
        const session = p2pManager.getActiveSession();
        if (!session) return false;
        return session.toggleVideoTrack(enabled);
      },
      toggleScreen: async (enabled) => {
        const session = p2pManager.getActiveSession();
        if (!session) return false;
        return session.toggleScreenShare(enabled);
      },
      getMyIdentity: () =>
        identityRef.current
          ? {
              fingerprint: identityRef.current.fingerprint,
              alias: identityRef.current.alias,
            }
          : null,
      getPeerMeta: (peerId) => {
        const found = contactsRef.current.find((c) => c.id === peerId);
        return {
          name: found?.name || translate('calls.peerFallback'),
          avatar: found?.avatarDataUrl ?? null,
        };
      },
      isDesktopNotificationsEnabled: () => desktopNotificationsRef.current,
      onHistoryEvent: (entry) => {
        onHistoryEventRef.current(entry);
      },
    });

    const unsub = callSignaling.subscribe((next) => {
      setLifecycle(next);
    });

    return () => {
      unsub();
    };
  }, []);

  const startOutgoingCall = useCallback(
    (peer: { id: string; name: string; avatar?: string | null }, callType: CallMediaType) => {
      callSignaling.startOutgoingCall(peer, callType);
    },
    []
  );

  const cancelOutgoingCall = useCallback(() => {
    callSignaling.cancelOutgoingCall();
  }, []);

  const acceptIncomingCall = useCallback(async () => {
    await callSignaling.acceptIncomingCall();
  }, []);

  const rejectIncomingCall = useCallback(() => {
    callSignaling.rejectIncomingCall();
  }, []);

  const endActiveCall = useCallback(() => {
    callSignaling.endActiveCall();
  }, []);

  const toggleAudio = useCallback(() => {
    callSignaling.toggleAudio();
  }, []);

  const toggleVideo = useCallback(async () => {
    await callSignaling.toggleVideo();
  }, []);

  const toggleScreen = useCallback(async () => {
    await callSignaling.toggleScreen();
  }, []);

  const dismissEndedBanner = useCallback(() => {
    callSignaling.dismissEndedBanner();
  }, []);

  const callStageState: CallState = useMemo(
    () => ({
      active: lifecycle.phase === 'active',
      peerId: lifecycle.peerId,
      audioEnabled: lifecycle.audioEnabled,
      videoEnabled: lifecycle.videoEnabled,
      screenSharing: lifecycle.screenSharing,
      remoteHasVideo: lifecycle.remoteHasVideo,
      remoteAudioEnabled: lifecycle.remoteAudioEnabled,
      startedAt: lifecycle.connectedStartedAt,
      error: lifecycle.error,
    }),
    [lifecycle]
  );

  return {
    lifecycle,
    callStageState,
    startOutgoingCall,
    cancelOutgoingCall,
    acceptIncomingCall,
    rejectIncomingCall,
    endActiveCall,
    toggleAudio,
    toggleVideo,
    toggleScreen,
    dismissEndedBanner,
  };
}
