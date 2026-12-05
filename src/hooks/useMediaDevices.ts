import { useCallback, useEffect, useRef, useState } from 'react';
import { translate } from '../i18n';
import {
  mediaManager,
  type CategorizedMediaDevices,
  type MediaPreferences,
} from '../services/mediaManager';

export interface UseMediaDevicesOptions {
  /** Whether the settings panel/modal is currently visible to the user */
  active: boolean;
  /** Whether a WebRTC call is currently active */
  callActive?: boolean;
  /** Whether screen sharing is currently active in the call */
  callScreenSharing?: boolean;
  /** Active call's local MediaStream (reused for live metering/preview to avoid hardware double-lock) */
  activeCallLocalStream?: MediaStream | null;
  /** Callback to hot-swap audio track on active RTCPeerConnection via replaceTrack() */
  onHotSwitchAudio?: (prefs: MediaPreferences) => Promise<void>;
  /** Callback to hot-swap video track on active RTCPeerConnection via replaceTrack() */
  onHotSwitchVideo?: (prefs: MediaPreferences) => Promise<void>;
}

export interface UseMediaDevicesResult {
  devices: CategorizedMediaDevices;
  preferences: MediaPreferences;
  supportsAudioOutput: boolean;
  loadingDevices: boolean;
  permissionError: string | null;
  switchingDevice: boolean;
  switchError: string | null;
  micLevel: number;
  micError: string | null;
  cameraPreviewStream: MediaStream | null;
  cameraPreviewActive: boolean;
  cameraPreviewError: string | null;
  testingSpeaker: boolean;
  speakerTestError: string | null;
  refreshDevices: () => Promise<void>;
  selectAudioInput: (deviceId: string) => Promise<void>;
  selectAudioOutput: (deviceId: string) => void;
  selectVideoInput: (deviceId: string) => Promise<void>;
  toggleAudioConstraint: (
    key: 'noiseSuppression' | 'echoCancellation' | 'autoGainControl'
  ) => Promise<void>;
  setCameraPreviewEnabled: (enabled: boolean) => void;
  testSpeaker: () => Promise<void>;
}

const EMPTY_DEVICES: CategorizedMediaDevices = {
  audioInputs: [],
  audioOutputs: [],
  videoInputs: [],
  hasLabels: false,
};

/**
 * React hook orchestrating media device discovery, devicechange reactivity,
 * live AnalyserNode microphone metering, guarded camera preview lifecycle,
 * speaker test tone, and seamless hot-switching during active P2P calls.
 */
