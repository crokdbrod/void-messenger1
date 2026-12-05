import { Lock } from 'lucide-react';

interface PeerAvatarProps {
  name: string;
  avatarDataUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  showLockFallback?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<PeerAvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-lg',
  xl: 'w-20 h-20 text-2xl',
};

export function PeerAvatar({
  name,
  avatarDataUrl,
  size = 'md',
  showLockFallback = false,
}: PeerAvatarProps) {
  const initial = (name.trim().charAt(0) || 'V').toUpperCase();

  return (
    <div
      className={`${SIZE_CLASSES[size]} rounded-full shrink-0 overflow-hidden flex items-center justify-center font-display font-semibold select-none border border-[var(--border-color)] bg-[var(--bg-elevated)] text-[var(--text-primary)]`}
    >
      {avatarDataUrl ? (
        <img
          src={avatarDataUrl}
          alt={name}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
      ) : showLockFallback ? (
        <Lock className="w-4 h-4 text-[var(--text-secondary)]" />
      ) : (
        <span>{initial}</span>
      )}
    </div>
  );
}
