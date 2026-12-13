import React, { useState, useEffect, useMemo, useRef } from 'react';

export interface TrainPickerItem {
  id: string;
  type: 'REGULAR_LINK' | 'NON_DAILY' | 'REST' | 'AVAILABLE' | 'LEAVE' | 'SICK' | 'CR' | 'OD' | 'ABSENT' | 'CUSTOM_TRAIN';
  category_id?: number | null;
  category_name?: string;
  link_number?: number | null;
  coaches?: string;
  set_type?: string;
  train_numbers?: string;
  train_out?: string;
  train_return?: string;
  from_station?: string;
  to_station?: string;
  route_display?: string;
  dep_time?: string;
  arr_time?: string;
  total_days?: number;
  beat_days?: number;
  beat_links?: Array<{
    link_number: number;
    train_numbers: string;
    train_out: string;
    train_return?: string;
    from_station?: string;
    to_station?: string;
    route_display?: string;
  }>;
  day_of_week?: string;
  leave_type?: string;
  label?: string;
  search_key?: string;
  remarks?: string;
}

export type TrainPickerCategory = 'ALL' | 'STANDARDS' | 'REGULAR' | 'SINGLE_TRAINS' | 'NON_DAILY' | 'CUSTOM';

export interface TrainPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  staffId: number | string;
  staffName?: string;
  pfNo?: string;
  designation?: string;
  date: string; // YYYY-MM-DD
  currentDuty?: string;
  authToken?: string;
  isAdmin?: boolean;
  initialCategory?: TrainPickerCategory;
  onSuccess: (msg: string) => void;
}

const DEFAULT_STANDARD_DUTIES: TrainPickerItem[] = [
  { id: 'duty_cl', type: 'LEAVE', leave_type: 'CL', category_name: 'Leave', label: '📝 Casual Leave (CL)', search_key: 'cl casual leave off' },
  { id: 'duty_lap', type: 'LEAVE', leave_type: 'LAP', category_name: 'Leave', label: '🏖️ Leave on Average Pay (LAP)', search_key: 'lap leave average pay earned' },
  { id: 'duty_lhap', type: 'LEAVE', leave_type: 'LHAP', category_name: 'Leave', label: '📄 Leave on Half Average Pay (LHAP)', search_key: 'lhap half average pay commuted medical leave' },
  { id: 'duty_sick', type: 'SICK', leave_type: 'SICK', category_name: 'Sick / Medical', label: '🏥 Sick Leave / Medical (SICK)', search_key: 'sick medical leave hospital doctor pmc' },
  { id: 'duty_ccl', type: 'LEAVE', leave_type: 'CCL', category_name: 'Leave', label: '👶 Child Care Leave (CCL)', search_key: 'ccl child care leave' },
  { id: 'duty_scl', type: 'LEAVE', leave_type: 'SCL', category_name: 'Leave', label: '🎗️ Special Casual Leave (SCL)', search_key: 'scl special casual leave' },
  { id: 'duty_nh', type: 'LEAVE', leave_type: 'NH', category_name: 'Holiday', label: '🇮🇳 National Holiday (NH)', search_key: 'nh national holiday leave' },
  { id: 'duty_cr', type: 'CR', leave_type: 'CR', category_name: 'Compensatory Rest', label: '💤 Compensatory Rest (CR)', search_key: 'cr compensatory rest off' },
  { id: 'duty_rest', type: 'REST', leave_type: 'REST', category_name: 'Rest', label: '🛌 Weekly Rest / Off (R)', search_key: 'rest off weekly r' },
  { id: 'duty_available', type: 'AVAILABLE', category_name: 'Available / Spare', label: '🏢 Available at HQ (Spare GNT)', search_key: 'available spare hq gnt standby avl' },
  { id: 'duty_od', type: 'OD', leave_type: 'OD', category_name: 'Official Duty', label: '📋 Official / Other Duty (OD — Training / HQ)', search_key: 'od official other duty training hq checking office platform squad' },
  { id: 'duty_absent', type: 'ABSENT', leave_type: 'ABSENT', category_name: 'Absent', label: '❌ Absent / Not Worked (O)', search_key: 'absent o not worked' }
];

const STANDARD_STATUS_META: Record<string, { border: string; bg: string; color: string; shortCode: string; subtitle: string }> = {
  LEAVE: { border: 'rgba(245, 158, 11, 0.35)', bg: 'rgba(245, 158, 11, 0.08)', color: '#fbbf24', shortCode: 'LEAVE', subtitle: 'Sanctioned Leave • Syncs Muster Roll & Clears Conflicting TA' },
  SICK: { border: 'rgba(239, 68, 68, 0.38)', bg: 'rgba(239, 68, 68, 0.08)', color: '#f87171', shortCode: 'SICK', subtitle: 'Sick / Medical Leave • Syncs Muster: SICK (No TA Claimed)' },
  CR: { border: 'rgba(139, 92, 246, 0.38)', bg: 'rgba(139, 92, 246, 0.08)', color: '#a78bfa', shortCode: 'CR', subtitle: 'Compensatory Rest • Syncs Muster: CR (No TA Claimed)' },
  REST: { border: 'rgba(16, 185, 129, 0.35)', bg: 'rgba(16, 185, 129, 0.08)', color: '#34d399', shortCode: 'REST', subtitle: 'Weekly Rest / Off • Syncs Muster: R (No TA Claimed)' },
  AVAILABLE: { border: 'rgba(56, 189, 248, 0.35)', bg: 'rgba(56, 189, 248, 0.08)', color: '#38bdf8', shortCode: 'SPARE', subtitle: 'Available at HQ (GNT) • Ready for Booking (Muster: P)' },
  OD: { border: 'rgba(20, 184, 166, 0.38)', bg: 'rgba(20, 184, 166, 0.08)', color: '#2dd4bf', shortCode: 'OD', subtitle: 'Official / Other Duty • Training, HQ Checking or Office Duty' },
  ABSENT: { border: 'rgba(244, 63, 94, 0.38)', bg: 'rgba(244, 63, 94, 0.08)', color: '#fb7185', shortCode: 'ABSENT', subtitle: 'Absent / Not Worked • Syncs Muster: O (No TA Claimed)' }
};

const QUICK_LEAVE_IDS = ['duty_cl', 'duty_lap', 'duty_sick', 'duty_cr', 'duty_rest', 'duty_available', 'duty_od'];

