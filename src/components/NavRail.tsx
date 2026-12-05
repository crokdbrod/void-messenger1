import {
  Check,
  ChevronDown,
  MessageSquare,
  Palette,
  Plus,
  Settings,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { THEME_PRESETS, type ThemePreset, type ThemeState } from '../core/themeStore';
import { useTranslation } from '../hooks/useTranslation';
import type {
  ConnectionStatus,
  GroupCallPeerState,
  MainNavSection,
  RoomEntity,
  UserProfile,
} from '../types/messenger';
import { PeerAvatar } from './PeerAvatar';

interface NavRailProps {
  activeSection: MainNavSection;
  onSelectSection: (section: MainNavSection) => void;
  totalUnread: number;
  themeState: ThemeState;
  onSelectPreset: (preset: ThemePreset) => void;
  onOpenAppearanceSettings: () => void;
  connectionStatus: ConnectionStatus;
  nostrActive: boolean;
  onOpenConnect: () => void;
  ownProfile: UserProfile | null;
  onOpenProfileEditor: () => void;
  servers?: RoomEntity[];
  selectedServerId?: string | null;
  activeCallPeersByRoom?: Record<string, GroupCallPeerState[]>;
  onSelectServer?: (serverId: string) => void;
  onOpenCreateJoinRoom?: () => void;
  hideMobileBar?: boolean;
}

export function NavRail({
  activeSection,
  onSelectSection,
  totalUnread,
  themeState,
  onSelectPreset,
  onOpenAppearanceSettings,
  connectionStatus,
  nostrActive,
  onOpenConnect,
  ownProfile,
  onOpenProfileEditor,
  servers = [],
  selectedServerId = null,
  activeCallPeersByRoom = {},
  onSelectServer,
  onOpenCreateJoinRoom,
  hideMobileBar = false,
}: NavRailProps) {
  const { t } = useTranslation();
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [themeMenuOpen]);

  const isSearching =
    nostrActive ||
    connectionStatus === 'connecting' ||
    connectionStatus === 'gathering' ||
    connectionStatus === 'signaling';

  const nodeStatus =
    connectionStatus === 'connected'
      ? {
          label: t('common.online'),
          dotClass: 'bg-[#22C55E] text-[#22C55E] status-dot-connected',
          textClass: 'text-[#22C55E]',
        }
      : isSearching
      ? {
          label: nostrActive ? t('nav.nostrActive') : t('nav.connectingShort'),
          dotClass: 'bg-[#F59E0B] text-[#F59E0B] status-dot-searching',
          textClass: 'text-[#F59E0B]',
        }
      : {
          label: t('common.offline'),
          dotClass: 'bg-[var(--text-muted)]',
          textClass: 'text-[var(--text-secondary)]',
        };

  return (
    <>
      {/* Desktop Left Navigation Rail */}
      <nav
        aria-label={t('nav.mainNavAria')}
        className="hidden md:flex flex-col w-[76px] lg:w-[158px] shrink-0 bg-[var(--bg-primary)] border-r border-[var(--border-color)] select-none relative z-20"
      >
        {/* Brand Wordmark */}
        <div className="h-16 px-4 flex items-center justify-center lg:justify-start shrink-0">
          <span className="font-display font-semibold text-sm tracking-[0.28em] text-[var(--text-primary)] whitespace-nowrap">
            VOID
          </span>
        </div>

        {/* Navigation Items */}
        <div className="flex-1 px-2.5 py-2 space-y-1 overflow-y-auto">
          <button
            type="button"
            onClick={() => onSelectSection('chats')}
            className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center justify-center lg:justify-start gap-3 text-sm font-medium relative whitespace-nowrap min-w-0 ${
              activeSection === 'chats'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
            }`}
            title={t('nav.chats')}
          >
            <MessageSquare className="w-[18px] h-[18px] shrink-0" />
            <span className="hidden lg:inline truncate">{t('nav.chats')}</span>
            {totalUnread > 0 && (
              <span className="lg:ml-auto absolute top-1.5 right-1.5 lg:static min-w-[20px] h-5 px-1.5 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] text-[11px] font-semibold font-mono tabular-nums flex items-center justify-center shrink-0">
                {totalUnread > 99 ? '99+' : totalUnread}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectSection('contacts')}
            className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center justify-center lg:justify-start gap-3 text-sm font-medium whitespace-nowrap min-w-0 ${
              activeSection === 'contacts'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
            }`}
            title={t('nav.contacts')}
          >
            <Users className="w-[18px] h-[18px] shrink-0" />
            <span className="hidden lg:inline truncate">{t('nav.contacts')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectSection('settings')}
            className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center justify-center lg:justify-start gap-3 text-sm font-medium whitespace-nowrap min-w-0 ${
              activeSection === 'settings'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
            }`}
            title={t('nav.settings')}
          >
            <Settings className="w-[18px] h-[18px] shrink-0" />
            <span className="hidden lg:inline truncate">{t('nav.settings')}</span>
          </button>

          {/* Animated Theme Dropdown Trigger */}
          <div className="relative" ref={menuContainerRef}>
            <button
              type="button"
              onClick={() => setThemeMenuOpen((v) => !v)}
              className={`btn-tactile w-full h-11 px-3 rounded-xl flex items-center justify-center lg:justify-start gap-3 text-sm font-medium whitespace-nowrap min-w-0 ${
                themeMenuOpen
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
              }`}
              title={t('nav.themeTooltip')}
              aria-expanded={themeMenuOpen}
            >
              <Palette className="w-[18px] h-[18px] shrink-0" />
              <span className="hidden lg:inline truncate">{t('nav.themeLabel')}</span>
            </button>

            <AnimatePresence>
              {themeMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, x: -8, scale: 0.96 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -6, scale: 0.96 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute left-full top-0 ml-2 w-60 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-color)] p-2 shadow-2xl z-50"
                >
                  <div className="px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {t('nav.themePresetsLabel')}
                  </div>
                  <div className="space-y-0.5">
                    {THEME_PRESETS.map((preset) => {
                      const active = themeState.presetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            onSelectPreset(preset);
                            setThemeMenuOpen(false);
                          }}
                          className={`btn-tactile w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left text-xs ${
                            active
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <span
                            className="w-4 h-4 rounded-full border shrink-0 flex items-center justify-center"
                            style={{
                              backgroundColor: preset.colors.bgPrimary,
                              borderColor: preset.colors.borderColor,
                            }}
                          >
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: preset.colors.accentColor }}
                            />
                          </span>
                          <span className="truncate flex-1">
                            {t(`settings.appearance.presets.${preset.id}.name`)}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 text-[var(--accent-color)] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 pt-1.5 border-t border-[var(--border-color)]">
                    <button
                      type="button"
                      onClick={() => {
                        setThemeMenuOpen(false);
                        onOpenAppearanceSettings();
                      }}
                      className="btn-tactile w-full px-2.5 py-2 rounded-xl flex items-center gap-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]/60"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{t('nav.themeCustomizeCustom')}</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Servers Divider & Compact Server Icons */}
          <div className="pt-2.5 mt-2 border-t border-[var(--border-color)] space-y-1">
            <div className="hidden lg:block px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
              {t('nav.servers')}
            </div>

            {servers.map((srv) => {
              const isSelected = activeSection === 'server' && selectedServerId === srv.id;
              const liveVoiceCount = (activeCallPeersByRoom[srv.id] || []).length;
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => onSelectServer?.(srv.id)}
                  className={`btn-tactile w-full h-11 px-2 lg:px-2.5 rounded-xl flex items-center justify-center lg:justify-start gap-2.5 text-xs font-medium relative transition-colors ${
                    isSelected
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                  title={srv.name}
                >
                  <div className="relative shrink-0">
                    <PeerAvatar name={srv.name} avatarDataUrl={srv.avatar} size="xs" />
                    {liveVoiceCount > 0 && (
                      <span
                        className="w-2.5 h-2.5 rounded-full bg-[#22C55E] ring-2 ring-[var(--bg-primary)] absolute -bottom-0.5 -right-0.5"
                        title={t('nav.inVoiceRoomsCount', { count: liveVoiceCount })}
                      />
                    )}
                  </div>
                  <span className="hidden lg:inline truncate">{srv.name}</span>
                </button>
              );
            })}

            {onOpenCreateJoinRoom && (
              <button
                type="button"
                onClick={onOpenCreateJoinRoom}
                className="btn-tactile w-full h-10 px-2 lg:px-2.5 rounded-xl border border-dashed border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] flex items-center justify-center lg:justify-start gap-2.5 text-xs font-medium transition-colors min-w-0"
                title={t('nav.createRoom')}
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span className="hidden lg:inline truncate">{t('nav.createOrJoin')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Bottom Own Profile Block + Live Node Status */}
        <div className="p-2.5 border-t border-[var(--border-color)] space-y-1">
          {ownProfile && (
            <button
              type="button"
              onClick={onOpenProfileEditor}
              className="btn-tactile w-full p-1.5 rounded-xl hover:bg-[var(--bg-secondary)] flex items-center justify-center lg:justify-start gap-2.5 text-left transition-colors"
              title={t('nav.editProfileTooltip', { name: ownProfile.nickname })}
              aria-label={t('nav.editMyProfile')}
            >
              <div className="relative shrink-0">
                <PeerAvatar
                  name={ownProfile.nickname}
                  avatarDataUrl={ownProfile.avatar}
                  size="sm"
                />
                <span
                  className={`w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-primary)] absolute -bottom-0.5 -right-0.5 ${nodeStatus.dotClass}`}
                />
              </div>
              <div className="hidden lg:block min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate leading-tight">
                  {ownProfile.nickname}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5 leading-tight font-mono">
                  {ownProfile.username
                    ? `@${ownProfile.username}`
                    : ownProfile.bio.trim() || t('nav.myProfile')}
                </div>
              </div>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenConnect}
            className="btn-tactile w-full h-9 px-2.5 rounded-xl hover:bg-[var(--bg-secondary)] flex items-center justify-center lg:justify-between gap-2"
            title={t('nav.nodeStatusTooltip', { status: nodeStatus.label })}
          >
            <span className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${nodeStatus.dotClass}`} />
              <span
                className={`hidden lg:inline text-xs font-medium truncate ${nodeStatus.textClass}`}
              >
                {nodeStatus.label}
              </span>
            </span>
            <ChevronDown className="hidden lg:block w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          </button>
        </div>
      </nav>

      {/* Mobile / Android Adaptive Bottom Bar (<= 15% height, >= 44px touch targets) */}
      {!hideMobileBar && (
        <nav
          aria-label={t('nav.mobileNavAria')}
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-14 bg-[var(--bg-primary)]/95 backdrop-blur-md border-t border-[var(--border-color)] grid grid-cols-4 items-center px-1"
        >
          <button
            type="button"
            onClick={() => onSelectSection('chats')}
            className={`btn-tactile min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium relative min-w-0 px-1 ${
              activeSection === 'chats'
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
            title={t('nav.chats')}
          >
            <MessageSquare className="w-5 h-5" />
            <span className="truncate max-w-full">{t('nav.chats')}</span>
            {totalUnread > 0 && (
              <span className="absolute top-0.5 right-4 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent-color)] text-[var(--accent-fg)] text-[10px] font-mono font-semibold flex items-center justify-center">
                {totalUnread > 9 ? '9+' : totalUnread}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectSection('contacts')}
            className={`btn-tactile min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium min-w-0 px-1 ${
              activeSection === 'contacts'
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
            title={t('nav.contacts')}
          >
            <Users className="w-5 h-5" />
            <span className="truncate max-w-full">{t('nav.contacts')}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectSection('settings')}
            className={`btn-tactile min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium min-w-0 px-1 ${
              activeSection === 'settings'
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
            title={t('nav.settings')}
          >
            <Settings className="w-5 h-5" />
            <span className="truncate max-w-full">{t('nav.settings')}</span>
          </button>

          <button
            type="button"
            onClick={onOpenAppearanceSettings}
            className="btn-tactile min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-[var(--text-muted)] min-w-0 px-1"
            title={t('nav.themeLabel')}
          >
            <Palette className="w-5 h-5" />
            <span className="truncate max-w-full">{t('nav.themeLabel')}</span>
          </button>
        </nav>
      )}
    </>
  );
}
