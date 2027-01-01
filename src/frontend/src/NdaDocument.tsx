import React, { useState, useEffect, useRef, useCallback } from 'react';
import SearchableStaffSelect from './SearchableStaffSelect';
import DigitalSignatureModal from './DigitalSignatureModal';
import { getDefaultDigitalSignature } from './signatureUtils';
import { printElement, downloadPdfFromElement } from './printUtils';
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
 * Helper to parse time strings like '17:45', '5:10', '00:50', '23:30' into minutes from 00:00 (0..1439)
 */
function parseTimeToMinutes(timeStr) {
  if (!timeStr || timeStr === '---' || timeStr === '--' || timeStr === '') return null;
  const match = timeStr.trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!match) return null;
  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  if (isNaN(hours) || isNaN(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Calculate Night Duty Allowance (NDA) Points:
 * - Based on 24-hour IST clock (Night Window = 22:00 to 06:00)
 * - Number of hours worked during night window = Number of NDA points (1 hour = 1 point)
 * - Total NDA is calculated up to reaching back to return destination (Headquarters GNT)
 */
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

/**
 * Calculate Night Duty Allowance (NDA) Points:
 * - Based on 24-hour IST clock (Night Window = 22:00 to 06:00)
 * - Duty starts 30 minutes before scheduled departure (depMins - 30)
 * - Duty ends 30 minutes after actual arrival (arrMins + 30)
 * - Number of hours worked during night window = Number of NDA points (1 hour = 1 point)
 * - Total NDA is calculated up to reaching back to return destination (Headquarters GNT)
 */
function calculateNightDutyHours(depTime, arrTime, fromStn = '', toStn = '', trainNo = '') {
  const depMins = parseTimeToMinutes(depTime);
  const arrMins = parseTimeToMinutes(arrTime);

  if (depMins === null && arrMins === null) return null;

  // Daytime feeder legs have no NDA hours
  if ((trainNo === '67230' || trainNo === '17281') && toStn === 'BZA') {
    return null;
  }

  // Connecting legs reaching back to return destination GNT after overnight run
  if ((trainNo === '57201' || trainNo === '57210' || trainNo === '12703') && toStn === 'GNT') {
    return 8; // Full night duty 22:00 to 06:00 up to return destination GNT
  }
  if (trainNo === '17262' && toStn === 'GNT' && arrMins !== null) {
    return 8;
  }
  if (trainNo === '17225' && toStn === 'GTL' && arrMins !== null) {
    return 8;
  }
  if (trainNo === '17226' && toStn === 'GNT' && arrMins !== null) {
    return 8;
  }

  // Night window intervals across multi-day timeline:
  // Day -1 Night: 22:00 to 24:00 (-120 to 0)
  // Day 0 Early Morning: 00:00 to 06:00 (0 to 360)
  // Day 0 Night: 22:00 to 24:00 (1320 to 1440)
  // Day 1 Early Morning: 00:00 to 06:00 (1440 to 1800)
  // Day 1 Night: 22:00 to 24:00 (2760 to 2880)
  // Day 2 Early Morning: 00:00 to 06:00 (2880 to 3240)
  const nightIntervals = [
    [-120, 0],
    [0, 360],
    [1320, 1440],
    [1440, 1800],
    [2760, 2880],
    [2880, 3240]
  ];

  const getNightOverlap = (start, end) => {
    let overlap = 0;
    for (const [wStart, wEnd] of nightIntervals) {
      const oStart = Math.max(start, wStart);
      const oEnd = Math.min(end, wEnd);
      if (oEnd > oStart) {
        overlap += (oEnd - oStart);
      }
    }
    return overlap;
  };

  // 1. Both Departure and Arrival are known
  if (depMins !== null && arrMins !== null) {
    // Add 30 mins preparatory duty before departure and 30 mins closing duty after arrival
    const dutyStart = depMins - 30;
    let dutyEnd = arrMins + 30;
    if (arrMins < depMins) {
      // Overnight crossing midnight: arrival is on next day
      dutyEnd = 1440 + arrMins + 30;
    }

    const nightMins = getNightOverlap(dutyStart, dutyEnd);
    if (nightMins <= 0) return null;
    return Math.round(nightMins / 60);
  }

  // 2. Arrival leg from overnight journey
  if (depMins === null && arrMins !== null) {
    if (arrMins >= 720) {
      const nightMins = getNightOverlap(1320, arrMins + 30);
      if (nightMins <= 0) return null;
      return Math.round(nightMins / 60);
    }

    let priorNight = 120;
    if (trainNo === '12734') priorNight = 70;
    else if (trainNo === '12733') priorNight = 120;
    else if (trainNo === '18047') priorNight = 120;
    else if (trainNo === '17226') priorNight = 120;
    else if (trainNo === '17261') priorNight = 120;
    else if (trainNo === '20629') priorNight = 120;
    else if (trainNo === '20630') priorNight = 30;
    else if (trainNo === '12604') priorNight = 80;

    // Add 30 mins after actual arrival
    const dutyEnd = arrMins + 30;
    const morningMins = Math.max(0, Math.min(dutyEnd, 360));
    const totalNight = priorNight + morningMins;
    if (totalNight <= 0) return null;
    return Math.round(totalNight / 60);
  }

  // 3. Departure only (e.g. departure continuing into next day)
  if (depMins !== null && arrMins === null) {
    // Add 30 mins before scheduled departure
    const dutyStart = depMins - 30;
    const day1Night = getNightOverlap(dutyStart, 1440);
    let morningMins = 360;
    if (trainNo === '12604') morningMins = 345;
    else if (trainNo === '17251') morningMins = 300;
    else if (trainNo === '20630') morningMins = 355;
    else if (trainNo === '17225') morningMins = 310;
    const totalNight = day1Night + morningMins;
    if (totalNight <= 0) return null;
    return Math.round(totalNight / 60);
  }

  return null;
}

export interface NdaDocumentProps {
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

export default function NdaDocument({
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
}: NdaDocumentProps) {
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

  // Period / Date Range state
  const [periodPreset, setPeriodPreset] = useState(() => {
    try {
      return localStorage.getItem('railway_nda_period_preset') || 'full_month';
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
    try { localStorage.setItem('railway_nda_period_preset', preset); } catch (e) {}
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
  const [journalData, setJournalData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [syncingNtes, setSyncingNtes] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // Editable header & footer metadata
  const [editableMeta, setEditableMeta] = useState({
    name: '',
    designation: 'CTI',
    bill_unit: '',
    pf_no: '',
    full_name_sign: '',
    designation_sign: '(CTI/SL/GNT)',
    signature_data: null as string | null,
    signature_updated_at: null as string | null
  });

  const [showSignatureModal, setShowSignatureModal] = useState(false);

  const handleSignatureSaved = (newSig: string | null) => {
    setEditableMeta(prev => ({
      ...prev,
      signature_data: newSig,
      signature_updated_at: newSig ? new Date().toISOString() : null
    }));
    setHasUnsavedChanges(true);
  };

  const selectedStaffObj = staffList.find(s => String(s.id) === String(selectedStaffId));

  // Immediately display the individual employee's name, designation, and signature when selected
  useEffect(() => {
    if (selectedStaffObj) {
      const staffName = selectedStaffObj.name || '';
      const staffDesig = selectedStaffObj.designation || 'CTI';
      const staffHq = selectedStaffObj.hq_station || 'GNT';
      const staffPf = (selectedStaffObj.pf_no && selectedStaffObj.pf_no !== '07323475') ? selectedStaffObj.pf_no : '';
      const staffDesigSign = `(${staffDesig}/SL/${staffHq})`;
      const staffSig = selectedStaffObj.signature_data || getDefaultDigitalSignature(staffName, staffDesig, staffPf);

      setEditableMeta(prev => ({
        ...prev,
        name: staffName,
        designation: staffDesig,
        pf_no: staffPf,
        full_name_sign: staffName,
        designation_sign: staffDesigSign,
        signature_data: staffSig,
        signature_updated_at: selectedStaffObj.signature_updated_at || null
      }));
    }
  }, [selectedStaffObj]);

  const effectiveSignature = editableMeta.signature_data || (
    selectedStaffObj?.signature_data || getDefaultDigitalSignature(
      editableMeta.full_name_sign || editableMeta.name || selectedStaffObj?.name || 'Railway Employee',
      editableMeta.designation_sign || editableMeta.designation || (selectedStaffObj ? `(${selectedStaffObj.designation}/SL/${selectedStaffObj.hq_station || 'GNT'})` : '(CTI/SL/GNT)'),
      editableMeta.pf_no || selectedStaffObj?.pf_no
    )
  );

  // Auto-initialize selectedCatId if categories are loaded and selectedCatId is empty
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
  }, [selectedCatId, categories, authToken]);

  // Sorted candidate staff strictly in Alphabetical Order (A to Z by Name)
  const sortedStaffList = React.useMemo(() => {
    return [...staffList].sort((a, b) => (a.name || '').trim().localeCompare((b.name || '').trim()));
  }, [staffList]);

  // Fetch NDA Journal whenever staff, month, year, or date range changes
  const fetchJournal = () => {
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

    fetch(`${API_BASE}/documents/nda/${selectedStaffId}?${queryParams.toString()}`, {
      cache: 'no-store',
      headers: { 'Authorization': `Bearer ${authToken}` }
    })
      .then(res => res.json())
      .then(data => {
        if (data && !data.error) {
          setJournalData(data);
          if (data.employee) {
            const currentStaff = selectedStaffObj || staffList.find(s => String(s.id) === String(selectedStaffId));
            const empName = data.employee.name || currentStaff?.name || '';
            const empDesig = data.employee.designation || currentStaff?.designation || 'CTI';
            const empHq = data.employee.hq || currentStaff?.hq_station || 'GNT';
            const empPf = (data.employee.pf_no && data.employee.pf_no !== '07323475') ? data.employee.pf_no : (currentStaff?.pf_no || '');
            const empSig = data.employee.signature_data || currentStaff?.signature_data || getDefaultDigitalSignature(empName, `(${empDesig}/SL/${empHq})`, empPf);

            setEditableMeta({
              name: empName,
              designation: empDesig,
              bill_unit: (data.employee.bill_unit && data.employee.bill_unit !== '0910629') ? data.employee.bill_unit : '',
              pf_no: empPf,
              full_name_sign: empName,
              designation_sign: `(${empDesig}/SL/${empHq})`,
              signature_data: empSig,
              signature_updated_at: data.employee.signature_updated_at || null
            });
          }
        } else if (data && data.notFound) {
          setJournalData(null);
        } else {
          console.warn('NDA journal notice:', data?.error);
        }
        setLoading(false);
      })
      .catch(err => {
        setLoading(false);
      });
  };

  useEffect(() => {
    if (selectedStaffId && startDate && endDate) {
      fetchJournal();
    }
  }, [selectedStaffId, startDate, endDate]);

  // Real-time synchronization across all tabs and documents
  useEffect(() => {
    const handleRosterUpdate = (e) => {
      if (e?.detail?.source === 'nda_doc_save') return;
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
                fetchJournal();
              } else {
                const exists = data.some(s => s.id.toString() === selectedStaffId?.toString());
                if (!exists) {
                  const firstValid = data.find(s => !s.name.includes('VACANT')) || data[0];
                  setSelectedStaffId(firstValid.id.toString());
                } else {
                  fetchJournal();
                }
              }
            }
          })
          .catch(() => {});
        return;
      }
      if (selectedStaffId && startDate && endDate) {
        fetchJournal();
      }
    };
    window.addEventListener('railway_roster_data_updated', handleRosterUpdate);
    window.addEventListener('railway_schedule_updated', handleRosterUpdate);
    window.addEventListener('railway_muster_updated', handleRosterUpdate);
    window.addEventListener('railway_ta_updated', handleRosterUpdate);
    window.addEventListener('railway_diary_updated', handleRosterUpdate);
    window.addEventListener('railway_lr_updated', handleRosterUpdate);
    return () => {
      window.removeEventListener('railway_roster_data_updated', handleRosterUpdate);
      window.removeEventListener('railway_schedule_updated', handleRosterUpdate);
      window.removeEventListener('railway_muster_updated', handleRosterUpdate);
      window.removeEventListener('railway_ta_updated', handleRosterUpdate);
      window.removeEventListener('railway_diary_updated', handleRosterUpdate);
      window.removeEventListener('railway_lr_updated', handleRosterUpdate);
    };
  }, [selectedStaffId, startDate, endDate]);

  // Real-time instant synchronization across TA, NDA, and DIARY documents without page refresh
  useEffect(() => {
    const handleDutyTimeSync = (e) => {
      const detail = e?.detail;
      if (!detail || detail.source === 'NDA') return;
      if (selectedStaffId && detail.staffId && String(detail.staffId) !== String(selectedStaffId)) return;
      if (detail.year && year && String(detail.year) !== String(year)) return;
      if (detail.month && month && String(detail.month) !== String(month)) return;

      setJournalData(prev => {
        if (!prev || !prev.rows) return prev;
        let anyRowUpdated = false;
        const updatedRows = prev.rows.map(row => {
          const dMatch = datesMatch(row.date_str, row.date_iso, detail.dateStr, detail.dateIso);
          if (!dMatch) return row;

          const tMatch = trainsMatch(row.train_no, detail.trainNo);
          if (!tMatch) return row;

          anyRowUpdated = true;
          const nextRow = { ...row };
          if (detail.schedDep !== undefined && detail.schedDep !== '') nextRow.sched_dep = detail.schedDep;
          if (detail.schedArr !== undefined && detail.schedArr !== '') nextRow.sched_arr = detail.schedArr;
          if (detail.actDep !== undefined && detail.actDep !== '') nextRow.act_dep = detail.actDep;
          else if (detail.depTime !== undefined && detail.depTime !== '') {
            if (!nextRow.sched_dep || nextRow.sched_dep === '---') nextRow.sched_dep = detail.depTime;
            nextRow.act_dep = detail.depTime;
          }

          if (detail.actArr !== undefined && detail.actArr !== '') nextRow.act_arr = detail.actArr;
          else if (detail.arrTime !== undefined && detail.arrTime !== '') {
            if (!nextRow.sched_arr || nextRow.sched_arr === '---') nextRow.sched_arr = detail.arrTime;
            nextRow.act_arr = detail.arrTime;
          }

          // Recalculate night duty hours with 30-min window rule:
          // Scheduled departure time - 30m, Actual arrival time + 30m
          const depToCheck = (nextRow.sched_dep && nextRow.sched_dep !== '---') ? nextRow.sched_dep : nextRow.act_dep;
          const arrToCheck = (nextRow.act_arr && nextRow.act_arr !== '---') ? nextRow.act_arr : nextRow.sched_arr;

          const autoHours = calculateNightDutyHours(
            depToCheck,
            arrToCheck,
            nextRow.from_station,
            nextRow.to_station,
            nextRow.train_no
          );
          nextRow.night_hours = autoHours;
          return nextRow;
        });

        if (!anyRowUpdated) return prev;
        setHasUnsavedChanges(true);
        const total = updatedRows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
        return {
          ...prev,
          rows: updatedRows,
          total_night_hours: Math.round(total)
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
  }, [selectedStaffId, journalData, editableMeta, authToken]);

  // Universal Cell Edit Handler
  const handleCellChange = (index, field, value) => {
    if (!journalData) return;
    setHasUnsavedChanges(true);
    const updatedRows = [...(journalData.rows || [])];

    // Ensure array is large enough if editing a padded blank row
    while (updatedRows.length <= index) {
      updatedRows.push({
        id: null,
        row_order: updatedRows.length + 1,
        link_number: 1,
        date_str: '',
        date_iso: '',
        train_no: '',
        sched_dep: '',
        sched_arr: '',
        act_dep: '',
        act_arr: '',
        from_station: '',
        to_station: '',
        night_hours: null
      });
    }

    const currentRow = { ...updatedRows[index] };

    let processedValue = value;
    if (field === 'night_hours') {
      if (value === '' || value === null) {
        processedValue = null;
      } else {
        let num = parseFloat(value);
        if (isNaN(num) || num < 0) num = 0;
        processedValue = Math.round(num);
      }
      currentRow.night_hours = processedValue;
    } else if (['act_dep', 'act_arr', 'sched_dep', 'sched_arr', 'from_station', 'to_station', 'train_no'].includes(field)) {
      currentRow[field] = value;
      // Scheduled departure time for departure, actual arrival time for arrival (+30m window rule)
      const depToCheck = (currentRow.sched_dep && currentRow.sched_dep !== '---') ? currentRow.sched_dep : currentRow.act_dep;
      const arrToCheck = (currentRow.act_arr && currentRow.act_arr !== '---') ? currentRow.act_arr : currentRow.sched_arr;
      
      const autoHours = calculateNightDutyHours(
        depToCheck,
        arrToCheck,
        currentRow.from_station,
        currentRow.to_station,
        currentRow.train_no
      );
      currentRow.night_hours = autoHours;
    } else {
      currentRow[field] = value;
    }

    updatedRows[index] = currentRow;

    if (field === 'date_str') {
      const mDate = String(value || '').trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
      if (mDate) {
        const dStr = mDate[1].padStart(2, '0');
        const mStr = mDate[2].padStart(2, '0');
        const yRaw = mDate[3];
        const yStr = yRaw ? (yRaw.length === 2 ? `20${yRaw}` : yRaw) : String(year);
        currentRow.date_iso = `${yStr}-${mStr}-${dStr}`;
      }
      for (let i = 0; i < updatedRows.length; i++) {
        updatedRows[i].is_same_date_as_prev = (i > 0 && updatedRows[i].date_str === updatedRows[i - 1].date_str);
      }
    }

    const total = updatedRows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
    setJournalData({
      ...journalData,
      rows: updatedRows,
      total_night_hours: Math.round(total)
    });

    // Real-time synchronization to TA and Diary documents
    if (['act_dep', 'act_arr', 'sched_dep', 'sched_arr', 'dep_time', 'arr_time'].includes(field)) {
      window.dispatchEvent(new CustomEvent('railway:duty-time-sync', {
        detail: {
          source: 'NDA',
          staffId: selectedStaffId,
          year,
          month,
          dateStr: currentRow.date_str,
          dateIso: currentRow.date_iso,
          trainNo: currentRow.train_no,
          fromStation: currentRow.from_station,
          toStation: currentRow.to_station,
          schedDep: currentRow.sched_dep,
          schedArr: currentRow.sched_arr,
          actDep: currentRow.act_dep,
          actArr: currentRow.act_arr,
          depTime: (currentRow.act_dep && currentRow.act_dep !== '---') ? currentRow.act_dep : currentRow.sched_dep,
          arrTime: (currentRow.act_arr && currentRow.act_arr !== '---') ? currentRow.act_arr : currentRow.sched_arr,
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

  // Insert row at chosen index (Above / Below / End) and recompute row_order / ditto flags / NDA total
  const insertRowAt = (insertIdx: number, rowValues: Record<string, any> = {}) => {
    if (!journalData) return;
    setHasUnsavedChanges(true);
    const existing = [...(journalData.rows || [])];
    const safeIdx = Math.max(0, Math.min(existing.length, insertIdx));
    const refRow =
      rowValues._refRow ||
      (safeIdx > 0 ? existing[safeIdx - 1] : existing[0]) ||
      null;
    const dateInfo = shiftDocumentRowDate(refRow, rowValues.dateOffsetDays || 0, year, month);

    const trainNoVal = rowValues.train_no !== undefined ? rowValues.train_no : '';
    const fromVal = rowValues.from_station !== undefined ? rowValues.from_station : '---';
    const toVal = rowValues.to_station !== undefined ? rowValues.to_station : '---';
    const schedDepVal = rowValues.sched_dep !== undefined ? rowValues.sched_dep : '---';
    const schedArrVal = rowValues.sched_arr !== undefined ? rowValues.sched_arr : '---';
    const actDepVal = rowValues.act_dep !== undefined ? rowValues.act_dep : '---';
    const actArrVal = rowValues.act_arr !== undefined ? rowValues.act_arr : '---';

    const explicitHrs = rowValues.night_hours !== undefined && rowValues.night_hours !== ''
      ? Math.round(Math.max(0, parseFloat(rowValues.night_hours)))
      : null;
    const computedHrs = explicitHrs !== null && !isNaN(explicitHrs)
      ? explicitHrs
      : calculateNightDutyHours(
          schedDepVal && schedDepVal !== '---' ? schedDepVal : actDepVal,
          actArrVal && actArrVal !== '---' ? actArrVal : schedArrVal,
          fromVal,
          toVal,
          trainNoVal
        );

    const newRow = {
      id: null,
      row_order: safeIdx + 1,
      link_number: refRow?.link_number || 1,
      date_str: dateInfo.date_str,
      date_iso: dateInfo.date_iso,
      is_same_date_as_prev: false,
      train_no: trainNoVal,
      sched_dep: schedDepVal,
      sched_arr: schedArrVal,
      act_dep: actDepVal,
      act_arr: actArrVal,
      from_station: fromVal,
      to_station: toVal,
      night_hours: computedHrs,
      is_manual_row: true
    };

    const updated = [
      ...existing.slice(0, safeIdx),
      newRow,
      ...existing.slice(safeIdx)
    ].map((r, i) => ({
      ...r,
      row_order: i + 1
    }));
    for (let i = 0; i < updated.length; i++) {
      updated[i].is_same_date_as_prev = i > 0 && updated[i].date_str === updated[i - 1].date_str;
    }

    const total = updated.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
    setJournalData({
      ...journalData,
      rows: updated,
      total_night_hours: Math.round(total)
    });
    setSelectedRowIndex(safeIdx);
  };

  const handleDeleteRow = (rowIdx: number) => {
    if (!journalData || !journalData.rows || rowIdx < 0 || rowIdx >= journalData.rows.length) return;
    setHasUnsavedChanges(true);
    const updated = journalData.rows
      .filter((_, i) => i !== rowIdx)
      .map((r, i) => ({ ...r, row_order: i + 1 }));
    for (let i = 0; i < updated.length; i++) {
      updated[i].is_same_date_as_prev = i > 0 && updated[i].date_str === updated[i - 1].date_str;
    }
    const total = updated.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
    setJournalData({
      ...journalData,
      rows: updated,
      total_night_hours: Math.round(total)
    });
    setSelectedRowIndex(updated.length > 0 ? Math.min(rowIdx, updated.length - 1) : null);
  };

  const openAddRowModal = (preferredIdx: number | null = null, preferredPlacement: 'BELOW' | 'ABOVE' | 'END' | null = null) => {
    if (!journalData) return;
    const rows = journalData.rows || [];
    const fallbackIdx = rows.length > 0 ? rows.length - 1 : 0;
    const anchor = preferredIdx !== null && preferredIdx >= 0 && preferredIdx < rows.length
      ? preferredIdx
      : (selectedRowIndex !== null && selectedRowIndex >= 0 && selectedRowIndex < rows.length ? selectedRowIndex : fallbackIdx);
    setAddAnchorIdx(anchor);
    setAddPlacement(preferredPlacement || (rows.length > 0 ? 'BELOW' : 'END'));
    setShowAddRowModal(true);
  };

  const handleConfirmAddRowModal = ({ placement, anchorIdx, dateOffsetDays, values }: InsertRowConfirmPayload) => {
    const rows = journalData?.rows || [];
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
      sched_dep: (values.sched_dep || '').trim() || '---',
      sched_arr: (values.sched_arr || '').trim() || '---',
      act_dep: (values.act_dep || '').trim() || '---',
      act_arr: (values.act_arr || '').trim() || '---',
      night_hours: (values.night_hours || '').trim()
    });
    setShowAddRowModal(false);
    setStatusMsg(`Inserted NDA row at Row #${targetIdx + 1}. Click "Save Changes" to store.`);
    setTimeout(() => setStatusMsg(''), 5000);
  };

  // Sync real-time official arrival & departure timings directly from NTES (enquiry.indianrail.gov.in)
  const handleSyncNtes = async () => {
    if (!journalData || !journalData.rows || journalData.rows.length === 0) return;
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
          legs: journalData.rows
        })
      });

      const data = await res.json();
      if (res.ok && data.legs) {
        setHasUnsavedChanges(true);

        // Update actual dep/arr and recalculate night duty hours while strictly preserving schedule times
        const updatedRows = data.legs.map((r, idx) => {
          const origRow = journalData.rows[idx] || {};
          const schedDep = origRow.sched_dep || r.sched_dep || '---';
          const schedArr = origRow.sched_arr || r.sched_arr || '---';
          const actDep = r.act_dep || r.dep_time || schedDep;
          const actArr = r.act_arr || r.arr_time || schedArr;

          const autoHours = calculateNightDutyHours(
            actDep,
            actArr,
            r.from_station || origRow.from_station,
            r.to_station || origRow.to_station,
            r.train_no || origRow.train_no
          );

          return {
            ...origRow,
            ...r,
            sched_dep: schedDep,
            sched_arr: schedArr,
            act_dep: actDep,
            act_arr: actArr,
            night_hours: autoHours !== null ? autoHours : r.night_hours
          };
        });

        const total = updatedRows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
        const syncedCount = updatedRows.filter(r => r.is_synced && (r.act_dep !== '---' || r.act_arr !== '---')).length;

        setJournalData({
          ...journalData,
          rows: updatedRows,
          total_night_hours: Math.round(total)
        });

        setStatusMsg(`Successfully synced ${syncedCount} train timings from Official NTES (enquiry.indianrail.gov.in) and recalculated NDA points!`);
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
    if (!selectedStaffId || !journalData) return;
    if (isSavingRef.current) {
      pendingSaveRef.current = true;
      return;
    }
    isSavingRef.current = true;
    setSaving(true);
    if (!silent) setStatusMsg('Saving NDA sheet...');

    try {
      const payload = {
        month_year: journalData.month_year,
        entries: journalData.rows,
        employee_meta: editableMeta
      };

      try {
        localStorage.setItem(`railway_nda_backup_${selectedStaffId}_${journalData.month_year}`, JSON.stringify(payload));
      } catch (e) {}

      const res = await fetch(`${API_BASE}/documents/nda/${selectedStaffId}`, {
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
        window.dispatchEvent(new CustomEvent('railway_ta_updated', { detail: { source: 'nda_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_diary_updated', { detail: { source: 'nda_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_roster_data_updated', { detail: { source: 'nda_doc_save', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_audit_updated', { detail: { source: 'nda_doc_save', staffId: selectedStaffId } }));
        setTimeout(() => setStatusMsg(''), 4500);
      } else {
        if (!silent) alert(data.error || 'Failed to save NDA sheet.');
      }
    } catch (err) {
      console.error('Error saving NDA sheet:', err);
      if (!silent) alert('Error saving NDA sheet: ' + err.message);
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
  }, [hasUnsavedChanges, journalData, editableMeta]);

  // Emergency auto-save on beforeunload / pagehide / tab hide (persists directly to DB with keepalive)
  useEffect(() => {
    const flushPendingNda = () => {
      if (hasUnsavedChanges && selectedStaffId && journalData?.rows) {
        try {
          const payload = {
            month_year: journalData.month_year,
            entries: journalData.rows,
            employee_meta: editableMeta
          };
          localStorage.setItem(`railway_nda_backup_${selectedStaffId}_${journalData.month_year}`, JSON.stringify(payload));
          fetch(`${API_BASE}/documents/nda/${selectedStaffId}`, {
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
      if (document.visibilityState === 'hidden') flushPendingNda();
    };
    window.addEventListener('beforeunload', flushPendingNda);
    window.addEventListener('pagehide', flushPendingNda);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushPendingNda);
      window.removeEventListener('pagehide', flushPendingNda);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasUnsavedChanges, selectedStaffId, journalData, editableMeta, authToken]);

  // Reset to auto-generated master rotation
  const handleResetToAuto = async () => {
    if (!selectedStaffId) return;
    if (!window.confirm('Reset all custom edits for this month back to the master roster rotation timetable?')) {
      return;
    }
    setResetting(true);
    setStatusMsg('');

    try {
      const res = await fetch(`${API_BASE}/documents/nda/${selectedStaffId}?year=${year}&month=${month}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      if (res.ok) {
        setStatusMsg('Reset to auto-generated master timetable.');
        fetchJournal();
        window.dispatchEvent(new CustomEvent('railway_ta_updated', { detail: { source: 'nda_doc_reset', staffId: selectedStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_audit_updated', { detail: { source: 'nda_doc_reset', staffId: selectedStaffId } }));
        setTimeout(() => setStatusMsg(''), 4000);
      } else {
        alert('Failed to reset NDA sheet.');
      }
    } catch (err) {
      alert('Error resetting NDA sheet: ' + err.message);
    } finally {
      setResetting(false);
    }
  };

  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const handlePrint = () => {
    printElement('.nda-document-container', {
      title: `NDA_Statement_${journalData?.employee?.name || 'Staff'}_${journalData?.month_name || month}_${year}`,
      orientation: 'portrait',
      pageFormat: 'legal'
    });
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setStatusMsg('Generating and downloading NDA Statement PDF...');
    try {
      await downloadPdfFromElement('.nda-document-container', `NDA_Statement_${journalData?.employee?.name || 'Staff'}_${journalData?.month_name || month}_${year}`, {
        orientation: 'portrait',
        format: 'legal',
        margin: [4, 4, 4, 4]
      });
      setStatusMsg('NDA Statement PDF downloaded successfully!');
    } catch (err) {
      console.error(err);
      setStatusMsg('PDF generation failed, opened print window instead.');
    } finally {
      setDownloadingPdf(false);
      setTimeout(() => setStatusMsg(''), 4000);
    }
  };

  // 2-Page Layout Configuration (ALWAYS 2 PAGES: Page 1 Front, Page 2 Back)
  const [pageSplitMode, setPageSplitMode] = useState<'STANDARD' | 'BALANCED'>('STANDARD');
  const PAGE1_NDA_LIMIT = 26;
  const PAGE2_NDA_TOTAL_ROWS = 26;

  const rawRows = journalData?.rows || [];
  const p1Limit = (pageSplitMode === 'BALANCED' && rawRows.length > 0)
    ? Math.max(1, Math.ceil(rawRows.length / 2))
    : PAGE1_NDA_LIMIT;

  const page1Rows = rawRows.slice(0, p1Limit);
  const page2Rows = rawRows.slice(p1Limit);

  // Pad Page 1 up to 26 rows so every employee's sheet has full ruling
  const page1Padded = [...page1Rows];
  while (page1Padded.length < PAGE1_NDA_LIMIT) {
    page1Padded.push({
      isPlaceholder: true,
      row_order: page1Padded.length + 1,
      date_str: '',
      train_no: '',
      sched_dep: '',
      sched_arr: '',
      act_dep: '',
      act_arr: '',
      from_station: '',
      to_station: '',
      night_hours: null
    });
  }

  // Pad Page 2 up to 26 rows (ALWAYS present)
  const page2Padded = [...page2Rows];
  while (page2Padded.length < PAGE2_NDA_TOTAL_ROWS) {
    page2Padded.push({
      isPlaceholder: true,
      row_order: p1Limit + page2Padded.length + 1,
      date_str: '',
      train_no: '',
      sched_dep: '',
      sched_arr: '',
      act_dep: '',
      act_arr: '',
      from_station: '',
      to_station: '',
      night_hours: null
    });
  }

  const page1Subtotal = page1Rows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
  const page2Subtotal = page2Rows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);
  const totalNightHours = page1Subtotal + page2Subtotal;

  const cellInputStyle = {
    width: '100%',
    height: '100%',
    border: 'none',
    background: 'transparent',
    textAlign: 'center',
    fontSize: '11px',
    outline: 'none',
    fontFamily: 'Arial, sans-serif',
    color: '#000',
    padding: '2px 1px',
    margin: '0px',
    boxSizing: 'border-box'
  };

  const headerInputStyle = {
    fontWeight: 'bold',
    border: 'none',
    background: 'transparent',
    outline: 'none',
    fontSize: '12px',
    fontFamily: 'Arial, sans-serif',
    padding: '0 2px',
    color: '#000'
  };

  return (
    <div className="nda-document-container" style={{ padding: '12px 14px', maxWidth: '1200px', margin: '0 auto' }}>
      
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
                <span></span> NIGHT DUTY ALLOWANCE (NDA) PARTICULAR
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
                LEGAL SIZE (FIT TO PAGE)
              </span>
            </div>
            <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary)', fontSize: '0.82rem' }}>
              Fetches scheduled departure and arrival timings from NTES reference data.
            </p>
          </div>

          {/* Action Buttons */}
          <div className="document-action-toolbar btn-group" style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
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
              disabled={!journalData || loading}
              className="btn btn-secondary"
              style={{ fontSize: '0.84rem', padding: '8px 14px', background: 'rgba(34, 197, 94, 0.15)', border: '1px solid #22c55e', color: '#22c55e', fontWeight: 600 }}
              title="Choose a row/position in NDA sheet and insert a row above, below, or at the end"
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
              type="button"
              onClick={() => setShowSignatureModal(true)}
              className="btn btn-secondary"
              style={{
                fontSize: '0.84rem',
                padding: '8px 16px',
                background: 'rgba(34, 197, 94, 0.15)',
                border: '1px solid #22c55e',
                color: '#16a34a',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontWeight: 600
              }}
              title="Add, draw, type, or customize employee digital signature"
            >
              <span>✍️</span>
              {editableMeta.signature_data ? 'Digital Signature (Custom ✓)' : 'Digital Signature (Official ✓)'}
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
              title="Print formatted on LEGAL paper size"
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
                <span>{staffList.find(s => String(s.id) === String(selectedStaffId))?.name || 'My NDA Sheet'} (Locked to Your Profile)</span>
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
          <div className="preset-tabs-mobile" style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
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
            <span>Total Night Duty: <strong style={{ color: '#fbbf24' }}>{totalNightHours} Hours</strong></span>
          </div>

          {/* 2-Page Always Guarantee & Split Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', fontWeight: 600 }}>📄 Print Layout:</span>
              <span style={{ fontSize: '0.72rem', padding: '2px 8px', borderRadius: '4px', background: 'rgba(34, 197, 94, 0.15)', color: '#22c55e', border: '1px solid rgba(34, 197, 94, 0.3)', fontWeight: 600 }}>
                ✓ Always 2 Pages (Page 1 Front / Page 2 Back)
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>Row Split:</span>
              <button
                type="button"
                onClick={() => setPageSplitMode('STANDARD')}
                className={`btn btn-xs ${pageSplitMode === 'STANDARD' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize: '0.72rem', padding: '3px 8px', fontWeight: pageSplitMode === 'STANDARD' ? 'bold' : 'normal' }}
                title="Fill Page 1 with up to 26 rows, Page 2 with continuation & back certification"
              >
                Standard (26 Front / Rest Back)
              </button>
              <button
                type="button"
                onClick={() => setPageSplitMode('BALANCED')}
                className={`btn btn-xs ${pageSplitMode === 'BALANCED' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize: '0.72rem', padding: '3px 8px', fontWeight: pageSplitMode === 'BALANCED' ? 'bold' : 'normal' }}
                title="Split rows evenly across Page 1 and Page 2"
              >
                Balanced 50/50 ({page1Rows.length} on P1 / {page2Rows.length} on P2)
              </button>
            </div>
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
              <span></span> Unsaved edits in NDA sheet. Press <strong>Ctrl+S</strong> or click <strong>Save Changes</strong> to store.
            </div>
          ) : (
            <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem' }}>
              All edits &amp; calculated NDA points saved to database. Total NDA Points: <strong>{totalNightHours}</strong>
            </div>
          )}
        </div>

        {/* Selected Row Quick Insert Bar */}
        {journalData && (
          <DocumentRowQuickBar
            hasSelection={selectedRowIndex !== null && Boolean(rawRows[selectedRowIndex])}
            selectionSummary={
              selectedRowIndex !== null && rawRows[selectedRowIndex]
                ? `Row #${selectedRowIndex + 1}: ${rawRows[selectedRowIndex].date_str || '--'} • Tr. ${rawRows[selectedRowIndex].train_no || '---'} (${rawRows[selectedRowIndex].from_station || '---'} ➔ ${rawRows[selectedRowIndex].to_station || '---'})`
                : undefined
            }
            onInsertAbove={() => openAddRowModal(selectedRowIndex, 'ABOVE')}
            onInsertBelow={() => openAddRowModal(selectedRowIndex, 'BELOW')}
            onOpenModal={() => openAddRowModal()}
            onDeleteSelected={() => {
              if (selectedRowIndex !== null && rawRows[selectedRowIndex] && window.confirm(`Remove Row #${selectedRowIndex + 1} (${rawRows[selectedRowIndex].date_str} • Tr. ${rawRows[selectedRowIndex].train_no || 'blank'})?`)) {
                handleDeleteRow(selectedRowIndex);
              }
            }}
          />
        )}
      </div>

      {/* Print Stylesheet for LEGAL PORTRAIT PAPER SIZE (8.5 × 14 in) FIT TO PAGE */}
      <style>{`
        @page {
          size: legal portrait;
          margin: 6mm 8mm;
        }
        .nda-row-selected td {
          background: rgba(251, 191, 36, 0.22) !important;
        }
        @media print {
          .nda-row-selected td {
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
          .nda-document-container {
            padding: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
            width: 100% !important;
          }
          .nda-page-sheet {
            box-shadow: none !important;
            border: none !important;
            padding: 2mm 2mm !important;
            page-break-after: always !important;
            break-after: page !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
            width: 100% !important;
            max-width: 215.9mm !important;
            height: auto !important;
            margin: 0 auto !important;
            overflow: visible !important;
          }
          input {
            border: none !important;
            background: transparent !important;
            color: #000000 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
        .nda-cell input:hover {
          background: rgba(212, 161, 92, 0.08) !important;
        }
        .nda-cell input:focus {
          background: rgba(212, 161, 92, 0.16) !important;
          outline: 1px solid #d4a15c !important;
        }
      `}</style>

      {/* ----------------------------------------------------
         OFFICIAL LEGAL PORTRAIT NIGHT DUTY ALLOWANCE (NDA) SHEET
         ALWAYS 2 PAGES (PAGE 1 FRONT / PAGE 2 BACK)
         ---------------------------------------------------- */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--color-text-secondary)' }}>
          <div style={{ fontSize: '2rem', marginBottom: '10px' }}>⏳</div>
          Generating Night Duty Allowance (NDA) Journal...
        </div>
      ) : journalData ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '32px' }}>
          {/* ====================================================
             PAGE 1 OF 2 (FRONT SIDE)
             ==================================================== */}
          <div className="nda-page-sheet nda-document-paper printable-document-sheet" style={{
            background: '#ffffff',
            color: '#000000',
            width: '100%',
            maxWidth: '215.9mm',
            padding: '12px 14px 14px 14px',
            borderRadius: '4px',
            boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
            fontFamily: 'Arial, sans-serif',
            fontSize: '10px',
            lineHeight: 1.25,
            boxSizing: 'border-box',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Header Title Section */}
            <div style={{ textAlign: 'center', marginBottom: '14px' }}>
              <h1 style={{
                margin: '0',
                fontSize: '15px',
                fontWeight: 'bold',
                letterSpacing: '0.5px',
                textTransform: 'uppercase',
                color: '#000',
                fontFamily: 'Arial, sans-serif'
              }}>
                NDA PARTICULARS FOR THE MONTH OF {journalData.month_name} - {journalData.year}
              </h1>
            </div>

            {/* Metadata Header Block: NAME, DESIG, BILL UNIT NO, PF NO */}
            <div className="document-meta-header" style={{
              display: 'grid',
              gridTemplateColumns: '65px 1fr auto',
              alignItems: 'center',
              columnGap: '12px',
              rowGap: '6px',
              fontWeight: 'bold',
              fontSize: '12px',
              color: '#000',
              fontFamily: 'Arial, sans-serif',
              borderBottom: '1.5px solid #000',
              paddingBottom: '6px',
              marginBottom: '16px'
            }}>
              {/* Row 1 */}
              <div style={{ letterSpacing: '0.5px' }}>NAME :</div>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <input
                  type="text"
                  value={editableMeta.name}
                  onChange={(e) => handleMetaChange('name', e.target.value)}
                  style={{
                    ...headerInputStyle,
                    width: '100%',
                    maxWidth: '300px',
                    letterSpacing: '0.5px'
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'flex-end' }}>
                <span style={{ letterSpacing: '0.5px' }}>DESIG:</span>
                <input
                  type="text"
                  value={editableMeta.designation}
                  onChange={(e) => handleMetaChange('designation', e.target.value)}
                  style={{
                    ...headerInputStyle,
                    width: '70px',
                    textAlign: 'left',
                    letterSpacing: '0.5px'
                  }}
                />
              </div>

              {/* Row 2 */}
              <div></div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ letterSpacing: '0.5px' }}>BILL UNIT NO:</span>
                <input
                  type="text"
                  value={editableMeta.bill_unit}
                  onChange={(e) => handleMetaChange('bill_unit', e.target.value)}
                  style={{
                    ...headerInputStyle,
                    width: '140px',
                    letterSpacing: '0.5px'
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'flex-end' }}>
                <span style={{ letterSpacing: '0.5px' }}>PF NO:</span>
                <input
                  type="text"
                  value={editableMeta.pf_no}
                  onChange={(e) => handleMetaChange('pf_no', e.target.value)}
                  style={{
                    ...headerInputStyle,
                    width: '120px',
                    textAlign: 'right',
                    letterSpacing: '0.5px'
                  }}
                />
              </div>
            </div>

            {/* Mobile Swipe Hint */}
            <div className="mobile-table-scroll-hint no-print">
              <span>⇄ Swipe horizontally to view full table</span>
            </div>

            {/* Official NDA 9-Column Table (Page 1) */}
            <div className="nda-table-wrapper document-table-scroll">
              <table className="nda-document-table" style={{
                width: '100%',
                borderCollapse: 'collapse',
                border: '1.5px solid #000',
                textAlign: 'center',
                fontSize: '11px',
                fontFamily: 'Arial, sans-serif',
                color: '#000',
                background: '#ffffff'
              }}>
                <thead>
                  <tr style={{ background: '#ffffff', borderBottom: '1px solid #000', fontWeight: 'bold', height: '24px' }}>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '8%', verticalAlign: 'middle', fontWeight: 'bold' }}>DATE</th>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>TRAIN NO</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>SCHEDULE</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>ACTUAL</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>STATIONS</th>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '2px 4px', width: '29%', verticalAlign: 'middle', fontWeight: 'bold', lineHeight: '1.25' }}>
                      TOTAL HOURS<br />
                      WORKED BETWEEN<br />
                      22:00 &amp; 06:00 HRS
                    </th>
                  </tr>
                  <tr style={{ background: '#ffffff', borderBottom: '1.5px solid #000', fontWeight: 'bold', height: '20px' }}>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>DEP.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>ARR.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>DEP.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>ARR.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>TO</th>
                  </tr>
                </thead>
                <tbody>
                  {page1Padded.map((row, p1Idx) => {
                    const isDitto = row.date_str === '"' || row.is_same_date_as_prev;
                    const displayDate = isDitto ? '"' : (row.date_str || '');
                    const displayHours = (row.night_hours !== null && row.night_hours !== undefined && row.night_hours !== '') ? row.night_hours : '';
                    const clean = (val: any) => (!val || val === '---' || val === '--') ? '' : val;

                    return (
                      <tr
                        key={`p1_${p1Idx}`}
                        className={!row.isPlaceholder && selectedRowIndex === p1Idx ? 'nda-row-selected' : ''}
                        onClick={() => !row.isPlaceholder && setSelectedRowIndex(p1Idx)}
                        onFocus={() => !row.isPlaceholder && setSelectedRowIndex(p1Idx)}
                        style={{ height: '24px', cursor: !row.isPlaceholder ? 'pointer' : 'default' }}
                      >
                        {/* 0. DATE */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle', fontWeight: isDitto ? 'normal' : 'bold' }}>
                          <input
                            type="text"
                            value={displayDate}
                            onChange={(e) => handleCellChange(p1Idx, 'date_str', e.target.value)}
                            style={{ ...cellInputStyle, fontWeight: isDitto ? 'normal' : 'bold' }}
                          />
                        </td>

                        {/* 1. TRAIN NO */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.train_no)}
                            onChange={(e) => handleCellChange(p1Idx, 'train_no', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 2. SCHEDULE DEP */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.sched_dep)}
                            onChange={(e) => handleCellChange(p1Idx, 'sched_dep', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 3. SCHEDULE ARR */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.sched_arr)}
                            onChange={(e) => handleCellChange(p1Idx, 'sched_arr', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 4. ACTUAL DEP */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.act_dep)}
                            onChange={(e) => handleCellChange(p1Idx, 'act_dep', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 5. ACTUAL ARR */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.act_arr)}
                            onChange={(e) => handleCellChange(p1Idx, 'act_arr', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 6. FROM */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.from_station)}
                            onChange={(e) => handleCellChange(p1Idx, 'from_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 7. TO */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.to_station)}
                            onChange={(e) => handleCellChange(p1Idx, 'to_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 8. TOTAL HOURS WORKED BETWEEN 22:00 & 06:00 HRS */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={displayHours}
                            onChange={(e) => handleCellChange(p1Idx, 'night_hours', e.target.value)}
                            style={{ ...cellInputStyle, fontWeight: displayHours ? 'bold' : 'normal' }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>

                {/* Sub-Total Row for Page 1 */}
                <tfoot>
                  <tr style={{ background: '#ffffff', fontWeight: 'bold', borderTop: '1.5px solid #000', height: '26px' }}>
                    <td colSpan={8} style={{ border: '1px solid #000', textAlign: 'center', fontWeight: 'bold', fontSize: '11px', letterSpacing: '0.5px' }}>
                      SUB-TOTAL C/F TO PAGE 02:
                    </td>
                    <td style={{ border: '1px solid #000', fontSize: '11.5px', fontWeight: 'bold', textAlign: 'center' }}>
                      {page1Subtotal > 0 ? page1Subtotal : ''}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Page 1 of 2 Footer Tag */}
            <div style={{ textAlign: 'center', fontSize: '9px', color: '#555', marginTop: '10px', letterSpacing: '0.5px' }}>
              — PAGE 01 OF 02 (FRONT SIDE) —
            </div>
          </div>


          {/* ====================================================
             PAGE 2 OF 2 (BACK SIDE) - ALWAYS RENDERED
             ==================================================== */}
          <div className="nda-page-sheet nda-document-paper printable-document-sheet" style={{
            background: '#ffffff',
            color: '#000000',
            width: '100%',
            maxWidth: '215.9mm',
            padding: '12px 14px 14px 14px',
            borderRadius: '4px',
            boxShadow: '0 10px 40px rgba(0,0,0,0.6)',
            fontFamily: 'Arial, sans-serif',
            fontSize: '10px',
            lineHeight: 1.25,
            boxSizing: 'border-box',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Header Title Section (Page 2 Continuation) */}
            <div style={{ textAlign: 'center', marginBottom: '10px' }}>
              <h1 style={{
                margin: '0',
                fontSize: '14px',
                fontWeight: 'bold',
                letterSpacing: '0.5px',
                textTransform: 'uppercase',
                color: '#000',
                fontFamily: 'Arial, sans-serif'
              }}>
                NDA PARTICULARS FOR THE MONTH OF {journalData.month_name} - {journalData.year} (CONTINUATION &amp; SUMMARY)
              </h1>
            </div>

            {/* Compact Metadata Sub-header on Page 2 */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontWeight: 'bold',
              fontSize: '11px',
              color: '#000',
              fontFamily: 'Arial, sans-serif',
              borderBottom: '1.5px solid #000',
              paddingBottom: '4px',
              marginBottom: '10px',
              flexWrap: 'wrap',
              gap: '6px'
            }}>
              <div>NAME: <span style={{ textTransform: 'uppercase' }}>{editableMeta.name || journalData.employee?.name}</span></div>
              <div>DESIG: <span>{editableMeta.designation || journalData.employee?.designation}</span></div>
              <div>BILL UNIT: <span>{editableMeta.bill_unit || journalData.employee?.bill_unit || '0905218'}</span></div>
              <div>PF NO: <span>{editableMeta.pf_no || journalData.employee?.pf_no}</span></div>
            </div>

            {/* Official NDA 9-Column Table (Page 2) */}
            <div className="nda-table-wrapper document-table-scroll">
              <table className="nda-document-table" style={{
                width: '100%',
                borderCollapse: 'collapse',
                border: '1.5px solid #000',
                textAlign: 'center',
                fontSize: '11px',
                fontFamily: 'Arial, sans-serif',
                color: '#000',
                background: '#ffffff'
              }}>
                <thead>
                  <tr style={{ background: '#ffffff', borderBottom: '1px solid #000', fontWeight: 'bold', height: '24px' }}>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '8%', verticalAlign: 'middle', fontWeight: 'bold' }}>DATE</th>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>TRAIN NO</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>SCHEDULE</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>ACTUAL</th>
                    <th colSpan={2} style={{ border: '1px solid #000', padding: '3px 2px', width: '18%', verticalAlign: 'middle', fontWeight: 'bold' }}>STATIONS</th>
                    <th rowSpan={2} style={{ border: '1px solid #000', padding: '2px 4px', width: '29%', verticalAlign: 'middle', fontWeight: 'bold', lineHeight: '1.25' }}>
                      TOTAL HOURS<br />
                      WORKED BETWEEN<br />
                      22:00 &amp; 06:00 HRS
                    </th>
                  </tr>
                  <tr style={{ background: '#ffffff', borderBottom: '1.5px solid #000', fontWeight: 'bold', height: '20px' }}>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>DEP.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>ARR.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>DEP.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>ARR.</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>FROM</th>
                    <th style={{ border: '1px solid #000', padding: '2px', width: '9%', verticalAlign: 'middle', fontWeight: 'bold' }}>TO</th>
                  </tr>
                </thead>
                <tbody>
                  {/* B/F from Page 01 Row */}
                  <tr style={{ height: '22px', background: 'rgba(0,0,0,0.02)', fontWeight: 'bold' }}>
                    <td colSpan={8} style={{ border: '1px solid #000', textAlign: 'center', fontSize: '10px', fontWeight: 'bold' }}>
                      B/F FROM PAGE 01
                    </td>
                    <td style={{ border: '1px solid #000', fontSize: '11px', fontWeight: 'bold', textAlign: 'center' }}>
                      {page1Subtotal > 0 ? page1Subtotal : ''}
                    </td>
                  </tr>

                  {/* Page 2 Continuation Rows & Ruled Blank Lines */}
                  {page2Padded.map((row, p2Idx) => {
                    const globalIdx = p1Limit + p2Idx;
                    const isDitto = row.date_str === '"' || row.is_same_date_as_prev;
                    const displayDate = isDitto ? '"' : (row.date_str || '');
                    const displayHours = (row.night_hours !== null && row.night_hours !== undefined && row.night_hours !== '') ? row.night_hours : '';
                    const clean = (val: any) => (!val || val === '---' || val === '--') ? '' : val;

                    return (
                      <tr
                        key={`p2_${p2Idx}`}
                        className={!row.isPlaceholder && selectedRowIndex === globalIdx ? 'nda-row-selected' : ''}
                        onClick={() => !row.isPlaceholder && setSelectedRowIndex(globalIdx)}
                        onFocus={() => !row.isPlaceholder && setSelectedRowIndex(globalIdx)}
                        style={{ height: '24px', cursor: !row.isPlaceholder ? 'pointer' : 'default' }}
                      >
                        {/* 0. DATE */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle', fontWeight: isDitto ? 'normal' : 'bold' }}>
                          <input
                            type="text"
                            value={displayDate}
                            onChange={(e) => handleCellChange(globalIdx, 'date_str', e.target.value)}
                            style={{ ...cellInputStyle, fontWeight: isDitto ? 'normal' : 'bold' }}
                          />
                        </td>

                        {/* 1. TRAIN NO */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.train_no)}
                            onChange={(e) => handleCellChange(globalIdx, 'train_no', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 2. SCHEDULE DEP */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.sched_dep)}
                            onChange={(e) => handleCellChange(globalIdx, 'sched_dep', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 3. SCHEDULE ARR */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.sched_arr)}
                            onChange={(e) => handleCellChange(globalIdx, 'sched_arr', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 4. ACTUAL DEP */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.act_dep)}
                            onChange={(e) => handleCellChange(globalIdx, 'act_dep', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 5. ACTUAL ARR */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.act_arr)}
                            onChange={(e) => handleCellChange(globalIdx, 'act_arr', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 6. FROM */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.from_station)}
                            onChange={(e) => handleCellChange(globalIdx, 'from_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 7. TO */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={clean(row.to_station)}
                            onChange={(e) => handleCellChange(globalIdx, 'to_station', e.target.value)}
                            style={cellInputStyle}
                          />
                        </td>

                        {/* 8. TOTAL HOURS WORKED BETWEEN 22:00 & 06:00 HRS */}
                        <td className="nda-cell" style={{ border: '1px solid #000', padding: 0, textAlign: 'center', verticalAlign: 'middle' }}>
                          <input
                            type="text"
                            value={displayHours}
                            onChange={(e) => handleCellChange(globalIdx, 'night_hours', e.target.value)}
                            style={{ ...cellInputStyle, fontWeight: displayHours ? 'bold' : 'normal' }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>

                {/* Final Total Row on Page 2 */}
                <tfoot>
                  <tr style={{ background: '#ffffff', fontWeight: 'bold', borderTop: '1.5px solid #000', height: '26px' }}>
                    <td colSpan={8} style={{ border: '1px solid #000', textAlign: 'center', fontWeight: 'bold', fontSize: '11px', letterSpacing: '0.5px' }}>
                      TOTAL NO OF HOURS:
                    </td>
                    <td style={{ border: '1px solid #000', fontSize: '12px', fontWeight: 'bold', textAlign: 'center' }}>
                      {totalNightHours}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Official Indian Railways Certification Box */}
            <div style={{
              marginTop: '10px',
              border: '1px solid #000',
              padding: '6px 10px',
              fontSize: '9.5px',
              lineHeight: 1.35,
              color: '#000',
              fontFamily: 'Arial, sans-serif'
            }}>
              <strong>CERTIFICATE:</strong> Certified that the railway servant(s) whose names are mentioned above was/were actually deployed during night hours as claimed above and no night allowance has previously been drawn for the same period.
            </div>

            {/* Bottom Signatures */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              fontSize: '11px',
              fontWeight: 'bold',
              paddingTop: '12px',
              paddingBottom: '8px',
              color: '#000',
              fontFamily: 'Arial, sans-serif'
            }}>
              <div>
                <div style={{ height: '24px' }}></div>
                <span>Controlling Office</span>
              </div>

              <div>
                <div style={{ height: '24px' }}></div>
                <span>Head of the office</span>
              </div>

              <div
                style={{ textAlign: 'center', cursor: 'pointer', position: 'relative' }}
                onClick={() => setShowSignatureModal(true)}
                title="Click to draw, upload or customize digital signature"
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '40px', marginBottom: '2px' }}>
                  <img
                    src={effectiveSignature}
                    alt="Digital Signature"
                    style={{ maxHeight: '34px', maxWidth: '140px', objectFit: 'contain' }}
                  />
                  <div style={{ fontSize: '7.5px', color: '#15803d', fontWeight: 'bold', letterSpacing: '0.4px', lineHeight: 1 }}>
                    ✓ DIGITALLY SIGNED
                  </div>
                </div>
                <div>
                  <input
                    type="text"
                    value={editableMeta.full_name_sign}
                    onChange={(e) => handleMetaChange('full_name_sign', e.target.value)}
                    style={{ fontWeight: 'bold', textAlign: 'center', border: 'none', background: 'transparent', outline: 'none', fontSize: '11px', width: '180px', color: '#000' }}
                  />
                </div>
                <div>
                  <input
                    type="text"
                    value={editableMeta.designation_sign}
                    onChange={(e) => handleMetaChange('designation_sign', e.target.value)}
                    style={{ fontWeight: 'bold', textAlign: 'center', border: 'none', background: 'transparent', outline: 'none', fontSize: '11px', width: '180px', color: '#000' }}
                  />
                </div>
              </div>
            </div>

            {/* Page 2 of 2 Footer Tag */}
            <div style={{ textAlign: 'center', fontSize: '9px', color: '#555', marginTop: '10px', letterSpacing: '0.5px' }}>
              — PAGE 02 OF 02 (BACK SIDE) —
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
          <h3 style={{ color: 'var(--primary)', marginBottom: '8px' }}>Select an Employee to View NDA Particulars</h3>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9rem', maxWidth: '500px', margin: '0 auto 16px' }}>
            Choose a Category and Employee from the dropdown above to load and edit their Night Duty Allowance document.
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

      {showSignatureModal && selectedStaffId && (
        <DigitalSignatureModal
          isOpen={showSignatureModal}
          onClose={() => setShowSignatureModal(false)}
          staffId={selectedStaffId}
          staffName={editableMeta.full_name_sign || editableMeta.name || ''}
          designation={editableMeta.designation_sign || editableMeta.designation || ''}
          pfNo={editableMeta.pf_no || ''}
          currentSignature={editableMeta.signature_data}
          authToken={authToken}
          onSaveSignature={handleSignatureSaved}
        />
      )}

      {journalData && (
        <DocumentRowPlacementModal
          isOpen={showAddRowModal}
          onClose={() => setShowAddRowModal(false)}
          title="Add Row at Selected Place (NDA Statement)"
          initialAnchorIdx={addAnchorIdx}
          initialPlacement={addPlacement}
          showDateOffsetToggle={true}
          year={year}
          month={month}
          tables={[
            {
              key: 'nda',
              label: 'NDA Journal Rows',
              rows: rawRows,
              getRowSummary: (r, i) => `Row #${i + 1} — ${r.date_str || '--'} | Tr. ${r.train_no || '---'} (${r.from_station || '---'} ➔ ${r.to_station || '---'}) [Act: ${r.act_dep || '---'}–${r.act_arr || '---'}]`,
              fields: [
                { key: 'train_no', label: 'Train No.', placeholder: 'e.g. 12603' },
                { key: 'from_station', label: 'From Station', placeholder: 'e.g. --- or MAS', uppercase: true },
                { key: 'to_station', label: 'To Station', placeholder: 'e.g. GNT', uppercase: true },
                { key: 'sched_dep', label: 'Sched Dep.', placeholder: 'e.g. ---' },
                { key: 'sched_arr', label: 'Sched Arr.', placeholder: 'e.g. ---' },
                { key: 'act_dep', label: 'Act Dep.', placeholder: 'e.g. ---' },
                { key: 'act_arr', label: 'Act Arr.', placeholder: 'e.g. 00:25' },
                { key: 'night_hours', label: 'Night Hours', placeholder: 'Auto or e.g. 1' }
              ]
            }
          ]}
          onConfirmInsert={handleConfirmAddRowModal}
        />
      )}
    </div>
  );
}
