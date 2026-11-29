/**
 * duty_comparator.js
 * 
 * Centralized Duty & Train Comparator for Railway Roster & Documents.
 * Implements the 4 user-specified conditions comparing the original assigned train
 * (Train Numbers column) and the train the employee went to (Remarks column):
 * 
 * condition 1: if both have the same train numbers then display that train number in the TA,NDA,DIARY document
 * condition 2: if both have different train numbers then display the train number in the remarks column(cause that is the final decision) in the TA,NDA,DIARY document
 * condition 3: if it is that employee's rest day, if both columns has declared as rest then that day should be skipped in the TA,NDA,DIARY documents
 * condition 4: if he goes on a train on rest day(i.e, if train number column shows rest and remarks column shows a train number) then that train number should be displayed in the TA,NDA,DIARY document
 */

const { getDutyRowsForLinkNumber, resolveDutyCodeToRows } = require('./ta_generator');

/**
 * Checks if a string or code represents a REST day
 */
function isRestString(val) {
  if (!val) return false;
  const s = String(val).trim().toUpperCase();
  if (
    s === 'REST' || s === 'R' || s === 'WEEKLY REST' || s === 'WEEKLY REST DAY' ||
    s === 'OFF' || s === '-' || s === '---' ||
    s === 'SPARE (HQ)' || s === 'SPARE' || s === 'STANDBY' || s === 'AVL'
  ) {
    return true;
  }
  if (/^(weekly\s+rest|rest\b|r\b|muster:\s*r\b|weekly\s+rest\s+day|spare\s*\(hq\)|standby\b)/i.test(String(val).trim())) {
    return true;
  }
  return false;
}

/**
 * Extracts 4 to 5 digit train numbers from text
 */
function extractTrainNumbers(val) {
  if (!val) return [];
  const s = String(val).trim();
  if (isRestString(s)) return [];
  const matches = s.match(/\b\d{4,5}\b/g);
  if (matches && matches.length > 0) {
    return [...new Set(matches)];
  }
  return [];
}

/**
 * Helper to resolve duty rows when a specific link number and category are known
 */
function resolveDutyRowsWithLinkPriority(linkNum, catId, fallbackTrainStr, allLinks = [], dateStr = null) {
  if (linkNum !== null && linkNum !== undefined && linkNum <= 100) {
    const ln = parseInt(linkNum, 10);
    const effectiveCat = parseInt(catId, 10) || (ln > 21 ? 2 : 1);
    const matchedLink =
      allLinks.find(l => parseInt(l.category_id, 10) === effectiveCat && l.link_number === ln && l.category_id !== 4) ||
      allLinks.find(l => l.link_number === ln && l.category_id !== 4) ||
      { category_id: effectiveCat, link_number: ln, train_numbers: fallbackTrainStr || 'DUTY', is_rest: 0 };
    const rows = getDutyRowsForLinkNumber(effectiveCat, ln, matchedLink, dateStr);
    if (rows && rows.length > 0) return rows;
  }
  return getDutyRowsForTrain(fallbackTrainStr, allLinks, dateStr, catId);
}

/**
 * Compares the original assigned train (Train Numbers column) and the train
 * the employee went to (Remarks column) based on the 4 conditions.
 */
