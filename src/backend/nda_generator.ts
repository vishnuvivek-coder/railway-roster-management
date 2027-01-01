const { generateStaffTaJournal, generateDefaultStaffSignature, KNOWN_LINK_TRAIN_TIMINGS } = require('./ta_generator');

/**
 * Helper to parse time strings like '17:45', '5:10', '00:50', '23:30:00' into minutes from 00:00 (0..1439)
 */
function parseTimeToMinutes(timeStr) {
  if (!timeStr || timeStr === '---' || timeStr === '--' || timeStr === '-' || timeStr === '') return null;
  const match = String(timeStr).trim().match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  if (isNaN(hours) || isNaN(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function cleanNdaField(val) {
  const s = String(val || '').trim();
  if (!s || s === '---' || s === '--' || s === '-') return '';
  return s;
}

function normalizeNdaDateKey(d) {
  if (!d) return '';
  const s = String(d).trim();
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${parseInt(iso[3], 10)}/${parseInt(iso[2], 10)}/${iso[1].slice(-2)}`;
  const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (dmy) {
    const yr = dmy[3].length === 4 ? dmy[3].slice(-2) : dmy[3];
    return `${parseInt(dmy[1], 10)}/${parseInt(dmy[2], 10)}/${yr}`;
  }
  return s;
}

/**
 * Calculate night duty hours (22:00 to 06:00 window) for a movement.
 * Accounts for same-day journeys, overnight journeys crossing midnight,
 * connecting return runs to Headquarters GNT, and single legs.
 */
function calculateNightDutyHours(depTime, arrTime, fromStn = '', toStn = '', trainNo = '') {
  const depMins = parseTimeToMinutes(depTime);
  const arrMins = parseTimeToMinutes(arrTime);

  if (depMins === null && arrMins === null) return null;

  // Daytime feeder legs (e.g. 67230 / 17281 GNT -> BZA in evening 16:25-18:50) have no NDA hours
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

  // 2. Arrival only
  if (depMins === null && arrMins !== null) {
    // Late evening arrival on same day (e.g. 22:45 BZA): overlap with 22:00-24:00 only
    if (arrMins >= 1320) {
      const nightMins = getNightOverlap(1320, arrMins + 30);
      if (nightMins <= 0) return null;
      return Math.round(nightMins / 60);
    }
    // Afternoon/early evening arrival (12:00..21:59) without departure time: only closing window if near 22:00
    if (arrMins >= 720) {
      const nightMins = getNightOverlap(1320, arrMins + 30);
      if (nightMins <= 0) return null;
      return Math.round(nightMins / 60);
    }

    // Overnight arrival before noon (00:00..11:59) from prior night
    let priorNight = 120;
    if (trainNo === '12734') priorNight = 70;
    else if (trainNo === '12733') priorNight = 120;
    else if (trainNo === '18047') priorNight = 120;
    else if (trainNo === '17226') priorNight = 120;
    else if (trainNo === '17261') priorNight = 120;
    else if (trainNo === '20629') priorNight = 120;
    else if (trainNo === '20630') priorNight = 30;
    else if (trainNo === '12604') priorNight = 80;

    const dutyEnd = arrMins + 30;
    const morningMins = Math.max(0, Math.min(dutyEnd, 360));
    const totalNight = priorNight + morningMins;
    if (totalNight <= 0) return null;
    return Math.round(totalNight / 60);
  }

  // 3. Departure only (departure on last day of period continuing into next day)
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

/**
 * Resolve clean timings and stations for a TA row, falling back to sched_* or KNOWN_LINK_TRAIN_TIMINGS
 */
function resolveTaRowInfo(r) {
  const trainNo = String(r?.train_no || '').trim();
  const cleanCode = trainNo.match(/\d{5}/)?.[0] || trainNo;
  const known = KNOWN_LINK_TRAIN_TIMINGS ? (KNOWN_LINK_TRAIN_TIMINGS[cleanCode] || KNOWN_LINK_TRAIN_TIMINGS[trainNo]) : null;

  let fromStn = cleanNdaField(r?.from_station);
  let toStn = cleanNdaField(r?.to_station);
  let depTime = cleanNdaField(r?.dep_time) || cleanNdaField(r?.sched_dep);
  let arrTime = cleanNdaField(r?.arr_time) || cleanNdaField(r?.sched_arr);

  if (!depTime && !arrTime && known) {
    depTime = cleanNdaField(known.dep);
    arrTime = cleanNdaField(known.arr);
    if (!fromStn) fromStn = cleanNdaField(known.from);
    if (!toStn) toStn = cleanNdaField(known.to);
  }

  return { trainNo, fromStn, toStn, depTime, arrTime };
}

/**
 * Stitch raw TA duty rows into cohesive train movements,
 * strictly filtering to movements running between 22:00 and 06:00 (night_hours > 0).
 */
function buildNdaMovementsFromTaRows(taRows) {
  const movements = [];
  const n = taRows.length;
  const consumed = new Set();
  const CONNECTING_TO_GNT = new Set(['12703', '57210', '57201', '67230', '17282']);

  for (let i = 0; i < n; i++) {
    if (consumed.has(i)) continue;
    const r = taRows[i];
    if (!r || r.is_leave || !r.train_no || ['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(String(r.train_no).trim())) {
      continue;
    }

    const info = resolveTaRowInfo(r);
    const isDepOnly = Boolean(info.depTime) && !info.arrTime;
    const isArrOnly = !info.depTime && Boolean(info.arrTime);

    // 1. Departure-only row: search ahead up to +4 rows (supports split same-day 3-day link transitions)
    if (isDepOnly) {
      let matchedArrIdx = -1;
      let matchedArrInfo = null;
      for (let j = i + 1; j < Math.min(n, i + 5); j++) {
        if (consumed.has(j)) continue;
        const nextR = taRows[j];
        if (!nextR || nextR.is_leave || !nextR.train_no) continue;
        const nInfo = resolveTaRowInfo(nextR);
        const isNextArrOnly = !nInfo.depTime && Boolean(nInfo.arrTime);
        if (nInfo.trainNo === info.trainNo && isNextArrOnly) {
          matchedArrIdx = j;
          matchedArrInfo = nInfo;
          break;
        }
      }

      if (matchedArrIdx !== -1 && matchedArrInfo) {
        const arrR = taRows[matchedArrIdx];
        const fromStn = info.fromStn || matchedArrInfo.fromStn;
        const arrToStn = matchedArrInfo.toStn || info.toStn;

        // Stitch overnight 17226/18048 -> BZA + connecting return train (12703/57210/57201/67230/17282 -> GNT)
        let stitchedConnIdx = -1;
        if ((info.trainNo === '17226' || info.trainNo === '18048') && arrToStn === 'BZA') {
          for (let k = matchedArrIdx + 1; k < Math.min(n, matchedArrIdx + 3); k++) {
            if (consumed.has(k)) continue;
            const cR = taRows[k];
            if (!cR || cR.is_leave || !cR.train_no) continue;
            const cInfo = resolveTaRowInfo(cR);
            if (CONNECTING_TO_GNT.has(cInfo.trainNo) && (cInfo.toStn === 'GNT' || !cInfo.toStn)) {
              stitchedConnIdx = k;
              const finalArr = cInfo.arrTime || matchedArrInfo.arrTime || '07:35';
              movements.push({
                date_str: r.date_str,
                date_iso: r.date_iso || r.duty_date,
                train_no: info.trainNo,
                from_station: fromStn || 'GTL',
                to_station: 'GNT',
                act_dep: info.depTime,
                act_arr: finalArr,
                night_hours: 8,
                link_number: r.link_number || arrR.link_number || cR.link_number
              });
              consumed.add(matchedArrIdx);
              consumed.add(k);
              break;
            }
          }
        }
        if (stitchedConnIdx !== -1) continue;

        const nightHrs = calculateNightDutyHours(info.depTime, matchedArrInfo.arrTime, fromStn, arrToStn, info.trainNo);
        if (nightHrs && nightHrs > 0) {
          movements.push({
            date_str: r.date_str,
            date_iso: r.date_iso || r.duty_date,
            train_no: info.trainNo,
            from_station: fromStn,
            to_station: arrToStn,
            act_dep: info.depTime,
            act_arr: matchedArrInfo.arrTime,
            night_hours: nightHrs,
            link_number: r.link_number || arrR.link_number
          });
        }
        consumed.add(matchedArrIdx);
        continue;
      }
    }

    // 2. Standalone arrival-only leg (e.g. 17226 -> BZA at 03:55 on boundary/split link) connecting to GNT train
    if (isArrOnly && info.trainNo === '17226' && info.toStn === 'BZA') {
      let stitchedConnIdx = -1;
      for (let k = i + 1; k < Math.min(n, i + 3); k++) {
        if (consumed.has(k)) continue;
        const cR = taRows[k];
        if (!cR || cR.is_leave || !cR.train_no) continue;
        const cInfo = resolveTaRowInfo(cR);
        if (CONNECTING_TO_GNT.has(cInfo.trainNo) && (cInfo.toStn === 'GNT' || !cInfo.toStn)) {
          stitchedConnIdx = k;
          movements.push({
            date_str: r.date_str,
            date_iso: r.date_iso || r.duty_date,
            train_no: '17226',
            from_station: info.fromStn || 'GTL',
            to_station: 'GNT',
            act_dep: info.depTime,
            act_arr: cInfo.arrTime || info.arrTime || '07:35',
            night_hours: 8,
            link_number: r.link_number || cR.link_number
          });
          consumed.add(k);
          break;
        }
      }
      if (stitchedConnIdx !== -1) continue;
    }

    // 3. Single movement (same-day, unpaired arrival, or unpaired end-of-period departure)
    const nightHrs = calculateNightDutyHours(info.depTime, info.arrTime, info.fromStn, info.toStn, info.trainNo);
    if (nightHrs && nightHrs > 0) {
      movements.push({
        date_str: r.date_str,
        date_iso: r.date_iso || r.duty_date,
        train_no: info.trainNo,
        from_station: info.fromStn,
        to_station: info.toStn,
        act_dep: info.depTime,
        act_arr: info.arrTime,
        night_hours: nightHrs,
        link_number: r.link_number
      });
    }
  }

  return movements;
}

/**
 * Generate complete NDA Journal for a staff member for a given month/year.
 * Strict Rule: Only trains running between 22:00 and 06:00 (night_hours > 0) are considered.
 * All other daytime trains with 0 night hours are omitted from the document.
 */
async function generateStaffNdaJournal(db, staffId, year, month, startDate = null, endDate = null) {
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

  // Determine effective date for roster versioning (respecting requested period)
  const monthFirstDay = (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate))
    ? startDate
    : `${year}-${String(month).padStart(2, '0')}-01`;

  const assignment = await get(`
    SELECT * FROM staff_roster_assignments
    WHERE staff_id = ?
      AND date(effective_from) <= date(?)
      AND (effective_to IS NULL OR date(effective_to) >= date(?))
    LIMIT 1
  `, [staffId, monthFirstDay, monthFirstDay]);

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

  // 1. Generate the authoritative TA Journal (Single Source of Truth)
  const taJournal = await generateStaffTaJournal(db, staffId, year, month, startDate, endDate);
  if (!taJournal || !taJournal.rows) {
    return {
      employee: staff,
      month_year: `${year}-${String(month).padStart(2, '0')}`,
      period_label: '',
      year,
      month,
      rows: [],
      total_night_hours: 0
    };
  }

  const monthYearStr = taJournal.month_year || `${year}-${String(month).padStart(2, '0')}`;

  // 2. Fetch saved custom entries from nda_entries for this staff member and month
  const allSavedEntries = await all(
    `SELECT * FROM nda_entries 
     WHERE staff_id = ? AND month_year = ? ORDER BY row_order ASC, id ASC`,
    [staffId, monthYearStr]
  );
  const savedEntries = allSavedEntries || [];

  const savedNdaMap = {};
  savedEntries.forEach(s => {
    const nDate = normalizeNdaDateKey(s.date_str);
    const nTrain = String(s.train_no || '').trim();
    if (nDate && nTrain) {
      savedNdaMap[`${nDate}_${nTrain}`] = s;
    }
  });

  // 3. Build cohesive night movements from TA rows, strictly filtering out daytime trains
  const movements = buildNdaMovementsFromTaRows(taJournal.rows);
  const taLeaveOrChangedDateSet = new Set(
    (taJournal.rows || [])
      .filter(r => r && r.date_str)
      .map(r => normalizeNdaDateKey(r.date_str))
  );

  const rows = [];
  let rowOrder = 0;

  for (const m of movements) {
    rowOrder++;
    const trainNo = m.train_no;
    const dateStr = m.date_str;
    const normDateKey = normalizeNdaDateKey(dateStr);
    const dateIso = m.date_iso;

    let actDep = m.act_dep;
    let actArr = m.act_arr;
    let schedDep = m.sched_dep || '';
    let schedArr = m.sched_arr || '';
    let fromStn = m.from_station;
    let toStn = m.to_station;
    let nightHours = m.night_hours;

    // If there is an existing saved custom nda_entry matching this date and train, preserve manual night_hours
    // while keeping authoritative TA stations and timings synced whenever TA has valid values.
    const saved = savedNdaMap[`${normDateKey}_${String(trainNo || '').trim()}`];
    if (saved) {
      const taDepClean = (m.act_dep && m.act_dep !== '---') ? m.act_dep : '';
      const taArrClean = (m.act_arr && m.act_arr !== '---') ? m.act_arr : '';
      if (saved.sched_dep && saved.sched_dep !== '---') {
        schedDep = saved.sched_dep;
      }
      if (saved.sched_arr && saved.sched_arr !== '---') {
        schedArr = saved.sched_arr;
      }
      if (!taDepClean && saved.act_dep && saved.act_dep !== '---') {
        actDep = saved.act_dep;
      }
      if (!taArrClean && saved.act_arr && saved.act_arr !== '---') {
        actArr = saved.act_arr;
      }
      if ((!fromStn || fromStn === '---') && saved.from_station && saved.from_station !== '---') {
        fromStn = saved.from_station;
      }
      if ((!toStn || toStn === '---') && saved.to_station && saved.to_station !== '---') {
        toStn = saved.to_station;
      }

      const savedDepClean = (saved.act_dep && saved.act_dep !== '---') ? saved.act_dep : '';
      const savedArrClean = (saved.act_arr && saved.act_arr !== '---') ? saved.act_arr : '';
      const timingsChangedSinceSave =
        (taDepClean && savedDepClean !== taDepClean) ||
        (taArrClean && savedArrClean !== taArrClean);

      if (!timingsChangedSinceSave && saved.night_hours !== null && saved.night_hours !== undefined && parseFloat(saved.night_hours) > 0) {
        nightHours = parseFloat(saved.night_hours);
      } else {
        const depToCheck = (schedDep && schedDep !== '---') ? schedDep : actDep;
        const arrToCheck = (actArr && actArr !== '---') ? actArr : schedArr;
        nightHours = calculateNightDutyHours(depToCheck, arrToCheck, fromStn, toStn, trainNo);
      }
    }

    rows.push({
      id: saved ? saved.id : null,
      row_order: (saved && saved.row_order) ? saved.row_order : rowOrder,
      link_number: m.link_number || null,
      date_str: dateStr,
      date_iso: dateIso,
      is_same_date_as_prev: rows.length > 0 && rows[rows.length - 1].date_str === dateStr,
      train_no: trainNo,
      sched_dep: schedDep,
      sched_arr: schedArr,
      act_dep: actDep,
      act_arr: actArr,
      from_station: fromStn,
      to_station: toStn,
      night_hours: nightHours
    });
  }

  // Preserve custom "+ Add Row" entries only if explicitly user-inserted (is_manual_row) or on dates not covered by TA
  const matchedSavedKeys = new Set(rows.map(r => `${normalizeNdaDateKey(r.date_str)}_${String(r.train_no || '').trim()}`));
  for (const s of savedEntries) {
    if (!s) continue;
    const key = `${normalizeNdaDateKey(s.date_str)}_${String(s.train_no || '').trim()}`;
    const isExplicitManual = Boolean(s.is_manual_row);
    if (matchedSavedKeys.has(key)) continue;
    // Skip stale pre-saved non-manual rows for dates already covered in TA with a different/daytime duty
    if (!isExplicitManual && s.date_str && taLeaveOrChangedDateSet.has(normalizeNdaDateKey(s.date_str))) continue;
    const hasCustomContent = Boolean(
      (s.night_hours !== null && s.night_hours !== undefined && s.night_hours !== '') ||
      (s.act_dep && s.act_dep !== '---') ||
      (s.act_arr && s.act_arr !== '---') ||
      (s.train_no && String(s.train_no).trim() !== '')
    );
    if (!hasCustomContent && !isExplicitManual) continue;
    let manualDateIso = null;
    const mDateParts = String(s.date_str || '').trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (mDateParts) {
      const dd = mDateParts[1].padStart(2, '0');
      const mm = mDateParts[2].padStart(2, '0');
      const yyRaw = mDateParts[3];
      const yyyy = yyRaw ? (yyRaw.length === 2 ? `20${yyRaw}` : yyRaw) : String(year);
      manualDateIso = `${yyyy}-${mm}-${dd}`;
    }
    rowOrder++;
    rows.push({
      id: s.id || null,
      row_order: s.row_order || rowOrder,
      link_number: null,
      date_str: s.date_str || '',
      date_iso: manualDateIso,
      is_same_date_as_prev: false,
      train_no: s.train_no || '',
      sched_dep: s.sched_dep || '',
      sched_arr: s.sched_arr || '',
      act_dep: s.act_dep || '',
      act_arr: s.act_arr || '',
      from_station: s.from_station || '',
      to_station: s.to_station || '',
      night_hours: s.night_hours !== null && s.night_hours !== undefined ? parseFloat(s.night_hours) : null,
      is_manual_row: isExplicitManual
    });
  }

  // Sort chronologically by date_iso while preserving user-chosen row_order within same date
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

  const totalHours = rows.reduce((sum, r) => sum + (parseFloat(r.night_hours) || 0), 0);

  const emp = taJournal.employee || staff || {};
  const sig = emp.signature_data || staff?.signature_data || generateDefaultStaffSignature(emp.name || staff?.name, emp.designation || staff?.designation, emp.pf_no || staff?.pf_no);

  return {
    employee: {
      ...emp,
      signature_data: sig
    },
    month_year: monthYearStr,
    month_name: taJournal.month_name || '',
    period_label: taJournal.period_label || '',
    start_date: taJournal.start_date,
    end_date: taJournal.end_date,
    year: taJournal.year,
    month: taJournal.month,
    rows,
    total_night_hours: Math.round(totalHours)
  };
}

module.exports = {
  generateStaffNdaJournal,
  calculateNightDutyHours,
  buildNdaMovementsFromTaRows
};

export {
  generateStaffNdaJournal,
  calculateNightDutyHours,
  buildNdaMovementsFromTaRows
};
