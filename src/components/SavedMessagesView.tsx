import {
  ArrowLeft,
  Bookmark,
  Check,
  Copy,
  Download,
  FileText,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Search,
  Send,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SavedNote } from '../core/savedMessagesStore';
import { saveFileLocally } from '../core/tauriBridge';
import type { SavedMessagesFilter, UseSavedMessagesResult } from '../hooks/useSavedMessages';
import { useTranslation } from '../hooks/useTranslation';
import { mediaManager } from '../services/mediaManager';
import { formatBytes, formatDuration, formatTime } from '../utils/format';

interface SavedMessagesViewProps {
  saved: UseSavedMessagesResult;
  audioOutputId: string;
  compactMessages: boolean;
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onBackMobile: () => void;
}

interface SavedAttachmentPreviewProps {
  note: SavedNote;
  audioOutputId: string;
  getBlobUrl: (blobId: string) => Promise<string | null>;
  getBlob: (blobId: string) => Promise<Blob | null>;
}

function SavedAttachmentPreview({
  note,
  audioOutputId,
  getBlobUrl,
  getBlob,
}: SavedAttachmentPreviewProps) {
  const { t, locale } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const attachment = note.attachment;

  useEffect(() => {
    if (!attachment) return;
    let active = true;
    void getBlobUrl(attachment.blobId).then((resolved) => {
      if (active) setUrl(resolved);
    });
    return () => {
      active = false;
    };
  }, [attachment, getBlobUrl]);

  useEffect(() => {
    if (attachment?.kind === 'audio' && audioRef.current) {
      void mediaManager.applyAudioOutputSink(audioRef.current, audioOutputId);
    }
  }, [attachment?.kind, url, audioOutputId]);

  if (!attachment) return null;

  const handleDownload = async () => {
    const blob = await getBlob(attachment.blobId);
    if (blob) {
      await saveFileLocally(blob, attachment.name);
    }
  };

  if (attachment.kind === 'image') {
    return (
      <div className="space-y-2">
        {url ? (
          <img
            src={url}
            alt={attachment.name}
            referrerPolicy="no-referrer"
            className="max-h-72 max-w-full rounded-xl object-contain bg-[var(--bg-primary)] border border-[var(--border-color)]"
          />
        ) : (
          <div className="h-32 w-48 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] flex items-center justify-center text-xs text-[var(--text-muted)]">
            {t('saved.loadingImage')}
          </div>
        )}
        <div className="flex items-center justify-between gap-3 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
          <span className="truncate">{attachment.name}</span>
          <button
            type="button"
            onClick={() => void handleDownload()}
            className="btn-tactile inline-flex items-center gap-1 text-[var(--text-primary)] hover:underline shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>{formatBytes(attachment.size, locale)}</span>
          </button>
        </div>
      </div>
    );
  }

  if (attachment.kind === 'audio') {
    return (
      <div className="space-y-2 min-w-[240px]">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[var(--text-primary)] truncate">{attachment.name}</span>
          {attachment.durationSec ? (
            <span className="font-mono tabular-nums text-[11px] text-[var(--text-muted)] shrink-0">
              {formatDuration(attachment.durationSec)}
            </span>
          ) : null}
        </div>
        {url ? (
          <audio ref={audioRef} controls src={url} className="w-full h-9" />
        ) : (
          <div className="h-9 rounded-lg bg-[var(--bg-elevated)] flex items-center px-3 text-xs text-[var(--text-muted)]">
            {t('saved.loadingAudio')}
          </div>
        )}
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
          <span>{formatBytes(attachment.size, locale)}</span>
          <button
            type="button"
            onClick={() => void handleDownload()}
            className="btn-tactile inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Download className="w-3 h-3" />
            <span>{t('saved.download')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 min-w-[220px]">
      <div className="w-10 h-10 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] flex items-center justify-center shrink-0">
        <FileText className="w-4 h-4 text-[var(--text-secondary)]" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-[var(--text-primary)] truncate">
          {attachment.name}
        </div>
        <div className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] mt-0.5">
          {formatBytes(attachment.size, locale)}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void handleDownload()}
        className="btn-tactile h-9 w-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-color)] hover:bg-[var(--bg-primary)] text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
        title={t('saved.saveFileTip')}
        aria-label={t('saved.saveFileAria')}
      >
        <Download className="w-4 h-4" />
      </button>
    </div>
  );
}