function compareDutyAndResolve({
  origTrain,           // original assigned train string (e.g. '17253', 'REST', '12704/12703')
  origIsRest,          // boolean flag if original cyclic schedule was rest
  origLinkNum = null,  // original scheduled link number
  actualLinkNum = null,// actual worked link number (including multi-day continuation)
  targetCategoryId = null, // actual worked category id (e.g. 1 when upgraded to COR)
  remarks,             // text from remarks column / override reason
  overrideDuty,        // object with extra_train_no, overridden_link_number, etc.
  muster,              // muster record { code, remarks }
  allLinks = [],       // list of all links for fast link lookup
  categoryId = null,   // category id (1: COR, 2: TTI/Sleeper, 3: Ladies, 4: LR)
  dateStr = null       // duty date string (YYYY-MM-DD) for day-of-week conditional duties
}) {
  // 1. Check for Muster Leave / Sick / Absent
  const musterCode = muster ? String(muster.code || '').trim().toUpperCase() : null;
  if (musterCode && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'O', 'NH'].includes(musterCode)) {
    return {
      action: 'LEAVE',
      leaveCode: musterCode,
      isRest: musterCode === 'CR',
      remarks: muster.remarks || `${musterCode} Leave`,
      train_no: null,
      duty_rows: []
    };
  }

  // 2. Check for Override Leave / Sick / Absent / Standby
  if (overrideDuty) {
    const ovStatus = String(overrideDuty.status || '').trim().toUpperCase();
    if (ovStatus === 'MARK_LATER') {
      return {
        action: 'LEAVE',
        leaveCode: '',
        isRest: false,
        remarks: overrideDuty.reason || 'Reason to be marked later (Muster Blank)',
        train_no: null,
        duty_rows: []
      };
    }
    if (['LEAVE', 'SICK', 'CR', 'ABSENT'].includes(ovStatus) || overrideDuty.leave_type) {
      const code = overrideDuty.leave_type || ovStatus;
      return {
        action: 'LEAVE',
        leaveCode: code,
        isRest: code === 'CR',
        remarks: overrideDuty.reason || `${code} Leave`,
        train_no: null,
        duty_rows: []
      };
    }
    if (ovStatus === 'AVAILABLE_FOR_BOOKING') {
      return {
        action: 'STANDBY',
        isRest: false,
        remarks: overrideDuty.reason || 'Available at HQ (Standby)',
        train_no: null,
        duty_rows: []
      };
    }
  }

  // 3. Determine if original assigned duty is REST
  const origStr = String(origTrain || '').trim();
  const isOrigRest = Boolean(origIsRest) || isRestString(origStr);

  // 4. Determine remarks column train, link number, and rest status
  const remarksStr = String(remarks || (overrideDuty?.reason || '')).trim();
  let isRemarksRest = isRestString(remarksStr) || (overrideDuty?.status === 'REST') || (musterCode === 'R');

  let remarksTrain = null;
  let resolvedRemarksLinkNum = actualLinkNum !== null && actualLinkNum !== undefined ? parseInt(actualLinkNum, 10) : null;
  let resolvedRemarksCatId = targetCategoryId || overrideDuty?.target_category_id || categoryId;

  if (overrideDuty) {
    if (overrideDuty.extra_train_no) {
      remarksTrain = String(overrideDuty.extra_train_no).trim();
      resolvedRemarksLinkNum = null;
      isRemarksRest = false;
    } else if (overrideDuty.advance_train_no) {
      remarksTrain = String(overrideDuty.advance_train_no).trim();
      resolvedRemarksLinkNum = null;
      isRemarksRest = false;
    } else if (overrideDuty.overridden_link_number !== null && overrideDuty.overridden_link_number !== undefined) {
      const ln = parseInt(overrideDuty.overridden_link_number, 10);
      const tCat = overrideDuty.target_category_id || targetCategoryId || categoryId || (ln > 21 ? 2 : 1);
      resolvedRemarksLinkNum = ln;
      resolvedRemarksCatId = tCat;
      const linkMatch = allLinks.find(l => parseInt(l.category_id, 10) === parseInt(tCat, 10) && l.link_number === ln && l.category_id !== 4) ||
                        allLinks.find(l => l.link_number === ln && l.category_id !== 4);
      if (linkMatch && (linkMatch.is_rest || isRestString(linkMatch.train_numbers))) {
        isRemarksRest = true;
        remarksTrain = null;
      } else if (linkMatch && linkMatch.train_numbers) {
        remarksTrain = linkMatch.train_numbers;
        isRemarksRest = false;
      } else if (ln > 100) {
        remarksTrain = String(ln);
        resolvedRemarksLinkNum = null;
        isRemarksRest = false;
      }
    }
  }

  if (!remarksTrain && resolvedRemarksLinkNum !== null && resolvedRemarksLinkNum !== undefined && (!overrideDuty || overrideDuty.overridden_link_number === undefined)) {
    const tCat = resolvedRemarksCatId || categoryId || (resolvedRemarksLinkNum > 21 ? 2 : 1);
    const lMatch = allLinks.find(l => parseInt(l.category_id, 10) === parseInt(tCat, 10) && l.link_number === resolvedRemarksLinkNum && l.category_id !== 4) ||
                   allLinks.find(l => l.link_number === resolvedRemarksLinkNum && l.category_id !== 4);
    if (lMatch && !lMatch.is_rest && !isRestString(lMatch.train_numbers)) {
      remarksTrain = lMatch.train_numbers;
      isRemarksRest = false;
    }
  }

  if (!remarksTrain && remarksStr) {
    const linkMatchRegex = remarksStr.match(/(?:Link|link)\s*#?\s*(\d{1,2})\b/);
    if (linkMatchRegex) {
      const linkNumFound = parseInt(linkMatchRegex[1], 10);
      const isUpgradedCor = /COR\s+Link|Upgraded\s+to\s+COR/i.test(remarksStr);
      const tCat = isUpgradedCor ? 1 : (overrideDuty?.target_category_id || targetCategoryId || categoryId || (linkNumFound > 21 ? 2 : 1));
      resolvedRemarksLinkNum = linkNumFound;
      resolvedRemarksCatId = tCat;
      const lMatch = allLinks.find(l => parseInt(l.category_id, 10) === parseInt(tCat, 10) && l.link_number === linkNumFound && l.category_id !== 4) ||
                     allLinks.find(l => l.link_number === linkNumFound && l.category_id !== 4);
      if (lMatch) {
        if (lMatch.is_rest || isRestString(lMatch.train_numbers)) {
          isRemarksRest = true;
          remarksTrain = null;
        } else if (lMatch.train_numbers) {
          remarksTrain = lMatch.train_numbers;
          isRemarksRest = false;
        }
      }
    }
    if (!remarksTrain) {
      const extracted = extractTrainNumbers(remarksStr);
      if (extracted.length > 0) {
        remarksTrain = extracted.join('/');
        isRemarksRest = false;
      }
    }
  }

  // 5. Apply the 4 conditions:

  // CONDITION 3:
  // if it is that employee's rest day, if both columns has declared as rest
  // then that day should be skipped in the TA,NDA,DIARY documents
  if (isOrigRest && (isRemarksRest || !remarksTrain)) {
    return {
      action: 'SKIP',
      condition: 3,
      isRest: true,
      train_no: null,
      duty_rows: [],
      remarks: remarksStr || 'Weekly Rest Day'
    };
  }

  // CONDITION 4:
  // if he goes on a train on rest day (i.e, if train number column shows rest and remarks column shows a train number)
  // then that train number should be displayed in the TA,NDA,DIARY document
  if (isOrigRest && remarksTrain) {
    const dutyRows = resolveDutyRowsWithLinkPriority(
      resolvedRemarksLinkNum,
      resolvedRemarksCatId || categoryId,
      remarksTrain,
      allLinks,
      dateStr
    );
    return {
      action: 'DISPLAY',
      condition: 4,
      isRest: false,
      train_no: remarksTrain,
      duty_rows: dutyRows,
      remarks: remarksStr || `Working Train ${remarksTrain}`
    };
  }

  // If original was a working train duty (!isOrigRest):
  // Check if remarks declared rest (final decision: employee rested on working day)
  if (isRemarksRest) {
    return {
      action: 'SKIP',
      condition: 3,
      isRest: true,
      train_no: null,
      duty_rows: [],
      remarks: remarksStr || 'Weekly Rest'
    };
  }

  const origCleanTrains = extractTrainNumbers(origStr);
  const remarksCleanTrains = extractTrainNumbers(remarksTrain || '');

  // Check if link number or category explicitly changed
  const hasExplicitLinkChange =
    resolvedRemarksLinkNum !== null &&
    (Number(resolvedRemarksLinkNum) !== Number(origLinkNum) ||
      (resolvedRemarksCatId && categoryId && Number(resolvedRemarksCatId) !== Number(categoryId)));

  // CONDITION 1:
  // if both have the same train numbers (and not a different link number) then display that train number in the TA,NDA,DIARY document
  const isSameTrain = !hasExplicitLinkChange && (
    !remarksTrain ||
    (origCleanTrains.length > 0 && remarksCleanTrains.length > 0 && origCleanTrains.some(t => remarksCleanTrains.includes(t))) ||
    origStr === remarksTrain
  );

  if (isSameTrain) {
    let finalTrain = origStr;
    const effectiveLn = resolvedRemarksLinkNum !== null ? resolvedRemarksLinkNum : origLinkNum;
    const effectiveCat = resolvedRemarksCatId || categoryId;
    if (/non[\s_-]*daily/i.test(finalTrain)) {
      if (effectiveLn === 53 || effectiveLn === 60) finalTrain = '22882';
      else if (effectiveLn === 54 || effectiveLn === 61) finalTrain = '17221';
      else if (effectiveLn === 55 || effectiveLn === 62) finalTrain = '17069';
      else {
        const m = finalTrain.match(/\b\d{4,5}\b/);
        finalTrain = m ? m[0] : '17221';
      }
    } else if (!/^\d{4,5}[A-Z]?(\s*\/\s*\d{4,5}[A-Z]?)?$/.test(finalTrain)) {
      const stationMap = { 'WADI': '22882', 'TPTY': '12734', 'SC': '12705', 'VSKP': '17239', 'GTL': '17225', 'RU': '17069', 'KPD': '07193', 'DHNE': '17253', 'CHZ': '17231', 'DMM': '18063', 'MAS': '12604', 'MS': '16358', 'PILOT': '67230', 'CC': '17239' };
      if (stationMap[finalTrain.toUpperCase()]) finalTrain = stationMap[finalTrain.toUpperCase()];
    }
    const dutyRows = resolveDutyRowsWithLinkPriority(effectiveLn, effectiveCat, finalTrain, allLinks, dateStr);
    return {
      action: 'DISPLAY',
      condition: 1,
      isRest: false,
      train_no: finalTrain,
      duty_rows: dutyRows,
      remarks: remarksStr || 'Regular Cyclic Duty'
    };
  }

  // CONDITION 2:
  // if both have different train numbers (or changed link) then display the train number in the remarks column
  // (cause that is the final decision) in the TA,NDA,DIARY document
  let finalTrain = remarksTrain;
  const effectiveLn = resolvedRemarksLinkNum !== null ? resolvedRemarksLinkNum : origLinkNum;
  if (/non[\s_-]*daily/i.test(finalTrain)) {
    if (effectiveLn === 53 || effectiveLn === 60) finalTrain = '22882';
    else if (effectiveLn === 54 || effectiveLn === 61) finalTrain = '17221';
    else if (effectiveLn === 55 || effectiveLn === 62) finalTrain = '17069';
    else {
      const m = (remarksStr || finalTrain).match(/\b\d{4,5}\b/);
      finalTrain = m ? m[0] : '17221';
    }
  } else if (!/^\d{4,5}[A-Z]?(\s*\/\s*\d{4,5}[A-Z]?)?$/.test(finalTrain)) {
    const stationMap = { 'WADI': '22882', 'TPTY': '12734', 'SC': '12705', 'VSKP': '17239', 'GTL': '17225', 'RU': '17069', 'KPD': '07193', 'DHNE': '17253', 'CHZ': '17231', 'DMM': '18063', 'MAS': '12604', 'MS': '16358', 'PILOT': '67230', 'CC': '17239' };
    if (stationMap[finalTrain.toUpperCase()]) finalTrain = stationMap[finalTrain.toUpperCase()];
  }
  const dutyRows = resolveDutyRowsWithLinkPriority(
    resolvedRemarksLinkNum,
    resolvedRemarksCatId || categoryId,
    finalTrain,
    allLinks,
    dateStr
  );
  return {
    action: 'DISPLAY',
    condition: 2,
    isRest: false,
    train_no: finalTrain,
    duty_rows: dutyRows,
    remarks: remarksStr || `Working Train ${finalTrain}`
  };
}

