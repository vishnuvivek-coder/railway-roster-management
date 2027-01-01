import React, { useEffect, useState } from 'react';

export interface RowFieldDef {
  key: string;
  label: string;
  placeholder?: string;
  uppercase?: boolean;
}

export interface PlacementTableDef {
  key: string;
  label: string;
  rows: any[];
  getRowSummary: (row: any, index: number) => string;
  fields: RowFieldDef[];
}

export interface InsertRowConfirmPayload {
  tableKey: string;
  placement: 'BELOW' | 'ABOVE' | 'END';
  anchorIdx: number;
  dateOffsetDays: number;
  values: Record<string, string>;
}

/**
 * Resolves and shifts a row date by `deltaDays` in UTC so calendar rollover never slips across timezones.
 */
export function shiftDocumentRowDate(
  baseRow: { date_iso?: string | null; duty_date?: string | null; date_str?: string | null; date?: string | null } | null,
  deltaDays = 0,
  fallbackYear: string | number = new Date().getFullYear(),
  fallbackMonth: string | number = new Date().getMonth() + 1
): { date_str: string; date_iso: string; duty_date: string } {
  const rawIso = baseRow?.date_iso || baseRow?.duty_date;
  let baseIso = rawIso && /^\d{4}-\d{2}-\d{2}$/.test(String(rawIso).trim()) ? String(rawIso).trim() : null;
  const rawDisplay = baseRow?.date_str || baseRow?.date;
  if (!baseIso && rawDisplay) {
    const mDate = String(rawDisplay).trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (mDate) {
      const dd = mDate[1].padStart(2, '0');
      const mm = mDate[2].padStart(2, '0');
      const yyRaw = mDate[3];
      const yyyy = yyRaw ? (yyRaw.length === 2 ? `20${yyRaw}` : yyRaw) : String(fallbackYear);
      baseIso = `${yyyy}-${mm}-${dd}`;
    }
  }
  if (!baseIso) {
    baseIso = `${fallbackYear}-${String(fallbackMonth).padStart(2, '0')}-01`;
  }
  const [yNum, mNum, dNum] = baseIso.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(yNum, mNum - 1, dNum + (deltaDays || 0)));
  const nextIso = dt.toISOString().slice(0, 10);
  const [ny, nm, nd] = nextIso.split('-');
  const nextStr = `${parseInt(nd, 10)}/${parseInt(nm, 10)}/${ny.slice(-2)}`;
  return { date_str: nextStr, date_iso: nextIso, duty_date: nextIso };
}

interface QuickBarProps {
  hasSelection: boolean;
  selectionSummary?: React.ReactNode;
  emptyHint?: string;
  onInsertAbove: () => void;
  onInsertBelow: () => void;
  onOpenModal: () => void;
  onDeleteSelected?: () => void;
}

/**
 * Compact non-printing strip above any document sheet to insert Above/Below or open full Place Picker.
 */
