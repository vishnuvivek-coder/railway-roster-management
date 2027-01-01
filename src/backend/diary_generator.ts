const { generateStaffTaJournal } = require('./ta_generator');
const { getDayOffset, getBaseLinkNumber, getCategoryParamsForDate } = require('./rotation');

/**
 * Generate complete DIARY / E.F.T Earnings Statement for a staff member for a given month/year or date range.
 * Uses the TA Journal (`generateStaffTaJournal`) as the Single Source of Truth for all dates, train numbers,
 * routes, and departure/arrival timings while preserving saved EFT and Cash Remittance particulars.
 */
async function generateStaffDiary(db, staffId, year, month, startDate = null, endDate = null) {
  const { get, all } = db;
  const rawStaff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
  if (!rawStaff) {
    return {
      notFound: true,
      employee: { id: staffId, name: 'Staff Member Removed', designation: '' },
      rows: [],
      period_label: '',
      year,
      month
    };
  }

  // Determine effective date for roster versioning
  const dateForAssignment = (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate))
    ? startDate
    : `${parseInt(year, 10) || new Date().getFullYear()}-${String(parseInt(month, 10) || (new Date().getMonth() + 1)).padStart(2, '0')}-01`;

  const assignment = await get(`
    SELECT * FROM staff_roster_assignments
    WHERE staff_id = ?
      AND date(effective_from) <= date(?)
      AND (effective_to IS NULL OR date(effective_to) >= date(?))
    LIMIT 1
  `, [staffId, dateForAssignment, dateForAssignment]);

  const staff = assignment ? {
    ...rawStaff,
    row_position: assignment.row_position,
    category_id: assignment.category_id || rawStaff.category_id,
    designation: assignment.designation || rawStaff.designation,
    rest_day: assignment.rest_day || rawStaff.rest_day
  } : rawStaff;

  const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
  if (!category) {
    return {
      notFound: true,
      employee: staff,
      rows: [],
      period_label: '',
      year,
      month
    };
  }

  const now = new Date();
  const y = parseInt(year, 10) || now.getFullYear();
  const m = parseInt(month, 10) || (now.getMonth() + 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const monthYearStr = `${y}-${String(m).padStart(2, '0')}`;

  const prevYr = m === 1 ? y - 1 : y;
  const prevMo = m === 1 ? 12 : m - 1;
  const maxDaysPrev = new Date(prevYr, prevMo, 0).getDate();
  const prev30thDay = Math.min(30, maxDaysPrev);
  const prevMonth30thIso = `${prevYr}-${String(prevMo).padStart(2, '0')}-${String(prev30thDay).padStart(2, '0')}`;
  const monthEndIso = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

  const actualStart = (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) ? startDate : prevMonth30thIso;
  const actualEnd = (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) ? endDate : monthEndIso;

  function resolveDutyDateIso(r) {
    if (!r) return null;
    if (r.duty_date && /^\d{4}-\d{2}-\d{2}$/.test(String(r.duty_date).trim())) return String(r.duty_date).trim();
    if (r.date_iso && /^\d{4}-\d{2}-\d{2}$/.test(String(r.date_iso).trim())) return String(r.date_iso).trim();
    if (r.date_str) {
      const parts = String(r.date_str).trim().split('/');
      if (parts.length === 3) {
        let [d, mStr, yr] = parts;
        if (yr.length === 2) yr = '20' + yr;
        return `${yr}-${mStr.padStart(2, '0')}-${d.padStart(2, '0')}`;
      }
    }
    return null;
  }

  // 1. Fetch authoritative TA Journal rows (Single Source of Truth for dates, train numbers, stations & timings)
  const taJournal = await generateStaffTaJournal(db, staffId, y, m, actualStart, actualEnd);
  const taRows = (taJournal && Array.isArray(taJournal.rows)) ? taJournal.rows : [];

  // 2. Fetch saved Diary rows to preserve user-entered EFT Foils, Cases, Collected Rs, GST & Remittance particulars
  const allSavedEntries = await all(
    `SELECT * FROM diary_entries
     WHERE staff_id = ? ORDER BY row_order ASC, id ASC`,
    [staffId]
  );
  const savedEntries = (allSavedEntries || []).filter(r => {
    const dIso = resolveDutyDateIso(r);
    return dIso && dIso >= actualStart && dIso <= actualEnd;
  });

  // 3. Fetch Daily Earnings, Overrides, Muster, Leave Requests & Links so every day (including REST, CL, LAP, etc.) is represented in the Diary
  const [earnRecords, staffOverrides, staffMuster, staffLeaveReqs, publishedLinks] = await Promise.all([
    all('SELECT * FROM daily_earnings_entries WHERE staff_id = ? AND date >= ? AND date <= ?', [staffId, actualStart, actualEnd]),
    all('SELECT * FROM overrides WHERE staff_id = ? AND date >= ? AND date <= ?', [staffId, actualStart, actualEnd]),
    all('SELECT * FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?', [staffId, actualStart, actualEnd]),
    all(
      `SELECT * FROM leave_requests
       WHERE staff_id = ? AND status IN ('APPROVED', 'PENDING') AND type = 'LEAVE'
         AND ((date >= ? AND date <= ?) OR (from_date <= ? AND to_date >= ?))`,
      [staffId, actualStart, actualEnd, actualEnd, actualStart]
    ),
    all(
      `SELECT category_id, link_number, is_rest, effective_from, effective_to
       FROM links
       WHERE category_id = ?
         AND (status = 'published' OR status IS NULL OR status = '')
         AND (status != 'draft')
         AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
       ORDER BY COALESCE(effective_from, '2000-01-01') DESC, id DESC`,
      [staff.category_id]
    )
  ]);

  const earnMap = {};
  (earnRecords || []).forEach(e => { earnMap[e.date] = e; });
  const ovMap = {};
  (staffOverrides || []).forEach(ov => { ovMap[ov.date] = ov; });
  const musterMap = {};
  (staffMuster || []).forEach(mr => { musterMap[mr.date] = mr; });

  const resolveDayNonTrainLabel = (dIso) => {
    const ov = ovMap[dIso];
    if (ov) {
      const st = String(ov.status || '').toUpperCase();
      if (st === 'LEAVE' || ov.leave_type) return String(ov.leave_type || 'CL').toUpperCase();
      if (st === 'SICK') return 'SICK';
      if (st === 'CR') return 'CR';
      if (st === 'REST') return 'REST';
      if (st === 'ABSENT') return 'ABSENT';
      if (st === 'OD') return 'OD';
      if (st === 'AVAILABLE_FOR_BOOKING') return 'SPARE (HQ)';
    }
    const mr = musterMap[dIso];
    if (mr && mr.code) {
      const code = String(mr.code).trim().toUpperCase();
      if (code === 'R') return 'REST';
      if (code === 'O') return 'ABSENT';
      if (['CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'NH', 'SICK', 'CR', 'OD'].includes(code)) return code;
    }
    for (const lr of (staffLeaveReqs || [])) {
      const lrStart = lr.from_date || lr.date;
      const lrEnd = lr.to_date || lrStart;
      if (lrStart && lrEnd && dIso >= lrStart && dIso <= lrEnd) {
        const mCode = lr.reason && String(lr.reason).match(/\b(LAP|CL|SICK|CCL|SCL|LHAP|CR|OD|NH)\b/i);
        return mCode ? mCode[1].toUpperCase() : 'LEAVE';
      }
    }
    if (Number(staff.category_id) === 4) {
      const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dow = dayNames[new Date(dIso + 'T12:00:00').getDay()];
      if (staff.rest_day && dow === String(staff.rest_day).trim().toUpperCase()) {
        return 'REST';
      }
      return 'SPARE (HQ)';
    }
    const catParams = getCategoryParamsForDate(category, dIso);
    const dayOffset = getDayOffset(catParams.anchor_date, dIso);
    const baseLink = getBaseLinkNumber(staff.row_position, dayOffset, catParams.cycle_length);
    const linkRow = (publishedLinks || []).find(l =>
      Number(l.link_number) === Number(baseLink) &&
      (!l.effective_from || l.effective_from <= dIso) &&
      (!l.effective_to || l.effective_to >= dIso)
    ) || (publishedLinks || []).find(l => Number(l.link_number) === Number(baseLink));
    if (linkRow && Number(linkRow.is_rest) === 1) return 'REST';
    return 'REST';
  };

  const savedByDate = {};
  savedEntries.forEach(s => {
    const dIso = resolveDutyDateIso(s);
    if (!dIso) return;
    if (!savedByDate[dIso]) savedByDate[dIso] = [];
    savedByDate[dIso].push(s);
  });

  const taByDate = {};
  const taDateTrainKeys = new Set();
  for (const r of taRows) {
    if (!r || r.is_leave) continue;
    const trainNo = String(r.train_no || '').trim();
    if (!trainNo || ['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(trainNo)) continue;
    const dIso = resolveDutyDateIso(r);
    if (!dIso) continue;
    if (!taByDate[dIso]) taByDate[dIso] = [];
    taByDate[dIso].push(r);
    taDateTrainKeys.add(`${dIso}_${trainNo}`);
  }

  const allPeriodDates = [];
  {
    const curDt = new Date(actualStart + 'T12:00:00');
    const endDt = new Date(actualEnd + 'T12:00:00');
    while (curDt <= endDt && allPeriodDates.length < 45) {
      allPeriodDates.push(`${curDt.getFullYear()}-${String(curDt.getMonth() + 1).padStart(2, '0')}-${String(curDt.getDate()).padStart(2, '0')}`);
      curDt.setDate(curDt.getDate() + 1);
    }
  }

  const usedSavedIds = new Set();
  const rows = [];
  let rowOrder = 0;
  const earnAssignedDates = new Set();

  for (const dIso of allPeriodDates) {
    const dParts = dIso.split('-');
    const dateStrDisplay = `${parseInt(dParts[2], 10)}/${parseInt(dParts[1], 10)}/${dParts[0].slice(-2)}`;
    const candidates = savedByDate[dIso] || [];
    const dayTaList = taByDate[dIso] || [];

    if (dayTaList.length > 0) {
      for (const taRow of dayTaList) {
        const trainNo = String(taRow.train_no || '').trim();
        const taDateDisplay = taRow.date_str || dateStrDisplay;

        let savedMatch = candidates.find(s =>
          !usedSavedIds.has(s.id) &&
          String(s.train_no || '').trim() === trainNo
        );
        if (!savedMatch) {
          savedMatch = candidates.find(s =>
            !usedSavedIds.has(s.id) &&
            !taDateTrainKeys.has(`${dIso}_${String(s.train_no || '').trim()}`)
          );
        }
        if (savedMatch) {
          usedSavedIds.add(savedMatch.id);
        }

        let fallbackCases = null;
        let fallbackCollected = null;
        let fallbackGstAmt = null;
        let fallbackTotalAmt = null;
        const earnEntry = (!savedMatch && !earnAssignedDates.has(dIso)) ? earnMap[dIso] : null;
        if (earnEntry) {
          earnAssignedDates.add(dIso);
          const c = (parseInt(earnEntry.twt_nc, 10) || 0) + (parseInt(earnEntry.ir_nc, 10) || 0) + (parseInt(earnEntry.ubl_nc, 10) || 0) + (parseInt(earnEntry.z652_nc, 10) || 0) + (parseInt(earnEntry.oc_nc, 10) || 0);
          const col = (parseFloat(earnEntry.twt_fare) || 0) + (parseFloat(earnEntry.twt_penalty) || 0) + (parseFloat(earnEntry.ir_fare) || 0) + (parseFloat(earnEntry.ir_penalty) || 0) + (parseFloat(earnEntry.ubl_amt) || 0) + (parseFloat(earnEntry.z652_amt) || 0) + (parseFloat(earnEntry.oc_amt) || 0);
          const g = parseFloat(earnEntry.gst) || 0;
          const tot = col + g;
          if (c > 0) fallbackCases = c;
          if (col > 0) fallbackCollected = col;
          if (g > 0) fallbackGstAmt = g;
          if (tot > 0) fallbackTotalAmt = tot;
        }

        rowOrder++;
        rows.push({
          id: savedMatch ? savedMatch.id : null,
          row_order: (savedMatch && savedMatch.row_order) ? savedMatch.row_order : rowOrder,
          link_number: taRow.link_number || null,
          date_str: taDateDisplay,
          date_iso: dIso,
          is_same_date_as_prev: rows.length > 0 && rows[rows.length - 1].date_str === taDateDisplay,
          train_no: trainNo,
          dep_time: taRow.dep_time || '---',
          arr_time: taRow.arr_time || '---',
          from_station: taRow.from_station || '',
          to_station: taRow.to_station || '',
          eft_from: savedMatch?.eft_from || '',
          eft_to: savedMatch?.eft_to || '',
          total_issued: savedMatch?.total_issued ?? null,
          no_of_cases: savedMatch?.no_of_cases ?? fallbackCases,
          cases_count: savedMatch?.no_of_cases ?? fallbackCases,
          collected_rs: savedMatch?.collected_rs ?? fallbackCollected,
          collected_amount: savedMatch?.collected_rs ?? fallbackCollected,
          gst_cases: savedMatch?.gst_cases ?? null,
          gst_amount: savedMatch?.gst_amount ?? fallbackGstAmt,
          total_amount: savedMatch?.total_amount ?? fallbackTotalAmt,
          remit_station: savedMatch?.remit_station || '',
          remit_mr_no: savedMatch?.remit_mr_no || '',
          remit_date: savedMatch?.remit_date || '',
          remit_amount: savedMatch?.remit_amount ?? null
        });
      }
    } else {
      // REST or Leave day (CL, LAP, SICK, CR, OD, ABSENT, SPARE (HQ)) — always include in Diary
      const statusLabel = resolveDayNonTrainLabel(dIso);
      let savedMatch = candidates.find(s => !usedSavedIds.has(s.id));
      if (savedMatch) usedSavedIds.add(savedMatch.id);

      rowOrder++;
      rows.push({
        id: savedMatch ? savedMatch.id : null,
        row_order: rowOrder,
        link_number: null,
        date_str: dateStrDisplay,
        date_iso: dIso,
        is_same_date_as_prev: rows.length > 0 && rows[rows.length - 1].date_str === dateStrDisplay,
        train_no: statusLabel,
        dep_time: savedMatch?.dep_time || '',
        arr_time: savedMatch?.arr_time || '',
        from_station: savedMatch?.from_station || '',
        to_station: savedMatch?.to_station || '',
        is_rest: statusLabel === 'REST',
        is_leave: !['REST', 'SPARE (HQ)'].includes(statusLabel),
        eft_from: savedMatch?.eft_from || '',
        eft_to: savedMatch?.eft_to || '',
        total_issued: savedMatch?.total_issued ?? null,
        no_of_cases: savedMatch?.no_of_cases ?? null,
        cases_count: savedMatch?.no_of_cases ?? null,
        collected_rs: savedMatch?.collected_rs ?? null,
        collected_amount: savedMatch?.collected_rs ?? null,
        gst_cases: savedMatch?.gst_cases ?? null,
        gst_amount: savedMatch?.gst_amount ?? null,
        total_amount: savedMatch?.total_amount ?? null,
        remit_station: savedMatch?.remit_station || '',
        remit_mr_no: savedMatch?.remit_mr_no || '',
        remit_date: savedMatch?.remit_date || '',
        remit_amount: savedMatch?.remit_amount ?? null
      });
    }
  }

  // Preserve any extra standalone manual rows that contain Train No., EFT, or Remittance entries (e.g. "+ Add Row")
  for (const s of savedEntries) {
    if (usedSavedIds.has(s.id)) continue;
    const hasCustomContent = Boolean(
      String(s.train_no || '').trim() ||
      String(s.eft_from || '').trim() ||
      String(s.eft_to || '').trim() ||
      s.total_issued ||
      s.no_of_cases ||
      s.collected_rs ||
      s.total_amount ||
      String(s.remit_mr_no || '').trim() ||
      String(s.remit_station || '').trim() ||
      s.remit_amount
    );
    const isExplicitManual = Boolean(s.is_manual_row);
    if (!hasCustomContent && !isExplicitManual) continue;

    const dIso = resolveDutyDateIso(s) || '';
    const dStr = s.date_str || '';
    rowOrder++;
    rows.push({
      ...s,
      row_order: s.row_order || rowOrder,
      date_iso: dIso,
      cases_count: s.cases_count ?? s.no_of_cases ?? null,
      collected_amount: s.collected_amount ?? s.collected_rs ?? null,
      is_manual_row: isExplicitManual,
      is_same_date_as_prev: rows.length > 0 && rows[rows.length - 1].date_str === dStr
    });
  }

  // Sort combined rows chronologically by date_iso while preserving relative order on same date
  rows.sort((a, b) => {
    const da = a.date_iso || '';
    const dbDate = b.date_iso || '';
    if (da && dbDate && da !== dbDate) return da.localeCompare(dbDate);
    return (a.row_order || 0) - (b.row_order || 0);
  });
  rows.forEach((r, idx) => {
    r.row_order = idx + 1;
    r.is_same_date_as_prev = idx > 0 && rows[idx - 1].date_str === r.date_str;
  });

  // Auto-save missing/changed entries (worked trains, REST, CL, LAP, SICK, etc.) into diary_entries
  if (typeof db.run === 'function' && rows.length > 0) {
    const targetMonthYear = taJournal?.month_year || monthYearStr;
    const savedForMonth = (allSavedEntries || []).filter(s => s.month_year === targetMonthYear);
    const savedById = new Map(savedForMonth.map(s => [s.id, s]));
    const existingKeys = new Set(savedForMonth.map(s => `${String(s.date_str || '').trim()}_${String(s.train_no || '').trim()}`));

    // Keep matched saved rows' train/route/timing aligned with authoritative TA/REST/Leave status
    for (const r of rows) {
      if (!r.id) continue;
      const prevSaved = savedById.get(r.id);
      if (prevSaved && String(prevSaved.train_no || '').trim() !== String(r.train_no || '').trim()) {
        try {
          await db.run(
            `UPDATE diary_entries SET train_no = ?, dep_time = ?, arr_time = ?, from_station = ?, to_station = ? WHERE id = ?`,
            [r.train_no || '', r.dep_time || '', r.arr_time || '', r.from_station || '', r.to_station || '', r.id]
          );
        } catch (_) {}
      }
    }

    const missingRows = rows.filter(r => !r.id && !existingKeys.has(`${String(r.date_str || '').trim()}_${String(r.train_no || '').trim()}`));
    const rowsToInsert = (savedForMonth.length === 0) ? rows : missingRows;
    for (const r of rowsToInsert) {
      try {
        await db.run(
          `INSERT INTO diary_entries (staff_id, month_year, date_str, train_no, dep_time, arr_time, from_station, to_station, eft_from, eft_to, total_issued, no_of_cases, collected_rs, gst_cases, gst_amount, total_amount, remit_station, remit_mr_no, remit_date, remit_amount, row_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            staff.id,
            targetMonthYear,
            r.date_str || '',
            r.train_no || '',
            r.dep_time || '',
            r.arr_time || '',
            r.from_station || '',
            r.to_station || '',
            r.eft_from || '',
            r.eft_to || '',
            r.total_issued ?? null,
            r.no_of_cases ?? null,
            r.collected_rs ?? null,
            r.gst_cases ?? null,
            r.gst_amount ?? null,
            r.total_amount ?? null,
            r.remit_station || '',
            r.remit_mr_no || '',
            r.remit_date || '',
            r.remit_amount ?? null,
            r.row_order
          ]
        );
      } catch (_) {}
    }
  }

  const totalIssued = rows.reduce((sum, r) => sum + (parseInt(r.total_issued, 10) || 0), 0);
  const totalCases = rows.reduce((sum, r) => sum + (parseInt(r.no_of_cases, 10) || 0), 0);
  const totalCollected = rows.reduce((sum, r) => sum + (parseFloat(r.collected_rs) || 0), 0);
  const totalGstCases = rows.reduce((sum, r) => sum + (parseInt(r.gst_cases, 10) || 0), 0);
  const totalGstAmount = rows.reduce((sum, r) => sum + (parseFloat(r.gst_amount) || 0), 0);
  const grandTotal = rows.reduce((sum, r) => sum + (parseFloat(r.total_amount) || 0), 0);
  const totalRemit = rows.reduce((sum, r) => sum + (parseFloat(r.remit_amount) || 0), 0);

  const emp = taJournal?.employee || staff || {};
  return {
    employee: {
      id: staff.id,
      name: emp.name || staff.name,
      designation: emp.designation || staff.designation || 'CTI',
      t_code_no: staff.t_code_no || '7133',
      branch: 'COMMERCIAL',
      division: 'GNT',
      hq: emp.hq || staff.hq_station || 'GNT',
      pay: emp.pay || staff.pay_amount || 68000,
      pf_no: emp.pf_no || ((staff.pf_no && staff.pf_no !== '07323475') ? String(staff.pf_no) : ''),
      bill_unit: emp.bill_unit || ((staff.bill_unit && staff.bill_unit !== '0910629') ? String(staff.bill_unit) : ''),
      category_name: category.name,
      category_code: category.code
    },
    month_year: taJournal?.month_year || monthYearStr,
    month_name: taJournal?.month_name || new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' }).toUpperCase(),
    period_label: taJournal?.period_label || `${actualStart.split('-').reverse().join('/')} to ${actualEnd.split('-').reverse().join('/')}`,
    start_date: taJournal?.start_date || actualStart,
    end_date: taJournal?.end_date || actualEnd,
    year: y,
    month: m,
    rows,
    totals: {
      total_issued: totalIssued,
      total_cases: totalCases,
      total_collected: totalCollected,
      total_gst_cases: totalGstCases,
      total_gst_amount: totalGstAmount,
      grand_total_amount: grandTotal,
      total_remit_amount: totalRemit
    }
  };
}

module.exports = {
  generateStaffDiary
};

export {
  generateStaffDiary
};

