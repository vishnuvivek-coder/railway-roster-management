import React, { useState, useEffect, useMemo } from 'react';

export interface ShiftLrMember {
  staffId: number;
  slNo?: number;
  name: string;
  designation?: string;
  restDay?: string;
  pfNo?: string;
  hrmsId?: string;
  isRelieved?: boolean;
}

interface RegularLinkItem {
  link_number: number;
  train_numbers: string;
  from_station: string;
  to_station: string;
  coaches?: string;
  is_rest: boolean;
  scheduled_rest_day: string | null;
  occupant: {
    id: number;
    name: string;
    designation: string;
    pf_no?: string;
    rest_day?: string;
    is_vacant: boolean;
  } | null;
  is_vacant: boolean;
}

interface ShiftLrToLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  member: ShiftLrMember | null;
  authToken: string | null;
  API_BASE: string;
  onSuccess: (message: string) => void;
}

export const ShiftLrToLinkModal: React.FC<ShiftLrToLinkModalProps> = ({
  isOpen,
  onClose,
  member,
  authToken,
  API_BASE,
  onSuccess
}) => {
  const [regularCategories, setRegularCategories] = useState<any[]>([]);
  const [targetCatId, setTargetCatId] = useState<number>(2);
  const [linksSummary, setLinksSummary] = useState<RegularLinkItem[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [linkFilter, setLinkFilter] = useState<'ALL' | 'VACANT'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedLinkNum, setSelectedLinkNum] = useState<number>(1);
  const [targetAction, setTargetAction] = useState<'FILL_VACANT' | 'SWAP' | 'INSERT_SHIFT'>('FILL_VACANT');
  const [newDesignation, setNewDesignation] = useState<string>('TTI');
  const [newRestDay, setNewRestDay] = useState<string>('MON');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const defaultDesgForCategory = (catId: number, currentDesg?: string) => {
    if (catId === 1) return 'CTI';
    if (catId === 2) return currentDesg && currentDesg !== 'CCTC' ? currentDesg : 'TTI';
    if (catId === 3) return currentDesg || 'Sr.CCTC';
    return currentDesg || 'TTI';
  };

  // Load regular categories (excluding Category 4 LR)
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    fetch(`${API_BASE}/categories`)
      .then((res) => res.json())
      .then((cats) => {
        if (Array.isArray(cats)) {
          const regs = cats.filter((c) => Number(c.id) !== 4);
          setRegularCategories(regs);
          if (regs.length > 0 && !regs.some((c) => Number(c.id) === Number(targetCatId))) {
            setTargetCatId(Number(regs[0].id));
          }
        }
      })
      .catch(() => {});
  }, [isOpen, API_BASE]);

  // Reset form defaults when member opens
  useEffect(() => {
    if (!isOpen || !member) return;
    setNewDesignation(defaultDesgForCategory(targetCatId, member.designation));
    setNewRestDay(member.restDay && member.restDay !== '-' ? member.restDay : 'MON');
    setLinkFilter('ALL');
    setSearchQuery('');
    setErrorMsg('');
  }, [isOpen, member]);

  // Load links summary whenever target category changes
  useEffect(() => {
    if (!isOpen || !targetCatId) return;
    let cancelled = false;
    setLoadingLinks(true);
    setErrorMsg('');
    fetch(`${API_BASE}/staff/regular-links-summary?category_id=${targetCatId}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.error) throw new Error(data.error);
        const items: RegularLinkItem[] = Array.isArray(data.links) ? data.links : [];
        setLinksSummary(items);

        // Prefer first vacant link if available, otherwise link #1
        const firstVacant = items.find((l) => l.is_vacant);
        const initialLink = firstVacant || items[0];
        if (initialLink) {
          setSelectedLinkNum(initialLink.link_number);
          setTargetAction(initialLink.is_vacant ? 'FILL_VACANT' : 'SWAP');
          if (initialLink.scheduled_rest_day) {
            setNewRestDay(initialLink.scheduled_rest_day);
          }
        }
        setNewDesignation(defaultDesgForCategory(targetCatId, member?.designation));
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err.message || 'Failed to load regular links');
      })
      .finally(() => {
        if (!cancelled) setLoadingLinks(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, targetCatId, API_BASE]);

  const selectedLinkObj = useMemo(
    () => linksSummary.find((l) => l.link_number === selectedLinkNum) || null,
    [linksSummary, selectedLinkNum]
  );

  const vacantCount = useMemo(
    () => linksSummary.filter((l) => l.is_vacant).length,
    [linksSummary]
  );

  const filteredLinks = useMemo(() => {
    return linksSummary.filter((l) => {
      if (linkFilter === 'VACANT' && !l.is_vacant) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        String(l.link_number).includes(q) ||
        (l.train_numbers && l.train_numbers.toLowerCase().includes(q)) ||
        (l.from_station && l.from_station.toLowerCase().includes(q)) ||
        (l.to_station && l.to_station.toLowerCase().includes(q)) ||
        (l.occupant?.name && l.occupant.name.toLowerCase().includes(q))
      );
    });
  }, [linksSummary, linkFilter, searchQuery]);

  if (!isOpen || !member) return null;

  const handleSelectLink = (item: RegularLinkItem) => {
    setSelectedLinkNum(item.link_number);
    setTargetAction(item.is_vacant ? 'FILL_VACANT' : 'SWAP');
    if (item.scheduled_rest_day) {
      setNewRestDay(item.scheduled_rest_day);
    }
  };

  const handleConfirmShift = async () => {
    if (!selectedLinkObj) {
      setErrorMsg('Please select a target regular link.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${API_BASE}/lr-sheet/shift-to-regular-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({
          staff_id: member.staffId,
          target_category_id: targetCatId,
          target_link_number: selectedLinkObj.link_number,
          target_action: selectedLinkObj.is_vacant ? 'FILL_VACANT' : targetAction,
          new_designation: newDesignation,
          new_rest_day: newRestDay
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to shift LR employee to regular link');
      }
      onSuccess(data.message || `Shifted ${member.name} to Regular Link #${selectedLinkObj.link_number}`);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to shift LR member');
    } finally {
      setSubmitting(false);
    }
  };

  const activeCategoryName =
    regularCategories.find((c) => Number(c.id) === Number(targetCatId))?.name || `Category ${targetCatId}`;

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.8)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 100000,
        padding: '16px'
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          maxWidth: '720px',
          width: '100%',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          background: '#18181b',
          border: '1.5px solid rgba(16, 185, 129, 0.55)',
          borderRadius: '14px',
          boxShadow: '0 24px 60px rgba(0,0,0,0.75)',
          color: '#f4f4f5',
          overflow: 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.14), rgba(0,0,0,0.35))'
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: '#34d399', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>🔀</span> Shift LR Member to Regular Link
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: '#94a3b8' }}>
              Move <strong style={{ color: '#fff' }}>{member.name}</strong> (LR #{member.slNo || '-'}, {member.designation || 'LR'}) into a regular cyclic duty link.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#9ca3af', fontSize: '1.35rem', cursor: 'pointer', padding: '4px' }}
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '18px 22px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {errorMsg && (
            <div style={{
              padding: '10px 14px',
              borderRadius: '8px',
              background: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.45)',
              color: '#fca5a5',
              fontSize: '0.84rem',
              fontWeight: 600
            }}>
              ❌ {errorMsg}
            </div>
          )}

          {/* Step 1: Target Regular Category */}
          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 800, color: '#d4a15c', marginBottom: '8px' }}>
              1. SELECT TARGET REGULAR CATEGORY:
            </label>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {regularCategories.map((cat) => {
                const isActive = Number(cat.id) === Number(targetCatId);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setTargetCatId(Number(cat.id))}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '8px',
                      fontSize: '0.82rem',
                      fontWeight: isActive ? 800 : 600,
                      cursor: 'pointer',
                      border: isActive ? '1.5px solid #34d399' : '1px solid rgba(255,255,255,0.12)',
                      background: isActive ? 'rgba(16, 185, 129, 0.18)' : 'rgba(255,255,255,0.03)',
                      color: isActive ? '#34d399' : '#cbd5e1'
                    }}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 2: Select Target Regular Link */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' }}>
              <label style={{ fontSize: '0.8rem', fontWeight: 800, color: '#d4a15c' }}>
                2. CHOOSE TARGET LINK IN {activeCategoryName.toUpperCase()}:
              </label>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setLinkFilter('ALL')}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '6px',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: linkFilter === 'ALL' ? '1px solid #d4a15c' : '1px solid rgba(255,255,255,0.12)',
                    background: linkFilter === 'ALL' ? 'rgba(212, 161, 92, 0.2)' : 'transparent',
                    color: linkFilter === 'ALL' ? '#d4a15c' : '#9ca3af'
                  }}
                >
                  All Links ({linksSummary.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLinkFilter('VACANT')}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '6px',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: linkFilter === 'VACANT' ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.12)',
                    background: linkFilter === 'VACANT' ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
                    color: linkFilter === 'VACANT' ? '#34d399' : '#9ca3af'
                  }}
                >
                  🟢 Vacant Only ({vacantCount})
                </button>
              </div>
            </div>

            <input
              type="text"
              className="form-input"
              placeholder="🔍 Search by Link #, train number, station, or occupant name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ width: '100%', padding: '8px 12px', fontSize: '0.82rem', borderRadius: '8px', marginBottom: '8px', background: '#0f172a', color: '#fff' }}
            />

            <div
              style={{
                maxHeight: '220px',
                overflowY: 'auto',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '8px',
                background: 'rgba(0,0,0,0.25)'
              }}
            >
              {loadingLinks ? (
                <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8', fontSize: '0.84rem' }}>
                  Loading links...
                </div>
              ) : filteredLinks.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8', fontSize: '0.84rem' }}>
                  No matching links found.
                </div>
              ) : (
                filteredLinks.map((item) => {
                  const selected = item.link_number === selectedLinkNum;
                  return (
                    <div
                      key={item.link_number}
                      onClick={() => handleSelectLink(item)}
                      style={{
                        padding: '9px 12px',
                        borderBottom: '1px solid rgba(255,255,255,0.06)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                        cursor: 'pointer',
                        background: selected
                          ? 'rgba(16, 185, 129, 0.16)'
                          : item.is_vacant
                            ? 'rgba(16, 185, 129, 0.04)'
                            : 'transparent',
                        borderLeft: selected ? '3px solid #10b981' : '3px solid transparent'
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '0.84rem', fontWeight: 800, color: selected ? '#34d399' : '#f4f4f5', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span>Link #{item.link_number}</span>
                          <span style={{ fontWeight: 600, color: item.is_rest ? '#f87171' : '#93c5fd', fontSize: '0.78rem' }}>
                            {item.is_rest ? 'REST' : `${item.train_numbers || '-'} (${item.from_station || '-'} → ${item.to_station || '-'})`}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: '2px' }}>
                          Rest Day: <strong>{item.scheduled_rest_day || '-'}</strong>
                          {item.coaches ? ` • Coaches: ${item.coaches}` : ''}
                        </div>
                      </div>

                      <div style={{ flexShrink: 0, textAlign: 'right' }}>
                        {item.is_vacant ? (
                          <span style={{
                            padding: '3px 8px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 800,
                            background: 'rgba(16, 185, 129, 0.2)',
                            color: '#34d399',
                            border: '1px solid rgba(16, 185, 129, 0.4)'
                          }}>
                            🟢 VACANT ({item.occupant?.name || 'Empty'})
                          </span>
                        ) : (
                          <span style={{
                            padding: '3px 8px',
                            borderRadius: '999px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: 'rgba(245, 158, 11, 0.16)',
                            color: '#fbbf24',
                            border: '1px solid rgba(245, 158, 11, 0.35)'
                          }}>
                            👤 {item.occupant?.name} ({item.occupant?.designation || '-'})
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Conflict Action if occupied */}
          {selectedLinkObj && !selectedLinkObj.is_vacant && (
            <div style={{
              padding: '12px 14px',
              borderRadius: '8px',
              background: 'rgba(245, 158, 11, 0.1)',
              border: '1px solid rgba(245, 158, 11, 0.35)'
            }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#fbbf24', marginBottom: '8px' }}>
                ⚠️ Link #{selectedLinkObj.link_number} is currently occupied by {selectedLinkObj.occupant?.name}. Choose action:
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setTargetAction('SWAP')}
                  style={{
                    flex: 1,
                    minWidth: '200px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: targetAction === 'SWAP' ? '2px solid #10b981' : '1px solid rgba(255,255,255,0.14)',
                    background: targetAction === 'SWAP' ? 'rgba(16, 185, 129, 0.18)' : 'rgba(0,0,0,0.2)',
                    color: targetAction === 'SWAP' ? '#34d399' : '#cbd5e1'
                  }}
                >
                  🔄 Swap ({selectedLinkObj.occupant?.name} moves to LR #{member.slNo || '-'})
                </button>
                <button
                  type="button"
                  onClick={() => setTargetAction('INSERT_SHIFT')}
                  style={{
                    flex: 1,
                    minWidth: '200px',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: targetAction === 'INSERT_SHIFT' ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.14)',
                    background: targetAction === 'INSERT_SHIFT' ? 'rgba(56, 189, 248, 0.18)' : 'rgba(0,0,0,0.2)',
                    color: targetAction === 'INSERT_SHIFT' ? '#38bdf8' : '#cbd5e1'
                  }}
                >
                  📤 Insert at Link #{selectedLinkObj.link_number} & Shift Subsequent Staff Down (+1)
                </button>
              </div>
            </div>
          )}

          {/* Step 3: New Designation & Rest Day */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '5px', color: '#e2e8f0' }}>
                Designation in {activeCategoryName}:
              </label>
              <select
                className="form-input"
                value={newDesignation}
                onChange={(e) => setNewDesignation(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', fontSize: '0.84rem', borderRadius: '8px', background: '#0f172a', color: '#fff' }}
              >
                <option value="CTI">CTI</option>
                <option value="TTI">TTI</option>
                <option value="Sr.CCTC">Sr.CCTC</option>
                <option value="CCTC">CCTC</option>
                <option value="TTE">TTE</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '5px', color: '#e2e8f0' }}>
                Weekly Rest Day in Regular Link:
              </label>
              <select
                className="form-input"
                value={newRestDay}
                onChange={(e) => setNewRestDay(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', fontSize: '0.84rem', borderRadius: '8px', background: '#0f172a', color: '#fff' }}
              >
                <option value="MON">MON (Monday)</option>
                <option value="TUE">TUE (Tuesday)</option>
                <option value="WED">WED (Wednesday)</option>
                <option value="THU">THU (Thursday)</option>
                <option value="FRI">FRI (Friday)</option>
                <option value="SAT">SAT (Saturday)</option>
                <option value="SUN">SUN (Sunday)</option>
                <option value="-">- (Cyclic / Link Formula)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '14px 22px',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            background: 'rgba(0,0,0,0.25)'
          }}
        >
          <div style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
            Updates Roster, Daily Duty Sheet, LR Pool & Audit Logs cleanly.
          </div>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              disabled={submitting}
              style={{ padding: '8px 16px', fontSize: '0.84rem' }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirmShift}
              disabled={submitting || !selectedLinkObj}
              style={{
                padding: '8px 18px',
                fontSize: '0.84rem',
                fontWeight: 800,
                background: 'linear-gradient(135deg, #10b981, #059669)',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                cursor: submitting || !selectedLinkObj ? 'not-allowed' : 'pointer'
              }}
            >
              {submitting ? 'Shifting...' : `✅ Shift to Link #${selectedLinkNum}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
