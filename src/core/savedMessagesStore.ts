/**
 * Completely isolated local Saved Messages («Избранное») storage engine.
 * - Zero network requests: data never leaves the user's device.
 * - Metadata persisted in localStorage (with safe try/catch) and mirrored in IndexedDB.
 * - Binary attachments (images, audio notes, arbitrary files of any size — no 3 MB cap)
 *   stored strictly in a dedicated IndexedDB object store.
 */

import { translate } from '../i18n';

export type SavedAttachmentKind = 'image' | 'audio' | 'file';

export interface SavedAttachmentMeta {
  blobId: string;
  name: string;
  size: number;
  mime: string;
  kind: SavedAttachmentKind;
  durationSec?: number;
}

export interface SavedNote {
  id: string;
  text: string;
  createdAt: number;
  sourceLabel?: string;
  attachment?: SavedAttachmentMeta;
}

interface StoredSavedBlobRecord {
  id: string;
  blob: Blob;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
}

type SavedMessagesListener = (notes: SavedNote[]) => void;

const SAVED_DB_NAME = 'void_saved_messages_db';
const SAVED_DB_VERSION = 1;
const BLOBS_STORE = 'blobs';
const NOTES_STORE = 'notes';
const META_STORAGE_KEY = 'void_saved_messages_meta_v1';

export function detectAttachmentKind(mime: string, name: string): SavedAttachmentKind {
  const lowerMime = (mime || '').toLowerCase();
  const lowerName = (name || '').toLowerCase();
  if (
    lowerMime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(lowerName)
  ) {
    return 'image';
  }
  if (
    lowerMime.startsWith('audio/') ||
    /\.(mp3|wav|ogg|webm|m4a|aac|flac|opus)$/i.test(lowerName)
  ) {
    return 'audio';
  }
  return 'file';
}

