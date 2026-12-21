import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LinkableTarget } from '@pe/shared';
import { api } from '../api';

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Searchable picker for the "Link a workshop or TPC Universal" action on a
 * training request's Scheduled training tab.
 *
 * The server returns both kinds in one list — workshops matched on name, code
 * or agency, and TPC Universals matched on agency, requester or description —
 * with anything already linked to the request left out.
 */
export function LinkWorkshopPicker({
  trainingRequestId,
  onPick,
  onCancel,
  busy,
}: {
  trainingRequestId: number;
  onPick: (target: LinkableTarget) => void;
  onCancel: () => void;
  busy?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['training-request', trainingRequestId, 'linkable', debounced],
    queryFn: () => api.trainingRequests.linkable(trainingRequestId, debounced || undefined),
    staleTime: 30_000,
  });

  const rows = data?.data ?? [];

  return (
    <div className="link-picker" role="group" aria-label="Link a workshop or TPC Universal">
      <div className="field" style={{ marginBottom: 0 }}>
        <label htmlFor="link-workshop-search">Search workshops and TPC Universals</label>
        <input
          id="link-workshop-search"
          type="search"
          placeholder="Workshop name, code, or agency…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
          autoFocus
        />
      </div>

      {isError && (
        <div className="alert alert-error" role="alert">
          <span>
            Could not load the list.
            {error instanceof Error ? ` ${error.message}` : ''}
          </span>
        </div>
      )}

      {isLoading ? (
        <div style={{ padding: '8px 0' }}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton" style={{ height: 40, marginBottom: 6 }} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="tab-empty">
          {debounced ? `Nothing matches “${debounced}”.` : 'Nothing available to link.'}
        </p>
      ) : (
        <ul className="link-picker-list">
          {rows.map((t) => (
            <li key={`${t.kind}-${t.id}`}>
              <button
                type="button"
                className="link-picker-row"
                disabled={busy}
                onClick={() => onPick(t)}
              >
                <span className="presenter-main">
                  <span className="presenter-name">
                    {t.label}
                    <span className="link-picker-kind">
                      {t.kind === 'workshop' ? 'Workshop' : 'TPC Universal'}
                    </span>
                  </span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t.kind === 'workshop'
                      ? `${t.detail ?? '—'} · starts ${fmtDate(t.date)}`
                      : `${t.detail ?? '—'} · requested ${fmtDate(t.date)}`}
                    {t.agencyName && t.kind === 'workshop' ? ` · ${t.agencyName}` : ''}
                  </span>
                </span>
                <span className="muted" style={{ fontSize: 12 }}>
                  Link
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="link-picker-foot">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
