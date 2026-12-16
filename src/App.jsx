import { useEffect, useMemo, useRef, useState } from 'react';

const API_BASE = 'http://localhost:4000';

function buildSearchIndex(schemaList) {
  if (!Array.isArray(schemaList)) return [];

  const items = [];
  for (const t of schemaList) {
    items.push({
      id: `table:${t.table_name}`,
      kind: 'table',
      table: t.table_name,
      column: null,
      label: t.table_name,
      sub: t.table_comment || 'Table',
      foreignKey: null,
      searchText: `${t.table_name} ${t.table_comment || ''}`.toLowerCase(),
    });

    for (const c of t.columns || []) {
      items.push({
        id: `col:${t.table_name}.${c.name}`,
        kind: 'column',
        table: t.table_name,
        column: c.name,
        label: `${t.table_name}.${c.name}`,
        sub: `${c.type}${c.comment ? ` — ${c.comment}` : ''}`,
        foreignKey: c.foreign_key || null,
        searchText: `${t.table_name}.${c.name} ${c.name} ${c.type || ''} ${c.comment || ''}`.toLowerCase(),
      });
    }
  }
  return items;
}

function rankSuggestions(index, token, selectedTableNames) {
  if (token === null) return [];
  const q = token.trim().toLowerCase();

  const scored = [];
  for (const item of index) {
    const primaryName = (item.column || item.table).toLowerCase();
    const fullName = item.label.toLowerCase();

    let score = 0;
    if (!q) {
      score = selectedTableNames.has(item.table) ? 20 : 10;
    } else if (primaryName === q || fullName === q) {
      score = 100;
    } else if (primaryName.startsWith(q)) {
      score = 75;
    } else if (fullName.startsWith(q)) {
      score = 65;
    } else if (primaryName.includes(q)) {
      score = 45;
    } else if (item.searchText.includes(q)) {
      score = 25;
    } else {
      continue;
    }

    if (item.kind === 'column' && selectedTableNames.has(item.table)) {
      score += 30;
    }

    scored.push({ item, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((entry) => entry.item);
}

export default function ReportBuilder() {
  const [fullSchema, setFullSchema] = useState([]);
  const [index, setIndex] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [selectedItems, setSelectedItems] = useState([]);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [dismissedToken, setDismissedToken] = useState(false);

  const [generatedSql, setGeneratedSql] = useState('');
  const [tokenUsage, setTokenUsage] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const textareaRef = useRef(null);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/api/schema`)
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load schema from server.');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data) ? data : data.tables || [];
        setFullSchema(list);
        setIndex(buildSearchIndex(list));
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || 'Could not load schema.json from backend.');
      });

    return () => {
      active = false;
    };
  }, []);

  const selectedTableNames = useMemo(
    () => new Set(selectedItems.map((item) => item.table)),
    [selectedItems]
  );

  const activeToken = useMemo(() => {
    const match = prompt.match(/(?:^|\s)@([a-zA-Z0-9_.]*)$/);
    return match ? match[1] : null;
  }, [prompt]);

  const suggestions = useMemo(() => {
    if (activeToken === null || dismissedToken) return [];
    return rankSuggestions(index, activeToken, selectedTableNames);
  }, [index, activeToken, dismissedToken, selectedTableNames]);

  useEffect(() => {
    setActiveSuggestionIdx(0);
  }, [suggestions.length, activeToken]);

  function handlePromptChange(e) {
    setPrompt(e.target.value);
    setDismissedToken(false);
  }

  function handleSelectSuggestion(item) {
    setPrompt((prev) => prev.replace(/@([a-zA-Z0-9_.]*)$/, `@${item.label} `));
    setSelectedItems((prev) =>
      prev.some((x) => x.id === item.id) ? prev : [...prev, item]
    );
    setDismissedToken(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }

  function handleRemoveSelectedItem(id) {
    setSelectedItems((prev) => prev.filter((item) => item.id !== id));
  }

  function handleKeyDown(e) {
    if (suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestionIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestionIdx((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const chosen = suggestions[activeSuggestionIdx];
      if (chosen) handleSelectSuggestion(chosen);
    } else if (e.key === 'Escape') {
      setDismissedToken(true);
    }
  }

  function buildSelectedSchemaPayload() {
    if (selectedItems.length === 0) return [];

    const tableNamesToInclude = new Set(selectedItems.map((item) => item.table));

    for (const item of selectedItems) {
      if (item.foreignKey?.referenced_table) {
        tableNamesToInclude.add(item.foreignKey.referenced_table);
      }
      const fullTable = fullSchema.find((t) => t.table_name === item.table);
      for (const col of fullTable?.columns || []) {
        if (col.foreign_key?.referenced_table) {
          tableNamesToInclude.add(col.foreign_key.referenced_table);
        }
      }
    }

    return fullSchema
      .filter((t) => tableNamesToInclude.has(t.table_name))
      .map((t) => ({
        table: t.table_name,
        columns: (t.columns || []).map((c) => c.name),
        foreign_keys: (t.columns || [])
          .filter((c) => c.foreign_key?.referenced_table)
          .map((c) => ({
            column: c.name,
            references: `${c.foreign_key.referenced_table}.${c.foreign_key.referenced_column}`,
          })),
      }));
  }

  async function handlePreview(e) {
    e.preventDefault();
    setError('');
    setPreviewData(null);
    setGeneratedSql('');

    if (!prompt.trim()) {
      setError('Enter or paste a report prompt first.');
      return;
    }

    setPreviewLoading(true);
    try {
      const selectedSchema = buildSelectedSchemaPayload();
      const res = await fetch(`${API_BASE}/api/reports/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          selectedSchema,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to generate SQL preview.');
      }

      setGeneratedSql(data.sql || '');
      if (data.usage) {
        setTokenUsage(data.usage);
      }
      setPreviewData(data);
    } catch (err) {
      setError(err.message || 'Unexpected error during preview.');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleContinueExport() {
    if (!previewData?.sql && !generatedSql) return;
    setError('');
    setExporting(true);

    try {
      const sqlToRun = previewData?.sql || generatedSql;
      const res = await fetch(`${API_BASE}/api/reports/excel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sql: sqlToRun,
          prompt: prompt.trim(),
          selectedSchema: buildSelectedSchemaPayload(),
        }),
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || 'Failed to export Excel file.');
      }

      const encodedSql = res.headers.get('X-Generated-SQL');
      if (encodedSql) {
        setGeneratedSql(decodeURIComponent(encodedSql));
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'report.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message || 'Failed to download Excel report.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div style={{ maxWidth: 860, margin: '2rem auto', padding: '0 1rem', fontFamily: 'sans-serif' }}>
      <h2>MySQL Report Builder</h2>
      <p style={{ color: '#4b5563' }}>
        Type <strong>@</strong> for local table/column suggestions, or paste any prompt directly.
        Review the generated SQL and up to 10 preview rows before exporting Excel.
      </p>

      <form onSubmit={handlePreview} style={{ position: 'relative' }}>
        <textarea
          ref={textareaRef}
          rows={4}
          value={prompt}
          onChange={handlePromptChange}
          onKeyDown={handleKeyDown}
          placeholder="Example: Show 10 items with @order_items.quantity less than 3 including @order_items.id, product name, and quantity..."
          style={{
            width: '100%',
            padding: 10,
            fontSize: 14,
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            boxSizing: 'border-box',
          }}
        />

        {suggestions.length > 0 && (
          <ul
            role="listbox"
            style={{
              position: 'relative',
              zIndex: 10,
              listStyle: 'none',
              margin: '4px 0 0',
              padding: 4,
              border: '1px solid #cbd5e1',
              borderRadius: 6,
              background: '#ffffff',
              maxHeight: 240,
              overflowY: 'auto',
              boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
            }}
          >
            {suggestions.map((item, idx) => {
              const isActive = idx === activeSuggestionIdx;
              return (
                <li
                  key={item.id}
                  role="option"
                  aria-selected={isActive}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectSuggestion(item);
                  }}
                  style={{
                    padding: '6px 10px',
                    cursor: 'pointer',
                    borderRadius: 4,
                    background: isActive ? '#eff6ff' : 'transparent',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <span>
                    <strong>{item.label}</strong>{' '}
                    <span style={{ fontSize: 11, color: '#64748b' }}>[{item.kind}]</span>
                  </span>
                  <span style={{ fontSize: 12, color: '#475569' }}>{item.sub}</span>
                </li>
              );
            })}
          </ul>
        )}

        {selectedItems.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>Selected Context:</strong>
            {selectedItems.map((item) => (
              <span
                key={item.id}
                style={{
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  borderRadius: 4,
                  padding: '2px 8px',
                  fontSize: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {item.label}
                <button
                  type="button"
                  onClick={() => handleRemoveSelectedItem(item.id)}
                  aria-label={`Remove ${item.label}`}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    fontWeight: 'bold',
                    padding: 0,
                  }}
                >
                  x
                </button>
              </span>
            ))}
          </div>
        )}

        <div style={{ marginTop: 14, display: 'flex', gap: 10 }}>
          <button
            type="submit"
            disabled={previewLoading || exporting}
            style={{
              padding: '8px 16px',
              borderRadius: 6,
              border: 'none',
              background: '#2563eb',
              color: '#ffffff',
              cursor: previewLoading || exporting ? 'not-allowed' : 'pointer',
            }}
          >
            {previewLoading ? 'Generating SQL & Preview...' : 'Preview Query & 10 Rows'}
          </button>
        </div>
      </form>

      {tokenUsage && (
        <div
          style={{
            marginTop: 14,
            padding: '10px 12px',
            borderRadius: 6,
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            fontSize: 13,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 16,
          }}
        >
          <span>
            <strong>Last Call:</strong> {tokenUsage.totalTokens} tokens (in: {tokenUsage.promptTokens}, out:{' '}
            {tokenUsage.outputTokens})
          </span>
          <span>
            <strong>Total Used:</strong> {tokenUsage.cumulativeTokensUsed}
          </span>
          <span>
            <strong>Leftover (of {tokenUsage.tokenBudget} budget):</strong>{' '}
            {tokenUsage.leftoverBudgetTokens}
          </span>
        </div>
      )}

      {error && (
        <div
          style={{
            marginTop: 14,
            padding: 10,
            borderRadius: 6,
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#b91c1c',
          }}
        >
          {error}
        </div>
      )}

      {generatedSql && (
        <div style={{ marginTop: 20 }}>
          <strong>SQL Query Generated for MySQL:</strong>
          <pre
            style={{
              marginTop: 6,
              background: '#0f172a',
              color: '#e2e8f0',
              padding: 12,
              borderRadius: 6,
              overflowX: 'auto',
              fontSize: 13,
            }}
          >
            {generatedSql}
          </pre>
        </div>
      )}

      {previewData && (
        <div style={{ marginTop: 20 }}>
          <strong>Data Preview (Up to 10 Rows):</strong>

          {!Array.isArray(previewData.rows) || previewData.rows.length === 0 ? (
            <p style={{ color: '#4b5563' }}>No rows returned for this preview.</p>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table
                style={{
                  borderCollapse: 'collapse',
                  width: '100%',
                  fontSize: 13,
                  border: '1px solid #cbd5e1',
                }}
              >
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    {(previewData.columns || Object.keys(previewData.rows[0])).map((col) => (
                      <th
                        key={col}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderBottom: '1px solid #cbd5e1',
                          borderRight: '1px solid #e2e8f0',
                        }}
                      >
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewData.rows.map((row, rowIdx) => {
                    const cols = previewData.columns || Object.keys(row);
                    return (
                      <tr key={rowIdx}>
                        {cols.map((col) => (
                          <td
                            key={col}
                            style={{
                              padding: '7px 10px',
                              borderBottom: '1px solid #e2e8f0',
                              borderRight: '1px solid #f1f5f9',
                            }}
                          >
                            {row[col] === null || row[col] === undefined ? '' : String(row[col])}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ marginTop: 16 }}>
            <button
              type="button"
              onClick={handleContinueExport}
              disabled={exporting || previewLoading}
              style={{
                padding: '9px 18px',
                borderRadius: 6,
                border: 'none',
                background: '#16a34a',
                color: '#ffffff',
                cursor: exporting || previewLoading ? 'not-allowed' : 'pointer',
              }}
            >
              {exporting ? 'Exporting Excel...' : 'Continue & Export Full Excel'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}