function safeReadMetaFromLocalStorage(): SavedNote[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(META_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedNote => {
        if (!item || typeof item !== 'object') return false;
        const n = item as Partial<SavedNote>;
        return typeof n.id === 'string' && typeof n.createdAt === 'number';
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

function safeWriteMetaToLocalStorage(notes: SavedNote[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(META_STORAGE_KEY, JSON.stringify(notes));
    }
  } catch {
    // Fallback remains in IndexedDB notes store
  }
}

class SavedMessagesStoreSingleton {
  private notes: SavedNote[] = [];
  private listeners = new Set<SavedMessagesListener>();
  private dbPromise: Promise<IDBDatabase> | null = null;
  private blobUrlCache = new Map<string, string>();
  private hydrated = false;

  constructor() {
    this.notes = safeReadMetaFromLocalStorage();
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error(translate('sound.idbUnavailable')));
        return;
      }
      try {
        const req = indexedDB.open(SAVED_DB_NAME, SAVED_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(BLOBS_STORE)) {
            db.createObjectStore(BLOBS_STORE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(NOTES_STORE)) {
            const noteStore = db.createObjectStore(NOTES_STORE, { keyPath: 'id' });
            noteStore.createIndex('by_created', 'createdAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.dbPromise = null;
          reject(req.error || new Error(translate('saved.openDbError')));
        };
      } catch (err) {
        this.dbPromise = null;
        reject(err);
      }
    });
    return this.dbPromise;
  }

  private async putBlob(record: StoredSavedBlobRecord): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOBS_STORE, 'readwrite');
      tx.objectStore(BLOBS_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error(translate('saved.writeDbError')));
    });
  }

  private async getBlobRecord(blobId: string): Promise<StoredSavedBlobRecord | null> {
    try {
      const db = await this.openDb();
      return await new Promise<StoredSavedBlobRecord | null>((resolve, reject) => {
        const tx = db.transaction(BLOBS_STORE, 'readonly');
        const req = tx.objectStore(BLOBS_STORE).get(blobId);
        req.onsuccess = () => resolve((req.result as StoredSavedBlobRecord | undefined) || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  private async deleteBlobRecord(blobId: string): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(BLOBS_STORE, 'readwrite');
        tx.objectStore(BLOBS_STORE).delete(blobId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore cleanup failure
    }
    const cachedUrl = this.blobUrlCache.get(blobId);
    if (cachedUrl) {
      URL.revokeObjectURL(cachedUrl);
      this.blobUrlCache.delete(blobId);
    }
  }

  private async putNoteInIdb(note: SavedNote): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(NOTES_STORE, 'readwrite');
        tx.objectStore(NOTES_STORE).put(note);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Metadata already saved in localStorage
    }
  }

  private async deleteNoteFromIdb(noteId: string): Promise<void> {
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(NOTES_STORE, 'readwrite');
        tx.objectStore(NOTES_STORE).delete(noteId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
  }

  private async loadNotesFromIdb(): Promise<SavedNote[]> {
    try {
      const db = await this.openDb();
      return await new Promise<SavedNote[]>((resolve, reject) => {
        const tx = db.transaction(NOTES_STORE, 'readonly');
        const req = tx.objectStore(NOTES_STORE).getAll();
        req.onsuccess = () => {
          const list = ((req.result as SavedNote[]) || []).sort(
            (a, b) => a.createdAt - b.createdAt
          );
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  private notify(): void {
    const snap = [...this.notes];
    this.listeners.forEach((fn) => fn(snap));
  }

  public subscribe(listener: SavedMessagesListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getNotes(): SavedNote[] {
    return [...this.notes];
  }

  public async hydrate(): Promise<SavedNote[]> {
    if (this.hydrated) return this.getNotes();
    this.hydrated = true;

    try {
      const idbNotes = await this.loadNotesFromIdb();
      const map = new Map<string, SavedNote>();
      for (const n of this.notes) map.set(n.id, n);
      for (const n of idbNotes) map.set(n.id, n);

      const merged = Array.from(map.values()).sort((a, b) => a.createdAt - b.createdAt);
      this.notes = merged;
      safeWriteMetaToLocalStorage(merged);
      this.notify();
    } catch {
      // Keep localStorage snapshot if IndexedDB unavailable
    }
    return this.getNotes();
  }

  public async addTextNote(text: string, sourceLabel?: string): Promise<SavedNote | null> {
    const cleaned = text.trim();
    if (!cleaned) return null;

    const note: SavedNote = {
      id: `saved-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: cleaned,
      createdAt: Date.now(),
      sourceLabel,
    };

    this.notes = [...this.notes, note];
    safeWriteMetaToLocalStorage(this.notes);
    await this.putNoteInIdb(note);
    this.notify();
    return note;
  }

  public async addFileNote(
    fileOrBlob: Blob,
    options: {
      name: string;
      mime?: string;
      kind?: SavedAttachmentKind;
      durationSec?: number;
      caption?: string;
      sourceLabel?: string;
    }
  ): Promise<SavedNote> {
    const now = Date.now();
    const blobId = `sblob-${now}-${Math.random().toString(36).slice(2, 9)}`;
    const mime = options.mime || fileOrBlob.type || 'application/octet-stream';
    const kind = options.kind || detectAttachmentKind(mime, options.name);

    await this.putBlob({
      id: blobId,
      blob: fileOrBlob,
      name: options.name,
      mime,
      size: fileOrBlob.size,
      createdAt: now,
    });

    const objectUrl = URL.createObjectURL(fileOrBlob);
    this.blobUrlCache.set(blobId, objectUrl);

    const note: SavedNote = {
      id: `saved-${now}-${Math.random().toString(36).slice(2, 8)}`,
      text: (options.caption || '').trim(),
      createdAt: now,
      sourceLabel: options.sourceLabel,
      attachment: {
        blobId,
        name: options.name,
        size: fileOrBlob.size,
        mime,
        kind,
        durationSec: options.durationSec,
      },
    };

    this.notes = [...this.notes, note];
    safeWriteMetaToLocalStorage(this.notes);
    await this.putNoteInIdb(note);
    this.notify();
    return note;
  }

  public async forwardMessage(payload: {
    text: string;
    sourceLabel: string;
    fileBlob?: Blob;
    fileName?: string;
    fileMime?: string;
  }): Promise<SavedNote | null> {
    if (payload.fileBlob && payload.fileName) {
      return this.addFileNote(payload.fileBlob, {
        name: payload.fileName,
        mime: payload.fileMime || payload.fileBlob.type,
        caption: payload.text && payload.text !== payload.fileName ? payload.text : '',
        sourceLabel: payload.sourceLabel,
      });
    }
    return this.addTextNote(payload.text, payload.sourceLabel);
  }

  public async getBlob(blobId: string): Promise<Blob | null> {
    const rec = await this.getBlobRecord(blobId);
    return rec?.blob || null;
  }

  public async getBlobUrl(blobId: string): Promise<string | null> {
    const existing = this.blobUrlCache.get(blobId);
    if (existing) return existing;

    const rec = await this.getBlobRecord(blobId);
    if (!rec?.blob) return null;

    const url = URL.createObjectURL(rec.blob);
    this.blobUrlCache.set(blobId, url);
    return url;
  }

  public async deleteNote(noteId: string): Promise<void> {
    const target = this.notes.find((n) => n.id === noteId);
    this.notes = this.notes.filter((n) => n.id !== noteId);
    safeWriteMetaToLocalStorage(this.notes);
    await this.deleteNoteFromIdb(noteId);
    if (target?.attachment?.blobId) {
      await this.deleteBlobRecord(target.attachment.blobId);
    }
    this.notify();
  }

  public async clearAll(): Promise<void> {
    for (const url of this.blobUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrlCache.clear();
    this.notes = [];
    safeWriteMetaToLocalStorage([]);
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([NOTES_STORE, BLOBS_STORE], 'readwrite');
        tx.objectStore(NOTES_STORE).clear();
        tx.objectStore(BLOBS_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore
    }
    this.notify();
  }
}

export const savedMessagesStore = new SavedMessagesStoreSingleton();
