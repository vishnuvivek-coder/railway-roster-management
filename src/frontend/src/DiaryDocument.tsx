import React, { useState, useEffect, useRef, useCallback } from 'react';
import SearchableStaffSelect from './SearchableStaffSelect';
import { printElement, downloadPdfFromElement } from './printUtils';
import TrainPickerModal from './TrainPickerModal';
import {
  DocumentRowQuickBar,
  DocumentRowPlacementModal,
  shiftDocumentRowDate,
  InsertRowConfirmPayload
} from './DocumentRowPlacementModal';

const API_BASE = '/api';

const computePresetDates = (preset, y, m) => {
  const yr = parseInt(y, 10) || 2026;
  const mo = parseInt(m, 10) || 9;
  const lastDay = new Date(yr, mo, 0).getDate();

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();
  const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;
  const isCurrentMonth = (yr === currentYear && mo === currentMonth);

  const prevYr = mo === 1 ? yr - 1 : yr;
  const prevMo = mo === 1 ? 12 : mo - 1;
  const maxDaysPrev = new Date(prevYr, prevMo, 0).getDate();
  const prev30thDay = Math.min(30, maxDaysPrev);
  const prevMonth30thIso = `${prevYr}-${String(prevMo).padStart(2, '0')}-${String(prev30thDay).padStart(2, '0')}`;

  const effectiveMonthEnd = isCurrentMonth
    ? todayIso
    : `${yr}-${String(mo).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  if (preset === 'wage_period') {
    const rawEnd = `${yr}-${String(mo).padStart(2, '0')}-10`;
    return {
      start: `${prevYr}-${String(prevMo).padStart(2, '0')}-11`,
      end: isCurrentMonth && rawEnd > todayIso ? todayIso : rawEnd
    };
  } else if (preset === 'fortnight_1') {
    const rawEnd = `${yr}-${String(mo).padStart(2, '0')}-15`;
    return {
      start: prevMonth30thIso,
      end: isCurrentMonth && rawEnd > todayIso ? todayIso : rawEnd
    };
  } else if (preset === 'fortnight_2') {
    return {
      start: `${yr}-${String(mo).padStart(2, '0')}-16`,
      end: effectiveMonthEnd
    };
  }
  // Default 'full_month' (shown up to date only for current ongoing month)
  return {
    start: prevMonth30thIso,
    end: effectiveMonthEnd
  };
};

/**
 * Normalize date string to format D/M/YY for consistent multi-document matching
 */
function normalizeDateStr(d) {
  if (!d) return '';
  const s = String(d).trim();
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    return `${parseInt(isoMatch[3], 10)}/${parseInt(isoMatch[2], 10)}/${isoMatch[1].slice(-2)}`;
  }
  const slashMatch = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (slashMatch) {
    const yr = slashMatch[3].length === 4 ? slashMatch[3].slice(-2) : slashMatch[3];
    return `${parseInt(slashMatch[1], 10)}/${parseInt(slashMatch[2], 10)}/${yr}`;
  }
  return s;
}

/**
 * Check if two date representations point to the exact same day
 */
function datesMatch(d1Str, d1Iso, d2Str, d2Iso) {
  if (d1Iso && d2Iso && String(d1Iso).trim() === String(d2Iso).trim()) return true;
  const n1 = normalizeDateStr(d1Str || d1Iso);
  const n2 = normalizeDateStr(d2Str || d2Iso);
  if (n1 && n2 && n1 === n2) return true;
  return false;
}

/**
 * Match train numbers across documents (handles prefix/suffix variants like 12703/12704)
 */
function trainsMatch(t1, t2) {
  if (!t1 || !t2 || t1 === '---' || t2 === '---') return true;
  const s1 = String(t1).trim();
  const s2 = String(t2).trim();
  return s1 === s2 || s1.includes(s2) || s2.includes(s1);
}

export interface DiaryDocumentProps {
  authToken?: string;
  categories?: any[];
  selectedCatId?: string | number;
  setSelectedCatId?: (catId: any) => void;
  selectedStaffId?: string | number;
  setSelectedStaffId?: (staffId: any) => void;
  year?: string | number;
  setYear?: (y: any) => void;
  month?: string | number;
  setMonth?: (m: any) => void;
  isEmployee?: boolean;
  lockedStaffId?: string | number;
}

export default function DiaryDocument({
  authToken: propAuthToken,
  categories = [],
  selectedCatId,
  setSelectedCatId,
  selectedStaffId: propSelectedStaffId,
  setSelectedStaffId: propSetSelectedStaffId,
  year: propYear,
  setYear: propSetYear,
  month: propMonth,
  setMonth: propSetMonth,
  isEmployee = false,
  lockedStaffId
}: DiaryDocumentProps) {
  const authToken = propAuthToken || (typeof window !== 'undefined' ? (localStorage.getItem('railway_auth_token') || localStorage.getItem('token')) : '') || '';
  const [staffList, setStaffList] = useState([]);
  const [internalStaffId, setInternalStaffId] = useState('');
  const [internalYear, setInternalYear] = useState('2026');
  const [internalMonth, setInternalMonth] = useState('8');

  const selectedStaffId = propSelectedStaffId !== undefined ? propSelectedStaffId : internalStaffId;
  const setSelectedStaffId = propSetSelectedStaffId || setInternalStaffId;
  const year = propYear !== undefined ? propYear : internalYear;
  const setYear = propSetYear || setInternalYear;
  const month = propMonth !== undefined ? propMonth : internalMonth;
  const setMonth = propSetMonth || setInternalMonth;

  // Selected row & Add Row at Selected Place state
  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [showAddRowModal, setShowAddRowModal] = useState(false);
  const [addAnchorIdx, setAddAnchorIdx] = useState<number>(0);
  const [addPlacement, setAddPlacement] = useState<'BELOW' | 'ABOVE' | 'END'>('BELOW');

  // Searchable Train Picker Modal state
  const [trainPickerModal, setTrainPickerModal] = useState<{
    isOpen: boolean;
    staffId: any;
    staffName: string;
    pfNo: string;
    designation: string;
    date: string;
    currentDuty: string;
  } | null>(null);

  const openTrainPicker = (row: any) => {
    let resolvedDate = row?.date_iso || '';
    if (!resolvedDate && row?.date_str) {
      const parts = String(row.date_str).split('/');
      if (parts.length === 3) {
        const d = String(parts[0]).padStart(2, '0');
        const m = String(parts[1]).padStart(2, '0');
        let y = parts[2];
        if (y.length === 2) y = '20' + y;
        resolvedDate = `${y}-${m}-${d}`;
      } else {
        const dNum = parseInt(row.date_str, 10);
        if (!isNaN(dNum)) {
          resolvedDate = `${year}-${String(month).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
        }
      }
    }
    if (!resolvedDate) {
      resolvedDate = `${year}-${String(month).padStart(2, '0')}-01`;
    }

    const staffObj = staffList.find((s: any) => String(s.id) === String(selectedStaffId)) || diaryData?.employee;
    setTrainPickerModal({
      isOpen: true,
      staffId: selectedStaffId,
      staffName: staffObj?.name || diaryData?.employee?.name || 'Employee',
      pfNo: staffObj?.pf_no || diaryData?.employee?.pf_no || '',
      designation: staffObj?.designation || diaryData?.employee?.designation || '',
      date: resolvedDate,
      currentDuty: row?.train_no || ''
    });
  };

  // Period / Date Range state
  const [periodPreset, setPeriodPreset] = useState(() => {
    try {
      return localStorage.getItem('railway_diary_period_preset') || 'full_month';
    } catch (e) {
      return 'full_month';
    }
  });
  const [startDate, setStartDate] = useState(() => computePresetDates('full_month', year, month).start);
  const [endDate, setEndDate] = useState(() => computePresetDates('full_month', year, month).end);

  // Sync date range when year or month changes
  useEffect(() => {
    if (periodPreset !== 'custom') {
      const dates = computePresetDates(periodPreset, year, month);
      setStartDate(dates.start);
      setEndDate(dates.end);
    }
  }, [year, month, periodPreset]);

  const handleMonthChange = (newMonth) => {
    setMonth(newMonth);
    if (periodPreset !== 'custom') {
      const dates = computePresetDates(periodPreset, year, newMonth);
      setStartDate(dates.start);
      setEndDate(dates.end);
    }
  };

  const handleYearChange = (newYear) => {
    setYear(newYear);
    if (periodPreset !== 'custom') {
      const dates = computePresetDates(periodPreset, newYear, month);
      setStartDate(dates.start);
      setEndDate(dates.end);
    }
  };

  const handlePresetSelect = (preset) => {
    setPeriodPreset(preset);
    try { localStorage.setItem('railway_diary_period_preset', preset); } catch (e) {}
    if (preset !== 'custom') {
      const dates = computePresetDates(preset, year, month);
      setStartDate(dates.start);
      setEndDate(dates.end);
    }
  };

  const handleCustomStartDate = (newStart) => {
    setStartDate(newStart);
    setPeriodPreset('custom');
  };

  const handleCustomEndDate = (newEnd) => {
    setEndDate(newEnd);
    setPeriodPreset('custom');
  };

  // Document state
  const [diaryData, setDiaryData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [syncingNtes, setSyncingNtes] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // Editable header meta
  const [editableMeta, setEditableMeta] = useState({
    name: 'K V R RAO',
    designation: 'CTI',
    t_code_no: '7133'
  });

  // Editable Page 2 bottom summary breakdown metadata (matches Image 2: NO OF W DA 24 | HP 13 19250 | 8190 | 27440 | IT 7 10852 | 4268 | 15120 | OC | 23875 | TOTAL 66435)
  const [summaryMeta, setSummaryMeta] = useState({
    nw_days: 24,
    hp_cases: 13,
    hp_amount: 19250,
    hp_gst: 8190,
    hp_total: 27440,
    it_cases: 7,
    it_amount: 10852,
    it_gst: 4268,
    it_total: 15120,
    oc_cases: 0,
    oc_amount: 23875
  });

  // Page 1 Row Count (Default: 29 rows, exactly matching Page 1 split in Image 1 up to 24/10/26)
  const [page1RowCount, setPage1RowCount] = useState(29);

  // Auto-initialize selectedCatId if categories are loaded
  useEffect(() => {
    if ((!selectedCatId || selectedCatId === '') && categories && categories.length > 0) {
      if (setSelectedCatId) {
        setSelectedCatId(categories[0].id.toString());
      }
    }
  }, [categories, selectedCatId, setSelectedCatId]);

  // Fetch staff for selected category
  useEffect(() => {
    const catParam = (selectedCatId && selectedCatId !== 'ALL') ? `?category_id=${selectedCatId}` : '';
    fetch(`${API_BASE}/staff${catParam}`, {
      headers: { 'Authorization': `Bearer ${authToken}` }
    })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data) && data.length > 0) {
          setStaffList(data);
          if (lockedStaffId) {
            setSelectedStaffId(lockedStaffId.toString());
          } else {
            const exists = data.some(s => s.id.toString() === selectedStaffId?.toString());
            if (!exists) {
              const firstValid = data.find(s => !s.name.includes('VACANT')) || data[0];
              setSelectedStaffId(firstValid.id.toString());
            }
          }
        }
      })
      .catch(console.error);
  }, [selectedCatId, categories?.length, authToken]);

  // Sorted candidate staff strictly in Alphabetical Order (A to Z by Name)
  const sortedStaffList = React.useMemo(() => {
    return [...staffList].sort((a, b) => (a.name || '').trim().localeCompare((b.name || '').trim()));
  }, [staffList]);

  // Fetch Diary Statement whenever staff, month, year, or date range changes
  const fetchDiary = () => {
    if (!selectedStaffId) return;
    setLoading(true);
    setStatusMsg('');
    setHasUnsavedChanges(false);

    const queryParams = new URLSearchParams({
      year: String(year),
      month: String(month),
      start_date: startDate || '',
      end_date: endDate || ''
    });

    fetch(`${API_BASE}/documents/diary/${selectedStaffId}?${queryParams.toString()}`, {
      cache: 'no-store',
      headers: { 'Authorization': `Bearer ${authToken}` }
    })
      .then(res => res.json())
      .then(data => {
        if (data && !data.error) {
          const normalizedRows = (data.rows || []).map((r: any) => ({
            ...r,
            cases_count: r.cases_count !== undefined && r.cases_count !== null ? r.cases_count : (r.no_of_cases !== undefined && r.no_of_cases !== null ? r.no_of_cases : null),
            collected_amount: r.collected_amount !== undefined && r.collected_amount !== null ? r.collected_amount : (r.collected_rs !== undefined && r.collected_rs !== null ? r.collected_rs : null)
          }));
          setDiaryData({
            ...data,
            rows: normalizedRows
          });
          if (data.employee) {
            setEditableMeta({
              name: data.employee.name || 'K V R RAO',
              designation: data.employee.designation || 'CTI',
              t_code_no: data.employee.t_code_no || '7133'
            });
          }
          if (data.summary_breakdown) {
            setSummaryMeta(data.summary_breakdown);
          }
        } else if (data && data.notFound) {
          setDiaryData(null);
        } else {
          console.warn('Diary notice:', data?.error);
        }
        setLoading(false);
      })
      .catch(err => {
        setLoading(false);
      });
  };

  useEffect(() => {
    if (selectedStaffId && startDate && endDate) {
      fetchDiary();
    }
  }, [selectedStaffId, startDate, endDate]);

  // Real-time synchronization across all tabs and documents
  useEffect(() => {
    const handleRosterUpdate = (e) => {
      if (e?.detail?.source === 'diary_doc_save') return;
      if (e?.detail?.source === 'staff_delete' || e?.detail?.source === 'staff_remove') {
        const catParam = (selectedCatId && selectedCatId !== 'ALL') ? `?category_id=${selectedCatId}` : '';
        fetch(`${API_BASE}/staff${catParam}`, {
          headers: { 'Authorization': `Bearer ${authToken}` }
        })
          .then(res => res.json())
          .then(data => {
            if (Array.isArray(data) && data.length > 0) {
              setStaffList(data);
              if (lockedStaffId) {
                setSelectedStaffId(lockedStaffId.toString());
                fetchDiary();
              } else {
                const exists = data.some(s => s.id.toString() === selectedStaffId?.toString());
                if (!exists) {
                  const firstValid = data.find(s => !s.name.includes('VACANT')) || data[0];
                  setSelectedStaffId(firstValid.id.toString());
                } else {
                  fetchDiary();
                }
              }
            }
          })
          .catch(() => {});
        return;
      }
      if (selectedStaffId && startDate && endDate) {
        fetchDiary();
      }
    };
    window.addEventListener('railway_roster_data_updated', handleRosterUpdate);
    window.addEventListener('railway_schedule_updated', handleRosterUpdate);
    window.addEventListener('railway_muster_updated', handleRosterUpdate);
    window.addEventListener('railway_ta_updated', handleRosterUpdate);
    window.addEventListener('railway_lr_updated', handleRosterUpdate);
    window.addEventListener('railway_earnings_updated', handleRosterUpdate);
    window.addEventListener('railway_remittance_updated', handleRosterUpdate);
    return () => {
      window.removeEventListener('railway_roster_data_updated', handleRosterUpdate);
      window.removeEventListener('railway_schedule_updated', handleRosterUpdate);
      window.removeEventListener('railway_muster_updated', handleRosterUpdate);
      window.removeEventListener('railway_ta_updated', handleRosterUpdate);
      window.removeEventListener('railway_lr_updated', handleRosterUpdate);
      window.removeEventListener('railway_earnings_updated', handleRosterUpdate);
      window.removeEventListener('railway_remittance_updated', handleRosterUpdate);
    };
  }, [selectedStaffId, startDate, endDate]);

  // Real-time instant synchronization across TA, NDA, and DIARY documents without page refresh
  useEffect(() => {
    const handleDutyTimeSync = (e) => {
      const detail = e?.detail;
      if (!detail || detail.source === 'DIARY') return;
      if (selectedStaffId && detail.staffId && String(detail.staffId) !== String(selectedStaffId)) return;
      if (detail.year && year && String(detail.year) !== String(year)) return;
      if (detail.month && month && String(detail.month) !== String(month)) return;

      setDiaryData(prev => {
        if (!prev || !prev.rows) return prev;
        let anyRowUpdated = false;
        const updatedRows = (prev.rows || []).map(row => {
          const dMatch = datesMatch(row.date_str, row.date_iso, detail.dateStr, detail.dateIso);
          if (!dMatch) return row;

          const tMatch = trainsMatch(row.train_no, detail.trainNo);
          if (!tMatch) return row;

          anyRowUpdated = true;
          const nextRow = { ...row };
          const newDep = (detail.actDep && detail.actDep !== '---') ? detail.actDep : (detail.depTime || detail.schedDep);
          const newArr = (detail.actArr && detail.actArr !== '---') ? detail.actArr : (detail.arrTime || detail.schedArr);
          if (newDep !== undefined && newDep !== '') nextRow.dep_time = newDep;
          if (newArr !== undefined && newArr !== '') nextRow.arr_time = newArr;
          return nextRow;
        });

        if (!anyRowUpdated) return prev;
        setHasUnsavedChanges(true);
        return {
          ...prev,
          rows: updatedRows
        };
      });
    };

    window.addEventListener('railway:duty-time-sync', handleDutyTimeSync);
    return () => window.removeEventListener('railway:duty-time-sync', handleDutyTimeSync);
  }, [selectedStaffId, year, month]);

  // Global Ctrl+S Shortcut to Save
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [selectedStaffId, diaryData, editableMeta, summaryMeta, authToken]);

  // Cell key navigation across 18 columns
  const handleCellKeyDown = (e, rowIndex, colIndex) => {
    const TOTAL_COLS = 18;
    const totalRows = (diaryData?.rows?.length || 0);

    if (e.key === 'ArrowRight') {
      if (e.target.selectionStart === e.target.value?.length || e.target.type === 'number') {
        e.preventDefault();
        if (colIndex < TOTAL_COLS - 1) {
          focusCell(rowIndex, colIndex + 1);
        } else if (rowIndex < totalRows - 1) {
          focusCell(rowIndex + 1, 0);
        }
      }
    } else if (e.key === 'ArrowLeft') {
      if (e.target.selectionStart === 0 || e.target.type === 'number') {
        e.preventDefault();
        if (colIndex > 0) {
          focusCell(rowIndex, colIndex - 1);
        } else if (rowIndex > 0) {
          focusCell(rowIndex - 1, TOTAL_COLS - 1);
        }
      }
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      if (rowIndex < totalRows - 1) {
        focusCell(rowIndex + 1, colIndex);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (rowIndex > 0) {
        focusCell(rowIndex - 1, colIndex);
      }
    }
  };

  const focusCell = (r, c) => {
    const input = document.querySelector(`input[data-row="${r}"][data-col="${c}"]`);
    if (input) {
      input.focus();
      if (input.select) input.select();
    }
  };

  // Universal Cell Edit Handler across all 18 columns
  const handleCellChange = (index, field, value) => {
    if (!diaryData) return;
    setHasUnsavedChanges(true);
    const updatedRows = [...(diaryData.rows || [])];
    while (updatedRows.length <= index) {
      updatedRows.push({
        id: null,
        row_order: updatedRows.length + 1,
        date_str: '',
        train_no: '',
        from_station: '',
        to_station: '',
        dep_time: '',
        arr_time: '',
        eft_from: '',
        eft_to: '',
        total_issued: null,
        cases_count: null,
        collected_amount: null,
        gst_cases: null,
        gst_amount: null,
        total_amount: null,
        remit_station: '',
        remit_mr_no: '',
        remit_date: '',
        remit_amount: null
      });
    }
    const currentRow = { ...updatedRows[index] };
    delete currentRow.isEmptyPadding;

    // Numerical columns handling
    const numFields = ['total_issued', 'cases_count', 'collected_amount', 'gst_cases', 'gst_amount', 'total_amount', 'remit_amount'];
    if (numFields.includes(field)) {
      if (value === '' || value === null) {
        currentRow[field] = null;
      } else {
        const parsed = parseFloat(value);
        currentRow[field] = isNaN(parsed) ? 0 : parsed;
      }

      if (field === 'cases_count') currentRow.no_of_cases = currentRow.cases_count;
      if (field === 'collected_amount') currentRow.collected_rs = currentRow.collected_amount;

      // Auto-sync total_amount with collected + gst if user edits collected/gst
      if (field === 'collected_amount' || field === 'gst_amount') {
        const col = currentRow.collected_amount || 0;
        const gst = currentRow.gst_amount || 0;
        if (col > 0 || gst > 0) {
          currentRow.total_amount = col + gst;
        }
      }
    } else {
      currentRow[field] = value;
    }

    // Recalculate is_same_date_as_prev flags & date_iso if date was edited
    if (field === 'date_str') {
      const mDate = String(value || '').trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
      if (mDate) {
        const dStr = mDate[1].padStart(2, '0');
        const mStr = mDate[2].padStart(2, '0');
        const yRaw = mDate[3];
        const yStr = yRaw ? (yRaw.length === 2 ? `20${yRaw}` : yRaw) : String(year);
        currentRow.date_iso = `${yStr}-${mStr}-${dStr}`;
      }
      updatedRows[index] = currentRow;
      for (let i = 0; i < updatedRows.length; i++) {
        updatedRows[i].is_same_date_as_prev = (i > 0 && updatedRows[i].date_str === updatedRows[i - 1].date_str);
      }
    } else {
      updatedRows[index] = currentRow;
    }

    // Recalculate totals
    const grandTotals = {
      total_issued: updatedRows.reduce((s, r) => s + (r.total_issued || 0), 0),
      total_cases: updatedRows.reduce((s, r) => s + (r.cases_count || 0), 0),
      total_collected: updatedRows.reduce((s, r) => s + (r.collected_amount || 0), 0),
      total_gst_cases: updatedRows.reduce((s, r) => s + (r.gst_cases || 0), 0),
      total_gst_amount: updatedRows.reduce((s, r) => s + (r.gst_amount || 0), 0),
      grand_total_amount: updatedRows.reduce((s, r) => s + (r.total_amount || 0), 0),
      total_remit_amount: updatedRows.reduce((s, r) => s + (r.remit_amount || 0), 0)
    };

    setDiaryData({
      ...diaryData,
      rows: updatedRows,
      grand_totals: grandTotals
    });

    // Real-time synchronization to TA and NDA documents
    if (['dep_time', 'arr_time'].includes(field)) {
      window.dispatchEvent(new CustomEvent('railway:duty-time-sync', {
        detail: {
          source: 'DIARY',
          staffId: selectedStaffId,
          year,
          month,
          dateStr: currentRow.date_str,
          dateIso: currentRow.date_iso,
          trainNo: currentRow.train_no,
          fromStation: currentRow.from_station,
          toStation: currentRow.to_station,
          depTime: currentRow.dep_time,
          arrTime: currentRow.arr_time,
          actDep: currentRow.dep_time,
          actArr: currentRow.arr_time,
          schedDep: currentRow.dep_time,
          schedArr: currentRow.arr_time,
          field,
          value,
          rowOrder: currentRow.row_order
        }
      }));
    }
  };

  // Header meta change
  const handleMetaChange = (field, val) => {
    setHasUnsavedChanges(true);
    setEditableMeta(prev => ({ ...prev, [field]: val }));
  };

  // Insert a row at chosen position (Above / Below / End) and recompute row_order / ditto flags / totals
  const insertRowAt = (insertIdx: number, rowValues: Record<string, any> = {}) => {
    if (!diaryData) return;
    setHasUnsavedChanges(true);
    const existing = [...(diaryData.rows || [])];
    const safeIdx = Math.max(0, Math.min(existing.length, insertIdx));
    const refRow =
      rowValues._refRow ||
      (safeIdx > 0 ? existing[safeIdx - 1] : existing[0]) ||
      null;
    const dateInfo = shiftDocumentRowDate(refRow, rowValues.dateOffsetDays || 0, year, month);

    const parsedRemitAmt = rowValues.remit_amount !== undefined && rowValues.remit_amount !== ''
      ? parseFloat(rowValues.remit_amount)
      : null;

    const newRow = {
      id: null,
      row_order: safeIdx + 1,
      page_number: safeIdx < PAGE1_ROW_COUNT ? 1 : 2,
      date_str: dateInfo.date_str,
      date_iso: dateInfo.date_iso,
      is_same_date_as_prev: false,
      train_no: rowValues.train_no !== undefined ? rowValues.train_no : '',
      from_station: rowValues.from_station !== undefined ? rowValues.from_station : '---',
      to_station: rowValues.to_station !== undefined ? rowValues.to_station : '---',
      dep_time: rowValues.dep_time !== undefined ? rowValues.dep_time : '---',
      arr_time: rowValues.arr_time !== undefined ? rowValues.arr_time : '---',
      eft_from: rowValues.eft_from ? rowValues.eft_from : null,
      eft_to: rowValues.eft_to ? rowValues.eft_to : null,
      total_issued: null,
      cases_count: null,
      collected_amount: null,
      gst_cases: null,
      gst_amount: null,
      total_amount: null,
      remit_station: rowValues.remit_station || '',
      remit_mr_no: rowValues.remit_mr_no || '',
      remit_date: parsedRemitAmt ? dateInfo.date_str : '',
      remit_amount: parsedRemitAmt !== null && !isNaN(parsedRemitAmt) ? parsedRemitAmt : null,
      is_manual_row: true
    };

    const updated = [
      ...existing.slice(0, safeIdx),
      newRow,
      ...existing.slice(safeIdx)
    ].map((r, i) => ({
      ...r,
      row_order: i + 1,
      page_number: i < PAGE1_ROW_COUNT ? 1 : 2
    }));
    for (let i = 0; i < updated.length; i++) {
      updated[i].is_same_date_as_prev = i > 0 && updated[i].date_str === updated[i - 1].date_str;
    }

    const updatedGrandTotals = {
      total_issued: updated.reduce((s, r) => s + (r.total_issued || 0), 0),
      total_cases: updated.reduce((s, r) => s + (r.cases_count || 0), 0),
      total_collected: updated.reduce((s, r) => s + (r.collected_amount || 0), 0),
      total_gst_cases: updated.reduce((s, r) => s + (r.gst_cases || 0), 0),
      total_gst_amount: updated.reduce((s, r) => s + (r.gst_amount || 0), 0),
      grand_total_amount: updated.reduce((s, r) => s + (r.total_amount || 0), 0),
      total_remit_amount: updated.reduce((s, r) => s + (r.remit_amount || 0), 0)
    };

    setDiaryData({
      ...diaryData,
      rows: updated,
      grand_totals: updatedGrandTotals
    });
    setSelectedRowIndex(safeIdx);
  };

  const handleDeleteRow = (rowIdx: number) => {
    if (!diaryData || !diaryData.rows || rowIdx < 0 || rowIdx >= diaryData.rows.length) return;
    setHasUnsavedChanges(true);
    const updated = diaryData.rows
      .filter((_, i) => i !== rowIdx)
      .map((r, i) => ({ ...r, row_order: i + 1, page_number: i < PAGE1_ROW_COUNT ? 1 : 2 }));
    for (let i = 0; i < updated.length; i++) {
      updated[i].is_same_date_as_prev = i > 0 && updated[i].date_str === updated[i - 1].date_str;
    }
    const updatedGrandTotals = {
      total_issued: updated.reduce((s, r) => s + (r.total_issued || 0), 0),
      total_cases: updated.reduce((s, r) => s + (r.cases_count || 0), 0),
      total_collected: updated.reduce((s, r) => s + (r.collected_amount || 0), 0),
      total_gst_cases: updated.reduce((s, r) => s + (r.gst_cases || 0), 0),
      total_gst_amount: updated.reduce((s, r) => s + (r.gst_amount || 0), 0),
      grand_total_amount: updated.reduce((s, r) => s + (r.total_amount || 0), 0),
      total_remit_amount: updated.reduce((s, r) => s + (r.remit_amount || 0), 0)
    };
    setDiaryData({
      ...diaryData,
      rows: updated,
      grand_totals: updatedGrandTotals
    });
    setSelectedRowIndex(updated.length > 0 ? Math.min(rowIdx, updated.length - 1) : null);
  };

  const openAddRowModal = (preferredIdx: number | null = null, preferredPlacement: 'BELOW' | 'ABOVE' | 'END' | null = null) => {
    if (!diaryData) return;
    const rows = diaryData.rows || [];
    const fallbackIdx = rows.length > 0 ? rows.length - 1 : 0;
    const anchor = preferredIdx !== null && preferredIdx >= 0 && preferredIdx < rows.length
      ? preferredIdx
      : (selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < rows.length ? selectedRowIndex : fallbackIdx);
    setAddAnchorIdx(anchor);
    setAddPlacement(preferredPlacement || (rows.length > 0 ? 'BELOW' : 'END'));
    setShowAddRowModal(true);
  };

  const handleConfirmAddRowModal = ({ placement, anchorIdx, dateOffsetDays, values }: InsertRowConfirmPayload) => {
    const rows = diaryData?.rows || [];
    const anchorRow = rows[anchorIdx] || null;
    let targetIdx = rows.length;
    if (placement === 'ABOVE') targetIdx = Math.max(0, anchorIdx);
    else if (placement === 'BELOW') targetIdx = Math.min(rows.length, anchorIdx + 1);

    insertRowAt(targetIdx, {
      _refRow: placement === 'END' ? rows[rows.length - 1] : anchorRow,
      dateOffsetDays,
      train_no: (values.train_no || '').trim(),
      from_station: (values.from_station || '').trim() || '---',
      to_station: (values.to_station || '').trim() || '---',
      dep_time: (values.dep_time || '').trim() || '---',
      arr_time: (values.arr_time || '').trim() || '---',
      eft_from: (values.eft_from || '').trim(),
      eft_to: (values.eft_to || '').trim(),
      remit_station: (values.remit_station || '').trim(),
      remit_mr_no: (values.remit_mr_no || '').trim(),
      remit_amount: (values.remit_amount || '').trim()
    });
    setShowAddRowModal(false);
    setStatusMsg(`Inserted Diary row at Row #${targetIdx + 1}. Click "Save Changes" to store.`);
    setTimeout(() => setStatusMsg(''), 5000);
  };

  // Sync real-time official arrival & departure timings directly from NTES (enquiry.indianrail.gov.in)
  const handleSyncNtes = async () => {
    if (!diaryData || !diaryData.rows || diaryData.rows.length === 0) return;
    setSyncingNtes(true);
    setStatusMsg('Connecting directly to Official NTES (enquiry.indianrail.gov.in)...');

    try {
      const res = await fetch(`${API_BASE}/train-timings/sync-ntes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify({
          legs: diaryData.rows
        })
      });

      const data = await res.json();
      if (res.ok && data.legs) {
        setHasUnsavedChanges(true);

        const updatedRows = data.legs.map(r => ({
          ...r,
          dep_time: r.act_dep || r.dep_time,
          arr_time: r.act_arr || r.arr_time
        }));

        const syncedCount = updatedRows.filter(r => r.is_synced && (r.act_dep !== '---' || r.act_arr !== '---')).length;

        setDiaryData({
          ...diaryData,
          rows: updatedRows
        });

        setStatusMsg(`Successfully synced ${syncedCount} train timings from Official NTES (enquiry.indianrail.gov.in)!`);
        setTimeout(() => setStatusMsg(''), 5000);
      } else {
        alert(data.error || 'Failed to sync with Official NTES website.');
      }
    } catch (err) {
      alert('Error connecting to Official NTES: ' + err.message);
    } finally {
      setSyncingNtes(false);
    }
  };

  const autoSaveTimerRef = useRef(null);
  const isSavingRef = useRef(false);
  const pendingSaveRef = useRef(false);

  // Save changes to database (supports explicit click and automatic background save)
  const handleSave = async (silent = false) => {
    if (!selectedStaffId || !diaryData || !diaryData.rows) return;
    if (isSavingRef.current) {
      pendingSaveRef.current = true;
      return;
    }
    isSavingRef.current = true;
    setSaving(true);
    if (!silent) setStatusMsg('Saving Diary statement...');

    try {
      const payload = {
        month_year: diaryData.month_year,
        entries: diaryData.rows,
        employee_meta: editableMeta,
        summary_breakdown: summaryMeta
      };

      // 1. Instant local storage mirror
      try {
        localStorage.setItem(`railway_diary_backup_${selectedStaffId}_${diaryData.month_year}`, JSON.stringify(payload));
      } catch (e) {}

      // 2. Database save
      const res = await fetch(`${API_BASE}/documents/diary/${selectedStaffId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${authToken}`
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (res.ok) {
        setHasUnsavedChanges(false);
        const timeStr = new Date().toLocaleTimeString();
        setStatusMsg(`Changes saved automatically (${timeStr})`);
        window.dispatchEvent(new CustomEvent('railway_earnings_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_diary_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_ta_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_remittance_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_roster_data_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_audit_updated', { detail: { source: 'diary_doc_save', staffId: selectedStaffId } }));
        setTimeout(() => setStatusMsg(''), 4500);
      } else {
        if (!silent) alert(data.error || 'Failed to save Diary statement.');
      }
    } catch (err) {
      console.error('Error saving Diary statement:', err);
      if (!silent) alert('Error saving Diary statement: ' + err.message);
    } finally {
      setSaving(false);
      isSavingRef.current = false;
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        handleSave(true);
      }
    }
  };

  // Debounced auto-save on any cell or header edit (500ms) + periodic 5s safety flush
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      handleSave(true);
    }, 500);
    const intervalId = setInterval(() => {
      if (hasUnsavedChanges && !isSavingRef.current) {
        handleSave(true);
      }
    }, 5000);

    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      clearInterval(intervalId);
    };
  }, [hasUnsavedChanges, diaryData, editableMeta, summaryMeta]);

  // Emergency auto-save on beforeunload / pagehide / tab hide (persists directly to DB with keepalive)
  useEffect(() => {
    const flushPendingDiary = () => {
      if (hasUnsavedChanges && selectedStaffId && diaryData?.rows) {
        try {
          const payload = {
            month_year: diaryData.month_year,
            entries: diaryData.rows,
            employee_meta: editableMeta,
            summary_breakdown: summaryMeta
          };
          localStorage.setItem(`railway_diary_backup_${selectedStaffId}_${diaryData.month_year}`, JSON.stringify(payload));
          fetch(`${API_BASE}/documents/diary/${selectedStaffId}`, {
            method: 'POST',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
            },
            body: JSON.stringify(payload)
          }).catch(() => {});
        } catch (e) {}
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPendingDiary();
    };
    window.addEventListener('beforeunload', flushPendingDiary);
    window.addEventListener('pagehide', flushPendingDiary);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushPendingDiary);
      window.removeEventListener('pagehide', flushPendingDiary);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasUnsavedChanges, selectedStaffId, diaryData, editableMeta, summaryMeta, authToken]);

  // Reset to auto-generated master rotation
  const handleResetToAuto = async () => {
    if (!selectedStaffId) return;
    if (!window.confirm('Reset all custom edits for this month back to the master roster rotation timetable?')) {
      return;
    }
    setResetting(true);
    setStatusMsg('');

    try {
      const res = await fetch(`${API_BASE}/documents/diary/${selectedStaffId}?year=${year}&month=${month}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      if (res.ok) {
        setStatusMsg('Reset to auto-generated master timetable.');
        fetchDiary();
        window.dispatchEvent(new CustomEvent('railway_earnings_updated', { detail: { source: 'diary_doc_reset', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_audit_updated', { detail: { source: 'diary_doc_reset', staffId: selectedStaffId } }));
        setTimeout(() => setStatusMsg(''), 4000);
      } else {
        alert('Failed to reset statement.');
      }
    } catch (err) {
      alert('Error resetting diary: ' + err.message);
    } finally {
      setResetting(false);
    }
  };

  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const handlePrint = () => {
    printElement('.diary-document-container', {
      title: `EFT_Diary_${editableMeta.name || 'Staff'}_${diaryData?.month_name || month}_${year}`,
      orientation: 'landscape',
      pageFormat: 'legal'
    });
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setStatusMsg('Generating and downloading Remittance Diary PDF...');
    try {
      await downloadPdfFromElement('.diary-document-container', `EFT_Diary_${editableMeta.name || 'Staff'}_${diaryData?.month_name || month}_${year}`, {
        orientation: 'landscape',
        format: 'legal',
        margin: [4, 4, 4, 4]
      });
      setStatusMsg('Remittance Diary PDF downloaded successfully!');
    } catch (err) {
      console.error(err);
      setStatusMsg('PDF generation failed, opened print window instead.');
    } finally {
      setDownloadingPdf(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  // 2-Page Partitioning: Page 1 holds up to page1RowCount rows (default 29), Page 2 holds remaining rows
  const PAGE1_ROW_COUNT = page1RowCount;
  const rawRows = diaryData?.rows || [];
  const rawPage1 = rawRows.slice(0, PAGE1_ROW_COUNT);
  const rawPage2 = rawRows.slice(PAGE1_ROW_COUNT);
  const PAGE2_ROW_COUNT = Math.max(rawPage2.length, 18);

  // Pad Page 1 up to PAGE1_ROW_COUNT rows for clean full-page ledger styling
  const page1Rows = [...rawPage1];
  while (page1Rows.length < PAGE1_ROW_COUNT) {
    page1Rows.push({
      isEmptyPadding: true,
      row_order: page1Rows.length + 1,
      date_str: '',
      train_no: '',
      from_station: '',
      to_station: '',
      dep_time: '',
      arr_time: '',
      eft_from: '',
      eft_to: '',
      total_issued: null,
      cases_count: null,
      collected_amount: null,
      gst_cases: null,
      gst_amount: null,
      total_amount: null,
      remit_station: '',
      remit_mr_no: '',
      remit_date: '',
      remit_amount: null
    });
  }

  // Pad Page 2 up to PAGE2_ROW_COUNT rows for clean full-page ledger styling
  const page2Rows = [...rawPage2];
  while (page2Rows.length < PAGE2_ROW_COUNT) {
    page2Rows.push({
      isEmptyPadding: true,
      row_order: PAGE1_ROW_COUNT + page2Rows.length + 1,
      date_str: '',
      train_no: '',
      from_station: '',
      to_station: '',
      dep_time: '',
      arr_time: '',
      eft_from: '',
      eft_to: '',
      total_issued: null,
      cases_count: null,
      collected_amount: null,
      gst_cases: null,
      gst_amount: null,
      total_amount: null,
      remit_station: '',
      remit_mr_no: '',
      remit_date: '',
      remit_amount: null
    });
  }

  // Page 1 Totals (dynamically computed over actual non-empty rows)
  const page1Totals = React.useMemo(() => {
    return {
      total_issued: rawPage1.reduce((s, r) => s + (parseFloat(r.total_issued) || 0), 0),
      total_cases: rawPage1.reduce((s, r) => s + (parseFloat(r.cases_count) || parseFloat(r.no_of_cases) || 0), 0),
      total_collected: rawPage1.reduce((s, r) => s + (parseFloat(r.collected_amount) || parseFloat(r.collected_rs) || 0), 0),
      total_gst_cases: rawPage1.reduce((s, r) => s + (parseFloat(r.gst_cases) || 0), 0),
      total_gst_amount: rawPage1.reduce((s, r) => s + (parseFloat(r.gst_amount) || 0), 0),
      grand_total_amount: rawPage1.reduce((s, r) => s + (parseFloat(r.total_amount) || 0), 0),
      total_remit_amount: rawPage1.reduce((s, r) => s + (parseFloat(r.remit_amount) || 0), 0)
    };
  }, [rawPage1]);

  // Grand Totals (dynamically computed across all rows on both pages)
  const grandTotals = React.useMemo(() => {
    return {
      total_issued: rawRows.reduce((s, r) => s + (parseFloat(r.total_issued) || 0), 0),
      total_cases: rawRows.reduce((s, r) => s + (parseFloat(r.cases_count) || parseFloat(r.no_of_cases) || 0), 0),
      total_collected: rawRows.reduce((s, r) => s + (parseFloat(r.collected_amount) || parseFloat(r.collected_rs) || 0), 0),
      total_gst_cases: rawRows.reduce((s, r) => s + (parseFloat(r.gst_cases) || 0), 0),
      total_gst_amount: rawRows.reduce((s, r) => s + (parseFloat(r.gst_amount) || 0), 0),
      grand_total_amount: rawRows.reduce((s, r) => s + (parseFloat(r.total_amount) || 0), 0),
      total_remit_amount: rawRows.reduce((s, r) => s + (parseFloat(r.remit_amount) || 0), 0)
    };
  }, [rawRows]);

  const cellInputStyle = {
    width: '100%',
    height: '100%',
    border: 'none',
    background: 'transparent',
    textAlign: 'center',
    fontSize: '9.5px',
    outline: 'none',
    fontFamily: 'inherit',
    color: '#000',
    padding: '2px 1px',
    boxSizing: 'border-box'
  };

  return (
    <div className="diary-document-container" style={{ padding: '12px 14px', maxWidth: '1440px', margin: '0 auto' }}>
      
      {/* Control Toolbar (Hidden during Print) */}
      <div className="no-print" style={{
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-subtle)',
        borderRadius: '16px',
        padding: '16px 20px',
        marginBottom: '24px',
        boxShadow: '0 8px 30px rgba(0, 0, 0, 0.4)'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', marginBottom: '14px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2 style={{ margin: 0, fontSize: '1.35rem', color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span></span> DIARY - E.F.T Earnings Statement
              </h2>
              <span style={{
                background: 'rgba(212, 161, 92, 0.15)',
                border: '1px solid var(--border-gold)',
                color: 'var(--primary)',
                padding: '2px 8px',
                borderRadius: '6px',
                fontSize: '0.74rem',
                fontWeight: 700,
                letterSpacing: '0.5px'
              }}>
                LEGAL LANDSCAPE (14 × 8.5 in)
              </span>
            </div>
            <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary)', fontSize: '0.82rem' }}>
              All 18 columns formatted for Legal Landscape print output.
            </p>
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={handleSyncNtes}
              disabled={syncingNtes || loading}
              className="btn btn-secondary"
              style={{ fontSize: '0.84rem', padding: '8px 14px', background: 'rgba(59, 130, 246, 0.15)', border: '1px solid #3b82f6', color: '#60a5fa', fontWeight: 600 }}
              title="Extract official live arrival & departure timings directly from NTES (enquiry.indianrail.gov.in)"
            >
              {syncingNtes ? 'Syncing NTES...' : 'Sync Live Timings (Official NTES)'}
            </button>
            <button
              type="button"
              onClick={() => openAddRowModal()}
              disabled={!diaryData || loading}
              className="btn btn-secondary"
              style={{ fontSize: '0.84rem', padding: '8px 14px', background: 'rgba(34, 197, 94, 0.15)', border: '1px solid #22c55e', color: '#22c55e', fontWeight: 600 }}
              title="Choose a row/position in Diary and insert a row above, below, or at the end"
            >
              + Add Row (Select Place)
            </button>
            <button
              onClick={handleResetToAuto}
              disabled={resetting || loading}
              className="btn btn-secondary"
              style={{ fontSize: '0.84rem', padding: '8px 14px', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid #ef4444', color: '#ef4444' }}
              title="Revert manual edits back to auto-generated master roster schedule"
            >
              {resetting ? 'Resetting...' : 'Reset to Auto'}
            </button>
            <button
              onClick={() => {
                const today = new Date().toISOString().split('T')[0];
                openTrainPicker({ date_iso: today, train_no: '' });
              }}
              type="button"
              className="btn btn-secondary"
              style={{
                fontSize: '0.84rem',
                padding: '8px 16px',
                background: 'linear-gradient(135deg, rgba(212, 161, 92, 0.22), rgba(212, 161, 92, 0.08))',
                border: '1.5px solid var(--border-gold)',
                color: '#fbbf24',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontWeight: 700,
                cursor: 'pointer'
              }}
              title="Search and select train worked on any date"
            >
              <span>🚆</span> Edit Train / Duty
            </button>
            <button
              onClick={() => handleSave(false)}
              disabled={saving || loading}
              className="btn btn-primary"
              style={{
                fontSize: '0.84rem',
                padding: '8px 22px',
                fontWeight: 700,
                boxShadow: hasUnsavedChanges ? '0 0 14px rgba(212, 161, 92, 0.6)' : 'none',
                background: hasUnsavedChanges ? 'linear-gradient(135deg, #e5a93c 0%, #d48b1e 100%)' : 'var(--primary)'
              }}
              title="Save all edited values to database (Ctrl+S)"
            >
              {saving ? 'Saving...' : (hasUnsavedChanges ? 'Save Changes *' : 'Save Changes')}
            </button>
            <button
              onClick={handlePrint}
              className="btn btn-secondary"
              style={{ fontSize: '0.84rem', padding: '8px 16px', background: 'rgba(212, 161, 92, 0.15)', border: '1px solid var(--border-gold)', display: 'flex', alignItems: 'center', gap: '6px' }}
              title="Print formatted on LEGAL LANDSCAPE paper size"
            >
              Print
            </button>
            <button
              onClick={handleDownloadPdf}
              className="btn btn-primary"
              disabled={downloadingPdf}
              style={{ fontSize: '0.84rem', padding: '8px 16px', background: '#2563eb', border: 'none', display: 'flex', alignItems: 'center', gap: '6px' }}
              title="Directly download PDF file"
            >
              {downloadingPdf ? 'Generating PDF...' : 'Download PDF'}
            </button>
          </div>
        </div>

        {/* Filter Controls Row */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', alignItems: 'flex-end' }}>
          {!isEmployee && (
            <div>
              <label className="form-label" style={{ fontSize: '0.76rem', marginBottom: '4px' }}>Category</label>
              <select
                className="form-input"
                value={selectedCatId}
                onChange={(e) => setSelectedCatId(e.target.value)}
                style={{ padding: '7px 10px', fontSize: '0.85rem' }}
              >
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.name} ({cat.code})</option>
                ))}
              </select>
            </div>
          )}

          <div style={{ flexGrow: 1, minWidth: '240px' }}>
            <label className="form-label" style={{ fontSize: '0.76rem', marginBottom: '4px' }}>
              {isEmployee ? 'Employee (Your Profile)' : 'Select Employee Sheet'}
            </label>
            {isEmployee ? (
              <div style={{
                padding: '7px 12px',
                borderRadius: '8px',
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#38bdf8',
                fontWeight: 700,
                fontSize: '0.86rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                <span>👤</span>
                <span>{staffList.find(s => String(s.id) === String(selectedStaffId))?.name || 'My Diary Sheet'} (Locked to Your Profile)</span>
              </div>
            ) : (
              <SearchableStaffSelect
                staffList={sortedStaffList}
                value={selectedStaffId}
                onChange={(val) => setSelectedStaffId(val)}
              />
            )}
          </div>

          <div>
            <label className="form-label" style={{ fontSize: '0.76rem', marginBottom: '4px' }}>Month</label>
            <select
              className="form-input"
              value={month}
              onChange={(e) => handleMonthChange(e.target.value)}
              style={{ padding: '7px 10px', fontSize: '0.85rem' }}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {new Date(2026, i, 1).toLocaleString('en-US', { month: 'long' })}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="form-label" style={{ fontSize: '0.76rem', marginBottom: '4px' }}>Year</label>
            <select
              className="form-input"
              value={year}
              onChange={(e) => handleYearChange(e.target.value)}
              style={{ padding: '7px 10px', fontSize: '0.85rem' }}
            >
              <option value="2025">2025</option>
              <option value="2026">2026</option>
              <option value="2027">2027</option>
            </select>
          </div>

          <div>
            <label className="form-label" style={{ fontSize: '0.76rem', marginBottom: '4px', color: 'var(--primary)' }}>Page 1 Rows</label>
            <select
              className="form-input"
              value={page1RowCount}
              onChange={(e) => setPage1RowCount(parseInt(e.target.value, 10))}
              style={{ padding: '7px 10px', fontSize: '0.85rem', fontWeight: 700 }}
              title="Select rows per page to match your official physical register"
            >
              <option value={24}>24 Rows</option>
              <option value={26}>26 Rows</option>
              <option value={28}>28 Rows</option>
              <option value={29}>29 Rows (Official 2-Page Image Match)</option>
              <option value={30}>30 Rows</option>
              <option value={32}>32 Rows</option>
            </select>
          </div>
        </div>

        {/* Date Range & Period Selection */}
        <div style={{
          marginTop: '14px',
          paddingTop: '12px',
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px'
        }}>
          {/* Direct Date Range Pickers */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <div>
              <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: '3px', color: 'var(--primary)' }}>
                From Date:
              </label>
              <input
                type="date"
                className="form-input"
                value={startDate}
                onChange={(e) => handleCustomStartDate(e.target.value)}
                style={{ padding: '6px 10px', fontSize: '0.84rem', fontWeight: 600 }}
              />
            </div>

            <div>
              <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: '3px', color: 'var(--primary)' }}>
                To Date:
              </label>
              <input
                type="date"
                className="form-input"
                value={endDate}
                onChange={(e) => handleCustomEndDate(e.target.value)}
                style={{ padding: '6px 10px', fontSize: '0.84rem', fontWeight: 600 }}
              />
            </div>

            <div style={{ alignSelf: 'flex-end', marginBottom: '2px' }}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '8px',
                background: 'rgba(212, 161, 92, 0.12)',
                border: '1px solid var(--border-gold)',
                color: 'var(--primary)',
                fontSize: '0.8rem',
                fontWeight: 700
              }}>
                <span>Period:</span>
                <span>{startDate.split('-').reverse().join('/')} → {endDate.split('-').reverse().join('/')}</span>
              </span>
            </div>
          </div>

          {/* Quick Period Presets */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginRight: '4px' }}>
              Quick Presets:
            </span>
            <button
              type="button"
              onClick={() => handlePresetSelect('full_month')}
              className="btn"
              style={{
                fontSize: '0.76rem',
                padding: '4px 9px',
                borderRadius: '6px',
                background: periodPreset === 'full_month' ? 'var(--primary)' : 'rgba(255, 255, 255, 0.06)',
                color: periodPreset === 'full_month' ? '#000' : 'var(--color-text-primary)',
                fontWeight: periodPreset === 'full_month' ? 700 : 500,
                border: '1px solid var(--border-glass)'
              }}
            >
              {(() => {
                const now = new Date();
                const isCur = now.getFullYear() === parseInt(year, 10) && (now.getMonth() + 1) === parseInt(month, 10);
                return isCur ? `Up-to-Date (Prev 30th – ${now.getDate()}th)` : 'Prev 30th to Month-End';
              })()}
            </button>
            <button
              type="button"
              onClick={() => handlePresetSelect('wage_period')}
              className="btn"
              style={{
                fontSize: '0.76rem',
                padding: '4px 9px',
                borderRadius: '6px',
                background: periodPreset === 'wage_period' ? 'var(--primary)' : 'rgba(255, 255, 255, 0.06)',
                color: periodPreset === 'wage_period' ? '#000' : 'var(--color-text-primary)',
                fontWeight: periodPreset === 'wage_period' ? 700 : 500,
                border: '1px solid var(--border-glass)'
              }}
              title="11th of previous month to 10th of selected month"
            >
              ⏱️ 11th – 10th (Wage Period)
            </button>
            <button
              type="button"
              onClick={() => handlePresetSelect('fortnight_1')}
              className="btn"
              style={{
                fontSize: '0.76rem',
                padding: '4px 9px',
                borderRadius: '6px',
                background: periodPreset === 'fortnight_1' ? 'var(--primary)' : 'rgba(255, 255, 255, 0.06)',
                color: periodPreset === 'fortnight_1' ? '#000' : 'var(--color-text-primary)',
                fontWeight: periodPreset === 'fortnight_1' ? 700 : 500,
                border: '1px solid var(--border-glass)'
              }}
            >
              1st – 15th
            </button>
            <button
              type="button"
              onClick={() => handlePresetSelect('fortnight_2')}
              className="btn"
              style={{
                fontSize: '0.76rem',
                padding: '4px 9px',
                borderRadius: '6px',
                background: periodPreset === 'fortnight_2' ? 'var(--primary)' : 'rgba(255, 255, 255, 0.06)',
                color: periodPreset === 'fortnight_2' ? '#000' : 'var(--color-text-primary)',
                fontWeight: periodPreset === 'fortnight_2' ? 700 : 500,
                border: '1px solid var(--border-glass)'
              }}
            >
              16th – End
            </button>
          </div>
        </div>

        {/* Period Summary Bar */}
        <div style={{
          marginTop: '10px',
          padding: '8px 14px',
          borderRadius: '8px',
          background: 'rgba(59, 130, 246, 0.08)',
          border: '1px solid rgba(59, 130, 246, 0.25)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          fontSize: '0.82rem'
        }}>
          <div style={{ color: '#93c5fd', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Period: <strong>{startDate.split('-').reverse().join('/')}</strong> to <strong>{endDate.split('-').reverse().join('/')}</strong></span>
            <span style={{ color: 'var(--color-text-muted)' }}>•</span>
            <span>Total Issued: <strong style={{ color: '#fbbf24' }}>{grandTotals.total_issued || 0}</strong></span>
            <span style={{ color: 'var(--color-text-muted)' }}>•</span>
            <span>Total Cases: <strong style={{ color: '#fbbf24' }}>{grandTotals.total_cases || 0}</strong></span>
            <span style={{ color: 'var(--color-text-muted)' }}>•</span>
            <span>Grand Total: <strong style={{ color: '#34d399' }}>₹{grandTotals.grand_total_amount || 0}</strong></span>
          </div>
        </div>

        {/* Status / Unsaved indicator */}
        <div style={{ marginTop: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          {statusMsg ? (
            <div style={{ color: 'var(--success)', fontWeight: 600, fontSize: '0.88rem' }}>
              {statusMsg}
            </div>
          ) : hasUnsavedChanges ? (
            <div style={{ color: '#f59e0b', fontWeight: 600, fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span></span> Unsaved edits in Diary. Press <strong>Ctrl+S</strong> or click <strong>Save Changes</strong> to store.
            </div>
          ) : (
            <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>
              All edits & calculated EFT earnings saved to database.
            </div>
          )}
        </div>

        {/* Sticky Quick Row-Placement Bar */}
        <div style={{ marginTop: '10px' }}>
          <DocumentRowQuickBar
            hasSelection={selectedRowIndex !== null}
            selectionSummary={selectedRowIndex !== null && diaryData?.rows?.[selectedRowIndex] ? (
              <span>
                Row #{selectedRowIndex + 1} (Page {selectedRowIndex < PAGE1_ROW_COUNT ? 1 : 2}) •{' '}
                <strong>{diaryData.rows[selectedRowIndex].date_str || '(No date)'}</strong>{' '}
                {diaryData.rows[selectedRowIndex].train_no ? `— Tr. ${diaryData.rows[selectedRowIndex].train_no}` : ''}
              </span>
            ) : undefined}
            emptyHint="Click any row in Page 1 or Page 2 below to select it, then insert Above / Below or Delete"
            onInsertAbove={() => {
              if (selectedRowIndex !== null) openAddRowModal('above', selectedRowIndex);
            }}
            onInsertBelow={() => {
              if (selectedRowIndex !== null) openAddRowModal('below', selectedRowIndex);
            }}
            onOpenModal={() => openAddRowModal(selectedRowIndex !== null ? 'below' : 'end', selectedRowIndex ?? undefined)}
            onDeleteSelected={() => {
              if (selectedRowIndex !== null) handleDeleteRow(selectedRowIndex);
            }}
          />
        </div>
      </div>

      {/* Print Stylesheet for LEGAL LANDSCAPE PAPER SIZE (14 × 8.5 in) FIT TO PAGE */}
      <style>{`
        .diary-row-selected td {
          background: rgba(251, 191, 36, 0.22) !important;
        }
        @page {
          size: legal landscape;
          margin: 4mm 6mm;
        }
        @media print {
          .diary-row-selected td {
            background: transparent !important;
          }
          html, body, #root, .app-container, .main-content {
            display: block !important;
            background: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            height: auto !important;
            min-height: auto !important;
            overflow: visible !important;
          }
          .no-print {
            display: none !important;
          }
          .diary-document-container {
            padding: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
            width: 100% !important;
          }
          .diary-page-sheet {
            box-shadow: none !important;
            border: none !important;
            padding: 3mm 4mm !important;
            page-break-after: always !important;
            break-after: page !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
            width: 100% !important;
            max-width: 355.6mm !important;
            height: auto !important;
            margin: 0 auto !important;
            overflow: visible !important;
          }
          .diary-page-sheet:last-child {
            page-break-after: auto !important;
            break-after: auto !important;
          }
          input {
            border: none !important;
            background: transparent !important;
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
        .diary-cell input:hover {
          background: rgba(212, 161, 92, 0.08) !important;
          border: 1px solid rgba(212, 161, 92, 0.4) !important;
        }
        .diary-cell input:focus {
          background: rgba(212, 161, 92, 0.16) !important;
          border: 1px solid #d4a15c !important;
          box-shadow: 0 0 4px rgba(212, 161, 92, 0.6) !important;
        }
      `}</style>

      {/* ----------------------------------------------------
         OFFICIAL 2-PAGE DIARY / E.F.T EARNINGS STATEMENT (LEGAL LANDSCAPE - 100% FULL PAGE FILL)
         ---------------------------------------------------- */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--color-text-secondary)' }}>
          <div style={{ fontSize: '2rem', marginBottom: '10px' }}></div>
          Generating Diary Statement...
        </div>
      ) : diaryData ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '30px', alignItems: 'center' }}>
          
          {/* ====================================================
             PAGE 1 OF 2 (LEGAL LANDSCAPE - 100% FULL PAGE FILL)
             ==================================================== */}
          <div className="diary-page-sheet diary-document-paper printable-document-sheet" style={{
            background: '#ffffff',
            color: '#000000',
            width: '100%',
            maxWidth: '355.6mm',
            padding: '12px 14px 14px 14px',
            borderRadius: '4px',
            boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
            fontFamily: 'Arial, Helvetica, sans-serif',
            fontSize: '9.5px',
            lineHeight: 1.2,
            boxSizing: 'border-box',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Header Title Row */}
            <div style={{
              flex: '0 0 auto',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontWeight: 'bold',
              fontSize: '11.5px',
              marginBottom: '6px',
              paddingBottom: '2px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>E.F.T Earnings Statement of</span>
                <input
                  type="text"
                  value={editableMeta.name}
                  onChange={(e) => handleMetaChange('name', e.target.value)}
                  style={{ fontWeight: 'bold', width: '170px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>Designation</span>
                <input
                  type="text"
                  value={editableMeta.designation}
                  onChange={(e) => handleMetaChange('designation', e.target.value)}
                  style={{ fontWeight: 'bold', width: '50px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>T.Code.No.</span>
                <input
                  type="text"
                  value={editableMeta.t_code_no}
                  onChange={(e) => handleMetaChange('t_code_no', e.target.value)}
                  style={{ fontWeight: 'bold', width: '60px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div>
                <span>Month of {diaryData.month_name} {diaryData.year}</span>
              </div>

              <div>
                <span>page-1</span>
              </div>
            </div>

            {/* Mobile Scroll Hint */}
            <div className="mobile-table-scroll-hint no-print">
              <span>⇄ Swipe horizontally to view full table</span>
            </div>

            {/* 18-Column Official Table (Page 1) */}
            <div className="diary-table-wrapper document-table-scroll" style={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column' }}>
              <table className="diary-document-table" style={{
                width: '100%',
                tableLayout: 'fixed',
                borderCollapse: 'collapse',
                border: '1.5px solid #000',
                textAlign: 'center',
                fontSize: '9px'
              }}>
                <thead>
                  <tr style={{ background: '#ffffff', borderBottom: '1px solid #000', fontWeight: 'bold' }}>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '4.5%' }}>DATE</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5.5%' }}>TRAIN<br/>NO.</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '9%' }}>STATIONS</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '9%' }}>TIME</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '11.5%' }}>EFT'S ISSUED</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5%' }}>TOTAL<br/>ISSUED</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5%' }}>No. Of<br/>Cases</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '6.5%' }}>Collected<br/>E.F.T'S<br/>RS</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '10%' }}>GST</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '7.5%' }}>Total<br/>Amount of<br/>E.F.T'S &amp;<br/>Coupons</th>
                    <th colSpan="4" style={{ border: '1px solid #000', padding: '1px', width: '26.5%' }}>REMITTANCE PARTICULARS</th>
                  </tr>
                  <tr style={{ background: '#ffffff', borderBottom: '1.5px solid #000', fontWeight: 'bold' }}>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>TO</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>DEP</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>ARR</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '6%' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>TO</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>TOTAL<br/>CASES</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>AMOUNT</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>Station</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '8.5%' }}>M.R. NO.</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>Date</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '7%' }}>AMOUNT</th>
                  </tr>
                </thead>
                <tbody>
                  {page1Rows.map((row, idx) => (
                    <tr
                      key={idx}
                      className={!row.isEmptyPadding && selectedRowIndex === idx ? 'diary-row-selected' : ''}
                      onClick={() => !row.isEmptyPadding && setSelectedRowIndex(idx)}
                      onFocus={() => !row.isEmptyPadding && setSelectedRowIndex(idx)}
                      style={{ height: '18px', cursor: !row.isEmptyPadding ? 'pointer' : 'default' }}
                    >
                      {/* 0. DATE */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0, fontWeight: row.is_same_date_as_prev ? 'normal' : 'bold' }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={0}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 0)}
                          value={row.is_same_date_as_prev ? '"' : (row.date_str || '')}
                          onChange={(e) => handleCellChange(idx, 'date_str', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 1. TRAIN NO */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0, position: 'relative' }}>
                        <div style={{ display: 'flex', alignItems: 'center', width: '100%', height: '100%', position: 'relative' }}>
                          <input
                            type="text"
                            data-row={idx}
                            data-col={1}
                            onKeyDown={(e) => handleCellKeyDown(e, idx, 1)}
                            value={row.train_no || ''}
                            onChange={(e) => handleCellChange(idx, 'train_no', e.target.value)}
                            style={{
                              ...cellInputStyle,
                              paddingRight: row.date_str ? '18px' : '0',
                              fontWeight: /^(REST|CL|LAP|LHAP|CCL|SCL|NH|SICK|CR|OD|ABSENT|LEAVE|SPARE)/i.test(String(row.train_no || '').trim()) ? 'bold' : 'normal',
                              color: /^REST$/i.test(String(row.train_no || '').trim())
                                ? '#059669'
                                : /^(CL|LAP|LHAP|CCL|SCL|NH|SICK|CR|OD|ABSENT|LEAVE)$/i.test(String(row.train_no || '').trim())
                                  ? '#b45309'
                                  : '#000'
                            }}
                          />
                          {row.date_str && (
                            <button
                              type="button"
                              className="no-print"
                              onClick={() => openTrainPicker(row)}
                              title="Search and select train worked on this date"
                              style={{
                                position: 'absolute',
                                right: '1px',
                                top: '50%',
                                transform: 'translateY(-50%)',
                                background: 'rgba(212, 161, 92, 0.22)',
                                border: '1px solid rgba(212, 161, 92, 0.5)',
                                color: '#d97706',
                                borderRadius: '3px',
                                padding: '1px 3px',
                                fontSize: '8px',
                                cursor: 'pointer',
                                lineHeight: 1,
                                zIndex: 2
                              }}
                            >
                              ✏️
                            </button>
                          )}
                        </div>
                      </td>

                      {/* 2. STATION FROM */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={2}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 2)}
                          value={row.from_station || ''}
                          onChange={(e) => handleCellChange(idx, 'from_station', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 3. STATION TO */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={3}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 3)}
                          value={row.to_station || ''}
                          onChange={(e) => handleCellChange(idx, 'to_station', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 4. TIME DEP */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={4}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 4)}
                          value={row.dep_time || ''}
                          onChange={(e) => handleCellChange(idx, 'dep_time', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 5. TIME ARR */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={5}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 5)}
                          value={row.arr_time || ''}
                          onChange={(e) => handleCellChange(idx, 'arr_time', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 6. EFT FROM */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={6}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 6)}
                          value={row.eft_from || ''}
                          onChange={(e) => handleCellChange(idx, 'eft_from', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 7. EFT TO */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={7}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 7)}
                          value={row.eft_to || ''}
                          onChange={(e) => handleCellChange(idx, 'eft_to', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 8. TOTAL ISSUED */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={8}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 8)}
                          value={row.total_issued !== null && row.total_issued !== undefined ? row.total_issued : ''}
                          onChange={(e) => handleCellChange(idx, 'total_issued', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 9. NO OF CASES */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={9}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 9)}
                          value={row.cases_count !== null && row.cases_count !== undefined ? row.cases_count : ''}
                          onChange={(e) => handleCellChange(idx, 'cases_count', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 10. COLLECTED EFT RS */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={10}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 10)}
                          value={row.collected_amount !== null && row.collected_amount !== undefined ? row.collected_amount : ''}
                          onChange={(e) => handleCellChange(idx, 'collected_amount', e.target.value)}
                          style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '2px' }}
                        />
                      </td>

                      {/* 11. GST CASES */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={11}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 11)}
                          value={row.gst_cases !== null && row.gst_cases !== undefined ? row.gst_cases : ''}
                          onChange={(e) => handleCellChange(idx, 'gst_cases', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 12. GST AMOUNT */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={12}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 12)}
                          value={row.gst_amount !== null && row.gst_amount !== undefined ? row.gst_amount : ''}
                          onChange={(e) => handleCellChange(idx, 'gst_amount', e.target.value)}
                          style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '2px' }}
                        />
                      </td>

                      {/* 13. TOTAL AMOUNT */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={13}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 13)}
                          value={row.total_amount !== null && row.total_amount !== undefined ? row.total_amount : ''}
                          onChange={(e) => handleCellChange(idx, 'total_amount', e.target.value)}
                          style={{ ...cellInputStyle, textAlign: 'right', fontWeight: 'bold', paddingRight: '2px' }}
                        />
                      </td>

                      {/* 14. REMITTANCE STATION */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={14}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 14)}
                          value={row.remit_station || ''}
                          onChange={(e) => handleCellChange(idx, 'remit_station', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 15. REMITTANCE MR NO */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={15}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 15)}
                          value={row.remit_mr_no || ''}
                          onChange={(e) => handleCellChange(idx, 'remit_mr_no', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 16. REMITTANCE DATE */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="text"
                          data-row={idx}
                          data-col={16}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 16)}
                          value={row.remit_date || ''}
                          onChange={(e) => handleCellChange(idx, 'remit_date', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* 17. REMITTANCE AMOUNT */}
                      <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                        <input
                          type="number"
                          data-row={idx}
                          data-col={17}
                          onKeyDown={(e) => handleCellKeyDown(e, idx, 17)}
                          value={row.remit_amount !== null && row.remit_amount !== undefined ? row.remit_amount : ''}
                          onChange={(e) => handleCellChange(idx, 'remit_amount', e.target.value)}
                          style={{ ...cellInputStyle, textAlign: 'right', fontWeight: 'bold', paddingRight: '2px' }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>

                {/* Page 1 Subtotals Footer */}
                <tfoot>
                  <tr style={{ background: '#ffffff', fontWeight: 'bold', borderTop: '1.5px solid #000', height: '22px' }}>
                    <td colSpan="8" style={{ border: '1px solid #000', textAlign: 'center', fontSize: '9.5px' }}>TOTAL (PAGE 1)</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_issued || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_collected || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_gst_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_gst_amount || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px', background: 'rgba(212, 161, 92, 0.08)' }}>{page1Totals.grand_total_amount || ''}</td>
                    <td colSpan="3" style={{ border: '1px solid #000' }}></td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_remit_amount || ''}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>


          {/* ====================================================
             PAGE 2 OF 2 (LEGAL LANDSCAPE - 100% FULL PAGE FILL)
             ==================================================== */}
          <div className="diary-page-sheet diary-document-paper printable-document-sheet" style={{
            background: '#ffffff',
            color: '#000000',
            width: '100%',
            maxWidth: '355.6mm',
            padding: '12px 14px 14px 14px',
            borderRadius: '4px',
            boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
            fontFamily: 'Arial, Helvetica, sans-serif',
            fontSize: '9.5px',
            lineHeight: 1.2,
            boxSizing: 'border-box',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Header Title Row (Page 2 - exact format matching Page 1) */}
            <div style={{
              flex: '0 0 auto',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontWeight: 'bold',
              fontSize: '11.5px',
              marginBottom: '6px',
              paddingBottom: '2px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>E.F.T Earnings Statement of</span>
                <input
                  type="text"
                  value={editableMeta.name}
                  onChange={(e) => handleMetaChange('name', e.target.value)}
                  style={{ fontWeight: 'bold', width: '170px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>Designation</span>
                <input
                  type="text"
                  value={editableMeta.designation}
                  onChange={(e) => handleMetaChange('designation', e.target.value)}
                  style={{ fontWeight: 'bold', width: '50px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span>T.Code.No.</span>
                <input
                  type="text"
                  value={editableMeta.t_code_no}
                  onChange={(e) => handleMetaChange('t_code_no', e.target.value)}
                  style={{ fontWeight: 'bold', width: '60px', border: '1px solid transparent', background: 'transparent', outline: 'none', fontSize: '11.5px', padding: '1px 4px' }}
                />
              </div>

              <div>
                <span>Month of {diaryData?.month_name || ''} {diaryData?.year || year}</span>
              </div>

              <div>
                <span>page-2</span>
              </div>
            </div>

            {/* Mobile Scroll Hint */}
            <div className="mobile-table-scroll-hint no-print">
              <span>⇄ Swipe horizontally to view full table</span>
            </div>

            {/* 18-Column Official Table (Page 2) */}
            <div className="diary-table-wrapper document-table-scroll" style={{ flex: '1 1 auto', display: 'flex', flexDirection: 'column' }}>
              <table className="diary-document-table" style={{
                width: '100%',
                tableLayout: 'fixed',
                borderCollapse: 'collapse',
                border: '1.5px solid #000',
                textAlign: 'center',
                fontSize: '9px'
              }}>
                <thead>
                  <tr style={{ background: '#ffffff', borderBottom: '1px solid #000', fontWeight: 'bold' }}>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '4.5%' }}>DATE</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5.5%' }}>TRAIN<br/>NO.</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '9%' }}>STATIONS</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '9%' }}>TIME</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '11.5%' }}>EFT'S ISSUED</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5%' }}>TOTAL<br/>ISSUED</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '5%' }}>No. Of<br/>Cases</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '6.5%' }}>Collected<br/>E.F.T'S<br/>RS</th>
                    <th colSpan="2" style={{ border: '1px solid #000', padding: '1px', width: '10%' }}>GST</th>
                    <th rowSpan="2" style={{ border: '1px solid #000', padding: '2px 1px', width: '7.5%' }}>Total<br/>Amount of<br/>E.F.T'S &amp;<br/>Coupons</th>
                    <th colSpan="4" style={{ border: '1px solid #000', padding: '1px', width: '26.5%' }}>REMITTANCE PARTICULARS</th>
                  </tr>
                  <tr style={{ background: '#ffffff', borderBottom: '1.5px solid #000', fontWeight: 'bold' }}>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>TO</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>DEP</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>ARR</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '6%' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>TO</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '4.5%' }}>TOTAL<br/>CASES</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>AMOUNT</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>Station</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '8.5%' }}>M.R. NO.</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '5.5%' }}>Date</th>
                    <th style={{ border: '1px solid #000', padding: '1px', width: '7%' }}>AMOUNT</th>
                  </tr>
                </thead>
                <tbody>
                  {/* B/F row */}
                  <tr style={{ height: '21px', fontWeight: 'bold', background: 'rgba(212, 161, 92, 0.04)' }}>
                    <td colSpan="8" style={{ border: '1px solid #000', textAlign: 'center', fontSize: '9.5px' }}>B/F (BROUGHT FORWARD FROM PAGE 1)</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_issued || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_collected || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{page1Totals.total_gst_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_gst_amount || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.grand_total_amount || ''}</td>
                    <td colSpan="3" style={{ border: '1px solid #000' }}></td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{page1Totals.total_remit_amount || ''}</td>
                  </tr>

                  {page2Rows.map((row, p2Idx) => {
                    const actualIdx = PAGE1_ROW_COUNT + p2Idx;
                    return (
                      <tr
                        key={`p2-${p2Idx}`}
                        className={!row.isEmptyPadding && selectedRowIndex === actualIdx ? 'diary-row-selected' : ''}
                        onClick={() => !row.isEmptyPadding && setSelectedRowIndex(actualIdx)}
                        onFocus={() => !row.isEmptyPadding && setSelectedRowIndex(actualIdx)}
                        style={{ height: '21px', cursor: !row.isEmptyPadding ? 'pointer' : 'default' }}
                      >
                        {/* 0. DATE */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0, fontWeight: row.is_same_date_as_prev ? 'normal' : 'bold' }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={0}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 0)}
                            value={row.is_same_date_as_prev ? '"' : (row.date_str || '')}
                            onChange={(e) => handleCellChange(actualIdx, 'date_str', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 1. TRAIN NO */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0, position: 'relative' }}>
                          <div style={{ display: 'flex', alignItems: 'center', width: '100%', height: '100%', position: 'relative' }}>
                            <input
                              type="text"
                              data-row={actualIdx}
                              data-col={1}
                              onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 1)}
                              value={row.train_no || ''}
                              onChange={(e) => handleCellChange(actualIdx, 'train_no', e.target.value)}
                              style={{
                              ...cellInputStyle,
                              paddingRight: row.date_str ? '18px' : '0',
                              fontWeight: /^(REST|CL|LAP|LHAP|CCL|SCL|NH|SICK|CR|OD|ABSENT|LEAVE|SPARE)/i.test(String(row.train_no || '').trim()) ? 'bold' : 'normal',
                              color: /^REST$/i.test(String(row.train_no || '').trim())
                                ? '#059669'
                                : /^(CL|LAP|LHAP|CCL|SCL|NH|SICK|CR|OD|ABSENT|LEAVE)$/i.test(String(row.train_no || '').trim())
                                  ? '#b45309'
                                  : '#000'
                            }}
                            />
                            {row.date_str && (
                              <button
                                type="button"
                                className="no-print"
                                onClick={() => openTrainPicker(row)}
                                title="Search and select train worked on this date"
                                style={{
                                  position: 'absolute',
                                  right: '1px',
                                  top: '50%',
                                  transform: 'translateY(-50%)',
                                  background: 'rgba(212, 161, 92, 0.22)',
                                  border: '1px solid rgba(212, 161, 92, 0.5)',
                                  color: '#d97706',
                                  borderRadius: '3px',
                                  padding: '1px 3px',
                                  fontSize: '8px',
                                  cursor: 'pointer',
                                  lineHeight: 1,
                                  zIndex: 2
                                }}
                              >
                                ✏️
                              </button>
                            )}
                          </div>
                        </td>

                        {/* 2. STATION FROM */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={2}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 2)}
                            value={row.from_station || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'from_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 3. STATION TO */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={3}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 3)}
                            value={row.to_station || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'to_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 4. TIME DEP */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={4}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 4)}
                            value={row.dep_time || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'dep_time', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 5. TIME ARR */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={5}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 5)}
                            value={row.arr_time || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'arr_time', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 6. EFT FROM */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={6}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 6)}
                            value={row.eft_from || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'eft_from', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 7. EFT TO */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={7}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 7)}
                            value={row.eft_to || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'eft_to', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 8. TOTAL ISSUED */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={8}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 8)}
                            value={row.total_issued !== null && row.total_issued !== undefined ? row.total_issued : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'total_issued', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 9. NO OF CASES */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={9}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 9)}
                            value={row.cases_count !== null && row.cases_count !== undefined ? row.cases_count : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'cases_count', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 10. COLLECTED EFT RS */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={10}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 10)}
                            value={row.collected_amount !== null && row.collected_amount !== undefined ? row.collected_amount : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'collected_amount', e.target.value)}
                            style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '2px' }}
                          />
                        </td>

                        {/* 11. GST CASES */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={11}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 11)}
                            value={row.gst_cases !== null && row.gst_cases !== undefined ? row.gst_cases : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'gst_cases', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 12. GST AMOUNT */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={12}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 12)}
                            value={row.gst_amount !== null && row.gst_amount !== undefined ? row.gst_amount : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'gst_amount', e.target.value)}
                            style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '2px' }}
                          />
                        </td>

                        {/* 13. TOTAL AMOUNT */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={13}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 13)}
                            value={row.total_amount !== null && row.total_amount !== undefined ? row.total_amount : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'total_amount', e.target.value)}
                            style={{ ...cellInputStyle, textAlign: 'right', fontWeight: 'bold', paddingRight: '2px' }}
                          />
                        </td>

                        {/* 14. REMITTANCE STATION */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={14}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 14)}
                            value={row.remit_station || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'remit_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 15. REMITTANCE MR NO */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={15}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 15)}
                            value={row.remit_mr_no || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'remit_mr_no', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 16. REMITTANCE DATE */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="text"
                            data-row={actualIdx}
                            data-col={16}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 16)}
                            value={row.remit_date || ''}
                            onChange={(e) => handleCellChange(actualIdx, 'remit_date', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 17. REMITTANCE AMOUNT */}
                        <td className="diary-cell" style={{ border: '1px solid #000', padding: 0 }}>
                          <input
                            type="number"
                            data-row={actualIdx}
                            data-col={17}
                            onKeyDown={(e) => handleCellKeyDown(e, actualIdx, 17)}
                            value={row.remit_amount !== null && row.remit_amount !== undefined ? row.remit_amount : ''}
                            onChange={(e) => handleCellChange(actualIdx, 'remit_amount', e.target.value)}
                            style={{ ...cellInputStyle, textAlign: 'right', fontWeight: 'bold', paddingRight: '2px' }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>

                {/* Page 2 Grand Totals Footer */}
                <tfoot>
                  <tr style={{ background: '#ffffff', fontWeight: 'bold', borderTop: '1.5px solid #000', height: '22px' }}>
                    <td colSpan="8" style={{ border: '1px solid #000', textAlign: 'center', fontSize: '9.5px' }}>GRAND TOTAL</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{grandTotals.total_issued || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{grandTotals.total_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{grandTotals.total_collected || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px' }}>{grandTotals.total_gst_cases || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{grandTotals.total_gst_amount || ''}</td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px', background: 'rgba(212, 161, 92, 0.08)' }}>{grandTotals.grand_total_amount || ''}</td>
                    <td colSpan="3" style={{ border: '1px solid #000' }}></td>
                    <td style={{ border: '1px solid #000', fontSize: '9.5px', textAlign: 'right', paddingRight: '2px' }}>{grandTotals.total_remit_amount || ''}</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Bottom Summary Grid Breakdown & Signatures (Page 2) pinned flush to bottom */}
            <div style={{ flex: '0 0 auto', paddingTop: '8px' }}>
              <table style={{
                width: '100%',
                tableLayout: 'fixed',
                borderCollapse: 'collapse',
                border: '1.5px solid #000',
                textAlign: 'center',
                fontSize: '9.5px',
                fontWeight: 'bold',
                marginBottom: '8px'
              }}>
                <tbody>
                  <tr style={{ height: '21px' }}>
                    <td style={{ border: '1px solid #000', width: '85px', background: '#f8fafc' }}>NO OF W DA</td>
                    <td style={{ border: '1px solid #000', width: '50px' }}>
                      <input
                        type="number"
                        value={summaryMeta.nw_days}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, nw_days: parseInt(e.target.value, 10) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '45px', background: '#f8fafc' }}>HP</td>
                    <td style={{ border: '1px solid #000', width: '45px' }}>
                      <input
                        type="number"
                        value={summaryMeta.hp_cases}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, hp_cases: parseInt(e.target.value, 10) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.hp_amount}
                        onChange={(e) => {
                          setHasUnsavedChanges(true);
                          const amt = parseFloat(e.target.value) || 0;
                          setSummaryMeta(prev => ({ ...prev, hp_amount: amt, hp_total: amt + (parseFloat(prev.hp_gst) || 0) }));
                        }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.hp_gst}
                        onChange={(e) => {
                          setHasUnsavedChanges(true);
                          const gst = parseFloat(e.target.value) || 0;
                          setSummaryMeta(prev => ({ ...prev, hp_gst: gst, hp_total: (parseFloat(prev.hp_amount) || 0) + gst }));
                        }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.hp_total}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, hp_total: parseFloat(e.target.value) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '45px', background: '#f8fafc' }}>IT</td>
                    <td style={{ border: '1px solid #000', width: '45px' }}>
                      <input
                        type="number"
                        value={summaryMeta.it_cases}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, it_cases: parseInt(e.target.value, 10) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.it_amount}
                        onChange={(e) => {
                          setHasUnsavedChanges(true);
                          const amt = parseFloat(e.target.value) || 0;
                          setSummaryMeta(prev => ({ ...prev, it_amount: amt, it_total: amt + (parseFloat(prev.it_gst) || 0) }));
                        }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.it_gst}
                        onChange={(e) => {
                          setHasUnsavedChanges(true);
                          const gst = parseFloat(e.target.value) || 0;
                          setSummaryMeta(prev => ({ ...prev, it_gst: gst, it_total: (parseFloat(prev.it_amount) || 0) + gst }));
                        }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '70px' }}>
                      <input
                        type="number"
                        value={summaryMeta.it_total}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, it_total: parseFloat(e.target.value) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '45px', background: '#f8fafc' }}>OC</td>
                    <td style={{ border: '1px solid #000', width: '90px' }}>
                      <input
                        type="number"
                        value={summaryMeta.oc_amount}
                        onChange={(e) => { setHasUnsavedChanges(true); setSummaryMeta({ ...summaryMeta, oc_amount: parseFloat(e.target.value) || 0 }); }}
                        style={{ ...cellInputStyle, fontWeight: 'bold', textAlign: 'right', paddingRight: '2px' }}
                      />
                    </td>
                    <td style={{ border: '1px solid #000', width: '80px', background: 'rgba(212, 161, 92, 0.12)' }}>
                      TOTAL
                    </td>
                    <td style={{ border: '1px solid #000', width: '100px', background: 'rgba(212, 161, 92, 0.12)', textAlign: 'right', paddingRight: '4px', fontSize: '10.5px' }}>
                      {(parseFloat(summaryMeta.hp_total) || 0) + (parseFloat(summaryMeta.it_total) || 0) + (parseFloat(summaryMeta.oc_amount) || 0) || grandTotals.grand_total_amount || 66435}
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* Bottom Signatures pinned flush to bottom of Page 2 */}
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                fontSize: '11px',
                fontWeight: 'bold',
                paddingTop: '6px',
                paddingBottom: '2px'
              }}>
                <div>
                  <span>Controlling Officer</span>
                </div>

                <div>
                  <span>Head of the Office</span>
                </div>

                <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                  <div style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: 'rgba(34, 197, 94, 0.12)',
                    border: '1px dashed #16a34a',
                    borderRadius: '4px',
                    padding: '2px 8px',
                    fontSize: '9px',
                    color: '#15803d',
                    fontWeight: 800,
                    marginBottom: '3px'
                  }}>
                    <span>✓ DIGITALLY SIGNED • INDIAN RAILWAYS</span>
                  </div>
                  <input
                    type="text"
                    value={editableMeta.name}
                    onChange={(e) => { setHasUnsavedChanges(true); setEditableMeta({ ...editableMeta, name: e.target.value }); }}
                    style={{ fontWeight: 'bold', textAlign: 'right', border: 'none', background: 'transparent', outline: 'none', fontSize: '11px', width: '180px' }}
                  />
                  <div>
                    <input
                      type="text"
                      value={`(${editableMeta.designation || 'CTI'}/SL/GNT)`}
                      onChange={(e) => { setHasUnsavedChanges(true); setEditableMeta({ ...editableMeta, designation: e.target.value }); }}
                      style={{ fontWeight: 'normal', textAlign: 'right', border: 'none', background: 'transparent', outline: 'none', fontSize: '10px', width: '160px', color: '#555' }}
                    />
                  </div>
                </div>
              </div>
            </div>

          </div>

        </div>
      ) : (
        <div style={{
          textAlign: 'center',
          padding: '60px 20px',
          background: 'var(--bg-secondary)',
          borderRadius: '16px',
          border: '1px solid var(--border-subtle)',
          boxShadow: '0 8px 30px rgba(0, 0, 0, 0.4)'
        }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '12px' }}></div>
          <h3 style={{ color: 'var(--primary)', marginBottom: '8px' }}>Select an Employee to View Diary Statement</h3>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9rem', maxWidth: '500px', margin: '0 auto 16px' }}>
            Choose a Category and Employee from the dropdown above to load and edit their E.F.T Earnings Statement and Remittance Diary.
          </p>
          {staffList.length > 0 && (
            <button
              onClick={() => {
                const first = staffList.find(s => !s.name.includes('VACANT')) || staffList[0];
                if (first) {
                  setSelectedStaffId(first.id.toString());
                }
              }}
              className="btn btn-primary"
              style={{ padding: '8px 20px', fontWeight: 600 }}
            >
              Load First Employee ({staffList[0].name})
            </button>
          )}
        </div>
      )}
      {trainPickerModal && trainPickerModal.isOpen && (
        <TrainPickerModal
          isOpen={trainPickerModal.isOpen}
          onClose={() => setTrainPickerModal(null)}
          staffId={trainPickerModal.staffId}
          staffName={trainPickerModal.staffName}
          pfNo={trainPickerModal.pfNo}
          designation={trainPickerModal.designation}
          date={trainPickerModal.date}
          currentDuty={trainPickerModal.currentDuty}
          authToken={authToken}
          isAdmin={!isEmployee}
          onSuccess={(msg) => {
            setStatusMsg(msg);
            fetchDiary();
            window.dispatchEvent(new CustomEvent('railway_duty_updated', { detail: { staffId: trainPickerModal.staffId, date: trainPickerModal.date } }));
            setTimeout(() => setStatusMsg(''), 5000);
          }}
        />
      )}
      {diaryData && (
        <DocumentRowPlacementModal
          isOpen={showAddRowModal}
          onClose={() => setShowAddRowModal(false)}
          title="Add Row at Selected Place (Staff Diary)"
          initialAnchorIdx={addAnchorIdx}
          initialPlacement={addPlacement}
          showDateOffsetToggle={true}
          year={year}
          month={month}
          tables={[
            {
              key: 'diary',
              label: 'Diary Statement Rows',
              rows: rawRows,
              getRowSummary: (r, i) => `Row #${i + 1} — ${r.date_str || '--'} | Tr. ${r.train_no || '---'} (${r.from_station || '---'} ➔ ${r.to_station || '---'})`,
              fields: [
                { key: 'train_no', label: 'Train No.', placeholder: 'e.g. 12603' },
                { key: 'from_station', label: 'From Station', placeholder: 'e.g. --- or MAS', uppercase: true },
                { key: 'to_station', label: 'To Station', placeholder: 'e.g. GNT', uppercase: true },
                { key: 'dep_time', label: 'Dep. Time', placeholder: 'e.g. ---' },
                { key: 'arr_time', label: 'Arr. Time', placeholder: 'e.g. 00:25' },
                { key: 'eft_from', label: 'EFT From', placeholder: 'Optional' },
                { key: 'eft_to', label: 'EFT To', placeholder: 'Optional' },
                { key: 'remit_station', label: 'Remit Station', placeholder: 'e.g. GNT', uppercase: true },
                { key: 'remit_mr_no', label: 'MR No.', placeholder: 'Optional' }
              ]
            }
          ]}
          onConfirmInsert={handleConfirmAddRowModal}
        />
      )}
    </div>
  );
}