export function DocumentRowQuickBar({
  hasSelection,
  selectionSummary,
  emptyHint = 'Click any row in the sheet below to select where to insert a row, or click Choose Place.',
  onInsertAbove,
  onInsertBelow,
  onOpenModal,
  onDeleteSelected
}: QuickBarProps) {
  return (
    <div
      className="no-print"
      style={{
        marginTop: '10px',
        marginBottom: '10px',
        padding: '8px 12px',
        borderRadius: '8px',
        background: hasSelection ? 'rgba(251, 191, 36, 0.12)' : 'rgba(255, 255, 255, 0.03)',
        border: `1px solid ${hasSelection ? 'rgba(251, 191, 36, 0.4)' : 'var(--border-subtle, rgba(255,255,255,0.12))'}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
        fontSize: '0.82rem'
      }}
    >
      <div style={{ color: 'var(--color-text-primary, #f3f4f6)' }}>
        {hasSelection && selectionSummary ? (
          <span>
            <strong style={{ color: '#fbbf24' }}>Selected:</strong> {selectionSummary}
          </span>
        ) : (
          <span style={{ color: 'var(--color-text-secondary, #9ca3af)' }}>💡 {emptyHint}</span>
        )}
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={onInsertAbove}
          className="btn btn-xs btn-secondary"
          style={{
            fontSize: '0.76rem',
            padding: '4px 10px',
            background: 'rgba(56, 189, 248, 0.14)',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            color: '#7dd3fc',
            fontWeight: 600,
            opacity: hasSelection ? 1 : 0.45,
            cursor: hasSelection ? 'pointer' : 'not-allowed'
          }}
          title="Insert a new row directly above the selected row"
        >
          ⬆ Insert Above
        </button>
        <button
          type="button"
          disabled={!hasSelection}
          onClick={onInsertBelow}
          className="btn btn-xs btn-secondary"
          style={{
            fontSize: '0.76rem',
            padding: '4px 10px',
            background: 'rgba(34, 197, 94, 0.16)',
            border: '1px solid rgba(34, 197, 94, 0.45)',
            color: '#4ade80',
            fontWeight: 700,
            opacity: hasSelection ? 1 : 0.45,
            cursor: hasSelection ? 'pointer' : 'not-allowed'
          }}
          title="Insert a new row directly below the selected row"
        >
          ⬇ Insert Below
        </button>
        <button
          type="button"
          onClick={onOpenModal}
          className="btn btn-xs btn-secondary"
          style={{
            fontSize: '0.76rem',
            padding: '4px 10px',
            background: 'rgba(212, 161, 92, 0.15)',
            border: '1px solid rgba(212, 161, 92, 0.4)',
            color: '#fbbf24',
            fontWeight: 600,
            cursor: 'pointer'
          }}
          title="Select any row position from a dropdown list"
        >
          + Choose Place
        </button>
        {hasSelection && onDeleteSelected && (
          <button
            type="button"
            onClick={onDeleteSelected}
            className="btn btn-xs btn-secondary"
            style={{
              fontSize: '0.76rem',
              padding: '4px 10px',
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              color: '#f87171',
              fontWeight: 600,
              cursor: 'pointer'
            }}
            title="Delete selected row"
          >
            🗑 Delete Row
          </button>
        )}
      </div>
    </div>
  );
}

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  tables: PlacementTableDef[];
  initialTableKey?: string;
  initialAnchorIdx?: number;
  initialPlacement?: 'BELOW' | 'ABOVE' | 'END';
  showDateOffsetToggle?: boolean;
  year?: string | number;
  month?: string | number;
  onConfirmInsert: (payload: InsertRowConfirmPayload) => void;
}

/**
 * Shared modal to insert a row Above / Below / At End of any document table, with optional next-day date shift.
 */
export function DocumentRowPlacementModal({
  isOpen,
  onClose,
  title = 'Add Row at Selected Place',
  tables,
  initialTableKey,
  initialAnchorIdx = 0,
  initialPlacement = 'BELOW',
  showDateOffsetToggle = true,
  year = new Date().getFullYear(),
  month = new Date().getMonth() + 1,
  onConfirmInsert
}: ModalProps) {
  const [tableKey, setTableKey] = useState<string>(initialTableKey || tables[0]?.key || 'main');
  const [placement, setPlacement] = useState<'BELOW' | 'ABOVE' | 'END'>(initialPlacement);
  const [anchorIdx, setAnchorIdx] = useState<number>(initialAnchorIdx);
  const [dateOffsetDays, setDateOffsetDays] = useState<number>(0);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;
    const targetTableKey = initialTableKey || tables[0]?.key || 'main';
    const tbl = tables.find((t) => t.key === targetTableKey) || tables[0];
    const rowCount = tbl?.rows?.length || 0;
    const safeAnchor = Math.max(0, Math.min(Math.max(0, rowCount - 1), initialAnchorIdx));
    setTableKey(targetTableKey);
    setPlacement(rowCount > 0 ? initialPlacement : 'END');
    setAnchorIdx(safeAnchor);
    setDateOffsetDays(0);
    setValues({});
  }, [isOpen, initialTableKey, initialAnchorIdx, initialPlacement, tables]);

  if (!isOpen || tables.length === 0) return null;

  const activeTable = tables.find((t) => t.key === tableKey) || tables[0];
  const rows = activeTable.rows || [];
  const safeAnchorIdx = Math.max(0, Math.min(Math.max(0, rows.length - 1), anchorIdx));
  const refRow = placement === 'END' ? (rows[rows.length - 1] || null) : (rows[safeAnchorIdx] || rows[0] || null);
  const sameDayInfo = shiftDocumentRowDate(refRow, 0, year, month);
  const nextDayInfo = shiftDocumentRowDate(refRow, 1, year, month);

  const handleFieldChange = (field: RowFieldDef, rawVal: string) => {
    setValues((prev) => ({
      ...prev,
      [field.key]: field.uppercase ? rawVal.toUpperCase() : rawVal
    }));
  };

  const canCopyTrainArrival = Boolean(
    showDateOffsetToggle &&
      refRow?.train_no &&
      activeTable.fields.some((f) => f.key === 'train_no')
  );

  return (
    <div
      className="no-print"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 7, 10, 0.78)',
        backdropFilter: 'blur(4px)',
        zIndex: 99999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px'
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '540px',
          background: 'linear-gradient(160deg, #171923, #11131a)',
          border: '1px solid rgba(212, 161, 92, 0.45)',
          borderRadius: '14px',
          padding: '20px',
          color: '#f3f4f6',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.65)',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          maxHeight: '90vh',
          overflowY: 'auto'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#fbbf24' }}>➕ {title}</h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#9ca3af', fontSize: '1.15rem', cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>

        {/* Table selector when a document has multiple tables (e.g. MR Statement) */}
        {tables.length > 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#d1d5db' }}>Select Section / Table</label>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(3, tables.length)}, 1fr)`, gap: '6px' }}>
              {tables.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setTableKey(t.key);
                    setAnchorIdx(0);
                    setValues({});
                  }}
                  style={{
                    padding: '7px 8px',
                    borderRadius: '8px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: tableKey === t.key ? '1.5px solid #38bdf8' : '1px solid rgba(255,255,255,0.16)',
                    background: tableKey === t.key ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.04)',
                    color: tableKey === t.key ? '#7dd3fc' : '#d1d5db'
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Placement selector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#d1d5db' }}>Insert Position</label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
            {[
              { id: 'BELOW', label: '⬇ Below Row' },
              { id: 'ABOVE', label: '⬆ Above Row' },
              { id: 'END', label: '⤓ End of Table' }
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPlacement(opt.id as 'BELOW' | 'ABOVE' | 'END')}
                style={{
                  padding: '8px 10px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: placement === opt.id ? '1.5px solid #22c55e' : '1px solid rgba(255,255,255,0.16)',
                  background: placement === opt.id ? 'rgba(34, 197, 94, 0.2)' : 'rgba(255,255,255,0.04)',
                  color: placement === opt.id ? '#4ade80' : '#d1d5db'
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Target Row Dropdown */}
        {placement !== 'END' && rows.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#d1d5db' }}>
              Select Target Row ({rows.length} rows)
            </label>
            <select
              value={safeAnchorIdx}
              onChange={(e) => setAnchorIdx(parseInt(e.target.value, 10) || 0)}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: '8px',
                background: '#0d0f15',
                border: '1px solid rgba(255,255,255,0.2)',
                color: '#fff',
                fontSize: '0.82rem'
              }}
            >
              {rows.map((r, i) => (
                <option key={i} value={i}>
                  {activeTable.getRowSummary(r, i)}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Date toggle (for date-based sheets) */}
        {showDateOffsetToggle && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <label style={{ fontSize: '0.78rem', fontWeight: 700, color: '#d1d5db' }}>Date for New Row</label>
              {canCopyTrainArrival && (
                <button
                  type="button"
                  onClick={() =>
                    setValues((prev) => ({
                      ...prev,
                      train_no: refRow.train_no || '',
                      from_station: '---',
                      to_station: refRow.to_station || 'GNT',
                      sched_dep: '---',
                      act_dep: '---',
                      dep_time: '---'
                    }))
                  }
                  style={{
                    fontSize: '0.72rem',
                    padding: '2px 8px',
                    borderRadius: '6px',
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: '#7dd3fc',
                    cursor: 'pointer'
                  }}
                >
                  Copy Tr. {refRow.train_no} Return Arrival (--- ➔ {refRow.to_station || 'GNT'})
                </button>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setDateOffsetDays(0)}
                style={{
                  padding: '7px 10px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: dateOffsetDays === 0 ? '1.5px solid #fbbf24' : '1px solid rgba(255,255,255,0.16)',
                  background: dateOffsetDays === 0 ? 'rgba(251, 191, 36, 0.18)' : 'rgba(255,255,255,0.04)',
                  color: dateOffsetDays === 0 ? '#fbbf24' : '#d1d5db'
                }}
              >
                Same Date ({sameDayInfo.date_str})
              </button>
              <button
                type="button"
                onClick={() => setDateOffsetDays(1)}
                style={{
                  padding: '7px 10px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: dateOffsetDays === 1 ? '1.5px solid #38bdf8' : '1px solid rgba(255,255,255,0.16)',
                  background: dateOffsetDays === 1 ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.04)',
                  color: dateOffsetDays === 1 ? '#7dd3fc' : '#d1d5db'
                }}
              >
                Next Day +1 ({nextDayInfo.date_str})
              </button>
            </div>
          </div>
        )}

        {/* Quick Fields */}
        {activeTable.fields.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
            {activeTable.fields.map((field) => (
              <div key={field.key}>
                <label style={{ display: 'block', fontSize: '0.72rem', color: '#9ca3af', marginBottom: '3px' }}>
                  {field.label}
                </label>
                <input
                  type="text"
                  value={values[field.key] || ''}
                  onChange={(e) => handleFieldChange(field, e.target.value)}
                  placeholder={field.placeholder || ''}
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: '6px',
                    background: '#0d0f15',
                    border: '1px solid rgba(255,255,255,0.18)',
                    color: '#fff',
                    fontSize: '0.82rem'
                  }}
                />
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary"
            style={{ padding: '7px 14px', fontSize: '0.84rem' }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() =>
              onConfirmInsert({
                tableKey: activeTable.key,
                placement,
                anchorIdx: safeAnchorIdx,
                dateOffsetDays,
                values
              })
            }
            className="btn btn-primary"
            style={{
              padding: '7px 18px',
              fontSize: '0.84rem',
              fontWeight: 700,
              background: '#16a34a',
              border: '1px solid #22c55e',
              color: '#fff'
            }}
          >
            + Insert Row Here
          </button>
        </div>
      </div>
    </div>
  );
}
