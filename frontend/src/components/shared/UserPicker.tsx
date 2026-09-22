// frontend/src/components/shared/UserPicker.tsx
//
// Multi-select user picker. Candidate users come from two sources that are
// merged in the dropdown:
//   1. `usePresenceContext` — everyone currently visible in the app (instant,
//      local, no network). Used as an immediate-result fallback.
//   2. `GET /api/profiles?q=<search>` — server-side search across all users
//      (debounced 250ms). Catches users who aren't currently online.
// Manual free-text entry is also supported: typing a value that doesn't match
// any candidate and pressing Enter accepts the raw string as a userId.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Input } from '@connorhoehn/ui-components';
import { usePresenceContext } from '../../contexts/PresenceContext';
import { useIdentityContext } from '../../contexts/IdentityContext';

const PLATFORM_API_URL = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';

export interface UserPickerProps {
  value: string[];
  onChange: (userIds: string[]) => void;
  placeholder?: string;
  maxSelect?: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Candidate {
  userId: string;
  displayName: string;
}

interface ProfileSummary {
  userId: string;
  displayName: string;
  email?: string;
  avatarUrl?: string;
}

function extractDisplayName(metadata: Record<string, unknown>, fallbackId: string): string {
  const dn = metadata.displayName;
  if (typeof dn === 'string' && dn.length > 0) return dn;
  return fallbackId.slice(0, 8);
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontFamily: 'inherit',
};

const chipRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
};

const chipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  background: '#eef2ff',
  border: '1px solid #c7d2fe',
  color: '#3730a3',
  borderRadius: 999,
  padding: '2px 8px 2px 10px',
  fontSize: 12,
  fontWeight: 500,
};

const chipRemoveStyle: CSSProperties = {
  background: 'none',
  border: 'none',
  color: '#3730a3',
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  padding: '0 2px',
};

const dropdownStyle: CSSProperties = {
  position: 'absolute',
  top: '100%',
  left: 0,
  right: 0,
  background: 'var(--color-surface, #ffffff)',
  border: '1px solid var(--color-border, #e2e8f0)',
  borderRadius: 6,
  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
  marginTop: 4,
  maxHeight: 200,
  overflowY: 'auto',
  zIndex: 10,
};

const optionStyle = (active: boolean): CSSProperties => ({
  padding: '6px 10px',
  fontSize: 13,
  color: 'var(--color-text-primary, #374151)',
  cursor: 'pointer',
  background: active ? '#f1f5f9' : 'transparent',
});

const inputWrapStyle: CSSProperties = {
  position: 'relative',
};

const optionNameStyle: CSSProperties = {
  fontWeight: 500,
};