const formatRouteFallback = (item: TrainPickerItem) => {
  if (item.route_display) return item.route_display;
  const cleanPart = (v?: string) =>
    String(v || '')
      .split(/[\/,➔→\-]+/)
      .map(s => s.trim().toUpperCase())
      .filter(s => s && s !== '--' && s !== '-' && s !== '---');
  const f = cleanPart(item.from_station);
  const t = cleanPart(item.to_station);
  const chain: string[] = [];
  for (let i = 0; i < Math.max(f.length, t.length); i++) {
    if (f[i] && (chain.length === 0 || chain[chain.length - 1] !== f[i])) chain.push(f[i]);
    if (t[i] && (chain.length === 0 || chain[chain.length - 1] !== t[i])) chain.push(t[i]);
  }
  return chain.length >= 2 ? chain.join(' ➔ ') : (chain[0] ? `${chain[0]} ➔ HQ` : 'GNT ➔ HQ');
};

// Global in-memory cache so trains are fetched eagerly and available instantly
let cachedTrainData: {
  regular_links: TrainPickerItem[];
  single_trains: TrainPickerItem[];
  non_daily_trains: TrainPickerItem[];
  standard_duties: TrainPickerItem[];
} | null = null;
let trainDataFetchPromise: Promise<any> | null = null;

const prefetchTrains = (explicitToken?: string) => {
  if (typeof window === 'undefined') return;
  if (cachedTrainData || trainDataFetchPromise) return;
  const token = explicitToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token') || '';
  if (!token) return;
  trainDataFetchPromise = fetch('/api/trains/searchable-list', {
    cache: 'no-store',
    headers: { 'Authorization': `Bearer ${token}` }
  })
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      if (data) {
        cachedTrainData = {
          regular_links: data.regular_links || [],
          single_trains: data.single_trains || [],
          non_daily_trains: data.non_daily_trains || [],
          standard_duties: (data.standard_duties && data.standard_duties.length > 0) ? data.standard_duties : DEFAULT_STANDARD_DUTIES
        };
        return cachedTrainData;
      }
      trainDataFetchPromise = null;
      return null;
    })
    .catch(() => {
      trainDataFetchPromise = null;
      return null;
    });
};

prefetchTrains();

