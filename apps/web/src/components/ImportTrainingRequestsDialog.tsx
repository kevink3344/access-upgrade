import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

type Preview = Awaited<ReturnType<typeof api.trainingRequests.importPreview>>;

/**
 * Imports training requests from a Google Sheet.
 *
 * Step 1: paste the sheet link and fetch a preview. Step 2: map each training
 * request field to a spreadsheet column, check the preview table, then import.
 * Nothing is written until the import button is pressed.
 */
export function ImportTrainingRequestsDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    skipped: { index: number; error: string }[];
    unknownAgencies: string[];
  } | null>(null);

  const fetchPreview = useMutation({
    mutationFn: () => api.trainingRequests.importPreview(link.trim()),
    onSuccess: (p) => {
      setError(null);
      setPreview(p);
      setMapping(p.mapping ?? {});
    },
    onError: (e: Error) => setError(e.message),
  });

  const commit = useMutation({
    mutationFn: () =>
      api.trainingRequests.importCommit({ rows: preview!.rows, mapping }),
    onSuccess: (r) => {
      setError(null);
      setResult(r);
      qc.invalidateQueries({ queryKey: ['training-requests'] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const mappedCount = useMemo(
    () => Object.values(mapping).filter((v) => typeof v === 'number' && v >= 0).length,
    [mapping],
  );

  const previewRows = preview?.rows.slice(0, 8) ?? [];

  return (
    <div className="drawer-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="dialog dialog-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="imp-title"
      >
        <h2 id="imp-title">Import training requests from Google Sheets</h2>

        {result ? (
          <>
            <div className="alert alert-info" role="status">
              <span>
                Imported {result.imported} request{result.imported === 1 ? '' : 's'}.
                {result.skipped.length > 0 &&
                  ` ${result.skipped.length} row${result.skipped.length === 1 ? '' : 's'} were skipped.`}
              </span>
            </div>
            {result.unknownAgencies.length > 0 && (
              <div className="alert alert-warn" role="alert">
                <span>
                  No matching agency for: {result.unknownAgencies.join(', ')}. Add the agency first,
                  or map the Agency column to a name that already exists.
                </span>
              </div>
            )}
            {result.skipped.length > 0 && (
              <ul className="import-skipped">
                {result.skipped.map((s) => (
                  <li key={s.index}>
                    Row {s.index + 1}: {s.error}
                  </li>
                ))}
              </ul>
            )}
            <div className="drawer-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            {error && (
              <div className="alert alert-error" role="alert">
                <span>{error}</span>
              </div>
            )}

            <div className="field">
              <label htmlFor="imp-link">Google Sheets link</label>
              <input
                id="imp-link"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/.../edit#gid=0"
                autoFocus
              />
              <span className="field-hint">
                The sheet must be shared as &ldquo;Anyone with the link can view&rdquo;.
              </span>
            </div>

            {!preview ? (
              <div className="drawer-actions">
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!link.trim() || fetchPreview.isPending}
                  onClick={() => fetchPreview.mutate()}
                >
                  {fetchPreview.isPending ? 'Reading sheet…' : 'Preview'}
                </button>
              </div>
            ) : (
              <>
                <p className="field-hint" style={{ marginTop: 4 }}>
                  {preview.totalRows.toLocaleString()} row
                  {preview.totalRows === 1 ? '' : 's'} found
                  {preview.totalRows > preview.rows.length &&
                    ` (showing the first ${preview.rows.length})`}
                  . Map each field to a column:
                </p>

                <div className="import-map">
                  {preview.fields.map((f) => (
                    <div className="field" key={f.key}>
                      <label htmlFor={`imp-map-${f.key}`}>{f.label}</label>
                      <select
                        id={`imp-map-${f.key}`}
                        value={mapping[f.key] ?? -1}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMapping((m) => ({ ...m, [f.key]: v < 0 ? null : v }));
                        }}
                      >
                        <option value={-1}>— Not imported —</option>
                        {preview.headers.map((h, i) => (
                          <option key={i} value={i}>
                            {h || `Column ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <h3 className="import-preview-title">Preview</h3>
                <div className="import-preview-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {preview.headers.map((h, i) => (
                          <th key={i} scope="col">{h || `Column ${i + 1}`}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((r, ri) => (
                        <tr key={ri}>
                          {preview.headers.map((_, ci) => (
                            <td key={ci}>{r[ci] ?? ''}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="drawer-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setPreview(null);
                      setResult(null);
                      setError(null);
                    }}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={mappedCount === 0 || commit.isPending}
                    onClick={() => commit.mutate()}
                  >
                    {commit.isPending
                      ? 'Importing…'
                      : `Import ${preview.rows.length} row${preview.rows.length === 1 ? '' : 's'}`}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
