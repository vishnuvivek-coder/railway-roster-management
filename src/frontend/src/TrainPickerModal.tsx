import React, { useState, useEffect, useMemo, useRef } from 'react';

export interface TrainPickerItem {
  id: string;
  type: 'REGULAR_LINK' | 'NON_DAILY' | 'REST' | 'AVAILABLE' | 'LEAVE' | 'SICK' | 'CR' | 'OD' | 'ABSENT' | 'CUSTOM_TRAIN';
  category_id?: number | null;
  category_name?: string;
  link_number?: number | null;
  train_numbers?: string;
  train_out?: string;
  train_return?: string;
  from_station?: string;
  to_station?: string;
  dep_time?: string;
  arr_time?: string;
  total_days?: number;
  day_of_week?: string;
  leave_type?: string;
  label?: string;
  search_key?: string;
  remarks?: string;
}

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
  { id: 'duty_od', type: 'OD', leave_type: 'OD', category_name: 'Official Duty', label: '📋 Official / Other Duty (OD — Training / HQ / Checking)', search_key: 'od official other duty training hq checking office platform squad' },
  { id: 'duty_absent', type: 'ABSENT', leave_type: 'ABSENT', category_name: 'Absent', label: '❌ Absent / Not Worked (O)', search_key: 'absent o not worked' }
];

const STANDARD_STATUS_META: Record<string, { border: string; bg: string; color: string; shortCode: string; subtitle: string }> = {
  LEAVE: { border: 'rgba(245, 158, 11, 0.35)', bg: 'rgba(245, 158, 11, 0.08)', color: '#fbbf24', shortCode: 'LEAVE', subtitle: 'Sanctioned Leave • Syncs Muster Roll (No TA Claimed)' },
  SICK: { border: 'rgba(239, 68, 68, 0.38)', bg: 'rgba(239, 68, 68, 0.08)', color: '#f87171', shortCode: 'SICK', subtitle: 'Sick / Medical Leave • Syncs Muster: SICK (No TA Claimed)' },
  CR: { border: 'rgba(139, 92, 246, 0.38)', bg: 'rgba(139, 92, 246, 0.08)', color: '#a78bfa', shortCode: 'CR', subtitle: 'Compensatory Rest • Syncs Muster: CR (No TA Claimed)' },
  REST: { border: 'rgba(16, 185, 129, 0.35)', bg: 'rgba(16, 185, 129, 0.08)', color: '#34d399', shortCode: 'REST', subtitle: 'Weekly Rest / Off • Syncs Muster: R (No TA Claimed)' },
  AVAILABLE: { border: 'rgba(56, 189, 248, 0.35)', bg: 'rgba(56, 189, 248, 0.08)', color: '#38bdf8', shortCode: 'SPARE', subtitle: 'Available at HQ (GNT) • Ready for Booking (Muster: P)' },
  OD: { border: 'rgba(20, 184, 166, 0.38)', bg: 'rgba(20, 184, 166, 0.08)', color: '#2dd4bf', shortCode: 'OD', subtitle: 'Official / Other Duty • Training, HQ Checking or Office Duty' },
  ABSENT: { border: 'rgba(244, 63, 94, 0.38)', bg: 'rgba(244, 63, 94, 0.08)', color: '#fb7185', shortCode: 'ABSENT', subtitle: 'Absent / Not Worked • Syncs Muster: O (No TA Claimed)' }
};

// Global in-memory cache so trains are fetched eagerly and available instantly
let cachedTrainData: { regular_links: TrainPickerItem[]; non_daily_trains: TrainPickerItem[]; standard_duties: TrainPickerItem[] } | null = null;
let trainDataFetchPromise: Promise<any> | null = null;