export default function TrainPickerModal({
  isOpen,
  onClose,
  staffId,
  staffName = 'Employee',
  pfNo = '',
  designation = '',
  date,
  currentDuty = '',
  authToken = '',
  isAdmin = false,
  initialCategory = 'ALL',
  onSuccess
}: TrainPickerModalProps) {
  const [loading, setLoading] = useState(!cachedTrainData);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<TrainPickerCategory>(initialCategory || 'ALL');

  const [regularLinks, setRegularLinks] = useState<TrainPickerItem[]>(cachedTrainData?.regular_links || []);
  const [singleTrains, setSingleTrains] = useState<TrainPickerItem[]>(cachedTrainData?.single_trains || []);
  const [nonDailyTrains, setNonDailyTrains] = useState<TrainPickerItem[]>(cachedTrainData?.non_daily_trains || []);
  const [standardDuties, setStandardDuties] = useState<TrainPickerItem[]>(cachedTrainData?.standard_duties || DEFAULT_STANDARD_DUTIES);

  // Selected item & Date range / Edit scope state (Single Day vs Full Beat, plus From-To for Leaves/Rest)
  const [selectedItem, setSelectedItem] = useState<TrainPickerItem | null>(null);
  const [editScope, setEditScope] = useState<'SINGLE_DAY' | 'FULL_BEAT'>('SINGLE_DAY');
  const [beatDays, setBeatDays] = useState<number>(2);
  const [fromDate, setFromDate] = useState(date || '');
  const [toDate, setToDate] = useState(date || '');
  const [customTrainOut, setCustomTrainOut] = useState('');
  const [customTrainReturn, setCustomTrainReturn] = useState('');
  const [customFrom, setCustomFrom] = useState('GNT');
  const [customTo, setCustomTo] = useState('');
  const [customRemarks, setCustomRemarks] = useState('');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  const effectiveAuthToken = useMemo(() => {
    return authToken || (typeof window !== 'undefined' ? (localStorage.getItem('railway_auth_token') || localStorage.getItem('token') || '') : '');
  }, [authToken]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setSelectedItem(null);
    setEditScope('SINGLE_DAY');
    setBeatDays(2);
    setCustomRemarks('');
    setSearchQuery('');
    setActiveCategory(initialCategory || 'ALL');
    setFromDate(date || '');
    setToDate(date || '');

    if (cachedTrainData) {
      setRegularLinks(cachedTrainData.regular_links);
      setSingleTrains(cachedTrainData.single_trains || []);
      setNonDailyTrains(cachedTrainData.non_daily_trains);
      setStandardDuties(cachedTrainData.standard_duties);
      setLoading(false);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
      return;
    }

    if (!trainDataFetchPromise) {
      prefetchTrains(effectiveAuthToken);
    }

    if (trainDataFetchPromise) {
      setLoading(true);
      trainDataFetchPromise
        .then(data => {
          if (data) {
            setRegularLinks(data.regular_links || []);
            setSingleTrains(data.single_trains || []);
            setNonDailyTrains(data.non_daily_trains || []);
            setStandardDuties(data.standard_duties || DEFAULT_STANDARD_DUTIES);
          }
        })
        .catch(err => {
          console.error('Error fetching trains:', err);
          setErrorMsg('Failed to load train schedule database. You can still enter custom train details.');
        })
        .finally(() => {
          setLoading(false);
          setTimeout(() => {
            searchInputRef.current?.focus();
          }, 50);
        });
    } else {
      setLoading(false);
    }
  }, [isOpen, date, initialCategory, effectiveAuthToken]);

  const dateFormatted = useMemo(() => {
    if (!date) return '';
    try {
      const d = new Date(date + 'T12:00:00');
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} (${days[d.getDay()]})`;
    } catch {
      return date;
    }
  }, [date]);

  const leaveDayCount = useMemo(() => {
    if (!fromDate) return 1;
    const endD = (toDate && toDate >= fromDate) ? toDate : fromDate;
    try {
      const d1 = new Date(fromDate + 'T12:00:00');
      const d2 = new Date(endD + 'T12:00:00');
      const diff = Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24)) + 1;
      return Math.max(1, diff);
    } catch {
      return 1;
    }
  }, [fromDate, toDate]);

  const currentDutyTrainKey = useMemo(() => {
    const raw = String(currentDuty || '').trim().toUpperCase();
    if (!raw || ['REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY', 'AVL', 'LEAVE', 'SICK', 'CR', 'ABSENT'].some(k => raw === k || raw.startsWith(k + ' '))) {
      return '';
    }
    const matches = raw.match(/\b\d{4,5}[A-Z]?\b/g) || [];
    return Array.from(new Set(matches)).sort().join(',');
  }, [currentDuty]);

  const getItemTrainKey = (item: TrainPickerItem | null) => {
    if (!item || STANDARD_STATUS_META[item.type]) return '';
    const combined = [item.train_numbers, item.train_out, item.train_return].filter(Boolean).join(' ').toUpperCase();
    const matches = combined.match(/\b\d{4,5}[A-Z]?\b/g) || [];
    return Array.from(new Set(matches)).sort().join(',');
  };

  const isDateRangeStatusSelected = Boolean(
    selectedItem && ['LEAVE', 'SICK', 'CR', 'REST', 'OD', 'ABSENT', 'AVAILABLE'].includes(selectedItem.type)
  );

  // Sync default beat length when item changes
  useEffect(() => {
    if (!selectedItem) return;
    const defaultDays = selectedItem.beat_days || selectedItem.total_days || (selectedItem.train_return ? 2 : 2);
    setBeatDays(Math.max(1, defaultDays));
  }, [selectedItem]);

  const activeBeatDays = useMemo(() => {
    if (editScope !== 'FULL_BEAT') return 1;
    if (activeCategory !== 'CUSTOM' && selectedItem?.type === 'REGULAR_LINK' && selectedItem.beat_links && selectedItem.beat_links.length > 0) {
      return selectedItem.beat_links.length;
    }
    return Math.max(2, beatDays || 2);
  }, [editScope, activeCategory, selectedItem, beatDays]);

  const beatDatePreview = useMemo(() => {
    const base = date || fromDate;
    if (!base) return [];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const count = editScope === 'FULL_BEAT' ? activeBeatDays : 1;
    const arr: Array<{ iso: string; short: string }> = [];
    try {
      const start = new Date(base + 'T12:00:00');
      for (let i = 0; i < count; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        arr.push({ iso, short: `${d.getDate()} ${months[d.getMonth()]}` });
      }
    } catch {}
    return arr;
  }, [date, fromDate, editScope, activeBeatDays]);

  // Combined and filtered items across ALL categories (no artificial truncation)
  const filteredItems = useMemo(() => {
    let pool: TrainPickerItem[] = [];

    if (activeCategory === 'ALL') {
      pool = searchQuery.trim()
        ? [...standardDuties, ...regularLinks, ...singleTrains, ...nonDailyTrains]
        : [...regularLinks, ...singleTrains, ...nonDailyTrains];
    } else if (activeCategory === 'STANDARDS') {
      pool = standardDuties;
    } else if (activeCategory === 'REGULAR') {
      pool = regularLinks;
    } else if (activeCategory === 'SINGLE_TRAINS') {
      pool = singleTrains;
    } else if (activeCategory === 'NON_DAILY') {
      pool = nonDailyTrains;
    }

    const q = searchQuery.trim().toLowerCase();
    if (!q) return pool;

    return pool.filter(item => {
      const trainOut = (item.train_out || '').toLowerCase();
      const trainRet = (item.train_return || '').toLowerCase();
      const trainNos = (item.train_numbers || '').toLowerCase();
      const linkNum = String(item.link_number || '');
      const fromStn = (item.from_station || '').toLowerCase();
      const toStn = (item.to_station || '').toLowerCase();
      const routeDisp = (item.route_display || '').toLowerCase();
      const label = (item.label || '').toLowerCase();
      const searchKey = (item.search_key || '').toLowerCase();

      return (
        trainOut.includes(q) ||
        trainRet.includes(q) ||
        trainNos.includes(q) ||
        linkNum === q ||
        fromStn.includes(q) ||
        toStn.includes(q) ||
        routeDisp.includes(q) ||
        label.includes(q) ||
        searchKey.includes(q)
      );
    });
  }, [activeCategory, regularLinks, singleTrains, nonDailyTrains, standardDuties, searchQuery]);

  const quickLeaveButtons = useMemo(() => {
    return QUICK_LEAVE_IDS.map(id => standardDuties.find(s => s.id === id)).filter(Boolean) as TrainPickerItem[];
  }, [standardDuties]);

  const handleSave = async () => {
    if (activeCategory === 'CUSTOM') {
      if (!customTrainOut.trim()) {
        setErrorMsg('Please enter a valid Train Number (e.g. 12734 or 07001).');
        return;
      }
    } else if (!selectedItem) {
      setErrorMsg('Please select a train, leave, or duty option.');
      return;
    }

    if (isDateRangeStatusSelected && fromDate && toDate && toDate < fromDate) {
      setErrorMsg('To Date cannot be earlier than From Date.');
      return;
    }

    if (editScope === 'SINGLE_DAY' && !isDateRangeStatusSelected && currentDutyTrainKey) {
      const candidateKey = activeCategory === 'CUSTOM'
        ? Array.from(new Set([customTrainOut, customTrainReturn].join(' ').toUpperCase().match(/\b\d{4,5}[A-Z]?\b/g) || [])).sort().join(',')
        : getItemTrainKey(selectedItem);
      if (candidateKey && candidateKey === currentDutyTrainKey) {
        const trDesc = activeCategory === 'CUSTOM'
          ? customTrainOut.trim()
          : (selectedItem?.train_numbers || selectedItem?.train_out || '');
        setErrorMsg(`Already assigned: Train ${trDesc} is already assigned on ${dateFormatted || date}.`);
        return;
      }
    }

    setSubmitting(true);
    setErrorMsg('');

    try {
      const baseStart = date || fromDate;
      const effectiveFrom = isDateRangeStatusSelected ? (fromDate || date) : baseStart;
      let effectiveTo = isDateRangeStatusSelected
        ? ((toDate && toDate >= effectiveFrom) ? toDate : effectiveFrom)
        : effectiveFrom;

      if (!isDateRangeStatusSelected && editScope === 'FULL_BEAT' && beatDatePreview.length > 1) {
        effectiveTo = beatDatePreview[beatDatePreview.length - 1].iso;
      }

      const payload: any = {
        staff_id: parseInt(String(staffId), 10),
        date: effectiveFrom,
        from_date: effectiveFrom,
        to_date: effectiveTo,
        edit_scope: isDateRangeStatusSelected ? 'SINGLE_DAY' : editScope,
        beat_days: isDateRangeStatusSelected ? leaveDayCount : activeBeatDays
      };

      if (activeCategory === 'CUSTOM') {
        payload.duty_type = 'CUSTOM_TRAIN';
        payload.train_no = customTrainOut.trim();
        payload.return_train_no = customTrainReturn.trim() || null;
        payload.from_station = customFrom.trim() || 'GNT';
        payload.to_station = customTo.trim() || null;
        payload.remarks = customRemarks.trim() || `Worked Train ${customTrainOut.trim()}${customTrainReturn.trim() ? ' / ' + customTrainReturn.trim() : ''}`;
      } else if (selectedItem) {
        payload.duty_type = selectedItem.type;
        payload.train_no = selectedItem.train_out || selectedItem.train_numbers || null;
        payload.return_train_no = selectedItem.train_return || null;
        payload.link_number = selectedItem.link_number || null;
        payload.category_id = selectedItem.category_id || null;
        payload.leave_type = selectedItem.leave_type || null;
        payload.from_station = selectedItem.from_station || null;
        payload.to_station = selectedItem.to_station || null;
        payload.total_days = selectedItem.total_days || activeBeatDays || 2;
        if (editScope === 'FULL_BEAT' && selectedItem.type === 'REGULAR_LINK' && selectedItem.beat_links) {
          payload.beat_schedule = selectedItem.beat_links;
        }
        payload.remarks = customRemarks.trim() || selectedItem.remarks || selectedItem.label || '';
      }

      const res = await fetch('/api/duty/self-edit-duty', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${effectiveAuthToken}`
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status} failed to save duty.`);
      }

      onSuccess(data.message || 'Duty and train successfully updated across all modules!');
      onClose();
    } catch (err: any) {
      console.error('Error saving duty:', err);
      setErrorMsg(err.message || 'Failed to update duty. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="train-picker-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(6, 7, 10, 0.82)',
        backdropFilter: 'blur(6px)',
        zIndex: 99999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '14px'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="train-picker-modal"
        style={{
          width: '100%',
          maxWidth: '880px',
          maxHeight: '92vh',
          backgroundColor: '#121318',
          color: '#f3f4f6',
          border: '1.5px solid rgba(212, 161, 92, 0.5)',
          borderRadius: '18px',
          boxShadow: '0 28px 70px rgba(0, 0, 0, 0.85), 0 0 40px rgba(212, 161, 92, 0.14)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 22px',
            background: 'linear-gradient(135deg, rgba(28, 30, 38, 0.98), rgba(18, 19, 24, 0.98))',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px'
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.35rem' }}>🚆</span>
              <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, color: '#fbbf24', letterSpacing: '-0.01em' }}>
                Select Worked Train, Leave or Duty
              </h2>
              {isAdmin && (
                <span
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '999px',
                    background: 'rgba(56, 189, 248, 0.2)',
                    color: '#38bdf8',
                    border: '1px solid rgba(56, 189, 248, 0.4)'
                  }}
                >
                  Admin Mode
                </span>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '7px', alignItems: 'center', fontSize: '0.8rem', color: '#9ca3af' }}>
              <span style={{ background: 'rgba(255,255,255,0.05)', padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.08)' }}>
                👤 <strong style={{ color: '#ffffff' }}>{staffName}</strong> {pfNo ? `(${pfNo})` : ''}
              </span>
              {designation && (
                <span style={{ background: 'rgba(212,161,92,0.12)', color: '#fbbf24', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(212,161,92,0.28)' }}>
                  {designation}
                </span>
              )}
              <span style={{ background: 'rgba(56,189,248,0.12)', color: '#38bdf8', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(56,189,248,0.28)' }}>
                📅 {dateFormatted || date}
              </span>
              {currentDuty && (
                <span style={{ background: 'rgba(167,139,250,0.12)', color: '#c4b5fd', padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(167,139,250,0.25)' }}>
                  Current: <strong>{currentDuty}</strong>
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              color: '#d1d5db',
              fontSize: '1rem',
              width: '34px',
              height: '34px',
              borderRadius: '9px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}
            title="Close"
          >
            ✕
          </button>
        </div>

        {/* Search Bar + Category Navigation + Quick Leave Strip */}
        <div style={{ padding: '12px 22px', background: 'rgba(20, 21, 27, 0.85)', borderBottom: '1px solid rgba(255, 255, 255, 0.07)' }}>
          <div style={{ position: 'relative', marginBottom: '10px' }}>
            <span
              style={{
                position: 'absolute',
                left: '14px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#d4a15c',
                fontSize: '0.95rem',
                pointerEvents: 'none'
              }}
            >
              🔍
            </span>
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any train number, station, link, or leave (e.g. 12734, 17261, TPTY, VSKP, CL, LAP, SICK)..."
              style={{
                width: '100%',
                padding: '10px 38px 10px 40px',
                background: 'rgba(0, 0, 0, 0.5)',
                border: '1.5px solid rgba(212, 161, 92, 0.38)',
                borderRadius: '10px',
                color: '#ffffff',
                fontSize: '0.9rem',
                outline: 'none'
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: '#9ca3af',
                  cursor: 'pointer',
                  fontSize: '0.9rem'
                }}
              >
                ✕
              </button>
            )}
          </div>

          {/* Primary Filter Tabs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
            {[
              { id: 'ALL', label: `🌟 All Trains (${regularLinks.length + singleTrains.length + nonDailyTrains.length})` },
              { id: 'STANDARDS', label: `🏖️ Leave / Rest (From–To)`, accent: 'emerald' },
              { id: 'REGULAR', label: `🚆 Cyclic Links (${regularLinks.length})` },
              { id: 'SINGLE_TRAINS', label: `🎫 Single Trains (${singleTrains.length})` },
              { id: 'NON_DAILY', label: `⚡ Non-Daily (${nonDailyTrains.length})` },
              { id: 'CUSTOM', label: '✏️ Custom Train No' }
            ].map((tab: any) => {
              const isActive = activeCategory === tab.id;
              const isLeaveTab = tab.accent === 'emerald';
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    const nextCat = tab.id as TrainPickerCategory;
                    setActiveCategory(nextCat);
                    if (nextCat === 'CUSTOM') {
                      setSelectedItem(null);
                    } else if (nextCat === 'STANDARDS') {
                      if (!selectedItem || !['LEAVE', 'SICK', 'CR', 'REST', 'OD', 'ABSENT', 'AVAILABLE'].includes(selectedItem.type)) {
                        if (quickLeaveButtons[0]) setSelectedItem(quickLeaveButtons[0]);
                      }
                    }
                    setTimeout(() => { scrollBodyRef.current?.scrollTo({ top: 0 }); }, 10);
                  }}
                  style={{
                    padding: '6px 12px',
                    fontSize: '0.78rem',
                    fontWeight: isActive || isLeaveTab ? 800 : 600,
                    borderRadius: '8px',
                    border: isActive
                      ? (isLeaveTab ? '1.5px solid #10b981' : '1.5px solid #d4a15c')
                      : (isLeaveTab ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(255, 255, 255, 0.1)'),
                    background: isActive
                      ? (isLeaveTab ? 'rgba(16, 185, 129, 0.22)' : 'rgba(212, 161, 92, 0.22)')
                      : (isLeaveTab ? 'rgba(16, 185, 129, 0.1)' : 'rgba(255, 255, 255, 0.03)'),
                    color: isActive
                      ? (isLeaveTab ? '#34d399' : '#fbbf24')
                      : (isLeaveTab ? '#6ee7b7' : '#9ca3af'),
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Instant 1-Click Quick Leave / Rest Bar (always reachable without scrolling) */}
          {activeCategory !== 'CUSTOM' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '7px 10px', borderRadius: '9px', background: 'rgba(16, 185, 129, 0.06)', border: '1px solid rgba(16, 185, 129, 0.22)' }}>
              <span style={{ fontSize: '0.73rem', fontWeight: 800, color: '#34d399', marginRight: '2px' }}>
                🏖️ Quick Leave / Rest:
              </span>
              {quickLeaveButtons.map(qItem => {
                const isSel = selectedItem?.id === qItem.id;
                const code = qItem.type === 'AVAILABLE' ? 'SPARE' : (qItem.leave_type || qItem.type);
                return (
                  <button
                    key={qItem.id}
                    type="button"
                    onClick={() => setSelectedItem(qItem)}
                    style={{
                      padding: '3px 9px',
                      fontSize: '0.73rem',
                      fontWeight: 800,
                      borderRadius: '6px',
                      cursor: 'pointer',
                      border: isSel ? '1.5px solid #fbbf24' : '1px solid rgba(255,255,255,0.14)',
                      background: isSel ? 'rgba(212,161,92,0.28)' : 'rgba(0,0,0,0.35)',
                      color: isSel ? '#fbbf24' : '#e5e7eb'
                    }}
                  >
                    {code}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setActiveCategory('STANDARDS');
                  if (!selectedItem && quickLeaveButtons[0]) setSelectedItem(quickLeaveButtons[0]);
                  setTimeout(() => { scrollBodyRef.current?.scrollTo({ top: 0 }); }, 10);
                }}
                style={{
                  marginLeft: 'auto',
                  padding: '3px 9px',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  borderRadius: '6px',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  background: 'rgba(16, 185, 129, 0.14)',
                  color: '#6ee7b7',
                  cursor: 'pointer'
                }}
              >
                📅 All Leave / Rest / Spare Types
              </button>
            </div>
          )}

          {/* Top-Pinned Leave / Rest / Spare Action Panel (ZERO scrolling needed after clicking!) */}
          {activeCategory !== 'CUSTOM' && selectedItem && isDateRangeStatusSelected && (
            <div
              style={{
                marginTop: '8px',
                padding: '10px 12px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.14), rgba(18, 19, 24, 0.96))',
                border: '1.5px solid rgba(16, 185, 129, 0.5)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ fontSize: '0.84rem', color: '#34d399', fontWeight: 800 }}>
                  Selected: {selectedItem.label || selectedItem.leave_type || selectedItem.type}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: '999px',
                      background: 'rgba(16, 185, 129, 0.2)',
                      color: '#6ee7b7',
                      fontSize: '0.73rem',
                      fontWeight: 800
                    }}
                  >
                    {leaveDayCount} Day{leaveDayCount > 1 ? 's' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={submitting}
                    style={{
                      padding: '5px 15px',
                      borderRadius: '7px',
                      border: 'none',
                      background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                      color: '#ffffff',
                      fontSize: '0.78rem',
                      fontWeight: 800,
                      cursor: submitting ? 'not-allowed' : 'pointer',
                      boxShadow: '0 2px 10px rgba(16, 185, 129, 0.35)'
                    }}
                  >
                    {submitting ? '⏳ Saving...' : `💾 Save (${leaveDayCount}d)`}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#6ee7b7' }}>From Date:</label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setFromDate(v);
                      if (!toDate || toDate < v) setToDate(v);
                    }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: '1px solid rgba(255,255,255,0.22)',
                      background: 'rgba(0,0,0,0.48)',
                      color: '#fff',
                      fontSize: '0.78rem'
                    }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#6ee7b7' }}>To Date:</label>
                  <input
                    type="date"
                    value={toDate}
                    min={fromDate}
                    onChange={(e) => setToDate(e.target.value)}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: '1px solid rgba(255,255,255,0.22)',
                      background: 'rgba(0,0,0,0.48)',
                      color: '#fff',
                      fontSize: '0.78rem'
                    }}
                  />
                </div>
                <input
                  type="text"
                  value={customRemarks}
                  onChange={(e) => setCustomRemarks(e.target.value)}
                  placeholder="Optional reason / remarks (syncs Muster, Diary & TA)..."
                  style={{
                    flex: '1 1 200px',
                    padding: '5px 10px',
                    background: 'rgba(0, 0, 0, 0.5)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    borderRadius: '7px',
                    color: '#ffffff',
                    fontSize: '0.78rem'
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div
            style={{
              padding: '10px 22px',
              background: 'rgba(239, 68, 68, 0.15)',
              borderBottom: '1px solid rgba(239, 68, 68, 0.35)',
              color: '#f87171',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <span>⚠️</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Scrollable Content */}
        <div ref={scrollBodyRef} style={{ flex: '1 1 auto', overflowY: 'auto', padding: '12px 22px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: '#9ca3af' }}>
              <div className="spinner" style={{ margin: '0 auto 12px auto' }}></div>
              <span>Loading all official train links & schedules...</span>
            </div>
          ) : activeCategory === 'CUSTOM' ? (
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid rgba(212, 161, 92, 0.3)',
                borderRadius: '12px',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px'
              }}
            >
              <div style={{ fontWeight: 700, color: '#fbbf24', fontSize: '0.95rem' }}>
                ✏️ Enter Special / Unscheduled Train Details
              </div>
              <p style={{ margin: 0, fontSize: '0.8rem', color: '#9ca3af' }}>
                Enter any train number manually if it is a special train, election special, pilot run, or unscheduled duty.
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                    Train Out No. * (Required)
                  </label>
                  <input
                    type="text"
                    value={customTrainOut}
                    onChange={(e) => setCustomTrainOut(e.target.value)}
                    placeholder="e.g. 07001 or 12734"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      background: 'rgba(0, 0, 0, 0.45)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: '8px',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                    Return Train No. (Optional)
                  </label>
                  <input
                    type="text"
                    value={customTrainReturn}
                    onChange={(e) => setCustomTrainReturn(e.target.value)}
                    placeholder="e.g. 07002 or 12733"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      background: 'rgba(0, 0, 0, 0.45)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: '8px',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                    From Station
                  </label>
                  <input
                    type="text"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    placeholder="e.g. GNT"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      background: 'rgba(0, 0, 0, 0.45)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: '8px',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                    To Station / Beat
                  </label>
                  <input
                    type="text"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    placeholder="e.g. TPTY or HYB"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      background: 'rgba(0, 0, 0, 0.45)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: '8px',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                  Duty Remarks / Note (Shows in TA, NDA & Audit Log)
                </label>
                <input
                  type="text"
                  value={customRemarks}
                  onChange={(e) => setCustomRemarks(e.target.value)}
                  placeholder="e.g. Special train duty / Worked as Pilot"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    background: 'rgba(0, 0, 0, 0.45)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    borderRadius: '8px',
                    color: '#ffffff',
                    fontSize: '0.88rem'
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', padding: '10px 12px', borderRadius: '9px', background: 'rgba(212, 161, 92, 0.08)', border: '1px solid rgba(212, 161, 92, 0.3)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#fbbf24' }}>Edit Scope:</span>
                  <button
                    type="button"
                    onClick={() => setEditScope('SINGLE_DAY')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      border: editScope === 'SINGLE_DAY' ? '1.5px solid #fbbf24' : '1px solid rgba(255,255,255,0.16)',
                      background: editScope === 'SINGLE_DAY' ? 'rgba(212,161,92,0.28)' : 'rgba(0,0,0,0.4)',
                      color: editScope === 'SINGLE_DAY' ? '#fbbf24' : '#d1d5db',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    📅 Single Day ({dateFormatted || date})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditScope('FULL_BEAT');
                      if (beatDays < 2) setBeatDays(customTrainReturn.trim() ? 2 : 2);
                    }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      border: editScope === 'FULL_BEAT' ? '1.5px solid #38bdf8' : '1px solid rgba(255,255,255,0.16)',
                      background: editScope === 'FULL_BEAT' ? 'rgba(56,189,248,0.22)' : 'rgba(0,0,0,0.4)',
                      color: editScope === 'FULL_BEAT' ? '#38bdf8' : '#d1d5db',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    🚆 Full Beat (Multi-Day)
                  </button>
                  {editScope === 'FULL_BEAT' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginLeft: '4px' }}>
                      {[2, 3].map(dCount => (
                        <button
                          key={dCount}
                          type="button"
                          onClick={() => setBeatDays(dCount)}
                          style={{
                            padding: '3px 8px',
                            borderRadius: '5px',
                            border: beatDays === dCount ? '1px solid #34d399' : '1px solid rgba(255,255,255,0.15)',
                            background: beatDays === dCount ? 'rgba(16,185,129,0.2)' : 'rgba(0,0,0,0.4)',
                            color: beatDays === dCount ? '#34d399' : '#9ca3af',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          {dCount}-Day Beat
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleSave}
                  disabled={submitting || !customTrainOut.trim()}
                  style={{
                    padding: '9px 20px',
                    borderRadius: '8px',
                    border: 'none',
                    background: !customTrainOut.trim()
                      ? 'rgba(255, 255, 255, 0.1)'
                      : 'linear-gradient(135deg, #d4a15c 0%, #b8860b 100%)',
                    color: !customTrainOut.trim() ? '#6b7280' : '#000000',
                    fontSize: '0.86rem',
                    fontWeight: 800,
                    cursor: (submitting || !customTrainOut.trim()) ? 'not-allowed' : 'pointer',
                    boxShadow: customTrainOut.trim() ? '0 4px 12px rgba(212, 161, 92, 0.35)' : 'none'
                  }}
                >
                  {submitting ? '⏳ Saving...' : (editScope === 'FULL_BEAT' ? `💾 Save Full Beat (${activeBeatDays}d)` : '💾 Save Custom Train')}
                </button>
              </div>
            </div>
          ) : filteredItems.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: '#9ca3af' }}>
              <span style={{ fontSize: '1.6rem', display: 'block', marginBottom: '8px' }}>🔎</span>
              <span>No trains found matching "<strong>{searchQuery}</strong>".</span>
              <div style={{ marginTop: '12px' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setCustomTrainOut(searchQuery.trim());
                    setActiveCategory('CUSTOM');
                  }}
                  style={{
                    background: 'rgba(212, 161, 92, 0.18)',
                    color: '#fbbf24',
                    border: '1px solid rgba(212, 161, 92, 0.4)',
                    padding: '7px 14px',
                    borderRadius: '8px',
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  ✏️ Enter "{searchQuery.trim() || 'Train'}" as Custom Train
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', color: '#9ca3af', paddingBottom: '2px' }}>
                <span>
                  Showing <strong style={{ color: '#e5e7eb' }}>{filteredItems.length}</strong> option{filteredItems.length === 1 ? '' : 's'}
                </span>
                {activeCategory === 'STANDARDS' && (
                  <span style={{ color: '#34d399', fontWeight: 700 }}>
                    Select any Leave / Rest type below to set From Date & To Date
                  </span>
                )}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: activeCategory === 'STANDARDS'
                    ? 'repeat(auto-fill, minmax(220px, 1fr))'
                    : 'repeat(auto-fill, minmax(380px, 1fr))',
                  gap: activeCategory === 'STANDARDS' ? '7px' : '8px'
                }}
              >
                {filteredItems.map((item) => {
                  const isSelected = selectedItem?.id === item.id;
                  const isNonDaily = item.type === 'NON_DAILY';
                  const isSingleTrain = item.type === 'CUSTOM_TRAIN';
                  const statusMeta = STANDARD_STATUS_META[item.type];
                  const isStandardStatus = Boolean(statusMeta);
                  const routeLabel = formatRouteFallback(item);
                  const isAlreadyAssigned = !isStandardStatus && Boolean(currentDutyTrainKey) && getItemTrainKey(item) === currentDutyTrainKey;

                  let borderCol = 'rgba(255, 255, 255, 0.08)';
                  let bgCol = 'rgba(255, 255, 255, 0.025)';

                  if (isSelected) {
                    borderCol = '#fbbf24';
                    bgCol = 'rgba(212, 161, 92, 0.16)';
                  } else if (isAlreadyAssigned) {
                    borderCol = 'rgba(239, 68, 68, 0.45)';
                    bgCol = 'rgba(239, 68, 68, 0.08)';
                  } else if (statusMeta) {
                    borderCol = statusMeta.border;
                    bgCol = statusMeta.bg;
                  } else if (isNonDaily) {
                    borderCol = 'rgba(245, 158, 11, 0.28)';
                  } else if (isSingleTrain) {
                    borderCol = 'rgba(56, 189, 248, 0.24)';
                  }

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        setSelectedItem(item);
                        if (isAlreadyAssigned && editScope === 'SINGLE_DAY') {
                          setErrorMsg(`Already assigned: Train ${item.train_numbers || item.train_out} is already assigned on ${dateFormatted || date}.`);
                        } else {
                          setErrorMsg('');
                        }
                      }}
                      style={{
                        border: `1.5px solid ${borderCol}`,
                        background: bgCol,
                        borderRadius: '11px',
                        padding: '10px 13px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        transition: 'all 0.15s ease',
                        boxShadow: isSelected ? '0 0 15px rgba(212, 161, 92, 0.28)' : 'none'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                          <span
                            style={{
                              fontWeight: 800,
                              fontSize: '0.94rem',
                              fontVariantNumeric: 'tabular-nums',
                              color: isSelected ? '#fbbf24' : '#ffffff'
                            }}
                          >
                            {isStandardStatus
                              ? (item.label || item.type)
                              : `Tr. ${item.train_numbers || item.train_out || '---'}`}
                          </span>

                          {isStandardStatus && statusMeta && (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 6px',
                                borderRadius: '5px',
                                background: 'rgba(0, 0, 0, 0.35)',
                                color: statusMeta.color,
                                border: `1px solid ${statusMeta.border}`
                              }}
                            >
                              {item.leave_type || statusMeta.shortCode}
                            </span>
                          )}

                          {item.link_number && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: '5px',
                                background: item.category_id === 1
                                  ? 'rgba(56, 189, 248, 0.16)'
                                  : (item.category_id === 3 ? 'rgba(20, 184, 166, 0.16)' : 'rgba(168, 85, 247, 0.16)'),
                                color: item.category_id === 1 ? '#38bdf8' : (item.category_id === 3 ? '#2dd4bf' : '#c084fc'),
                                border: `1px solid ${item.category_id === 1 ? 'rgba(56, 189, 248, 0.38)' : (item.category_id === 3 ? 'rgba(20, 184, 166, 0.38)' : 'rgba(168, 85, 247, 0.38)')}`
                              }}
                            >
                              {item.category_id === 1 ? 'COR' : (item.category_id === 3 ? '3D' : 'SL')} #{item.link_number}
                            </span>
                          )}

                          {item.type === 'REGULAR_LINK' && item.beat_days && item.beat_days > 1 && (
                            <span
                              style={{
                                fontSize: '0.65rem',
                                fontWeight: 700,
                                padding: '2px 6px',
                                borderRadius: '5px',
                                background: 'rgba(16, 185, 129, 0.14)',
                                color: '#6ee7b7',
                                border: '1px solid rgba(16, 185, 129, 0.32)'
                              }}
                            >
                              {item.beat_days}-Day Beat
                            </span>
                          )}

                          {isSingleTrain && (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '5px',
                                background: 'rgba(56, 189, 248, 0.12)',
                                color: '#7dd3fc',
                                border: '1px solid rgba(56, 189, 248, 0.3)'
                              }}
                            >
                              Single Train
                            </span>
                          )}

                          {isNonDaily && (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: '5px',
                                background: item.total_days === 3 ? 'rgba(236, 72, 153, 0.18)' : 'rgba(245, 158, 11, 0.18)',
                                color: item.total_days === 3 ? '#f472b6' : '#fbbf24',
                                border: `1px solid ${item.total_days === 3 ? 'rgba(236, 72, 153, 0.4)' : 'rgba(245, 158, 11, 0.4)'}`
                              }}
                            >
                              {item.total_days === 3 ? '3-Day Non-Daily' : '2-Day Non-Daily'}
                            </span>
                          )}

                          {isAlreadyAssigned && (
                            <span
                              style={{
                                fontSize: '0.66rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: '5px',
                                background: 'rgba(239, 68, 68, 0.2)',
                                color: '#fca5a5',
                                border: '1px solid rgba(239, 68, 68, 0.45)'
                              }}
                            >
                              ✓ Already Assigned
                            </span>
                          )}

                          {item.coaches && !isStandardStatus && (
                            <span
                              style={{
                                fontSize: '0.65rem',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: '4px',
                                background: 'rgba(255,255,255,0.06)',
                                color: '#cbd5e1',
                                border: '1px solid rgba(255,255,255,0.1)'
                              }}
                            >
                              {item.coaches}
                            </span>
                          )}
                        </div>

                        <div
                          style={{
                            width: '18px',
                            height: '18px',
                            borderRadius: '50%',
                            border: isSelected ? '2px solid #fbbf24' : '1.5px solid rgba(255, 255, 255, 0.2)',
                            background: isSelected ? '#fbbf24' : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '0.7rem',
                            color: '#000000',
                            fontWeight: 900,
                            flexShrink: 0
                          }}
                        >
                          {isSelected ? '✓' : ''}
                        </div>
                      </div>

                      {isStandardStatus && statusMeta ? (
                        <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>
                          {statusMeta.subtitle}
                        </div>
                      ) : (
                        <div style={{ fontSize: '0.77rem', color: '#cbd5e1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600 }}>
                            📍 {routeLabel}
                          </span>
                          {(item.dep_time || item.arr_time) && (
                            <span style={{ color: '#e2e8f0', background: 'rgba(0,0,0,0.35)', padding: '2px 7px', borderRadius: '5px', fontSize: '0.72rem', fontVariantNumeric: 'tabular-nums' }}>
                              🕒 {item.dep_time || '--:--'}{item.arr_time ? ` ➔ ${item.arr_time}` : ''}
                            </span>
                          )}
                        </div>
                      )}

                      {item.day_of_week && (
                        <div style={{ fontSize: '0.71rem', color: '#d4a15c', fontWeight: 600 }}>
                          Runs: {item.day_of_week}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Pinned Selection Panel for Trains / Links / Non-Daily (Leave/Rest/Spare panel is already at top with zero scrolling) */}
        {selectedItem && !isDateRangeStatusSelected && (
          <div
            style={{
              padding: '12px 22px',
              background: 'linear-gradient(135deg, rgba(212, 161, 92, 0.14), rgba(18, 19, 24, 0.98))',
              borderTop: '1px solid rgba(212, 161, 92, 0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '0.85rem', color: '#fbbf24', fontWeight: 800 }}>
                Selected: {selectedItem.label || selectedItem.train_numbers}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.76rem', color: '#10b981', fontWeight: 700 }}>
                  {isDateRangeStatusSelected
                    ? `Applying for ${leaveDayCount} day${leaveDayCount > 1 ? 's' : ''}`
                    : (editScope === 'FULL_BEAT' && beatDatePreview.length > 1
                        ? `Full Beat: ${beatDatePreview[0].short} ➔ ${beatDatePreview[beatDatePreview.length - 1].short} (${beatDatePreview.length} days)`
                        : `Single Day: ${dateFormatted || date}`)}
                </span>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={submitting}
                  style={{
                    padding: '5px 14px',
                    borderRadius: '7px',
                    border: 'none',
                    background: isDateRangeStatusSelected
                      ? 'linear-gradient(135deg, #059669 0%, #10b981 100%)'
                      : 'linear-gradient(135deg, #d4a15c 0%, #b8860b 100%)',
                    color: isDateRangeStatusSelected ? '#ffffff' : '#000000',
                    fontSize: '0.78rem',
                    fontWeight: 800,
                    cursor: submitting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.35)'
                  }}
                >
                  {submitting
                    ? '⏳ Saving...'
                    : isDateRangeStatusSelected
                      ? `💾 Save (${leaveDayCount}d)`
                      : (editScope === 'FULL_BEAT' && activeBeatDays > 1
                          ? `💾 Save Full Beat (${activeBeatDays}d)`
                          : '💾 Save Single Day')}
                </button>
              </div>
            </div>

            {!isDateRangeStatusSelected && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  background: 'rgba(56, 189, 248, 0.06)',
                  border: '1px solid rgba(56, 189, 248, 0.28)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#7dd3fc' }}>
                    Edit Duration:
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditScope('SINGLE_DAY')}
                    style={{
                      padding: '4px 11px',
                      borderRadius: '6px',
                      border: editScope === 'SINGLE_DAY' ? '1.5px solid #fbbf24' : '1px solid rgba(255,255,255,0.16)',
                      background: editScope === 'SINGLE_DAY' ? 'rgba(212,161,92,0.28)' : 'rgba(0,0,0,0.4)',
                      color: editScope === 'SINGLE_DAY' ? '#fbbf24' : '#d1d5db',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    📅 Single Day Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditScope('FULL_BEAT')}
                    style={{
                      padding: '4px 11px',
                      borderRadius: '6px',
                      border: editScope === 'FULL_BEAT' ? '1.5px solid #38bdf8' : '1px solid rgba(255,255,255,0.16)',
                      background: editScope === 'FULL_BEAT' ? 'rgba(56,189,248,0.24)' : 'rgba(0,0,0,0.4)',
                      color: editScope === 'FULL_BEAT' ? '#38bdf8' : '#d1d5db',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    🚆 Full Beat {selectedItem.type === 'REGULAR_LINK' && selectedItem.beat_days && selectedItem.beat_days > 1
                      ? `(${selectedItem.beat_days}-Day Link)`
                      : selectedItem.type === 'NON_DAILY' && selectedItem.total_days
                        ? `(${selectedItem.total_days}-Day Link)`
                        : '(Multi-Day)'}
                  </button>
                  {editScope === 'FULL_BEAT' && selectedItem.type !== 'REGULAR_LINK' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginLeft: 'auto' }}>
                      {[2, 3].map(dCount => (
                        <button
                          key={dCount}
                          type="button"
                          onClick={() => setBeatDays(dCount)}
                          style={{
                            padding: '3px 8px',
                            borderRadius: '5px',
                            border: activeBeatDays === dCount ? '1px solid #34d399' : '1px solid rgba(255,255,255,0.16)',
                            background: activeBeatDays === dCount ? 'rgba(16,185,129,0.22)' : 'rgba(0,0,0,0.4)',
                            color: activeBeatDays === dCount ? '#34d399' : '#9ca3af',
                            fontSize: '0.71rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          {dCount} Days
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {editScope === 'FULL_BEAT' && selectedItem.type === 'REGULAR_LINK' && selectedItem.beat_links && selectedItem.beat_links.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '0.72rem', color: '#cbd5e1' }}>
                    {selectedItem.beat_links.map((bl, idx) => (
                      <span
                        key={bl.link_number}
                        style={{
                          padding: '2px 8px',
                          borderRadius: '5px',
                          background: 'rgba(0,0,0,0.4)',
                          border: '1px solid rgba(56,189,248,0.25)'
                        }}
                      >
                        <strong style={{ color: '#38bdf8' }}>{beatDatePreview[idx]?.short || `Day ${idx + 1}`}:</strong> #{bl.link_number} ({bl.train_numbers})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {isDateRangeStatusSelected && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  background: 'rgba(16, 185, 129, 0.08)',
                  border: '1px solid rgba(16, 185, 129, 0.35)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#6ee7b7' }}>From Date:</label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setFromDate(v);
                      if (!toDate || toDate < v) setToDate(v);
                    }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: 'rgba(0,0,0,0.45)',
                      color: '#fff',
                      fontSize: '0.8rem'
                    }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#6ee7b7' }}>To Date:</label>
                  <input
                    type="date"
                    value={toDate}
                    min={fromDate}
                    onChange={(e) => setToDate(e.target.value)}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: 'rgba(0,0,0,0.45)',
                      color: '#fff',
                      fontSize: '0.8rem'
                    }}
                  />
                </div>
                <span
                  style={{
                    marginLeft: 'auto',
                    padding: '2px 8px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.2)',
                    color: '#34d399',
                    fontSize: '0.74rem',
                    fontWeight: 800
                  }}
                >
                  {leaveDayCount} Day{leaveDayCount > 1 ? 's' : ''}
                </span>
              </div>
            )}

            <input
              type="text"
              value={customRemarks}
              onChange={(e) => setCustomRemarks(e.target.value)}
              placeholder="Optional note / reason / remarks for Muster, TA, NDA & Audit Log..."
              style={{
                width: '100%',
                padding: '7px 10px',
                background: 'rgba(0, 0, 0, 0.5)',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                borderRadius: '7px',
                color: '#ffffff',
                fontSize: '0.8rem'
              }}
            />
          </div>
        )}

        {/* Footer Actions */}
        <div
          style={{
            padding: '13px 22px',
            background: 'linear-gradient(135deg, rgba(28, 30, 38, 0.98), rgba(18, 19, 24, 0.98))',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap'
          }}
        >
          <div style={{ fontSize: '0.74rem', color: '#9ca3af' }}>
            Edits sync across Daily Summary, TA, NDA, Diary, Returns & Audit Logs.
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                color: '#d1d5db',
                fontSize: '0.85rem',
                fontWeight: 600,
                cursor: submitting ? 'not-allowed' : 'pointer'
              }}
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={submitting || (!selectedItem && activeCategory !== 'CUSTOM')}
              style={{
                padding: '8px 22px',
                borderRadius: '8px',
                background: (!selectedItem && activeCategory !== 'CUSTOM')
                  ? 'rgba(255, 255, 255, 0.1)'
                  : 'linear-gradient(135deg, #d4a15c 0%, #b8860b 100%)',
                border: 'none',
                color: (!selectedItem && activeCategory !== 'CUSTOM') ? '#6b7280' : '#000000',
                fontSize: '0.88rem',
                fontWeight: 800,
                cursor: (submitting || (!selectedItem && activeCategory !== 'CUSTOM')) ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: (selectedItem || activeCategory === 'CUSTOM') ? '0 4px 14px rgba(212, 161, 92, 0.35)' : 'none'
              }}
            >
              {submitting ? '⏳ Saving...' : '✅ Confirm & Save Duty'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