/**
 * Resolves duty rows (train_no, from, to, dep, arr, ta) for a given train number string.
 */
function getDutyRowsForTrain(trainStr, allLinks = [], dateStr = null, preferredCategoryId = null) {
  if (!trainStr || isRestString(trainStr)) return [];
  const clean = String(trainStr).trim();

  // If clean contains compound train code (e.g. 20630/12604, 17262/12734, 67230/17225), try resolveDutyCodeToRows first
  if (clean.includes('/') || clean.includes(',') || extractTrainNumbers(clean).length > 1) {
    const resolvedCompound = resolveDutyCodeToRows(clean);
    if (resolvedCompound && resolvedCompound.length > 0) return resolvedCompound;
  }

  // 1. Check if any link matches this train number (prefer preferredCategoryId first, exclude dummy category 4 links)
  const matchesTrain = (l) =>
    l.category_id !== 4 &&
    l.train_numbers && (
      l.train_numbers === clean ||
      l.train_numbers.split(/[/, ]+/).includes(clean) ||
      clean.split(/[/, ]+/).includes(l.train_numbers)
    );
  const matchedLink =
    (preferredCategoryId ? allLinks.find(l => parseInt(l.category_id, 10) === parseInt(preferredCategoryId, 10) && matchesTrain(l)) : null) ||
    allLinks.find(matchesTrain);
  if (matchedLink) {
    const rows = getDutyRowsForLinkNumber(matchedLink.category_id || 1, matchedLink.link_number, matchedLink, dateStr);
    if (rows && rows.length > 0) return rows;
  }

  // 2. Try resolveDutyCodeToRows
  const resolved = resolveDutyCodeToRows(clean);
  if (resolved && resolved.length > 0) return resolved;

  // 2b. If compound train like 12704/12703, try resolving each sub-train
  if (clean.includes('/')) {
    const parts = clean.split('/').map(p => p.trim()).filter(Boolean);
    const combined = [];
    for (const p of parts) {
      const pRows = resolveDutyCodeToRows(p);
      if (pRows && pRows.length > 0) {
        combined.push(...pRows);
      }
    }
    if (combined.length > 0) return combined;
  }

  // 3. Fallback generic duty row
  const nums = extractTrainNumbers(clean);
  if (nums.length > 0) {
    return nums.map(tNo => ({
      train_no: tNo,
      from: 'GNT',
      to: '---',
      dep: '17:45',
      arr: '---',
      ta: 0.7
    }));
  }

  let fallbackTr = clean;
  const stationMap = { 'WADI': '22882', 'TPTY': '12734', 'SC': '12705', 'VSKP': '17239', 'GTL': '17225', 'RU': '17069', 'KPD': '07193', 'DHNE': '17253', 'CHZ': '17231', 'DMM': '18063', 'MAS': '12604', 'MS': '16358', 'PILOT': '67230', 'CC': '17239' };
  if (stationMap[clean.toUpperCase()]) {
    fallbackTr = stationMap[clean.toUpperCase()];
  } else if (/non[\s_-]*daily/i.test(clean)) {
    fallbackTr = '22882';
  }

  return [{
    train_no: fallbackTr,
    from: 'GNT',
    to: '---',
    dep: '17:45',
    arr: '---',
    ta: 0.7
  }];
}

module.exports = {
  isRestString,
  extractTrainNumbers,
  compareDutyAndResolve,
  getDutyRowsForTrain
};

export {
  isRestString,
  extractTrainNumbers,
  compareDutyAndResolve,
  getDutyRowsForTrain
};