const optionIdStyle: CSSProperties = {
  color: 'var(--color-text-tertiary, #94a3b8)',
  marginLeft: 8,
  fontSize: 11,
  fontFamily: 'ui-monospace, monospace',
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function UserPicker({ value, onChange, placeholder, maxSelect }: UserPickerProps) {
  const { presenceUsers } = usePresenceContext();
  const { idToken } = useIdentityContext();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [remoteProfiles, setRemoteProfiles] = useState<ProfileSummary[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Build presence-sourced candidate list, deduped by userId and excluding
  // already-selected. This is the instant/local layer.
  const presenceCandidates = useMemo<Candidate[]>(() => {
    const seen = new Set<string>(value);
    const list: Candidate[] = [];
    for (const u of presenceUsers) {
      // The candidate id MUST be the stable Cognito sub, not the per-WS
      // clientId — a picked clientId is a UUID that stops resolving the
      // moment that tab reloads, and the same human showed up once per tab.
      const userId = (u.metadata.userId as string | undefined) ?? u.clientId;
      if (seen.has(userId)) continue;
      seen.add(userId);
      list.push({
        userId,
        displayName: extractDisplayName(u.metadata, userId),
      });
    }
    return list;
  }, [presenceUsers, value]);

  // Debounced server-side profile search (250ms). Only runs when we have a
  // non-empty query and an auth token. Presence results still show instantly
  // below while the network round-trip is in flight.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !idToken) {
      setRemoteProfiles([]);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      const url = `${PLATFORM_API_URL}/api/profiles?q=${encodeURIComponent(trimmed)}&limit=20`;
      fetch(url, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: controller.signal,
      })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data: { profiles?: ProfileSummary[] }) => {
          setRemoteProfiles(Array.isArray(data.profiles) ? data.profiles : []);
        })
        .catch(() => {
          // Network or abort — silently fall back to presence-only candidates.
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, idToken]);

  // Merge presence + remote candidates. Presence entries win on dedup because
  // they carry live metadata; remote entries fill in offline users.
  const candidates = useMemo<Candidate[]>(() => {
    const seen = new Set<string>(value);
    const list: Candidate[] = [];
    for (const c of presenceCandidates) {
      if (seen.has(c.userId)) continue;
      seen.add(c.userId);
      list.push(c);
    }
    for (const p of remoteProfiles) {
      if (seen.has(p.userId)) continue;
      seen.add(p.userId);
      list.push({
        userId: p.userId,
        displayName: p.displayName || p.userId.slice(0, 8),
      });
    }
    return list;
  }, [presenceCandidates, remoteProfiles, value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(c =>
      c.displayName.toLowerCase().includes(q) ||
      c.userId.toLowerCase().includes(q)
    );
  }, [candidates, query]);

  const atMax = typeof maxSelect === 'number' && value.length >= maxSelect;

  const addUser = (userId: string) => {
    const trimmed = userId.trim();
    if (!trimmed) return;
    if (value.includes(trimmed)) return;
    if (atMax) return;
    onChange([...value, trimmed]);
    setQuery('');
    setActiveIdx(0);
  };

  const removeUser = (userId: string) => {
    onChange(value.filter(v => v !== userId));
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActiveIdx(idx => Math.min(idx + 1, Math.max(filtered.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx(idx => Math.max(idx - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const match = filtered[activeIdx];
      if (match) {
        addUser(match.userId);
      } else if (query.trim()) {
        // Fallback — accept raw input as userId.
        addUser(query.trim());
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Backspace' && !query && value.length > 0) {
      // Remove trailing chip on backspace at empty input.
      removeUser(value[value.length - 1]);
    }
  };

  // Map selected userIds back to display names for chips. Checks presence
  // first (live metadata) then the last-seen remote search results, and
  // finally falls back to the raw userId.
  const chipLabel = (userId: string): string => {
    const match = presenceUsers.find(
      u => ((u.metadata.userId as string | undefined) ?? u.clientId) === userId,
    );
    if (match) return extractDisplayName(match.metadata, userId);
    const remote = remoteProfiles.find(p => p.userId === userId);
    if (remote && remote.displayName) return remote.displayName;
    return userId;
  };

  return (
    <div style={containerStyle}>
      {value.length > 0 && (
        <div style={chipRowStyle}>
          {value.map(userId => (
            <span key={userId} style={chipStyle}>
              {chipLabel(userId)}
              <button
                type="button"
                onClick={() => removeUser(userId)}
                aria-label={`Remove ${chipLabel(userId)}`}
                style={chipRemoveStyle}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div style={inputWrapStyle}>
        <Input
          ref={inputRef}
          type="text"
          size="sm"
          value={query}
          disabled={atMax}
          placeholder={atMax ? `Max ${maxSelect} selected` : (placeholder ?? 'Search users…')}
          onChange={e => { setQuery(e.target.value); setOpen(true); setActiveIdx(0); }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // Delay closing so option mousedowns still register.
            blurTimer.current = setTimeout(() => setOpen(false), 120);
          }}
          onKeyDown={handleKeyDown}
          className="w-full"
        />
        {open && !atMax && filtered.length > 0 && (
          <div
            style={dropdownStyle}
            onMouseDown={e => {
              // Prevent input blur from dismissing before click fires.
              e.preventDefault();
              if (blurTimer.current) clearTimeout(blurTimer.current);
            }}
          >
            {filtered.map((c, idx) => (
              <div
                key={c.userId}
                style={optionStyle(idx === activeIdx)}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => { addUser(c.userId); inputRef.current?.focus(); }}
              >
                <span style={optionNameStyle}>{c.displayName}</span>
                {c.displayName !== c.userId && (
                  <span style={optionIdStyle}>
                    {c.userId.slice(0, 12)}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default UserPicker;
