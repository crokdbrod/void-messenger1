import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getIntlLocale } from '../core/localeStore';
import { savedMessagesStore, type SavedNote } from '../core/savedMessagesStore';
import { translate } from '../i18n';
import { mediaManager } from '../services/mediaManager';

export type SavedMessagesFilter = 'all' | 'media' | 'files';

export interface UseSavedMessagesResult {
  notes: SavedNote[];
  filteredNotes: SavedNote[];
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  filter: SavedMessagesFilter;
  setFilter: (f: SavedMessagesFilter) => void;
  addTextNote: (text: string) => Promise<void>;
  addFiles: (files: FileList | File[]) => Promise<void>;
  forwardToSaved: (payload: {
    text: string;
    sourceLabel: string;
    fileBlob?: Blob;
    fileName?: string;
    fileMime?: string;
  }) => Promise<boolean>;
  deleteNote: (noteId: string) => Promise<void>;
  getBlobUrl: (blobId: string) => Promise<string | null>;
  getBlob: (blobId: string) => Promise<Blob | null>;
  clearAllSaved: () => Promise<void>;
  // Local voice note recording state
  isRecording: boolean;
  recordingSec: number;
  recordingError: string | null;
  startVoiceRecording: () => Promise<void>;
  stopVoiceRecordingAndSave: () => Promise<void>;
  cancelVoiceRecording: () => void;
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

export function useSavedMessages(): UseSavedMessagesResult {
  const [notes, setNotes] = useState<SavedNote[]>(() => savedMessagesStore.getNotes());
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<SavedMessagesFilter>('all');

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [recordingError, setRecordingError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartedAtRef = useRef<number>(0);
  const recordTimerRef = useRef<number | null>(null);
  const discardOnStopRef = useRef<boolean>(false);

  useEffect(() => {
    const unsub = savedMessagesStore.subscribe(setNotes);
    void savedMessagesStore.hydrate();
    return () => {
      unsub();
    };
  }, []);

  const cleanupRecorderResources = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (streamRef.current) {
      mediaManager.stopStream(streamRef.current);
      streamRef.current = null;
    }
    recorderRef.current = null;
    setIsRecording(false);
    setRecordingSec(0);
  }, []);

  useEffect(() => {
    return () => {
      discardOnStopRef.current = true;
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // Ignore
      }
      cleanupRecorderResources();
    };
  }, [cleanupRecorderResources]);

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((note) => {
      if (filter === 'media') {
        if (
          !note.attachment ||
          (note.attachment.kind !== 'image' && note.attachment.kind !== 'audio')
        ) {
          return false;
        }
      } else if (filter === 'files') {
        if (!note.attachment || note.attachment.kind !== 'file') {
          return false;
        }
      }

      if (!q) return true;
      return (
        note.text.toLowerCase().includes(q) ||
        (note.sourceLabel || '').toLowerCase().includes(q) ||
        (note.attachment?.name || '').toLowerCase().includes(q)
      );
    });
  }, [notes, searchQuery, filter]);

  const addTextNote = useCallback(async (text: string) => {
    await savedMessagesStore.addTextNote(text);
  }, []);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    for (const file of list) {
      try {
        await savedMessagesStore.addFileNote(file, {
          name: file.name,
          mime: file.type || 'application/octet-stream',
        });
      } catch (err) {
        setRecordingError(
          err instanceof Error
            ? translate('saved.saveFileError', { err: err.message })
            : translate('saved.saveFileErrorGeneric')
        );
      }
    }
  }, []);

  const forwardToSaved = useCallback(
    async (payload: {
      text: string;
      sourceLabel: string;
      fileBlob?: Blob;
      fileName?: string;
      fileMime?: string;
    }): Promise<boolean> => {
      try {
        const res = await savedMessagesStore.forwardMessage(payload);
        return Boolean(res);
      } catch {
        return false;
      }
    },
    []
  );

  const deleteNote = useCallback(async (noteId: string) => {
    await savedMessagesStore.deleteNote(noteId);
  }, []);

  const getBlobUrl = useCallback((blobId: string) => {
    return savedMessagesStore.getBlobUrl(blobId);
  }, []);

  const getBlob = useCallback((blobId: string) => {
    return savedMessagesStore.getBlob(blobId);
  }, []);

  const clearAllSaved = useCallback(async () => {
    await savedMessagesStore.clearAll();
  }, []);

  const startVoiceRecording = useCallback(async () => {
    if (isRecording) return;
    setRecordingError(null);
    if (typeof MediaRecorder === 'undefined') {
      setRecordingError(translate('saved.micUnsupported'));
      return;
    }

    try {
      const stream = await mediaManager.acquireAudioStream();
      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      discardOnStopRef.current = false;
      streamRef.current = stream;
      recorderRef.current = recorder;
      recordStartedAtRef.current = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const shouldDiscard = discardOnStopRef.current;
        const durationSec = Math.max(
          1,
          Math.round((Date.now() - recordStartedAtRef.current) / 1000)
        );
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const ext = finalMime.includes('ogg')
          ? 'ogg'
          : finalMime.includes('mp4')
          ? 'm4a'
          : 'webm';
        const chunks = chunksRef.current.splice(0);
        cleanupRecorderResources();

        if (shouldDiscard || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: finalMime });
        const fileName = `${translate('saved.voiceNoteTitle')} ${new Date().toLocaleTimeString(
          getIntlLocale(),
          {
            hour: '2-digit',
            minute: '2-digit',
          }
        )}.${ext}`;

        void savedMessagesStore.addFileNote(blob, {
          name: fileName,
          mime: finalMime,
          kind: 'audio',
          durationSec,
        });
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordingSec(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSec(Math.floor((Date.now() - recordStartedAtRef.current) / 1000));
      }, 500);
    } catch (err) {
      cleanupRecorderResources();
      setRecordingError(
        err instanceof Error ? err.message : translate('saved.micDenied')
      );
    }
  }, [isRecording, cleanupRecorderResources]);

  const stopVoiceRecordingAndSave = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    discardOnStopRef.current = false;
    try {
      rec.stop();
    } catch {
      cleanupRecorderResources();
    }
  }, [cleanupRecorderResources]);

  const cancelVoiceRecording = useCallback(() => {
    const rec = recorderRef.current;
    discardOnStopRef.current = true;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        cleanupRecorderResources();
      }
    } else {
      cleanupRecorderResources();
    }
  }, [cleanupRecorderResources]);

  return {
    notes,
    filteredNotes,
    searchQuery,
    setSearchQuery,
    filter,
    setFilter,
    addTextNote,
    addFiles,
    forwardToSaved,
    deleteNote,
    getBlobUrl,
    getBlob,
    clearAllSaved,
    isRecording,
    recordingSec,
    recordingError,
    startVoiceRecording,
    stopVoiceRecordingAndSave,
    cancelVoiceRecording,
  };
}