export function SavedMessagesView({
  saved,
  audioOutputId,
  compactMessages,
  isSidebarCollapsed,
  onToggleSidebar,
  onBackMobile,
}: SavedMessagesViewProps) {
  const { t, locale } = useTranslation();
  const [composerText, setComposerText] = useState('');
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const filterTabs: Array<{ id: SavedMessagesFilter; label: string }> = [
    { id: 'all', label: t('saved.filterAll') },
    { id: 'media', label: t('saved.filterMedia') },
    { id: 'files', label: t('saved.filterFiles') },
  ];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [saved.filteredNotes.length]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = composerText.trim();
    if (!text) return;
    setComposerText('');
    await saved.addTextNote(text);
  };

  const handleCopy = async (noteId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNoteId(noteId);
      window.setTimeout(() => setCopiedNoteId(null), 1500);
    } catch {
      // Ignore clipboard error
    }
  };

  return (
    <div
      className="flex-1 flex flex-col min-w-0 bg-[var(--bg-primary)] overflow-hidden relative"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void saved.addFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Header */}
      <header className="h-16 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-[var(--border-color)] bg-[var(--bg-primary)] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="btn-tactile md:hidden h-10 w-10 -ml-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
            aria-label={t('saved.backToChatsAria')}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onToggleSidebar}
            className="btn-tactile hidden md:inline-flex h-10 w-10 -ml-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] items-center justify-center shrink-0"
            title={
              isSidebarCollapsed
                ? t('chat.expandSidebarTip')
                : t('chat.collapseSidebarTip')
            }
            aria-label={
              isSidebarCollapsed
                ? t('chat.expandSidebarAria')
                : t('chat.collapseSidebarAria')
            }
            aria-expanded={!isSidebarCollapsed}
          >
            {isSidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>

          <div className="w-9 h-9 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
            <Bookmark className="w-4 h-4" />
          </div>

          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {t('saved.title')}
            </h2>
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] truncate">
              <span className="truncate">{t('saved.subtitle')}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums shrink-0">{saved.notes.length}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
            {filterTabs.map((tab) => {
              const active = saved.filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => saved.setFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className={`btn-tactile h-10 w-10 rounded-xl inline-flex items-center justify-center shrink-0 transition-colors ${
              searchOpen || saved.searchQuery
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]'
            }`}
            title={t('saved.searchTip')}
            aria-label={t('saved.searchAria')}
          >
            <Search className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Mobile filter bar + collapsible search input */}
      <div className="px-4 sm:px-6 py-2 border-b border-[var(--border-color)] bg-[var(--bg-primary)] flex flex-col gap-2 sm:empty:hidden empty:hidden">
        <div className="flex sm:hidden items-center gap-1 p-1 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
          {filterTabs.map((tab) => {
            const active = saved.filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => saved.setFilter(tab.id)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {(searchOpen || saved.searchQuery) && (
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={saved.searchQuery}
              onChange={(e) => saved.setSearchQuery(e.target.value)}
              placeholder={t('saved.searchPlaceholder')}
              className="w-full h-9 pl-9 pr-9 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            {saved.searchQuery && (
              <button
                type="button"
                onClick={() => saved.setSearchQuery('')}
                className="absolute right-2 h-6 w-6 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center justify-center"
                aria-label={t('saved.clearSearchAria')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Notes Feed */}
      <div
        className={`flex-1 overflow-y-auto px-4 sm:px-6 py-5 ${
          compactMessages ? 'space-y-2' : 'space-y-3.5'
        }`}
      >
        {saved.filteredNotes.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-12 space-y-2">
            <Bookmark className="w-6 h-6 text-[var(--text-muted)]" />
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {saved.notes.length === 0 ? t('saved.emptyTitle') : t('saved.notFoundTitle')}
            </p>
            <p className="text-xs text-[var(--text-muted)] max-w-xs leading-relaxed">
              {saved.notes.length === 0 ? t('saved.emptyDesc') : t('saved.notFoundDesc')}
            </p>
          </div>
        ) : (
          saved.filteredNotes.map((note) => (
            <motion.div
              key={note.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="flex flex-col items-end group"
            >
              <div
                className={`max-w-[90%] sm:max-w-[74%] rounded-2xl px-4 ${
                  compactMessages ? 'py-2' : 'py-3'
                } bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-primary)] space-y-2`}
              >
                {note.sourceLabel && (
                  <div className="text-[11px] font-medium text-[var(--accent-color)]">
                    {note.sourceLabel}
                  </div>
                )}

                {note.attachment && (
                  <SavedAttachmentPreview
                    note={note}
                    audioOutputId={audioOutputId}
                    getBlobUrl={saved.getBlobUrl}
                    getBlob={saved.getBlob}
                  />
                )}

                {note.text && (
                  <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                    {note.text}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 mt-1 px-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                <span>{formatTime(note.createdAt, locale)}</span>
                {note.text && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(note.id, note.text)}
                    className="opacity-70 hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-opacity"
                    title={t('saved.copyTextTip')}
                  >
                    {copiedNoteId === note.id ? (
                      <Check className="w-3 h-3 text-[#22C55E]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void saved.deleteNote(note.id)}
                  className="opacity-70 hover:opacity-100 text-[var(--text-secondary)] hover:text-[#EF4444] inline-flex items-center transition-opacity"
                  title={t('saved.deleteNoteTip')}
                  aria-label={t('saved.deleteNoteAria')}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </motion.div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Drag & drop overlay */}
      {dragging && (
        <div className="absolute inset-0 z-20 bg-[var(--bg-primary)]/90 border-2 border-dashed border-[var(--accent-color)] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="text-sm font-medium text-[var(--text-primary)] px-4 text-center">
            {t('saved.dropOverlay')}
          </div>
        </div>
      )}

      {/* Recording error */}
      {saved.recordingError && (
        <div className="px-4 sm:px-6 py-2 bg-[#DC2626]/10 border-t border-[#DC2626]/25 flex items-center justify-between text-xs text-[#EF4444]">
          <span>{saved.recordingError}</span>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => void handleSend(e)}
        className="px-4 sm:px-6 py-3.5 border-t border-[var(--border-color)] bg-[var(--bg-primary)] shrink-0"
      >
        {saved.isRecording ? (
          <div className="flex items-center justify-between gap-3 h-11 px-4 rounded-full bg-[var(--bg-secondary)] border border-[#EF4444]/40">
            <div className="flex items-center gap-2.5 text-xs font-medium text-[var(--text-primary)] min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] shrink-0" />
              <span className="truncate">{t('saved.recordingVoice')}</span>
              <span className="font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                {formatDuration(saved.recordingSec)}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={saved.cancelVoiceRecording}
                className="btn-tactile h-8 px-3 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void saved.stopVoiceRecordingAndSave()}
                className="btn-tactile h-8 px-3.5 rounded-lg bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{t('common.save')}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void saved.addFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="btn-tactile h-11 w-11 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
              title={t('saved.attachTip')}
              aria-label={t('saved.attachAria')}
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void saved.startVoiceRecording()}
              className="btn-tactile h-11 w-11 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] inline-flex items-center justify-center shrink-0"
              title={t('saved.recordVoiceTip')}
              aria-label={t('saved.recordVoiceAria')}
            >
              <Mic className="w-4 h-4" />
            </button>

            <input
              type="text"
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
              placeholder={t('saved.composerPlaceholder')}
              className="flex-1 min-w-0 h-11 px-4 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />

            <button
              type="submit"
              disabled={!composerText.trim()}
              className="btn-tactile h-11 px-4 rounded-full bg-[var(--accent-color)] hover:opacity-90 disabled:opacity-30 text-[var(--accent-fg)] font-semibold text-xs inline-flex items-center gap-2 shrink-0 whitespace-nowrap"
              aria-label={t('saved.saveNoteAria')}
            >
              <Send className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">{t('common.save')}</span>
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
