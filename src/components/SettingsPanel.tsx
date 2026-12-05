import {
  ArrowLeft,
  AtSign,
  Camera,
  Check,
  Copy,
  Download,
  Loader2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { LOCALE_META, SUPPORTED_LOCALES } from '../core/localeStore';
import {
  compressProfileAvatar,
  normalizeUsernameInput,
  PROFILE_BIO_MAX,
  PROFILE_NICKNAME_MAX,
  PROFILE_USERNAME_MAX,
} from '../core/profileManager';
import { mergeStunServers } from '../core/iceConfig';
import { DEFAULT_NETWORK_SETTINGS, getStorageSummary } from '../core/storage';
import { canUseWebDisplayMedia, detectRuntimePlatform } from '../core/tauriBridge';
import {
  THEME_PRESETS,
  type CustomThemeColors,
  type ThemePreset,
  type ThemeState,
} from '../core/themeStore';
import { isWebRtcSupported } from '../core/webrtcSession';
import { useTranslation } from '../hooks/useTranslation';
import type { MediaPreferences } from '../services/mediaManager';
import { soundEffects } from '../services/soundEffects';
import type {
  CallState,
  LocalIdentity,
  NetworkSettings,
  PeerContact,
  SettingsSubSection,
  StorageSummary,
} from '../types/messenger';
import { formatBytes } from '../utils/format';
import { MediaSettingsContent } from './MediaSettingsContent';
import { PeerAvatar } from './PeerAvatar';
import { SoundSettingsContent } from './SoundSettingsContent';

interface SettingsPanelProps {
  section: SettingsSubSection;
  onCloseDesktop: () => void;
  onBackMobile: () => void;
  identity: LocalIdentity;
  activePeer: PeerContact | null;
  settings: NetworkSettings;
  themeState: ThemeState;
  onSelectThemePreset: (preset: ThemePreset) => void;
  onUpdateCustomColor: (key: keyof CustomThemeColors, value: string) => void;
  onResetTheme: () => void;
  onUpdateProfile: (patch: {
    alias: string;
    username?: string;
    bio: string;
    avatarDataUrl: string | null;
  }) => Promise<void>;
  onSaveSettings: (next: NetworkSettings) => Promise<void>;
  onExportBackup: () => Promise<void>;
  onClearAllData: () => Promise<void>;
  callState: CallState;
  localStream: MediaStream | null;
  onHotSwitchAudio: (prefs: MediaPreferences) => Promise<void>;
  onHotSwitchVideo: (prefs: MediaPreferences) => Promise<void>;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

const COLOR_PICKER_FIELDS: {
  key: Exclude<keyof CustomThemeColors, 'bgElevated'>;
}[] = [
  { key: 'accentColor' },
  { key: 'bgPrimary' },
  { key: 'bgSecondary' },
  { key: 'textPrimary' },
  { key: 'borderColor' },
];

export function SettingsPanel({
  section,
  onCloseDesktop,
  onBackMobile,
  identity,
  activePeer,
  settings,
  themeState,
  onSelectThemePreset,
  onUpdateCustomColor,
  onResetTheme,
  onUpdateProfile,
  onSaveSettings,
  onExportBackup,
  onClearAllData,
  callState,
  localStream,
  onHotSwitchAudio,
  onHotSwitchVideo,
  isSidebarCollapsed = false,
  onToggleSidebar,
}: SettingsPanelProps) {
  const { t, locale, setLocale } = useTranslation();

  const SECTION_TITLES: Record<SettingsSubSection, string> = {
    profile: t('settings.nav.profile'),
    media: t('settings.nav.media'),
    privacy: t('settings.nav.privacy'),
    notifications: t('settings.nav.notifications'),
    storage: t('settings.nav.storageMiddle'),
    appearance: t('settings.nav.appearanceMiddle'),
    language: t('settings.nav.language'),
    help: t('settings.nav.help'),
    about: t('settings.nav.aboutMiddle'),
  };

  const [alias, setAlias] = useState(identity.alias);
  const [username, setUsername] = useState(identity.username || '');
  const [bio, setBio] = useState(identity.bio || '');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(identity.avatarDataUrl);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);

  const [stunText, setStunText] = useState(settings.stunServers.join('\n'));
  const [relaysText, setRelaysText] = useState(settings.nostrRelays.join('\n'));
  const [turnEnabled, setTurnEnabled] = useState(settings.turnServer.enabled);
  const [turnUrls, setTurnUrls] = useState(settings.turnServer.urls);
  const [turnUser, setTurnUser] = useState(settings.turnServer.username);
  const [turnCred, setTurnCred] = useState(settings.turnServer.credential);
  const [networkSaved, setNetworkSaved] = useState(false);

  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notifHint, setNotifHint] = useState<string | null>(null);

  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAlias(identity.alias);
    setUsername(identity.username || '');
    setBio(identity.bio || '');
    setAvatarPreview(identity.avatarDataUrl);
  }, [identity]);

  useEffect(() => {
    setStunText(settings.stunServers.join('\n'));
    setRelaysText(settings.nostrRelays.join('\n'));
    setTurnEnabled(settings.turnServer.enabled);
    setTurnUrls(settings.turnServer.urls);
    setTurnUser(settings.turnServer.username);
    setTurnCred(settings.turnServer.credential);
  }, [settings]);

  useEffect(() => {
    if (section === 'storage') {
      void getStorageSummary().then(setStorageSummary);
    }
  }, [section]);

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore clipboard restriction
    }
  };

  const handleAvatarUpload = async (file: File) => {
    setAvatarError(null);
    if (!file.type.startsWith('image/')) {
      setAvatarError(t('settings.profile.invalidImageType'));
      return;
    }
    try {
      const dataUrl = await compressProfileAvatar(file);
      setAvatarPreview(dataUrl);
      await onUpdateProfile({
        alias: (alias.trim() || identity.alias).slice(0, PROFILE_NICKNAME_MAX),
        bio: bio.slice(0, PROFILE_BIO_MAX),
        avatarDataUrl: dataUrl,
      });
      setProfileSaved(true);
      window.setTimeout(() => setProfileSaved(false), 1600);
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : t('settings.profile.photoProcessError'));
    }
  };

  const handleSaveProfile = async () => {
    if (profileSaving) return;
    setProfileError(null);
    setProfileSaving(true);
    try {
      await onUpdateProfile({
        alias: (alias.trim() || identity.alias).slice(0, PROFILE_NICKNAME_MAX),
        username: normalizeUsernameInput(username),
        bio: bio.slice(0, PROFILE_BIO_MAX),
        avatarDataUrl: avatarPreview,
      });
      setProfileSaved(true);
      window.setTimeout(() => setProfileSaved(false), 1600);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : t('profile.saveError'));
    } finally {
      setProfileSaving(false);
    }
  };

  const handleSaveNetwork = async () => {
    const stunServers = stunText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const nostrRelays = relaysText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    await onSaveSettings({
      ...settings,
      stunServers: mergeStunServers(stunServers),
      nostrRelays: nostrRelays.length > 0 ? nostrRelays : DEFAULT_NETWORK_SETTINGS.nostrRelays,
      turnServer: {
        enabled: turnEnabled,
        urls: turnUrls.trim(),
        username: turnUser.trim(),
        credential: turnCred.trim(),
      },
    });
    setNetworkSaved(true);
    window.setTimeout(() => setNetworkSaved(false), 1600);
  };

  const handleToggleDesktopNotifications = async () => {
    setNotifHint(null);
    if (settings.desktopNotifications) {
      await onSaveSettings({ ...settings, desktopNotifications: false });
      return;
    }
    if (typeof Notification === 'undefined') {
      setNotifHint(t('settings.notifications.notifUnsupported'));
      return;
    }
    if (Notification.permission === 'granted') {
      await onSaveSettings({ ...settings, desktopNotifications: true });
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      await onSaveSettings({ ...settings, desktopNotifications: true });
    } else {
      setNotifHint(t('settings.notifications.notifDeniedOs'));
    }
  };

  const tauriCommands = `# Windows (WebView2, native .exe / .msi)
npm run tauri build

# Android (init & build .apk)
npm run tauri android init
npm run tauri android build --apk`;

  const webRtcAvailable = isWebRtcSupported();
  const displayMediaAvailable = canUseWebDisplayMedia();
  const runtimePlatform = detectRuntimePlatform();

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-[var(--bg-primary)] overflow-hidden">
      {/* Header */}
      <header className="h-16 px-4 sm:px-8 flex items-center justify-between border-b border-[var(--border-color)] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="btn-tactile md:hidden h-10 w-10 -ml-2 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0"
            aria-label={t('settings.backMobileAria')}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          {onToggleSidebar && (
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
                isSidebarCollapsed ? t('chat.expandSidebarAria') : t('chat.collapseSidebarAria')
              }
              aria-expanded={!isSidebarCollapsed}
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          )}
          <h1 className="font-display text-base font-semibold text-[var(--text-primary)] truncate">
            {SECTION_TITLES[section]}
          </h1>
        </div>

        <button
          type="button"
          onClick={onCloseDesktop}
          className="btn-tactile hidden md:inline-flex h-9 w-9 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] items-center justify-center transition-colors"
          aria-label={t('settings.closeDesktopAria')}
        >
          <X className="w-4 h-4" />
        </button>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-7">
        <AnimatePresence mode="wait">
          <motion.div
            key={section}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="max-w-lg mx-auto space-y-6"
          >
            {section === 'profile' && (
              <>
                {/* Avatar Block */}
                <div className="flex flex-col items-center text-center space-y-3">
                  <div className="relative">
                    <PeerAvatar name={alias || identity.alias} avatarDataUrl={avatarPreview} size="xl" />
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      className="btn-tactile w-8 h-8 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] border-2 border-[var(--bg-primary)] flex items-center justify-center absolute bottom-0 right-0 hover:opacity-90"
                      aria-label={t('settings.profile.uploadPhotoAria')}
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleAvatarUpload(file);
                      e.target.value = '';
                    }}
                  />

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      {t('settings.profile.changePhoto')}
                    </button>
                    {avatarPreview && (
                      <>
                        <span aria-hidden="true" className="text-[var(--border-color)]">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            setAvatarPreview(null);
                            await onUpdateProfile({
                              alias: (alias.trim() || identity.alias).slice(0, PROFILE_NICKNAME_MAX),
                              bio: bio.slice(0, PROFILE_BIO_MAX),
                              avatarDataUrl: null,
                            });
                          }}
                          className="text-xs font-medium text-[#EF4444] hover:underline"
                        >
                          {t('common.delete')}
                        </button>
                      </>
                    )}
                  </div>

                  {avatarError && <p className="text-xs text-[#EF4444]">{avatarError}</p>}
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t('settings.profile.photoSyncHint')}
                  </p>
                </div>

                {/* Editable Alias, @username & Bio */}
                <div className="space-y-4">
                  {profileError && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444]">
                      {profileError}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-[var(--text-secondary)]">
                        {t('settings.profile.nameShortLabel')}
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                        {alias.length}/{PROFILE_NICKNAME_MAX}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={alias}
                      onChange={(e) => setAlias(e.target.value.slice(0, PROFILE_NICKNAME_MAX))}
                      maxLength={PROFILE_NICKNAME_MAX}
                      placeholder={t('settings.profile.nodeNamePlaceholder')}
                      className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-[var(--text-secondary)]">
                        {t('profile.usernameLabel')}
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                        {username.length}/{PROFILE_USERNAME_MAX}
                      </span>
                    </div>
                    <div className="relative">
                      <AtSign className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={username}
                        maxLength={PROFILE_USERNAME_MAX}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        disabled={profileSaving}
                        onChange={(e) => {
                          setProfileError(null);
                          setUsername(normalizeUsernameInput(e.target.value));
                        }}
                        placeholder={t('profile.usernamePlaceholder')}
                        className="w-full h-11 pl-9 pr-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] disabled:opacity-60"
                      />
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t('profile.usernameHint')}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--text-secondary)]">
                      {t('settings.profile.aboutShortLabel')}
                    </label>
                    <textarea
                      rows={3}
                      maxLength={PROFILE_BIO_MAX}
                      value={bio}
                      onChange={(e) => setBio(e.target.value.slice(0, PROFILE_BIO_MAX))}
                      placeholder={t('settings.profile.bioNodePlaceholder')}
                      className="w-full p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none"
                    />
                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono tabular-nums gap-2">
                      <span className="truncate">{t('settings.profile.syncOnConnect')}</span>
                      <span className="shrink-0">
                        {t('profile.remainingChars', { count: PROFILE_BIO_MAX - bio.length })}
                      </span>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={profileSaving}
                      onClick={() => void handleSaveProfile()}
                      className="btn-tactile h-10 px-5 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 disabled:opacity-60 inline-flex items-center gap-2"
                    >
                      {profileSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : profileSaved ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : null}
                      <span>
                        {profileSaving
                          ? normalizeUsernameInput(username)
                            ? t('profile.usernameChecking')
                            : t('common.saving')
                          : profileSaved
                          ? t('common.saved')
                          : t('settings.profile.saveProfileBtn')}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Real P2P Node Credentials */}
                <div className="pt-5 border-t border-[var(--border-color)] space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-[var(--text-secondary)]">
                        {t('settings.profile.publicKeyIdLabel')}
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleCopy('node-id', identity.fingerprint)}
                        className="btn-tactile inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors shrink-0"
                      >
                        {copiedId === 'node-id' ? (
                          <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === 'node-id' ? t('common.copied') : t('common.copy')}</span>
                      </button>
                    </div>
                    <div className="h-11 px-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] flex items-center justify-between gap-2">
                      <span className="font-mono text-sm text-[var(--text-primary)] tracking-wider truncate">
                        {identity.fingerprint}
                      </span>
                      <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0">
                        ECDH P-256
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.profile.privateKeyLocalNote')}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-[var(--text-secondary)]">
                        {t('settings.profile.safetyNumber6Label')}
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleCopy('sas', identity.shortSafetyCode)}
                        className="btn-tactile inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors shrink-0"
                      >
                        {copiedId === 'sas' ? (
                          <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === 'sas' ? t('common.copied') : t('common.copy')}</span>
                      </button>
                    </div>
                    <div className="h-12 px-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] flex items-center justify-between gap-2">
                      <span className="font-mono text-base font-semibold tracking-[0.2em] tabular-nums text-[var(--text-primary)]">
                        {identity.shortSafetyCode}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-[#22C55E] shrink-0">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>{t('settings.profile.e2eeActiveBadge')}</span>
                      </span>
                    </div>
                    {activePeer?.safetyNumber && (
                      <p className="text-[11px] text-[var(--text-muted)] font-mono tabular-nums break-all">
                        {t('settings.profile.sessionSafetyWith', {
                          name: activePeer.name,
                          number: activePeer.safetyNumber,
                        })}
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}

            {section === 'media' && (
              <MediaSettingsContent
                active={section === 'media'}
                callActive={callState.active}
                callAudioEnabled={callState.audioEnabled}
                callScreenSharing={callState.screenSharing}
                activeCallLocalStream={localStream}
                onHotSwitchAudio={onHotSwitchAudio}
                onHotSwitchVideo={onHotSwitchVideo}
              />
            )}

            {section === 'privacy' && (
              <div className="space-y-5">
                <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-1.5">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {t('settings.privacy.e2eeArchTitle')}
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {t('settings.privacy.e2eeArchDesc')}
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[var(--text-primary)]">
                    {t('settings.privacy.publicStunLinesLabel')}
                  </label>
                  <textarea
                    rows={3}
                    value={stunText}
                    onChange={(e) => setStunText(e.target.value)}
                    className="w-full p-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] resize-none"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[var(--text-primary)]">
                    {t('settings.privacy.publicNostrLinesLabel')}
                  </label>
                  <textarea
                    rows={4}
                    value={relaysText}
                    onChange={(e) => setRelaysText(e.target.value)}
                    className="w-full p-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)] resize-none"
                  />
                </div>

                <div className="pt-4 border-t border-[var(--border-color)] space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        {t('settings.privacy.customTurnTitle')}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        {t('settings.privacy.customTurnDesc')}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={turnEnabled}
                      onClick={() => setTurnEnabled((v) => !v)}
                      className={`btn-tactile w-11 h-6 rounded-full transition-colors relative shrink-0 ${
                        turnEnabled
                          ? 'bg-[#22C55E]'
                          : 'bg-[var(--bg-elevated)] border border-[var(--border-color)]'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                          turnEnabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>

                  <AnimatePresence>
                    {turnEnabled && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.18 }}
                        className="overflow-hidden"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div className="sm:col-span-2 space-y-1">
                            <label className="block text-xs text-[var(--text-muted)]">TURN URI</label>
                            <input
                              type="text"
                              value={turnUrls}
                              onChange={(e) => setTurnUrls(e.target.value)}
                              placeholder="turn:global.relay.metered.ca:80?transport=tcp"
                              className="w-full h-10 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="block text-xs text-[var(--text-muted)]">
                              {t('settings.privacy.turnUserLabel')}
                            </label>
                            <input
                              type="text"
                              value={turnUser}
                              onChange={(e) => setTurnUser(e.target.value)}
                              className="w-full h-10 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="block text-xs text-[var(--text-muted)]">
                              {t('settings.privacy.turnPassLabel')}
                            </label>
                            <input
                              type="password"
                              value={turnCred}
                              onChange={(e) => setTurnCred(e.target.value)}
                              className="w-full h-10 px-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs font-mono text-[var(--text-primary)]"
                            />
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                    {t('settings.privacy.fallbackTurnNote')}
                  </p>
                </div>

                <div className="flex items-center justify-between pt-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setStunText(DEFAULT_NETWORK_SETTINGS.stunServers.join('\n'));
                      setRelaysText(DEFAULT_NETWORK_SETTINGS.nostrRelays.join('\n'));
                    }}
                    className="btn-tactile text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {t('settings.privacy.resetServersBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveNetwork()}
                    className="btn-tactile h-10 px-5 rounded-xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-semibold hover:opacity-90 inline-flex items-center gap-2 shrink-0"
                  >
                    {networkSaved ? <Check className="w-3.5 h-3.5" /> : null}
                    <span>
                      {networkSaved ? t('common.saved') : t('settings.privacy.saveNetworkShort')}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {section === 'notifications' && (
              <SoundSettingsContent
                soundEnabled={settings.soundEnabled}
                desktopNotifications={settings.desktopNotifications}
                notifHint={notifHint}
                onToggleSoundEnabled={() => {
                  const nextEnabled = !settings.soundEnabled;
                  soundEffects.setEnabled(nextEnabled);
                  void onSaveSettings({ ...settings, soundEnabled: nextEnabled });
                }}
                onToggleDesktopNotifications={() => void handleToggleDesktopNotifications()}
              />
            )}

            {section === 'storage' && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
                    <div className="text-xs text-[var(--text-muted)]">
                      {t('settings.storage.contactsLabel')}
                    </div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--text-primary)] mt-1">
                      {storageSummary ? storageSummary.contactsCount : '—'}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
                    <div className="text-xs text-[var(--text-muted)]">
                      {t('settings.storage.messagesIdbLabel')}
                    </div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--text-primary)] mt-1">
                      {storageSummary ? storageSummary.messagesCount : '—'}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
                    <div className="text-xs text-[var(--text-muted)]">
                      {t('settings.storage.outboxOfflineLabel')}
                    </div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--text-primary)] mt-1">
                      {storageSummary ? storageSummary.queuedCount : '—'}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)]">
                    <div className="text-xs text-[var(--text-muted)]">
                      {t('settings.storage.localVolumeLabel')}
                    </div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--text-primary)] mt-1">
                      {storageSummary ? formatBytes(storageSummary.estimatedBytes, locale) : '—'}
                    </div>
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <button
                    type="button"
                    onClick={() => void onExportBackup()}
                    className="btn-tactile w-full h-11 px-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span className="truncate">{t('settings.storage.exportHistoryBtn')}</span>
                  </button>

                  {!confirmWipe ? (
                    <button
                      type="button"
                      onClick={() => setConfirmWipe(true)}
                      className="btn-tactile w-full h-11 px-4 rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 hover:bg-[#DC2626]/20 text-xs font-medium text-[#EF4444] inline-flex items-center justify-center gap-2"
                    >
                      <Trash2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{t('settings.storage.wipeAndRegenBtn')}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          setConfirmWipe(false);
                          await onClearAllData();
                          setStorageSummary(await getStorageSummary());
                        }}
                        className="btn-tactile flex-1 h-11 px-4 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-xs font-semibold text-white truncate"
                      >
                        {t('settings.storage.confirmFullWipeBtn')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmWipe(false)}
                        className="btn-tactile h-11 px-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs text-[var(--text-secondary)]"
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {section === 'appearance' && (
              <div className="space-y-6">
                {/* 5 Ready-Made Presets */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
                      <Palette className="w-3.5 h-3.5" />
                      <span>{t('settings.appearance.readyPresetsLabel')}</span>
                    </div>
                    {themeState.presetId === 'custom' && (
                      <span className="text-[11px] font-mono text-[var(--accent-color)]">
                        {t('settings.appearance.customPaletteBadge')}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {THEME_PRESETS.map((preset) => {
                      const isActive = themeState.presetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onSelectThemePreset(preset)}
                          className={`btn-tactile p-3.5 rounded-xl border text-left transition-all space-y-2.5 ${
                            isActive
                              ? 'border-[var(--accent-color)] bg-[var(--bg-elevated)]'
                              : 'border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-elevated)]/70'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="w-5 h-5 rounded-md border"
                                style={{
                                  backgroundColor: preset.colors.bgPrimary,
                                  borderColor: preset.colors.borderColor,
                                }}
                              />
                              <span
                                className="w-5 h-5 rounded-md border"
                                style={{
                                  backgroundColor: preset.colors.bgSecondary,
                                  borderColor: preset.colors.borderColor,
                                }}
                              />
                              <span
                                className="w-5 h-5 rounded-md border"
                                style={{
                                  backgroundColor: preset.colors.accentColor,
                                  borderColor: preset.colors.borderColor,
                                }}
                              />
                            </div>
                            {isActive && (
                              <span className="w-5 h-5 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
                                <Check className="w-3 h-3" />
                              </span>
                            )}
                          </div>
                          <div>
                            <div className="text-sm font-medium text-[var(--text-primary)]">
                              {t(`settings.appearance.presets.${preset.id}.name`)}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {t(`settings.appearance.presets.${preset.id}.subtitle`)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Mini Preview */}
                <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] space-y-2.5">
                  <div className="text-[11px] font-medium text-[var(--text-muted)]">
                    {t('settings.appearance.livePreviewTitle')}
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-color)] space-y-2">
                    <div className="flex justify-start">
                      <div className="px-3 py-1.5 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] text-xs text-[var(--text-primary)]">
                        {t('settings.appearance.previewMsg1')}
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <div className="px-3 py-1.5 rounded-2xl bg-[var(--accent-color)] text-[var(--accent-fg)] text-xs font-medium">
                        {t('settings.appearance.previewMsg2')}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Manual Color Pickers */}
                <div className="space-y-2.5 pt-2 border-t border-[var(--border-color)]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[var(--text-secondary)]">
                      {t('settings.appearance.manualColorsTitle')}
                    </div>
                    <button
                      type="button"
                      onClick={onResetTheme}
                      className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-color)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{t('settings.appearance.resetDefaultBtn')}</span>
                    </button>
                  </div>

                  <div className="divide-y divide-[var(--border-color)] rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] overflow-hidden">
                    {COLOR_PICKER_FIELDS.map((field) => {
                      const currentHex = themeState.colors[field.key];
                      const fieldLabel = t(`settings.appearance.colorFields.${field.key}.label`);
                      const fieldHint = t(`settings.appearance.colorFields.${field.key}.hint`);
                      return (
                        <label
                          key={field.key}
                          className="px-4 py-3 flex items-center justify-between gap-4 cursor-pointer hover:bg-[var(--bg-elevated)]/60 transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--text-primary)]">
                              {fieldLabel}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                              {fieldHint}
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="text-xs font-mono uppercase tabular-nums text-[var(--text-secondary)]">
                              {currentHex}
                            </span>
                            <span
                              className="relative w-8 h-8 rounded-lg border border-[var(--border-color)] overflow-hidden shrink-0 shadow-xs"
                              style={{ backgroundColor: currentHex }}
                            >
                              <input
                                type="color"
                                value={currentHex}
                                onChange={(e) => onUpdateCustomColor(field.key, e.target.value)}
                                aria-label={fieldLabel}
                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                              />
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {t('settings.appearance.themePersistenceNote')}
                  </p>
                </div>

                {/* Compact Messages Switch */}
                <div className="p-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-[var(--text-primary)]">
                      {t('settings.appearance.compactFeedTitle')}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      {t('settings.appearance.compactFeedDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.compactMessages}
                    onClick={() =>
                      void onSaveSettings({
                        ...settings,
                        compactMessages: !settings.compactMessages,
                      })
                    }
                    className={`btn-tactile w-11 h-6 rounded-full transition-colors relative shrink-0 ${
                      settings.compactMessages
                        ? 'bg-[#22C55E]'
                        : 'bg-[var(--bg-elevated)] border border-[var(--border-color)]'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform absolute top-1 ${
                        settings.compactMessages ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            )}

            {section === 'language' && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-[var(--text-secondary)]">
                    {t('settings.language.cardTitle')}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                    {t('settings.language.description')}
                  </p>
                </div>

                <div className="space-y-2">
                  {SUPPORTED_LOCALES.map((code) => {
                    const meta = LOCALE_META[code];
                    const isActive = locale === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => {
                          setLocale(code);
                          void onSaveSettings({ ...settings, language: code });
                        }}
                        aria-pressed={isActive}
                        className={`btn-tactile w-full p-4 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors ${
                          isActive
                            ? 'bg-[var(--bg-elevated)] border-[var(--accent-color)]'
                            : 'bg-[var(--bg-secondary)] border-[var(--border-color)] hover:bg-[var(--bg-elevated)]/60'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`w-9 h-9 rounded-lg border font-mono text-xs font-semibold flex items-center justify-center shrink-0 ${
                              isActive
                                ? 'bg-[var(--accent-color)] text-[var(--accent-fg)] border-transparent'
                                : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] border-[var(--border-color)]'
                            }`}
                          >
                            {meta.shortCode}
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                              {meta.label}
                            </div>
                            <div className="text-xs text-[var(--text-muted)] font-mono">
                              {meta.intl}
                            </div>
                          </div>
                        </div>

                        {isActive && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent-color)]/15 text-[var(--accent-color)] text-xs font-medium shrink-0">
                            <Check className="w-3.5 h-3.5" />
                            <span>{t('settings.language.activeBadge')}</span>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {t('settings.language.autoDetectNote')}
                </p>
              </div>
            )}

            {section === 'help' && (
              <div className="space-y-5 text-xs text-[var(--text-secondary)] leading-relaxed">
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    {t('settings.help.directP2pGuideTitle')}
                  </h2>
                  <p>{t('settings.help.directP2pGuideDesc')}</p>
                </div>

                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    {t('settings.help.tauriBuildTitle')}
                  </h2>
                  <p>
                    {t('settings.help.tauriBuildDescPrefix')}{' '}
                    <code className="font-mono text-[var(--text-primary)]">src-tauri/</code>
                    {t('settings.help.tauriBuildDescMid1')}{' '}
                    <code className="font-mono text-[var(--text-primary)]">
                      ScreenCapturePlugin.kt
                    </code>{' '}
                    {t('settings.help.tauriBuildDescMid2')}{' '}
                    <code className="font-mono text-[var(--text-primary)]">MediaProjection</code>.
                  </p>
                  <div className="relative">
                    <pre className="p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-color)] font-mono text-[11px] text-[var(--text-primary)] overflow-x-auto">
                      {tauriCommands}
                    </pre>
                    <button
                      type="button"
                      onClick={() => void handleCopy('tauri-cmds', tauriCommands)}
                      className="btn-tactile absolute top-2.5 right-2.5 px-2 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-color)] text-[11px] text-[var(--text-primary)] inline-flex items-center gap-1"
                    >
                      {copiedId === 'tauri-cmds' ? (
                        <Check className="w-3 h-3 text-[#22C55E]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>
                        {copiedId === 'tauri-cmds' ? t('common.ok') : t('common.copy')}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {section === 'about' && (
              <div className="space-y-5">
                <div className="py-4 text-center space-y-1.5">
                  <div className="font-display text-2xl font-semibold tracking-[0.35em] text-[var(--text-primary)]">
                    VOID
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    {t('settings.about.tagline')}
                  </p>
                </div>

                <dl className="divide-y divide-[var(--border-color)] border border-[var(--border-color)] rounded-xl overflow-hidden text-xs">
                  <div className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--bg-secondary)]">
                    <dt className="text-[var(--text-muted)]">{t('settings.about.runtimeLabel')}</dt>
                    <dd className="font-mono text-[var(--text-primary)] text-right">{runtimePlatform}</dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--bg-secondary)]">
                    <dt className="text-[var(--text-muted)]">WebRTC (RTCPeerConnection)</dt>
                    <dd className={`font-mono text-right ${webRtcAvailable ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {webRtcAvailable
                        ? t('settings.about.webrtcAvailable')
                        : t('settings.about.webrtcDisabledBrowser')}
                    </dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--bg-secondary)]">
                    <dt className="text-[var(--text-muted)]">
                      {t('settings.about.screenCaptureLabel')}
                    </dt>
                    <dd className="font-mono text-[var(--text-primary)] text-right">
                      {displayMediaAvailable
                        ? 'Web API'
                        : t('settings.about.kotlinMediaProjRequired')}
                    </dd>
                  </div>
                  <div className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--bg-secondary)]">
                    <dt className="text-[var(--text-muted)]">{t('settings.about.encryptionLabel')}</dt>
                    <dd className="font-mono text-[var(--text-primary)] text-right">
                      DTLS-SRTP + ECDH P-256 + AES-256-GCM
                    </dd>
                  </div>
                </dl>

                {!webRtcAvailable && (
                  <div className="p-3.5 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/30 text-xs text-[#EF4444] leading-relaxed">
                    {t('settings.about.webrtcDisabledHint')}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
