import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import SearchableStaffSelect from './SearchableStaffSelect';
import DigitalSignatureModal from './DigitalSignatureModal';
import { getDefaultDigitalSignature } from './signatureUtils';
import { printElement, downloadPdfFromElement } from './printUtils';

const API_BASE = '/api';

interface CashRemittanceRow {
  slNo: string;
  mrNumber: string;
  date: string;
  rmtdStn: string;
  totalAmount: string;
}

interface FoilRow {
  from: string;
  to: string;
  total: string;
}

interface OtherZoneRow {
  date: string;
  trNo: string;
  from: string;
  to: string;
  noOfEfts: string;
  amount: string;
  mrNoRStn: string;
}

interface Enclosures {
  comT12: string;
  noOfMrs: string;
  comR19: string;
  otherEnclosures: string;
}

interface Amounts {
  eftCash: string;
  otherCash: string;
  total: string;
}

interface EmployeeMeta {
  name: string;
  designation: string;
  hqStation: string;
  pfNo: string;
  billUnit: string;
  designationSign: string;
  signatureData?: string | null;
}

interface RemittanceDocumentProps {
  authToken?: string | null;
  isEmployee?: boolean;
  lockedStaffId?: string | number | null;
  categories?: any[];
  selectedCatId?: string;
  setSelectedCatId?: (id: string) => void;
  selectedStaffId?: string | number;
  setSelectedStaffId?: (id: string) => void;
  year?: string | number;
  setYear?: (y: string) => void;
  month?: string | number;
  setMonth?: (m: string) => void;
}

// Initial 26 rows for Left Table (matching rows 9 to 34 in user's Excel)
const createInitialCashRows = (): CashRemittanceRow[] => {
  const rows: CashRemittanceRow[] = [];
  for (let i = 1; i <= 26; i++) {
    rows.push({
      slNo: i <= 14 ? String(i) : '',
      mrNumber: '',
      date: '',
      rmtdStn: '',
      totalAmount: ''
    });
  }
  return rows;
};

// Initial 6 rows for Foils table
const createInitialFoilRows = (isCancelled = false): FoilRow[] => [
  { from: '', to: '', total: '' },
  { from: '', to: isCancelled ? 'NIL' : '', total: '' },
  { from: '', to: '', total: '' },
  { from: '', to: '', total: '' },
  { from: '', to: '', total: '' },
  { from: '', to: '', total: '' }
];

// Initial 11 rows for Other Zone Remittance
const createInitialOtherZoneRows = (): OtherZoneRow[] => {
  const rows: OtherZoneRow[] = [];
  for (let i = 0; i < 11; i++) {
    rows.push({
      date: '',
      trNo: '',
      from: '',
      to: '',
      noOfEfts: '',
      amount: '',
      mrNoRStn: ''
    });
  }
  return rows;
};