const prefetchTrains = (explicitToken?: string) => {
  if (typeof window === 'undefined') return;
  if (cachedTrainData || trainDataFetchPromise) return;
  const token = explicitToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token') || '';
  if (!token) return;
  trainDataFetchPromise = fetch('/api/trains/searchable-list', {
    headers: { 'Authorization': `Bearer ${token}` }
  })
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      if (data) {
        cachedTrainData = {
          regular_links: data.regular_links || [],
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

// Start eager prefetch on module import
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
  onSuccess
}: TrainPickerModalProps) {
  const [loading, setLoading] = useState(!cachedTrainData);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'ALL' | 'REGULAR' | 'NON_DAILY' | 'STANDARDS' | 'CUSTOM'>('ALL');
  
  const [regularLinks, setRegularLinks] = useState<TrainPickerItem[]>(cachedTrainData?.regular_links || []);
  const [nonDailyTrains, setNonDailyTrains] = useState<TrainPickerItem[]>(cachedTrainData?.non_daily_trains || []);
  const [standardDuties, setStandardDuties] = useState<TrainPickerItem[]>(cachedTrainData?.standard_duties || DEFAULT_STANDARD_DUTIES);

  // Selected item state
  const [selectedItem, setSelectedItem] = useState<TrainPickerItem | null>(null);
  const [customTrainOut, setCustomTrainOut] = useState('');
  const [customTrainReturn, setCustomTrainReturn] = useState('');
  const [customFrom, setCustomFrom] = useState('GNT');
  const [customTo, setCustomTo] = useState('');
  const [customRemarks, setCustomRemarks] = useState('');

  const searchInputRef = useRef<HTMLInputElement>(null);

  const effectiveAuthToken = useMemo(() => {
    return authToken || (typeof window !== 'undefined' ? (localStorage.getItem('railway_auth_token') || localStorage.getItem('token') || '') : '');
  }, [authToken]);

  // Load train list on mount / open
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setSelectedItem(null);
    setCustomRemarks('');
    setSearchQuery('');
    setActiveCategory('ALL');

    if (cachedTrainData) {
      setRegularLinks(cachedTrainData.regular_links);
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
  }, [isOpen]);

  // Format date display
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

  // Combined and filtered trains
  const filteredItems = useMemo(() => {
    let pool: TrainPickerItem[] = [];

    if (activeCategory === 'ALL') {
      // Put standard leave/rest/status options first so searches like "cl", "leave", "rest" are never cut off by slice(0, 100)
      pool = searchQuery.trim()
        ? [...standardDuties, ...regularLinks, ...nonDailyTrains]
        : [...regularLinks, ...nonDailyTrains];
    } else if (activeCategory === 'REGULAR') {
      pool = regularLinks;
    } else if (activeCategory === 'NON_DAILY') {
      pool = nonDailyTrains;
    } else if (activeCategory === 'STANDARDS') {
      pool = standardDuties;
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
      const label = (item.label || '').toLowerCase();
      const searchKey = (item.search_key || '').toLowerCase();

      return (
        trainOut.includes(q) ||
        trainRet.includes(q) ||
        trainNos.includes(q) ||
        linkNum === q ||
        fromStn.includes(q) ||
        toStn.includes(q) ||
        label.includes(q) ||
        searchKey.includes(q)
      );
    });
  }, [activeCategory, regularLinks, nonDailyTrains, standardDuties, searchQuery]);

  // Handle Save
  const handleSave = async () => {
    if (activeCategory === 'CUSTOM') {
      if (!customTrainOut.trim()) {
        setErrorMsg('Please enter a valid Train Number (e.g. 12734 or 07001).');
        return;
      }
    } else if (!selectedItem) {
      setErrorMsg('Please select a train or duty from the list below.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');

    try {
      let payload: any = {
        staff_id: parseInt(String(staffId), 10),
        date: date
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
        payload.total_days = selectedItem.total_days || 2;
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
        backgroundColor: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(5px)',
        zIndex: 99999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="train-picker-modal"
        style={{
          width: '100%',
          maxWidth: '820px',
          maxHeight: '92vh',
          backgroundColor: '#131418',
          color: '#f3f4f6',
          border: '1.5px solid rgba(212, 161, 92, 0.5)',
          borderRadius: '16px',
          boxShadow: '0 25px 60px rgba(0, 0, 0, 0.8), 0 0 35px rgba(212, 161, 92, 0.15)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          animation: 'fadeInModal 0.2s cubic-bezier(0.16, 1, 0.3, 1)'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            background: 'linear-gradient(135deg, rgba(30, 32, 40, 0.95), rgba(20, 21, 26, 0.95))',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start'
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '1.4rem' }}>🚆</span>
              <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: '#fbbf24', letterSpacing: '-0.01em' }}>
                Select Worked Train &amp; Duty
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

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '6px', alignItems: 'center', fontSize: '0.82rem', color: '#9ca3af' }}>
              <span>
                Employee: <strong style={{ color: '#ffffff' }}>{staffName}</strong> {pfNo ? `(PF: ${pfNo})` : ''}
              </span>
              {designation && (
                <span style={{ color: '#d4a15c', fontWeight: 600 }}>• {designation}</span>
              )}
              <span>•</span>
              <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                📅 {dateFormatted || date}
              </span>
              {currentDuty && (
                <>
                  <span>•</span>
                  <span>Current: <span style={{ color: '#a78bfa' }}>{currentDuty}</span></span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              color: '#9ca3af',
              fontSize: '1.1rem',
              width: '32px',
              height: '32px',
              borderRadius: '8px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s ease'
            }}
            title="Close"
          >
            ✕
          </button>
        </div>

        {/* Search Bar & Category Filters */}
        <div style={{ padding: '14px 24px', background: 'rgba(20, 21, 26, 0.6)', borderBottom: '1px solid rgba(255, 255, 255, 0.06)' }}>
          <div style={{ position: 'relative', marginBottom: '12px' }}>
            <span
              style={{
                position: 'absolute',
                left: '14px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#d4a15c',
                fontSize: '1rem',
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
              placeholder="Search by train, station, or leave/status (e.g. 12734, CL, LAP, SICK, CR, OD, REST, GNT)..."
              style={{
                width: '100%',
                padding: '10px 40px 10px 40px',
                background: 'rgba(0, 0, 0, 0.45)',
                border: '1.5px solid rgba(212, 161, 92, 0.35)',
                borderRadius: '10px',
                color: '#ffffff',
                fontSize: '0.92rem',
                outline: 'none',
                boxShadow: 'inset 0 2px 4px rgba(0, 0, 0, 0.4)'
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

          {/* Quick Filter Tabs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {[
              { id: 'ALL', label: '🌟 All Trains & Options' },
              { id: 'STANDARDS', label: `📝 Leave / Rest / Status (${standardDuties.length})` },
              { id: 'REGULAR', label: `🚆 Regular Links (${regularLinks.length})` },
              { id: 'NON_DAILY', label: `⚡ Non-Daily (${nonDailyTrains.length})` },
              { id: 'CUSTOM', label: '✏️ Custom Train No' }
            ].map((tab) => {
              const isActive = activeCategory === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveCategory(tab.id as any);
                    if (tab.id === 'CUSTOM') setSelectedItem(null);
                  }}
                  style={{
                    padding: '5px 12px',
                    fontSize: '0.78rem',
                    fontWeight: isActive ? 800 : 500,
                    borderRadius: '8px',
                    border: isActive ? '1px solid #d4a15c' : '1px solid rgba(255, 255, 255, 0.1)',
                    background: isActive ? 'rgba(212, 161, 92, 0.22)' : 'rgba(255, 255, 255, 0.03)',
                    color: isActive ? '#fbbf24' : '#9ca3af',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div
            style={{
              padding: '10px 20px',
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

        {/* Content Body */}
        <div style={{ flex: '1 1 auto', overflowY: 'auto', padding: '16px 24px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {loading ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: '#9ca3af' }}>
              <div className="spinner" style={{ margin: '0 auto 12px auto' }}></div>
              <span>Loading official train schedules and links...</span>
            </div>
          ) : activeCategory === 'CUSTOM' ? (
            /* Custom Train Form */
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid rgba(212, 161, 92, 0.3)',
                borderRadius: '12px',
                padding: '20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px'
              }}
            >
              <div style={{ fontWeight: 700, color: '#fbbf24', fontSize: '0.95rem' }}>
                ✏️ Enter Special / Unscheduled Train Details
              </div>
              <p style={{ margin: 0, fontSize: '0.8rem', color: '#9ca3af' }}>
                Use this option if you worked a special train, election duty, pilot movement, or unscheduled train not listed in the standard rotation.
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
                      background: 'rgba(0, 0, 0, 0.4)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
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
                      background: 'rgba(0, 0, 0, 0.4)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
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
                      background: 'rgba(0, 0, 0, 0.4)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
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
                      background: 'rgba(0, 0, 0, 0.4)',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      borderRadius: '8px',
                      color: '#ffffff',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#9ca3af', marginBottom: '4px' }}>
                  Duty Remarks / Note (Will show in TA &amp; Audit Logs)
                </label>
                <input
                  type="text"
                  value={customRemarks}
                  onChange={(e) => setCustomRemarks(e.target.value)}
                  placeholder="e.g. Special train duty / Worked as Pilot"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    background: 'rgba(0, 0, 0, 0.4)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    borderRadius: '8px',
                    color: '#ffffff',
                    fontSize: '0.88rem'
                  }}
                />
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
                  onClick={() => setActiveCategory('CUSTOM')}
                  style={{
                    background: 'rgba(212, 161, 92, 0.18)',
                    color: '#fbbf24',
                    border: '1px solid rgba(212, 161, 92, 0.4)',
                    padding: '6px 14px',
                    borderRadius: '8px',
                    fontSize: '0.82rem',
                    cursor: 'pointer'
                  }}
                >
                  ✏️ Enter As Custom Train Number
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Quick Leave, Rest & Non-Train Status Section (always visible on All Trains & Options) */}
              {activeCategory === 'ALL' && !searchQuery.trim() && standardDuties.length > 0 && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(212, 161, 92, 0.3)',
                    borderRadius: '12px',
                    padding: '10px 12px',
                    marginBottom: '4px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#fbbf24', letterSpacing: '0.02em' }}>
                      📝 Quick Leave, Rest &amp; Duty Status
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveCategory('STANDARDS')}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#38bdf8',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      View full descriptions ({standardDuties.length}) →
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: '6px' }}>
                    {standardDuties.map((item) => {
                      const isSelected = selectedItem?.id === item.id;
                      const meta = STANDARD_STATUS_META[item.type] || STANDARD_STATUS_META.LEAVE;
                      const badgeCode = item.leave_type || meta.shortCode;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setSelectedItem(item)}
                          style={{
                            textAlign: 'left',
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: isSelected ? '1.5px solid #fbbf24' : `1px solid ${meta.border}`,
                            background: isSelected ? 'rgba(212, 161, 92, 0.22)' : meta.bg,
                            color: isSelected ? '#fbbf24' : '#e5e7eb',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '6px',
                            boxShadow: isSelected ? '0 0 12px rgba(212, 161, 92, 0.28)' : 'none'
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                          <span
                            style={{
                              fontSize: '0.65rem',
                              fontWeight: 800,
                              padding: '1px 5px',
                              borderRadius: '4px',
                              background: 'rgba(0, 0, 0, 0.35)',
                              color: meta.color,
                              flexShrink: 0
                            }}
                          >
                            {badgeCode}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Train / Duty Cards Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '8px' }}>
                {filteredItems.slice(0, 120).map((item) => {
                  const isSelected = selectedItem?.id === item.id;
                  const isNonDaily = item.type === 'NON_DAILY';
                  const statusMeta = STANDARD_STATUS_META[item.type];
                  const isStandardStatus = Boolean(statusMeta);

                  let borderCol = 'rgba(255, 255, 255, 0.08)';
                  let bgCol = 'rgba(255, 255, 255, 0.02)';

                  if (isSelected) {
                    borderCol = '#fbbf24';
                    bgCol = 'rgba(212, 161, 92, 0.16)';
                  } else if (statusMeta) {
                    borderCol = statusMeta.border;
                    bgCol = statusMeta.bg;
                  } else if (isNonDaily) {
                    borderCol = 'rgba(245, 158, 11, 0.3)';
                  }

                  return (
                    <div
                      key={item.id}
                      onClick={() => setSelectedItem(item)}
                      style={{
                        border: `1.5px solid ${borderCol}`,
                        background: bgCol,
                        borderRadius: '10px',
                        padding: '10px 14px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        transition: 'all 0.15s ease',
                        boxShadow: isSelected ? '0 0 15px rgba(212, 161, 92, 0.25)' : 'none'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span
                            style={{
                              fontWeight: 800,
                              fontSize: '0.96rem',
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
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                padding: '1px 6px',
                                borderRadius: '4px',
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
                                fontSize: '0.7rem',
                                fontWeight: 800,
                                padding: '1px 6px',
                                borderRadius: '4px',
                                background: item.category_id === 1 ? 'rgba(56, 189, 248, 0.18)' : 'rgba(168, 85, 247, 0.18)',
                                color: item.category_id === 1 ? '#38bdf8' : '#c084fc',
                                border: item.category_id === 1 ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(168, 85, 247, 0.4)'
                              }}
                            >
                              {item.category_id === 1 ? 'COR' : 'SL'} #{item.link_number}
                            </span>
                          )}
                          {isNonDaily && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                padding: '1px 6px',
                                borderRadius: '4px',
                                background: item.total_days === 3 ? 'rgba(236, 72, 153, 0.2)' : 'rgba(245, 158, 11, 0.2)',
                                color: item.total_days === 3 ? '#f472b6' : '#fbbf24',
                                border: item.total_days === 3 ? '1px solid rgba(236, 72, 153, 0.4)' : '1px solid rgba(245, 158, 11, 0.4)'
                              }}
                            >
                              {item.total_days === 3 ? '🌟 3-Day Link' : '⚡ 2-Day Link'}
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

                      {/* Route & Timings OR Status Description */}
                      {isStandardStatus && statusMeta ? (
                        <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>
                          {statusMeta.subtitle}
                        </div>
                      ) : (
                        <div style={{ fontSize: '0.76rem', color: '#9ca3af', display: 'flex', justifyContent: 'space-between' }}>
                          <span>
                            {item.from_station || 'GNT'} ➔ {item.to_station || 'HQ'}
                          </span>
                          {item.dep_time && (
                            <span style={{ color: '#d1d5db' }}>
                              DEP: {item.dep_time} {item.arr_time ? `• ARR: ${item.arr_time}` : ''}
                            </span>
                          )}
                        </div>
                      )}

                      {item.day_of_week && (
                        <div style={{ fontSize: '0.72rem', color: '#d4a15c', fontWeight: 600 }}>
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

        {/* Pinned Selected Item Confirmation Box */}
        {selectedItem && (
          <div
            style={{
              padding: '10px 24px',
              background: 'linear-gradient(135deg, rgba(212, 161, 92, 0.14), rgba(20, 21, 26, 0.96))',
              borderTop: '1px solid rgba(212, 161, 92, 0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.84rem', color: '#fbbf24', fontWeight: 800 }}>
                Selected Duty: {selectedItem.label || selectedItem.train_numbers}
              </span>
              <span style={{ fontSize: '0.76rem', color: '#10b981', fontWeight: 700 }}>
                Ready to confirm
              </span>
            </div>

            <input
              type="text"
              value={customRemarks}
              onChange={(e) => setCustomRemarks(e.target.value)}
              placeholder="Optional note / reason / remarks for Muster, TA, NDA & Audit Log..."
              style={{
                width: '100%',
                padding: '6px 10px',
                background: 'rgba(0, 0, 0, 0.5)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '6px',
                color: '#ffffff',
                fontSize: '0.8rem'
              }}
            />
          </div>
        )}

        {/* Footer Actions */}
        <div
          style={{
            padding: '14px 24px',
            background: 'linear-gradient(135deg, rgba(30, 32, 40, 0.95), rgba(20, 21, 26, 0.95))',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>
            Edits will sync across Daily Summary, TA, NDA, Diary, Returns, and record in Audit Logs.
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
                border: '1px solid rgba(255, 255, 255, 0.15)',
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