export function useMediaDevices({
  active,
  callActive = false,
  callScreenSharing = false,
  activeCallLocalStream = null,
  onHotSwitchAudio,
  onHotSwitchVideo,
}: UseMediaDevicesOptions): UseMediaDevicesResult {
  const [devices, setDevices] = useState<CategorizedMediaDevices>(EMPTY_DEVICES);
  const [preferences, setPreferences] = useState<MediaPreferences>(() =>
    mediaManager.getPreferences()
  );
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [switchingDevice, setSwitchingDevice] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Live microphone level (0..1)
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  // Camera preview (active only while settings view is open and preview enabled)
  const [cameraPreviewEnabled, setCameraPreviewEnabled] = useState(true);
  const [cameraPreviewStream, setCameraPreviewStream] = useState<MediaStream | null>(null);
  const [cameraPreviewError, setCameraPreviewError] = useState<string | null>(null);

  // Speaker test state
  const [testingSpeaker, setTestingSpeaker] = useState(false);
  const [speakerTestError, setSpeakerTestError] = useState<string | null>(null);

  const supportsAudioOutput = mediaManager.supportsAudioOutputSelection();

  // Keep latest callbacks in refs so effects don't restart unnecessarily
  const onHotSwitchAudioRef = useRef(onHotSwitchAudio);
  const onHotSwitchVideoRef = useRef(onHotSwitchVideo);
  useEffect(() => {
    onHotSwitchAudioRef.current = onHotSwitchAudio;
    onHotSwitchVideoRef.current = onHotSwitchVideo;
  }, [onHotSwitchAudio, onHotSwitchVideo]);

  // Subscribe to mediaManager preference changes across components
  useEffect(() => {
    return mediaManager.subscribePreferences((next) => {
      setPreferences(next);
    });
  }, []);

  const enumerateAndReconcile = useCallback(async (requestPermissionIfNeeded: boolean) => {
    setLoadingDevices(true);
    try {
      if (requestPermissionIfNeeded) {
        const res = await mediaManager.ensureDeviceLabels();
        setDevices(res.devices);
        setPermissionError(res.permissionError);
      } else {
        const list = await mediaManager.enumerateDevices();
        mediaManager.reconcilePreferencesWithDevices(list);
        setDevices(list);
      }
    } catch (err) {
      setPermissionError(
        err instanceof Error ? err.message : translate('media.errListDevices')
      );
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  // Re-enumerate & unlock device labels whenever the media settings panel/modal opens
  useEffect(() => {
    if (!active) return;
    void enumerateAndReconcile(true);
  }, [active, enumerateAndReconcile]);

  // Subscribe to OS hot-plug events (headset / USB mic / webcam connected or disconnected)
  useEffect(() => {
    const unsubscribe = mediaManager.subscribeDeviceChange(() => {
      void enumerateAndReconcile(false);
    });
    return unsubscribe;
  }, [enumerateAndReconcile]);

  // Live microphone volume monitor (AudioContext + AnalyserNode)
  useEffect(() => {
    if (!active) {
      setMicLevel(0);
      setMicError(null);
      return;
    }

    let cancelled = false;
    let ownedMicStream: MediaStream | null = null;
    let stopMonitor: (() => void) | null = null;

    const startMicMeter = async () => {
      setMicError(null);

      // During an active call with a live local audio track, tap directly into it
      // to avoid grabbing a conflicting hardware handle on Windows WASAPI
      const liveCallAudioTracks =
        callActive && activeCallLocalStream
          ? activeCallLocalStream.getAudioTracks().filter((t) => t.readyState === 'live')
          : [];

      if (liveCallAudioTracks.length > 0) {
        const tapStream = new MediaStream(liveCallAudioTracks);
        stopMonitor = mediaManager.createMicLevelMonitor(tapStream, (lvl) => {
          if (!cancelled) setMicLevel(lvl);
        });
        return;
      }

      if (devices.audioInputs.length === 0 && !devices.hasLabels) {
        return;
      }

      try {
        const stream = await mediaManager.acquireAudioStream({
          audioInputId: preferences.audioInputId,
          noiseSuppression: preferences.noiseSuppression,
          echoCancellation: preferences.echoCancellation,
          autoGainControl: preferences.autoGainControl,
        });
        if (cancelled) {
          mediaManager.stopStream(stream);
          return;
        }
        ownedMicStream = stream;
        stopMonitor = mediaManager.createMicLevelMonitor(stream, (lvl) => {
          if (!cancelled) setMicLevel(lvl);
        });
      } catch (err) {
        if (!cancelled) {
          setMicLevel(0);
          setMicError(
            err instanceof Error && err.name === 'NotAllowedError'
              ? translate('media.errNoMicPerm')
              : translate('media.errMicBusy')
          );
        }
      }
    };

    void startMicMeter();

    return () => {
      cancelled = true;
      stopMonitor?.();
      if (ownedMicStream) {
        mediaManager.stopStream(ownedMicStream);
        ownedMicStream = null;
      }
      setMicLevel(0);
    };
  }, [
    active,
    callActive,
    activeCallLocalStream,
    preferences.audioInputId,
    preferences.noiseSuppression,
    preferences.echoCancellation,
    preferences.autoGainControl,
    devices.audioInputs.length,
    devices.hasLabels,
  ]);

  // Live Camera Preview lifecycle: active ONLY while settings are open & enabled;
  // strictly stops owned preview tracks via .stop() on close/unmount so webcam LED turns off.
  useEffect(() => {
    if (!active || !cameraPreviewEnabled) {
      setCameraPreviewStream(null);
      setCameraPreviewError(null);
      return;
    }

    let cancelled = false;
    let ownedCamStream: MediaStream | null = null;

    const startCameraPreview = async () => {
      setCameraPreviewError(null);

      // If a call is currently transmitting a live camera track (not screen share), display it directly
      // so Windows DirectShow/MediaFoundation doesn't throw NotReadableError on double-open
      const liveCallVideoTracks =
        callActive && !callScreenSharing && activeCallLocalStream
          ? activeCallLocalStream
              .getVideoTracks()
              .filter((t) => t.readyState === 'live' && t.enabled)
          : [];

      if (liveCallVideoTracks.length > 0) {
        setCameraPreviewStream(new MediaStream(liveCallVideoTracks));
        return;
      }

      if (devices.videoInputs.length === 0) {
        setCameraPreviewStream(null);
        return;
      }

      try {
        const stream = await mediaManager.acquireVideoStream({
          videoInputId: preferences.videoInputId,
        });
        if (cancelled) {
          mediaManager.stopStream(stream);
          return;
        }
        ownedCamStream = stream;
        setCameraPreviewStream(stream);
      } catch (err) {
        if (!cancelled) {
          setCameraPreviewStream(null);
          setCameraPreviewError(
            err instanceof Error && err.name === 'NotAllowedError'
              ? translate('media.errCamDenied')
              : translate('media.errCamBusy')
          );
        }
      }
    };

    void startCameraPreview();

    return () => {
      cancelled = true;
      if (ownedCamStream) {
        mediaManager.stopStream(ownedCamStream);
        ownedCamStream = null;
      }
      setCameraPreviewStream(null);
    };
  }, [
    active,
    cameraPreviewEnabled,
    callActive,
    callScreenSharing,
    activeCallLocalStream,
    preferences.videoInputId,
    devices.videoInputs.length,
  ]);

  // Stop any speaker test audio when closing settings
  useEffect(() => {
    if (!active) {
      mediaManager.stopSpeakerTestTone();
      setTestingSpeaker(false);
    }
    return () => {
      mediaManager.stopSpeakerTestTone();
    };
  }, [active]);

  const selectAudioInput = useCallback(
    async (deviceId: string) => {
      setSwitchError(null);
      const next = mediaManager.updatePreferences({ audioInputId: deviceId || 'default' });
      if (callActive && onHotSwitchAudioRef.current) {
        setSwitchingDevice(true);
        try {
          await onHotSwitchAudioRef.current(next);
        } catch (err) {
          setSwitchError(
            err instanceof Error ? err.message : translate('media.errHotSwitchMic')
          );
        } finally {
          setSwitchingDevice(false);
        }
      }
    },
    [callActive]
  );

  const selectAudioOutput = useCallback((deviceId: string) => {
    setSwitchError(null);
    mediaManager.updatePreferences({ audioOutputId: deviceId || 'default' });
  }, []);

  const selectVideoInput = useCallback(
    async (deviceId: string) => {
      setSwitchError(null);
      const next = mediaManager.updatePreferences({ videoInputId: deviceId || 'default' });
      if (callActive && onHotSwitchVideoRef.current) {
        setSwitchingDevice(true);
        try {
          await onHotSwitchVideoRef.current(next);
        } catch (err) {
          setSwitchError(
            err instanceof Error ? err.message : translate('media.errHotSwitchCam')
          );
        } finally {
          setSwitchingDevice(false);
        }
      }
    },
    [callActive]
  );

  const toggleAudioConstraint = useCallback(
    async (key: 'noiseSuppression' | 'echoCancellation' | 'autoGainControl') => {
      setSwitchError(null);
      const current = mediaManager.getPreferences();
      const next = mediaManager.updatePreferences({ [key]: !current[key] });
      if (callActive && onHotSwitchAudioRef.current) {
        setSwitchingDevice(true);
        try {
          await onHotSwitchAudioRef.current(next);
        } catch (err) {
          setSwitchError(
            err instanceof Error
              ? err.message
              : translate('media.errHotSwitchDsp')
          );
        } finally {
          setSwitchingDevice(false);
        }
      }
    },
    [callActive]
  );

  const testSpeaker = useCallback(async () => {
    setSpeakerTestError(null);
    setTestingSpeaker(true);
    try {
      await mediaManager.playSpeakerTestTone(mediaManager.getPreferences().audioOutputId);
    } catch (err) {
      setSpeakerTestError(
        err instanceof Error ? err.message : translate('media.speakerTestFail')
      );
    } finally {
      setTestingSpeaker(false);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    await enumerateAndReconcile(true);
  }, [enumerateAndReconcile]);

  return {
    devices,
    preferences,
    supportsAudioOutput,
    loadingDevices,
    permissionError,
    switchingDevice,
    switchError,
    micLevel,
    micError,
    cameraPreviewStream,
    cameraPreviewActive: cameraPreviewEnabled,
    cameraPreviewError,
    testingSpeaker,
    speakerTestError,
    refreshDevices,
    selectAudioInput,
    selectAudioOutput,
    selectVideoInput,
    toggleAudioConstraint,
    setCameraPreviewEnabled,
    testSpeaker,
  };
}