export default function RemittanceDocument({
  authToken,
  isEmployee = false,
  lockedStaffId = null,
  categories = [],
  selectedCatId = '1',
  setSelectedCatId,
  selectedStaffId,
  setSelectedStaffId,
  year = '2026',
  setYear,
  month = '11',
  setMonth
}: RemittanceDocumentProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [staffList, setStaffList] = useState<any[]>([]);

  // Header Title States (Both fully editable)
  const [headerTitleOf, setHeaderTitleOf] = useState('');
  const [headerMonthText, setHeaderMonthText] = useState('');

  // Tables States
  const [cashRows, setCashRows] = useState<CashRemittanceRow[]>(createInitialCashRows);
  const [eftFoilsRows, setEftFoilsRows] = useState<FoilRow[]>(() => createInitialFoilRows(false));
  const [cancelledFoilsRows, setCancelledFoilsRows] = useState<FoilRow[]>(() => createInitialFoilRows(true));
  const [cancelledFoilsTotalNo, setCancelledFoilsTotalNo] = useState('');
  const [otherZoneRows, setOtherZoneRows] = useState<OtherZoneRow[]>(createInitialOtherZoneRows);

  const [enclosures, setEnclosures] = useState<Enclosures>({
    comT12: '',
    noOfMrs: '',
    comR19: '',
    otherEnclosures: '--'
  });

  const [amounts, setAmounts] = useState<Amounts>({
    eftCash: '',
    otherCash: '',
    total: ''
  });

  const [employeeMeta, setEmployeeMeta] = useState<EmployeeMeta>({
    name: '',
    designation: '',
    hqStation: 'GNT',
    pfNo: '',
    billUnit: '',
    designationSign: '',
    signatureData: null
  });

  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const autoSaveTimerRef = useRef<any>(null);
  const isSavingRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const docAbortRef = useRef<AbortController | null>(null);
  const loadedDocKeyRef = useRef<string>('');
  const setSelectedStaffIdRef = useRef(setSelectedStaffId);
  const loggedInUser = useMemo(() => {
    try {
      const raw = localStorage.getItem('railway_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    setSelectedStaffIdRef.current = setSelectedStaffId;
  }, [setSelectedStaffId]);

  // In Employee Portal mode, always lock strictly to lockedStaffId (currentUser.staff_id)
  const effectiveStaffId = useMemo(() => {
    if (isEmployee && lockedStaffId) return String(lockedStaffId);
    return selectedStaffId ? String(selectedStaffId) : '';
  }, [isEmployee, lockedStaffId, selectedStaffId]);

  useEffect(() => {
    if (isEmployee && lockedStaffId && String(selectedStaffId || '') !== String(lockedStaffId)) {
      setSelectedStaffIdRef.current?.(String(lockedStaffId));
    }
  }, [isEmployee, lockedStaffId, selectedStaffId]);

  // Sorted non-vacant staff list for selector
  const sortedStaffList = useMemo(() => {
    return (staffList || [])
      .filter((s: any) => s?.name && !String(s.name).toUpperCase().includes('VACANT'))
      .sort((a: any, b: any) => String(a.name || '').trim().localeCompare(String(b.name || '').trim()));
  }, [staffList]);

  // Auto Calculations
  const calculatedCashTotal = useMemo(() => {
    let sum = 0;
    let hasAny = false;
    cashRows.forEach(r => {
      const v = parseFloat(r.totalAmount);
      if (!isNaN(v)) {
        sum += v;
        hasAny = true;
      }
    });
    return hasAny ? sum : 0;
  }, [cashRows]);

  const calculatedEftFoilsTotal = useMemo(() => {
    let sum = 0;
    let hasAny = false;
    eftFoilsRows.forEach(r => {
      const v = parseInt(r.total, 10);
      if (!isNaN(v)) {
        sum += v;
        hasAny = true;
      }
    });
    return hasAny ? sum : 0;
  }, [eftFoilsRows]);

  const calculatedOtherZoneEftsTotal = useMemo(() => {
    let sum = 0;
    let hasAny = false;
    otherZoneRows.forEach(r => {
      const v = parseInt(r.noOfEfts, 10);
      if (!isNaN(v)) {
        sum += v;
        hasAny = true;
      }
    });
    return hasAny ? sum : 0;
  }, [otherZoneRows]);

  const calculatedOtherZoneAmountTotal = useMemo(() => {
    let sum = 0;
    let hasAny = false;
    otherZoneRows.forEach(r => {
      const v = parseFloat(r.amount);
      if (!isNaN(v)) {
        sum += v;
        hasAny = true;
      }
    });
    return hasAny ? sum : 0;
  }, [otherZoneRows]);

  // Load Staff List (no dependency on setSelectedStaffId or selectedStaffId to avoid redundant reloads)
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    async function loadStaff() {
      try {
        const token = authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token');
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const catFilter = selectedCatId && selectedCatId !== 'all' && selectedCatId !== 'ALL' ? `?category_id=${selectedCatId}` : '';
        const res = await fetch(`${API_BASE}/staff${catFilter}`, { credentials: 'include', headers, signal: controller.signal });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        let list = Array.isArray(data) ? data : (data.staff || []);

        // In Employee Portal, ensure locked employee is always present even if category wasn't matched yet
        if (isEmployee && lockedStaffId && !list.some((s: any) => String(s.id) === String(lockedStaffId))) {
          const allRes = await fetch(`${API_BASE}/staff`, { credentials: 'include', headers, signal: controller.signal });
          if (allRes.ok && !cancelled) {
            const allData = await allRes.json();
            if (Array.isArray(allData) && allData.length > 0) {
              list = allData;
            }
          }
        }
        if (cancelled) return;
        setStaffList(list);

        if (!isEmployee) {
          const nonVacant = list.filter((s: any) => s?.name && !String(s.name).toUpperCase().includes('VACANT'));
          const activeList = (nonVacant.length > 0 ? nonVacant : list)
            .slice()
            .sort((a: any, b: any) => String(a?.name || '').trim().localeCompare(String(b?.name || '').trim()));
          const hasMatch = selectedStaffId && list.some((s: any) => String(s.id) === String(selectedStaffId));
          if (!hasMatch && activeList.length > 0) {
            setSelectedStaffIdRef.current?.(String(activeList[0].id));
          }
        }
      } catch (e: any) {
        if (controller.signal.aborted || e?.name === 'AbortError') return;
        console.error('Failed to load staff list:', e);
      }
    }
    loadStaff();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [authToken, selectedCatId, isEmployee, lockedStaffId]);

  const selectedStaffObj = useMemo(() => {
    if (!staffList || !effectiveStaffId) return null;
    return staffList.find((s: any) => String(s.id) === String(effectiveStaffId)) || null;
  }, [staffList, effectiveStaffId]);

  // Fill fallback employee metadata if staff list resolves before document load completes (never clobber loaded custom data)
  useEffect(() => {
    const activeKey = `${effectiveStaffId}_${year}_${month}`;
    if (!selectedStaffObj || loadedDocKeyRef.current === activeKey) return;
    const staffName = selectedStaffObj.name || '';
    const staffDesig = selectedStaffObj.designation || 'CTI';
    const staffHq = selectedStaffObj.hq_station || 'GNT';
    const staffPf = selectedStaffObj.pf_no || '';
    const staffDesigSign = `${staffDesig}/SL/${staffHq}`;
    const staffSig = selectedStaffObj.signature_data || getDefaultDigitalSignature(staffName, staffDesigSign, staffPf);

    setHeaderTitleOf(prev => prev || staffName);
    setEmployeeMeta(prev => ({
      name: prev.name || staffName,
      designation: prev.designation || staffDesig,
      hqStation: prev.hqStation || staffHq,
      pfNo: prev.pfNo || staffPf,
      billUnit: prev.billUnit || selectedStaffObj.bill_unit || '',
      designationSign: prev.designationSign || staffDesigSign,
      signatureData: prev.signatureData || staffSig
    }));
  }, [selectedStaffObj, effectiveStaffId, year, month]);

  // Fetch document data
  const fetchDocument = useCallback(async () => {
    if (!effectiveStaffId) return;
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (docAbortRef.current) {
      docAbortRef.current.abort();
    }
    const controller = new AbortController();
    docAbortRef.current = controller;
    const reqSeq = ++fetchSeqRef.current;
    const targetKey = `${effectiveStaffId}_${year}_${month}`;
    setHasUnsavedChanges(false);
    setLoading(true);
    setStatusMsg('');
    try {
      const token = authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token');
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(
        `${API_BASE}/documents/remittance/${effectiveStaffId}?year=${year}&month=${month}`,
        { cache: 'no-store', credentials: 'include', headers, signal: controller.signal }
      );

      if (controller.signal.aborted || reqSeq !== fetchSeqRef.current) return;

      if (!res.ok) {
        let errText = `Failed to load MR Statement (HTTP ${res.status}).`;
        try {
          const errJson = await res.json();
          if (errJson?.error) errText = errJson.error;
        } catch (_) {}
        setStatusMsg(`❌ ${errText}`);
        return;
      }

      const data = await res.json();
      if (reqSeq !== fetchSeqRef.current) return;

      loadedDocKeyRef.current = targetKey;
      const currentStaff = staffList.find((s: any) => String(s.id) === String(effectiveStaffId));
      const empName = (data.employeeMeta?.name && data.isCustom)
        ? data.employeeMeta.name
        : (currentStaff?.name || data.employeeMeta?.name || '');
      const empDesig = data.employeeMeta?.designation || currentStaff?.designation || 'CTI';
      const empHq = data.employeeMeta?.hqStation || currentStaff?.hq_station || 'GNT';
      const empPf = data.employeeMeta?.pfNo || currentStaff?.pf_no || '';
      const empDesigSign = data.employeeMeta?.designationSign || `${empDesig}/SL/${empHq}`;
      const empSig = data.employeeMeta?.signatureData || currentStaff?.signature_data || getDefaultDigitalSignature(empName, empDesigSign, empPf);

      setHeaderTitleOf(data.headerTitleOf || empName);
      setHeaderMonthText(data.headerMonthText || data.monthName || '');

      setEmployeeMeta({
        name: empName,
        designation: empDesig,
        hqStation: empHq,
        pfNo: empPf,
        billUnit: data.employeeMeta?.billUnit || currentStaff?.bill_unit || '',
        designationSign: empDesigSign,
        signatureData: empSig
      });

      if (Array.isArray(data.cashRemittanceRows) && data.cashRemittanceRows.length > 0) {
        const loaded = [...data.cashRemittanceRows];
        while (loaded.length < 26) {
          loaded.push({ slNo: '', mrNumber: '', date: '', rmtdStn: '', totalAmount: '' });
        }
        setCashRows(loaded);
      } else {
        setCashRows(createInitialCashRows());
      }

      if (Array.isArray(data.eftFoilsRows) && data.eftFoilsRows.length > 0) {
        setEftFoilsRows(data.eftFoilsRows);
      } else {
        setEftFoilsRows(createInitialFoilRows(false));
      }

      if (Array.isArray(data.cancelledFoilsRows) && data.cancelledFoilsRows.length > 0) {
        setCancelledFoilsRows(data.cancelledFoilsRows);
      } else {
        setCancelledFoilsRows(createInitialFoilRows(true));
      }

      setCancelledFoilsTotalNo(data.cancelledFoilsTotalNo !== undefined ? String(data.cancelledFoilsTotalNo) : '');

      if (Array.isArray(data.otherZoneRows) && data.otherZoneRows.length > 0) {
        const ozLoaded = [...data.otherZoneRows];
        while (ozLoaded.length < 11) {
          ozLoaded.push({ date: '', trNo: '', from: '', to: '', noOfEfts: '', amount: '', mrNoRStn: '' });
        }
        setOtherZoneRows(ozLoaded);
      } else {
        setOtherZoneRows(createInitialOtherZoneRows());
      }

      setEnclosures(data.enclosures || { comT12: '', noOfMrs: '', comR19: '', otherEnclosures: '--' });
      setAmounts(data.amounts || { eftCash: '', otherCash: '', total: '0' });
      setHasUnsavedChanges(false);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      if (reqSeq === fetchSeqRef.current) {
        console.error('Error fetching remittance document:', err);
        setStatusMsg('❌ Network error loading MR Statement.');
      }
    } finally {
      if (!controller.signal.aborted && reqSeq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [effectiveStaffId, year, month, authToken]);

  useEffect(() => {
    fetchDocument();
    return () => {
      docAbortRef.current?.abort();
    };
  }, [fetchDocument]);

  // Real-time synchronization when Diary (E.F.T) or Earnings updates
  useEffect(() => {
    const handleSyncUpdate = (e: any) => {
      if (e?.detail?.source === 'remittance_doc_save') return;
      if (e?.detail?.staffId && effectiveStaffId && String(e.detail.staffId) !== String(effectiveStaffId)) return;
      if (!isSavingRef.current) {
        fetchDocument();
      }
    };
    window.addEventListener('railway_diary_updated', handleSyncUpdate);
    window.addEventListener('railway_ta_updated', handleSyncUpdate);
    window.addEventListener('railway_earnings_updated', handleSyncUpdate);
    window.addEventListener('railway_roster_data_updated', handleSyncUpdate);
    return () => {
      window.removeEventListener('railway_diary_updated', handleSyncUpdate);
      window.removeEventListener('railway_ta_updated', handleSyncUpdate);
      window.removeEventListener('railway_earnings_updated', handleSyncUpdate);
      window.removeEventListener('railway_roster_data_updated', handleSyncUpdate);
    };
  }, [fetchDocument, effectiveStaffId]);

  // Save handler
  const handleSave = useCallback(async (showToast = true) => {
    if (!effectiveStaffId || isSavingRef.current) return;
    isSavingRef.current = true;
    setSaving(true);
    try {
      const token = authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      };

      const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;
      const payload = {
        month_year: monthYearStr,
        employee_meta: {
          name: employeeMeta.name,
          designation: employeeMeta.designation,
          signature_data: employeeMeta.signatureData
        },
        data: {
          staffId: effectiveStaffId,
          year,
          month,
          headerTitleOf,
          headerMonthText,
          monthYear: monthYearStr,
          employeeMeta,
          cashRemittanceRows: cashRows,
          eftFoilsRows,
          cancelledFoilsRows,
          cancelledFoilsTotalNo,
          otherZoneRows,
          enclosures,
          amounts
        }
      };

      const res = await fetch(`${API_BASE}/documents/remittance/${effectiveStaffId}`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        setHasUnsavedChanges(false);
        window.dispatchEvent(new CustomEvent('railway_remittance_updated', { detail: { source: 'remittance_doc_save', staffId: effectiveStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_diary_updated', { detail: { source: 'remittance_doc_save', staffId: effectiveStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_ta_updated', { detail: { source: 'remittance_doc_save', staffId: effectiveStaffId } }));
        window.dispatchEvent(new CustomEvent('railway_audit_updated', { detail: { source: 'remittance_doc_save', staffId: effectiveStaffId } }));
        if (showToast) {
          setStatusMsg('✓ All changes saved and synced with Diary.');
          setTimeout(() => setStatusMsg(''), 4000);
        }
      } else {
        if (showToast) setStatusMsg('❌ Failed to save document.');
      }
    } catch (e: any) {
      console.error('Error saving document:', e);
      if (showToast) setStatusMsg('Network error saving document.');
    } finally {
      isSavingRef.current = false;
      setSaving(false);
    }
  }, [effectiveStaffId, authToken, year, month, headerTitleOf, headerMonthText, employeeMeta, cashRows, eftFoilsRows, cancelledFoilsRows, cancelledFoilsTotalNo, otherZoneRows, enclosures, amounts]);

  // Debounced auto-save on any cell edit (500ms) + periodic 5s flush + unload keepalive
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
  }, [hasUnsavedChanges, handleSave]);

  useEffect(() => {
    const flushPendingRemittance = () => {
      if (!hasUnsavedChanges || !effectiveStaffId) return;
      try {
        const token = authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token');
        const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;
        const payload = {
          month_year: monthYearStr,
          employee_meta: {
            name: employeeMeta.name,
            designation: employeeMeta.designation,
            signature_data: employeeMeta.signatureData
          },
          data: {
            staffId: effectiveStaffId,
            year,
            month,
            headerTitleOf,
            headerMonthText,
            monthYear: monthYearStr,
            employeeMeta,
            cashRemittanceRows: cashRows,
            eftFoilsRows,
            cancelledFoilsRows,
            cancelledFoilsTotalNo,
            otherZoneRows,
            enclosures,
            amounts
          }
        };
        fetch(`${API_BASE}/documents/remittance/${effectiveStaffId}`, {
          method: 'POST',
          keepalive: true,
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify(payload)
        }).catch(() => {});
      } catch (e) {}
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPendingRemittance();
    };
    window.addEventListener('beforeunload', flushPendingRemittance);
    window.addEventListener('pagehide', flushPendingRemittance);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', flushPendingRemittance);
      window.removeEventListener('pagehide', flushPendingRemittance);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hasUnsavedChanges, effectiveStaffId, authToken, year, month, headerTitleOf, headerMonthText, employeeMeta, cashRows, eftFoilsRows, cancelledFoilsRows, cancelledFoilsTotalNo, otherZoneRows, enclosures, amounts]);

  // Ctrl+S shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave]);

  // Reset handler
  const handleReset = async () => {
    if (!effectiveStaffId) return;
    if (!window.confirm('Reset this document to blank master format? Any unsaved edits will be discarded.')) {
      return;
    }
    try {
      const token = authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token');
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(
        `${API_BASE}/documents/remittance/${effectiveStaffId}?year=${year}&month=${month}`,
        { method: 'DELETE', credentials: 'include', headers }
      );
      if (res.ok) {
        await fetchDocument();
        setStatusMsg('✓ Document reset to default format.');
        setTimeout(() => setStatusMsg(''), 3000);
      }
    } catch (e) {
      console.error('Reset error:', e);
    }
  };

  // Row update handlers
  const updateCashRow = (idx: number, field: keyof CashRemittanceRow, val: string) => {
    const nextRows = [...cashRows];
    nextRows[idx] = { ...nextRows[idx], [field]: val };
    const activeMrs = nextRows.filter(r =>
      String(r.mrNumber || '').trim() !== '' ||
      String(r.totalAmount || '').trim() !== ''
    );
    const cashSum = nextRows.reduce((acc, r) => {
      const n = parseFloat(r.totalAmount);
      return acc + (isNaN(n) ? 0 : n);
    }, 0);
    setCashRows(nextRows);
    setEnclosures(enc => ({ ...enc, noOfMrs: activeMrs.length > 0 ? String(activeMrs.length) : '' }));
    setAmounts(amt => {
      const other = parseFloat(amt.otherCash || '0') || 0;
      const eftStr = cashSum > 0 ? String(cashSum) : '';
      return {
        ...amt,
        eftCash: eftStr,
        total: (cashSum + other) > 0 ? String(cashSum + other) : '0'
      };
    });
    setHasUnsavedChanges(true);
  };

  const updateEftFoilRow = (idx: number, field: keyof FoilRow, val: string) => {
    const nextFoils = [...eftFoilsRows];
    while (nextFoils.length <= idx) {
      nextFoils.push({ from: '', to: '', total: '' });
    }
    const updated = { ...nextFoils[idx], [field]: val };
    if (field === 'from' || field === 'to') {
      const fStr = String(field === 'from' ? val : updated.from).trim();
      const tStr = String(field === 'to' ? val : updated.to).trim();
      const f = parseInt(fStr, 10);
      let t = parseInt(tStr, 10);
      if (fStr && tStr && tStr.length < fStr.length && /^\d+$/.test(fStr) && /^\d+$/.test(tStr)) {
        const expanded = parseInt(fStr.slice(0, fStr.length - tStr.length) + tStr, 10);
        if (!isNaN(expanded) && expanded >= f) t = expanded;
      }
      if (!isNaN(f) && !isNaN(t) && t >= f) {
        updated.total = String(t - f + 1);
      }
    }
    nextFoils[idx] = updated;
    const totalFoils = nextFoils.reduce((sum, r) => sum + (parseInt(r.total, 10) || 0), 0);
    setEftFoilsRows(nextFoils);
    setEnclosures(enc => ({ ...enc, comT12: totalFoils > 0 ? String(totalFoils) : '' }));
    setHasUnsavedChanges(true);
  };

  const updateCancelledFoilRow = (idx: number, field: keyof FoilRow, val: string) => {
    setCancelledFoilsRows(prev => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], [field]: val };
      return copy;
    });
    setHasUnsavedChanges(true);
  };

  const updateOtherZoneRow = (idx: number, field: keyof OtherZoneRow, val: string) => {
    setOtherZoneRows(prev => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], [field]: val };
      return copy;
    });
    setHasUnsavedChanges(true);
  };

  const effectiveSignature = employeeMeta.signatureData || (
    selectedStaffObj?.signature_data || getDefaultDigitalSignature(
      employeeMeta.name || selectedStaffObj?.name || 'Railway Employee',
      employeeMeta.designationSign || (selectedStaffObj ? `${selectedStaffObj.designation || 'CTI'}/SL/${selectedStaffObj.hq_station || 'GNT'}` : 'CTI/SL/GNT'),
      employeeMeta.pfNo || selectedStaffObj?.pf_no
    )
  );

  // Common transparent full-cell input style matching Excel exact grid lines
  const cellInputStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    border: 'none',
    outline: 'none',
    background: 'transparent',
    padding: '0 4px',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    color: '#000000',
    textAlign: 'center'
  };

  const borderBlack = '1px solid #000000';
  const borderThickBlack = '2px solid #000000';

  return (
    <div className="remittance-doc-container" style={{ maxWidth: '1440px', margin: '0 auto', padding: '12px' }}>
      
      {/* Top Toolbar (Hidden when Printing) */}
      <div className="no-print" style={{
        background: 'var(--bg-card, #1A1A1D)',
        border: '1px solid var(--border-gold, #D4A15C)',
        borderRadius: '10px',
        padding: '12px 18px',
        marginBottom: '16px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
      }}>
        {/* Left: Selectors */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {!isEmployee && categories && categories.length > 0 && (
            <div style={{ minWidth: '170px' }}>
              <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: '#D4A15C', marginBottom: '2px' }}>
                CATEGORY:
              </label>
              <select
                value={selectedCatId}
                onChange={(e) => {
                  if (setSelectedCatId) setSelectedCatId(e.target.value);
                }}
                style={{
                  background: '#0D0D0F',
                  border: '1px solid #444',
                  color: '#fff',
                  padding: '6px 10px',
                  borderRadius: '6px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  width: '100%'
                }}
              >
                {categories.map((cat: any) => (
                  <option key={cat.id} value={String(cat.id)}>
                    {cat.name} ({cat.code})
                  </option>
                ))}
              </select>
            </div>
          )}

          {isEmployee ? (
            <div>
              <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: '#D4A15C', marginBottom: '2px' }}>
                EMPLOYEE (YOUR PROFILE):
              </label>
              <div style={{
                padding: '6px 12px',
                borderRadius: '6px',
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#38bdf8',
                fontWeight: 700,
                fontSize: '0.85rem',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}>
                <span>👤</span>
                <span>{employeeMeta.name || selectedStaffObj?.name || loggedInUser?.name || 'My MR Statement'}</span>
                {(employeeMeta.pfNo || selectedStaffObj?.pf_no || loggedInUser?.pf_no || loggedInUser?.username) && (
                  <span style={{ opacity: 0.8, fontSize: '0.78rem' }}>
                    (PF: {employeeMeta.pfNo || selectedStaffObj?.pf_no || loggedInUser?.pf_no || loggedInUser?.username})
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div style={{ minWidth: '240px' }}>
              <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: '#D4A15C', marginBottom: '2px' }}>
                SELECT EMPLOYEE:
              </label>
              <SearchableStaffSelect
                staffList={sortedStaffList}
                value={effectiveStaffId}
                onChange={(id) => {
                  if (setSelectedStaffId) setSelectedStaffId(id);
                }}
              />
            </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: '#D4A15C', marginBottom: '2px' }}>
              MONTH:
            </label>
            <select
              value={month}
              onChange={(e) => {
                if (setMonth) setMonth(e.target.value);
              }}
              style={{
                background: '#0D0D0F',
                border: '1px solid #444',
                color: '#fff',
                padding: '6px 10px',
                borderRadius: '6px',
                fontSize: '0.85rem',
                fontWeight: 600
              }}
            >
              {[
                { v: '1', l: 'January' }, { v: '2', l: 'February' }, { v: '3', l: 'March' },
                { v: '4', l: 'April' }, { v: '5', l: 'May' }, { v: '6', l: 'June' },
                { v: '7', l: 'July' }, { v: '8', l: 'August' }, { v: '9', l: 'September' },
                { v: '10', l: 'October' }, { v: '11', l: 'November' }, { v: '12', l: 'December' }
              ].map(m => (
                <option key={m.v} value={m.v}>{m.l}</option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: '#D4A15C', marginBottom: '2px' }}>
              YEAR:
            </label>
            <select
              value={year}
              onChange={(e) => {
                if (setYear) setYear(e.target.value);
              }}
              style={{
                background: '#0D0D0F',
                border: '1px solid #444',
                color: '#fff',
                padding: '6px 10px',
                borderRadius: '6px',
                fontSize: '0.85rem',
                fontWeight: 600
              }}
            >
              {['2024', '2025', '2026', '2027', '2028'].map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Right: Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {loading && (
            <span style={{ fontSize: '0.82rem', color: '#38bdf8', fontWeight: 700 }}>
              ⏳ Loading MR Statement...
            </span>
          )}
          {!loading && statusMsg && (
            <span style={{ fontSize: '0.82rem', color: statusMsg.includes('✓') ? '#10b981' : '#f87171', fontWeight: 600 }}>
              {statusMsg}
            </span>
          )}

          <button
            type="button"
            onClick={() => handleSave(true)}
            disabled={saving}
            className="btn btn-primary"
            style={{
              padding: '7px 18px',
              fontSize: '0.85rem',
              fontWeight: 700,
              background: hasUnsavedChanges ? 'linear-gradient(135deg, #e5a93c 0%, #d48b1e 100%)' : 'var(--primary, #D4A15C)',
              color: '#000',
              borderRadius: '6px',
              border: 'none',
              cursor: 'pointer'
            }}
          >
            {saving ? 'Saving...' : hasUnsavedChanges ? '💾 Save Changes *' : '💾 Save Changes'}
          </button>

          <button
            type="button"
            onClick={() => printElement('.exact-excel-sheet', {
              title: `MR_Statement_${year}_${month}`,
              orientation: 'landscape',
              pageFormat: 'legal'
            })}
            className="btn btn-secondary"
            style={{ padding: '7px 14px', fontSize: '0.85rem', fontWeight: 600 }}
          >
            🖨️ Print Sheet
          </button>

          <button
            type="button"
            onClick={() => downloadPdfFromElement('.exact-excel-sheet', `MR_Statement_${year}_${month}.pdf`, {
              orientation: 'landscape',
              unit: 'mm',
              format: 'legal'
            })}
            className="btn btn-secondary"
            style={{ padding: '7px 14px', fontSize: '0.85rem', fontWeight: 600 }}
          >
            📥 Download PDF
          </button>

          <button
            type="button"
            onClick={() => setShowSignatureModal(true)}
            className="btn btn-secondary"
            style={{ padding: '7px 12px', fontSize: '0.85rem', fontWeight: 600 }}
          >
            ✍️ Signature
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="btn btn-outline"
            style={{ padding: '7px 10px', fontSize: '0.8rem', color: '#94a3b8' }}
            title="Reset to blank template"
          >
            🔄 Reset
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* EXACT EXCEL SPREADSHEET REPLICA (White Background, Solid Black Gridlines) */}
      {/* ========================================================================= */}
      <div 
        className="exact-excel-sheet"
        style={{
          background: '#ffffff',
          color: '#000000',
          padding: '24px 30px',
          boxShadow: '0 6px 30px rgba(0,0,0,0.5)',
          fontFamily: 'Calibri, "Segoe UI", Arial, sans-serif',
          fontSize: '11pt',
          lineHeight: '1.2',
          margin: '0 auto',
          width: '100%',
          boxSizing: 'border-box'
        }}
      >
        {/* ROW 2: GENERAL SUMMARY CUM REMITTENCE OF [Editable Name] */}
        <div style={{
          textAlign: 'center',
          fontWeight: 700,
          fontSize: '11pt',
          letterSpacing: '0.5px',
          marginBottom: '2px'
        }}>
          GENERAL SUMMARY CUM REMITTENCE OF{' '}
          <input
            type="text"
            value={headerTitleOf}
            onChange={(e) => {
              setHeaderTitleOf(e.target.value.toUpperCase());
              setHasUnsavedChanges(true);
            }}
            placeholder="                                            "
            style={{
              border: 'none',
              borderBottom: '1px solid #000',
              outline: 'none',
              background: 'transparent',
              fontSize: '11pt',
              fontWeight: 700,
              fontFamily: 'inherit',
              textAlign: 'center',
              minWidth: '220px',
              padding: '0 6px'
            }}
            title="Click to edit employee name"
          />
        </div>

        {/* ROW 3: FOR THE MONTH OF [Editable Month] -2026 */}
        <div style={{
          textAlign: 'center',
          fontWeight: 700,
          fontSize: '11pt',
          letterSpacing: '0.5px',
          marginBottom: '10px'
        }}>
          FOR THE MONTH OF{' '}
          <input
            type="text"
            value={headerMonthText}
            onChange={(e) => {
              setHeaderMonthText(e.target.value.toUpperCase());
              setHasUnsavedChanges(true);
            }}
            placeholder="                    "
            style={{
              border: 'none',
              borderBottom: '1px solid #000',
              outline: 'none',
              background: 'transparent',
              fontSize: '11pt',
              fontWeight: 700,
              fontFamily: 'inherit',
              textAlign: 'center',
              width: '160px',
              padding: '0 4px'
            }}
            title="Click to edit month text"
          />
          {' '}-{year}
        </div>

        {/* TWO-COLUMN GRID: Left Cash Table (Cols B-F), Right Tables (Cols H-P) */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: '400px 1fr',
          columnGap: '60px',
          alignItems: 'start'
        }}>
          
          {/* ======================================================== */}
          {/* LEFT TABLE: CASH REMITTENCE PARTICULARS (Cols B to F)    */}
          {/* ======================================================== */}
          <div style={{ width: '100%' }}>
            <table style={{
              width: '100%',
              borderCollapse: 'collapse',
              border: borderBlack,
              fontSize: '9.5pt',
              tableLayout: 'fixed'
            }}>
              <thead>
                {/* Header row: CASH REMITTENCE PARTICULARS */}
                <tr style={{ height: '24px' }}>
                  <th
                    colSpan={5}
                    style={{
                      border: borderBlack,
                      textAlign: 'center',
                      fontWeight: 700,
                      fontSize: '10pt',
                      padding: '2px',
                      textDecoration: 'underline'
                    }}
                  >
                    CASH REMITTENCE PARTICULARS
                  </th>
                </tr>

                {/* Subheaders: SL. No. | MONEY RECEIPT NUMBER | DATE | RMTD. STN | TOTAL AMOUNT */}
                <tr style={{ height: '36px', textAlign: 'center', fontWeight: 700 }}>
                  <th style={{ border: borderBlack, width: '44px', padding: '1px' }}>
                    SL. No.
                  </th>
                  <th style={{ border: borderBlack, width: '125px', padding: '1px', lineHeight: '1.1' }}>
                    MONEY RECEIPT<br />NUMBER
                  </th>
                  <th style={{ border: borderBlack, width: '65px', padding: '1px' }}>
                    DATE
                  </th>
                  <th style={{ border: borderBlack, width: '60px', padding: '1px', lineHeight: '1.1' }}>
                    RMTD.<br />STN
                  </th>
                  <th style={{ border: borderBlack, width: '85px', padding: '1px', lineHeight: '1.1' }}>
                    TOTAL<br />AMOUNT
                  </th>
                </tr>
              </thead>
              <tbody>
                {cashRows.map((row, idx) => (
                  <tr key={idx} style={{ height: '21px' }}>
                    {/* SL. No. */}
                    <td style={{ border: borderBlack, padding: 0, textAlign: 'center', fontWeight: 600 }}>
                      <input
                        type="text"
                        value={row.slNo}
                        onChange={(e) => updateCashRow(idx, 'slNo', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    {/* MONEY RECEIPT NUMBER */}
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.mrNumber}
                        onChange={(e) => updateCashRow(idx, 'mrNumber', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    {/* DATE */}
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.date}
                        onChange={(e) => updateCashRow(idx, 'date', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    {/* RMTD. STN */}
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.rmtdStn}
                        onChange={(e) => updateCashRow(idx, 'rmtdStn', e.target.value.toUpperCase())}
                        style={cellInputStyle}
                      />
                    </td>
                    {/* TOTAL AMOUNT */}
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.totalAmount}
                        onChange={(e) => updateCashRow(idx, 'totalAmount', e.target.value)}
                        style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '4px' }}
                      />
                    </td>
                  </tr>
                ))}

                {/* TOTAL: Row */}
                <tr style={{ height: '24px', fontWeight: 700 }}>
                  <td colSpan={4} style={{ border: borderBlack, textAlign: 'center', letterSpacing: '0.5px' }}>
                    TOTAL:
                  </td>
                  <td style={{ border: borderBlack, textAlign: 'right', paddingRight: '6px' }}>
                    {calculatedCashTotal > 0 ? calculatedCashTotal.toLocaleString('en-IN') : '0'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* ======================================================== */}
          {/* RIGHT COLUMN: FOILS, OTHER ZONE, ENCLOSURES, SIGNATURE   */}
          {/* ======================================================== */}
          <div style={{ width: '100%' }}>
            
            {/* ---------------------------------------------------- */}
            {/* TABLE 1: EFT FOILS USED & CANCELLED FOILES           */}
            {/* ---------------------------------------------------- */}
            <table style={{
              width: '100%',
              borderCollapse: 'collapse',
              border: borderBlack,
              fontSize: '9.5pt',
              tableLayout: 'fixed',
              marginBottom: '18px'
            }}>
              <thead>
                {/* Main Header */}
                <tr style={{ height: '22px', textAlign: 'center', fontWeight: 700 }}>
                  <th colSpan={3} style={{ border: borderBlack, padding: '2px', textDecoration: 'underline' }}>
                    EFT FOILS USED
                  </th>
                  <th colSpan={3} style={{ border: borderBlack, padding: '2px', textDecoration: 'underline' }}>
                    CANCELLED FOILES
                  </th>
                </tr>
                {/* Subheaders: FROM | TO | TOTAL | FROM | TO | TOTAL */}
                <tr style={{ height: '22px', textAlign: 'center', fontWeight: 700, fontSize: '9pt' }}>
                  <th style={{ border: borderBlack, width: '17%' }}>FROM</th>
                  <th style={{ border: borderBlack, width: '17%' }}>TO</th>
                  <th style={{ border: borderBlack, width: '16%' }}>TOTAL</th>
                  <th style={{ border: borderBlack, width: '17%' }}>FROM</th>
                  <th style={{ border: borderBlack, width: '17%' }}>TO</th>
                  <th style={{ border: borderBlack, width: '16%' }}>TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: Math.max(6, eftFoilsRows.length, cancelledFoilsRows.length) }).map((_, idx) => {
                  const used = eftFoilsRows[idx] || { from: '', to: '', total: '' };
                  const canc = cancelledFoilsRows[idx] || { from: '', to: '', total: '' };
                  return (
                    <tr key={idx} style={{ height: '21px' }}>
                      {/* EFT FOILS USED: FROM */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={used.from}
                          onChange={(e) => updateEftFoilRow(idx, 'from', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>
                      {/* EFT FOILS USED: TO */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={used.to}
                          onChange={(e) => updateEftFoilRow(idx, 'to', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>
                      {/* EFT FOILS USED: TOTAL */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={used.total}
                          onChange={(e) => updateEftFoilRow(idx, 'total', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>

                      {/* CANCELLED FOILES: FROM */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={canc.from}
                          onChange={(e) => updateCancelledFoilRow(idx, 'from', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>
                      {/* CANCELLED FOILES: TO */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={canc.to}
                          onChange={(e) => updateCancelledFoilRow(idx, 'to', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>
                      {/* CANCELLED FOILES: TOTAL */}
                      <td style={{ border: borderBlack, padding: 0 }}>
                        <input
                          type="text"
                          value={canc.total}
                          onChange={(e) => updateCancelledFoilRow(idx, 'total', e.target.value)}
                          style={cellInputStyle}
                        />
                      </td>
                    </tr>
                  );
                })}

                {/* Total Row */}
                <tr style={{ height: '22px', fontWeight: 700 }}>
                  <td colSpan={2} style={{ border: borderBlack, textAlign: 'center', fontSize: '9pt' }}>
                    TOTAL No. Of. EFT FOILS.
                  </td>
                  <td style={{ border: borderBlack, textAlign: 'center' }}>
                    {calculatedEftFoilsTotal > 0 ? calculatedEftFoilsTotal : '0'}
                  </td>
                  <td colSpan={2} style={{ border: borderBlack, textAlign: 'center', fontSize: '9pt' }}>
                    TOTAL No.
                  </td>
                  <td style={{ border: borderBlack, padding: 0 }}>
                    <input
                      type="text"
                      value={cancelledFoilsTotalNo}
                      onChange={(e) => {
                        setCancelledFoilsTotalNo(e.target.value);
                        setHasUnsavedChanges(true);
                      }}
                      style={cellInputStyle}
                    />
                  </td>
                </tr>
              </tbody>
            </table>

            {/* ---------------------------------------------------- */}
            {/* TABLE 2: OTHER ZONE REMITTENCE (Exact 11 data rows)  */}
            {/* ---------------------------------------------------- */}
            <table style={{
              width: '100%',
              borderCollapse: 'collapse',
              border: borderBlack,
              fontSize: '9.5pt',
              tableLayout: 'fixed',
              marginBottom: '18px'
            }}>
              <thead>
                <tr style={{ height: '22px' }}>
                  <th
                    colSpan={7}
                    style={{
                      border: borderBlack,
                      textAlign: 'center',
                      fontWeight: 700,
                      padding: '2px',
                      textDecoration: 'underline'
                    }}
                  >
                    OTHER ZONE REMITTENCE
                  </th>
                </tr>
                <tr style={{ height: '34px', textAlign: 'center', fontWeight: 700, fontSize: '9pt' }}>
                  <th style={{ border: borderBlack, width: '60px' }}>DATE</th>
                  <th style={{ border: borderBlack, width: '55px' }}>TRNO</th>
                  <th style={{ border: borderBlack, width: '90px' }}>FROM</th>
                  <th style={{ border: borderBlack, width: '90px' }}>TO</th>
                  <th style={{ border: borderBlack, width: '70px', lineHeight: '1.1' }}>
                    NO.OF<br />.EFTS
                  </th>
                  <th style={{ border: borderBlack, width: '75px' }}>AMOUNT</th>
                  <th style={{ border: borderBlack, width: '105px' }}>MR No. / R.STN</th>
                </tr>
              </thead>
              <tbody>
                {otherZoneRows.map((row, idx) => (
                  <tr key={idx} style={{ height: '21px' }}>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.date}
                        onChange={(e) => updateOtherZoneRow(idx, 'date', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.trNo}
                        onChange={(e) => updateOtherZoneRow(idx, 'trNo', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.from}
                        onChange={(e) => updateOtherZoneRow(idx, 'from', e.target.value.toUpperCase())}
                        style={cellInputStyle}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.to}
                        onChange={(e) => updateOtherZoneRow(idx, 'to', e.target.value.toUpperCase())}
                        style={cellInputStyle}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.noOfEfts}
                        onChange={(e) => updateOtherZoneRow(idx, 'noOfEfts', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.amount}
                        onChange={(e) => updateOtherZoneRow(idx, 'amount', e.target.value)}
                        style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '4px' }}
                      />
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={row.mrNoRStn}
                        onChange={(e) => updateOtherZoneRow(idx, 'mrNoRStn', e.target.value)}
                        style={cellInputStyle}
                      />
                    </td>
                  </tr>
                ))}

                {/* Total Row */}
                <tr style={{ height: '22px', fontWeight: 700 }}>
                  <td colSpan={4} style={{ border: borderBlack, textAlign: 'center' }}>
                    TOTAL
                  </td>
                  <td style={{ border: borderBlack, textAlign: 'center' }}>
                    {calculatedOtherZoneEftsTotal > 0 ? calculatedOtherZoneEftsTotal : '0'}
                  </td>
                  <td style={{ border: borderBlack, textAlign: 'right', paddingRight: '6px' }}>
                    {calculatedOtherZoneAmountTotal > 0 ? calculatedOtherZoneAmountTotal.toLocaleString('en-IN') : '0'}
                  </td>
                  <td style={{ border: borderBlack }}></td>
                </tr>
              </tbody>
            </table>

            {/* ---------------------------------------------------- */}
            {/* BOTTOM SECTION: ENCLOSURES (Left) & AMOUNT (Right)   */}
            {/* ---------------------------------------------------- */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: '1.45fr 1fr',
              columnGap: '14px',
              alignItems: 'start'
            }}>
              
              {/* ENCLOSURES BOX */}
              <table style={{
                width: '100%',
                borderCollapse: 'collapse',
                border: borderBlack,
                fontSize: '9pt',
                tableLayout: 'fixed'
              }}>
                <thead>
                  <tr style={{ height: '20px' }}>
                    <th
                      colSpan={2}
                      style={{
                        border: borderBlack,
                        textAlign: 'left',
                        padding: '2px 4px',
                        fontWeight: 700,
                        textDecoration: 'underline'
                      }}
                    >
                      ENCLOSURES :
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 4px', fontWeight: 700 }}>
                      COM / T-12 EFT ACCOUNT FOILS
                    </td>
                    <td style={{ border: borderBlack, width: '60px', padding: 0 }}>
                      <input
                        type="text"
                        value={enclosures.comT12}
                        onChange={(e) => {
                          setEnclosures(prev => ({ ...prev, comT12: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={cellInputStyle}
                      />
                    </td>
                  </tr>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 4px', fontWeight: 700 }}>
                      No.OF MRs ENCLOSED
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={enclosures.noOfMrs}
                        onChange={(e) => {
                          setEnclosures(prev => ({ ...prev, noOfMrs: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={cellInputStyle}
                      />
                    </td>
                  </tr>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 4px', fontWeight: 700 }}>
                      COM / R-19 EFT RETURNS FORMS
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={enclosures.comR19}
                        onChange={(e) => {
                          setEnclosures(prev => ({ ...prev, comR19: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={cellInputStyle}
                      />
                    </td>
                  </tr>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 4px', fontWeight: 700 }}>
                      OTHER ENCLOSURES IF ANY
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={enclosures.otherEnclosures}
                        onChange={(e) => {
                          setEnclosures(prev => ({ ...prev, otherEnclosures: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={cellInputStyle}
                      />
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* AMOUNT (IN Rs.) BOX */}
              <table style={{
                width: '100%',
                borderCollapse: 'collapse',
                border: borderBlack,
                fontSize: '9pt',
                tableLayout: 'fixed'
              }}>
                <thead>
                  <tr style={{ height: '20px' }}>
                    <th
                      colSpan={2}
                      style={{
                        border: borderBlack,
                        textAlign: 'center',
                        padding: '2px 4px',
                        fontWeight: 700
                      }}
                    >
                      AMOUNT (IN Rs.)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 6px', fontWeight: 700 }}>
                      EFT CASH
                    </td>
                    <td style={{ border: borderBlack, width: '100px', padding: 0 }}>
                      <input
                        type="text"
                        value={amounts.eftCash}
                        onChange={(e) => {
                          setAmounts(prev => ({ ...prev, eftCash: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '6px' }}
                      />
                    </td>
                  </tr>
                  <tr style={{ height: '20px' }}>
                    <td style={{ border: borderBlack, padding: '2px 6px', fontWeight: 700 }}>
                      OTHER CASH
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={amounts.otherCash}
                        onChange={(e) => {
                          const nextOther = e.target.value;
                          setAmounts(prev => {
                            const eftNum = parseFloat(prev.eftCash || '0') || 0;
                            const otherNum = parseFloat(nextOther || '0') || 0;
                            const sum = eftNum + otherNum;
                            return {
                              ...prev,
                              otherCash: nextOther,
                              total: sum > 0 ? String(sum) : '0'
                            };
                          });
                          setHasUnsavedChanges(true);
                        }}
                        style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '6px' }}
                      />
                    </td>
                  </tr>
                  <tr style={{ height: '20px', fontWeight: 700 }}>
                    <td style={{ border: borderBlack, padding: '2px 6px' }}>
                      TOTAL
                    </td>
                    <td style={{ border: borderBlack, padding: 0 }}>
                      <input
                        type="text"
                        value={amounts.total}
                        onChange={(e) => {
                          setAmounts(prev => ({ ...prev, total: e.target.value }));
                          setHasUnsavedChanges(true);
                        }}
                        style={{ ...cellInputStyle, textAlign: 'right', paddingRight: '6px', fontWeight: 700 }}
                      />
                    </td>
                  </tr>
                </tbody>
              </table>

            </div>

            {/* ---------------------------------------------------- */}
            {/* SIGNATURE (BOTTOM RIGHT CORNER)                      */}
            {/* ---------------------------------------------------- */}
            <div style={{
              marginTop: '40px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              textAlign: 'center',
              paddingRight: '10px'
            }}>
              <div style={{ minWidth: '180px' }}>
                {/* Digital Signature image if present */}
                {effectiveSignature && (
                  <div 
                    onClick={() => setShowSignatureModal(true)}
                    style={{ cursor: 'pointer', marginBottom: '2px' }}
                    title="Click to change signature"
                  >
                    <img 
                      src={effectiveSignature} 
                      alt="Signature" 
                      style={{ maxHeight: '55px', maxWidth: '170px', objectFit: 'contain' }}
                    />
                  </div>
                )}

                {/* Name */}
                <input
                  type="text"
                  value={employeeMeta.name}
                  onChange={(e) => {
                    setEmployeeMeta(prev => ({ ...prev, name: e.target.value }));
                    setHasUnsavedChanges(true);
                  }}
                  style={{
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    fontSize: '9.5pt',
                    fontWeight: 700,
                    textAlign: 'center',
                    width: '100%',
                    fontFamily: 'inherit',
                    color: '#000000'
                  }}
                />

                {/* Designation / Depot */}
                <input
                  type="text"
                  value={employeeMeta.designationSign}
                  onChange={(e) => {
                    setEmployeeMeta(prev => ({ ...prev, designationSign: e.target.value }));
                    setHasUnsavedChanges(true);
                  }}
                  style={{
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    fontSize: '9.5pt',
                    fontWeight: 700,
                    textAlign: 'center',
                    width: '100%',
                    fontFamily: 'inherit',
                    color: '#000000'
                  }}
                />
              </div>
            </div>

          </div>
        </div>

      </div>

      {/* Signature Modal */}
      {showSignatureModal && effectiveStaffId && (
        <DigitalSignatureModal
          isOpen={showSignatureModal}
          onClose={() => setShowSignatureModal(false)}
          staffId={effectiveStaffId}
          staffName={employeeMeta.name}
          designation={employeeMeta.designationSign || employeeMeta.designation}
          pfNo={employeeMeta.pfNo}
          currentSignature={employeeMeta.signatureData}
          authToken={authToken || undefined}
          onSaveSignature={(newSig) => {
            setEmployeeMeta(prev => ({ ...prev, signatureData: newSig }));
            setHasUnsavedChanges(true);
          }}
        />
      )}

      {/* Print Stylesheet for 1-Page Legal Landscape */}
      <style>{`
        @page {
          size: legal landscape;
          margin: 6mm 8mm;
        }
        @media print {
          body {
            background: #ffffff !important;
            color: #000000 !important;
          }
          .no-print, nav, header, footer, .sidebar {
            display: none !important;
          }
          .remittance-doc-container {
            padding: 0 !important;
            margin: 0 !important;
            max-width: 100% !important;
          }
          .exact-excel-sheet {
            box-shadow: none !important;
            padding: 0 !important;
            width: 100% !important;
          }
          input {
            border: none !important;
            outline: none !important;
          }
        }
      `}</style>

    </div>
  );
}
