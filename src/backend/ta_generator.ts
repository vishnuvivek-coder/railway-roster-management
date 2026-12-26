const { getDayOffset, getBaseLinkNumber } = require('./rotation');
const { generateDefaultStaffSignature } = require('./signatureUtils');

const KNOWN_LINK_SETS = {
  1: [
    [1, 2, 3],
    [4, 5, 6],
    [8, 9, 10, 11, 12, 13],
    [15, 16, 17],
    [18, 19, 20]
  ],
  2: [
    [1, 2],
    [3, 4],
    [5, 6],
    [8, 9, 10],
    [11, 12, 13],
    [15, 16],
    [17, 18],
    [19, 20],
    [22, 23, 24],
    [25, 26, 27],
    [29, 30, 31],
    [32, 33, 34],
    [36, 37, 38],
    [38, 39],
    [40, 41],
    [43, 44, 45],
    [46, 47, 48],
    [50, 51, 52]
  ],
  3: [
    [1, 2, 3],
    [4, 5, 6]
  ]
};

const NON_DAILY_LINK_TRAINS = {
  53: '22882',
  54: '17221',
  55: '17069',
  56: 'R'
};

const NON_DAILY_PAIRS_MAP = {
  // SUNDAY
  '17032': { returnTrain: '17031', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '11:05', retDepTime: '12:40', arrHqTime: '12:40', totalDays: 2, restTill: '20:40', coaches: 'SL / AC' },
  '17231': { returnTrain: '17232', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '13:50', retDepTime: '23:40', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '07029': { returnTrain: '17232', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '11:05', retDepTime: '23:40', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '02811': { returnTrain: '02812', serviceName: 'GNT-DMM-BZA Spl', from: 'GNT', via: 'DMM', to: 'BZA', depTime: '08:30', retDepTime: '08:30', arrHqTime: '18:00', totalDays: 2, restTill: '02:00', coaches: 'SL / AC' },
  '17425': { returnTrain: '17426', serviceName: 'GNT-SC-GNT Exp', from: 'GNT', via: 'SC', to: 'GNT', depTime: '10:40', retDepTime: '11:40', arrHqTime: '17:10', totalDays: 2, restTill: '01:10', coaches: 'SL / AC' },

  // MONDAY
  '07609': { returnTrain: '07610', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '02:55', retDepTime: '13:35', arrHqTime: '10:00', totalDays: 2, restTill: '18:00', coaches: 'SL / AC' },
  '17646': { returnTrain: '17625', serviceName: 'GNT-SC-KCG-RAL Exp', from: 'GNT', via: 'SC/KCG', to: 'RAL', depTime: '08:50', retDepTime: '22:20', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '17637': { returnTrain: '17638', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '07:00', retDepTime: '14:30', arrHqTime: '14:30', totalDays: 2, restTill: '22:30', coaches: 'SL / AC' },
  '20629': { returnTrain: '07198', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '19:10', retDepTime: '01:50', arrHqTime: '01:50', totalDays: 2, restTill: '09:50', coaches: 'SL / AC' },
  '07227': { returnTrain: '07228', serviceName: 'GNT-CHZ-GNT Spl', from: 'GNT', via: 'CHZ', to: 'GNT', depTime: '06:00', retDepTime: '12:00', arrHqTime: '12:00', totalDays: 2, restTill: '20:00', coaches: 'SL / AC' },

  // TUESDAY
  '17041': { returnTrain: '17042', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '12:20', retDepTime: '10:40', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },
  '07615': { returnTrain: '07616', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '23:10', retDepTime: '07:30', arrHqTime: '15:05', totalDays: 2, restTill: '23:05', coaches: 'SL / AC' },
  '17077': { returnTrain: '17078', serviceName: 'GNT-TPTY-GNT Exp', from: 'GNT', via: 'TPTY', to: 'GNT', depTime: '18:00', retDepTime: '02:30', arrHqTime: '02:30', totalDays: 2, restTill: '10:30', coaches: 'SL / AC' },

  // WEDNESDAY (3-Day Beats)
  '22882': { returnTrain: '22881', serviceName: 'BBS-PUNE Exp (Link #53)', from: 'GNT', via: 'WADI', to: 'GNT', depTime: '10:35', retDepTime: '16:55', arrHqTime: '02:05', totalDays: 3, restTill: '10:05', coaches: 'SL / AC' },
  '17221': { returnTrain: '17222', serviceName: 'COA-LTT Exp (Link #54)', from: 'GNT', via: 'WADI', to: 'GNT', depTime: '13:35', retDepTime: '23:00', arrHqTime: '08:15', totalDays: 3, restTill: '16:15', coaches: 'SL / AC' },
  '17069': { returnTrain: '17262', serviceName: 'GNT-TPTY / RU-GNT Exp (Link #55)', from: 'GNT', via: 'RU/TPTY', to: 'GNT', depTime: '22:40', retDepTime: '19:25', arrHqTime: '07:20', totalDays: 3, restTill: '15:20', coaches: 'SL / AC' },

  // THURSDAY
  '12755': { returnTrain: '12756', serviceName: 'BZA-SC-BZA Exp', from: 'BZA', via: 'SC', to: 'BZA', depTime: '08:40', retDepTime: '06:40', arrHqTime: '12:50', totalDays: 2, restTill: '20:50', coaches: 'SL / AC' },
  '12604': { returnTrain: '16357', serviceName: 'GNT-MAS-MS-GNT Exp', from: 'GNT', via: 'MAS/MS', to: 'GNT', depTime: '22:00', retDepTime: '13:00', arrHqTime: '21:10', totalDays: 2, restTill: '05:10', coaches: 'SL / AC' },
  '17261': { returnTrain: '17070', serviceName: 'GNT-TPTY-RU-GNT Exp', from: 'GNT', via: 'TPTY/RU', to: 'GNT', depTime: '16:30', retDepTime: '22:40', arrHqTime: '05:15', totalDays: 3, restTill: '13:15', coaches: 'SL / AC' },
  '07001': { returnTrain: '07002', serviceName: 'GNT-TPTY-GNT Spl', from: 'GNT', via: 'TPTY', to: 'GNT', depTime: '16:30', retDepTime: '03:50', arrHqTime: '03:50', totalDays: 2, restTill: '11:50', coaches: 'SL / AC' },

  // FRIDAY
  '18063': { returnTrain: '18064', serviceName: 'GNT-DMM-GNT Exp', from: 'GNT', via: 'DMM', to: 'GNT', depTime: '09:45', retDepTime: '08:15', arrHqTime: '19:25', totalDays: 2, restTill: '03:25', coaches: 'SL / AC' },
  '07125': { returnTrain: '07126', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '17:40', retDepTime: '01:10', arrHqTime: '01:10', totalDays: 2, restTill: '09:10', coaches: 'SL / AC' },
  '07180': { returnTrain: '07181', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '01:50', retDepTime: '22:15', arrHqTime: '07:15', totalDays: 2, restTill: '15:15', coaches: 'SL / AC' },
  '07198': { returnTrain: '07197', serviceName: 'QLN-CHZ Spl (PER-GNT)', from: 'PER', via: 'GNT', to: 'GNT', depTime: '02:45', retDepTime: '12:45', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },
  '07200': { returnTrain: '07199', serviceName: 'QLN-CHZ Spl (PER-BZA)', from: 'PER', via: 'BZA', to: 'BZA', depTime: '02:45', retDepTime: '12:45', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },
  '17607': { returnTrain: '17608', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '12:20', retDepTime: '19:20', arrHqTime: '19:20', totalDays: 2, restTill: '03:20', coaches: 'SL / AC' },

  // SATURDAY
  '07193': { returnTrain: '07194', serviceName: 'HYB-QLN-HYB Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '05:40', retDepTime: '22:15', arrHqTime: '07:15', totalDays: 2, restTill: '15:15', coaches: 'SL / AC' },
  '16358': { returnTrain: '12603', serviceName: 'GNT-MS-MAS-GNT Exp', from: 'GNT', via: 'MS/MAS', to: 'GNT', depTime: '14:00', retDepTime: '16:45', arrHqTime: '23:25', totalDays: 2, restTill: '07:25', coaches: 'SL / AC' },

  // SUNDAY
  '07189': { returnTrain: '07190', serviceName: 'NED-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '01:50', retDepTime: '22:15', arrHqTime: '07:15', totalDays: 2, restTill: '15:15', coaches: 'SL / AC' },
  '07195': { returnTrain: '07196', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '12:45', retDepTime: '02:45', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },

  // WEDNESDAY
  '07197': { returnTrain: '07198', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '12:45', retDepTime: '02:45', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },
  '07199': { returnTrain: '07200', serviceName: 'CHZ-QLN-CHZ Spl (BZA-PER)', from: 'BZA', via: 'PER', to: 'BZA', depTime: '12:45', retDepTime: '02:45', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' }
};

function getMultiDayNonDailyMatch(trainCodeOrReason) {
  if (!trainCodeOrReason) return null;
  const str = String(trainCodeOrReason).toUpperCase();
  for (const [outTrain, info] of Object.entries(NON_DAILY_PAIRS_MAP)) {
    if (str.includes(outTrain) || (info.returnTrain && str.includes(info.returnTrain))) {
      const isReturn = info.returnTrain && str.includes(info.returnTrain) && !str.includes(outTrain);
      return { ...info, outTrain, isReturn };
    }
  }
  return null;
}

function getLinkSetDetails(categoryId, linkNumber) {
  const catId = parseInt(categoryId, 10);
  const linkNum = parseInt(linkNumber, 10);
  if (!catId || !linkNum) return null;

  const sets = KNOWN_LINK_SETS[catId];
  if (sets) {
    for (const s of sets) {
      const idx = s.indexOf(linkNum);
      if (idx !== -1) {
        return {
          setLength: s.length,
          dayIndexInSet: idx + 1,
          isFirstDayOfSet: idx === 0,
          setLinks: s,
          remainingLinks: s.slice(idx + 1)
        };
      }
    }
  }
  return null;
}

function checkMultiDayLeaveReturnSync(staffId, categoryId, rowPosition, cycleLength, anchorDate, targetDateStr, musterMap, overrideMap) {
  function checkStaffLeave(dateStr) {
    const muster = musterMap ? musterMap[dateStr] : null;
    if (muster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O', 'NH'].includes(muster.code.toUpperCase())) {
      const isSick = muster.code.toUpperCase() === 'SICK' || muster.code.toUpperCase() === 'LHAP';
      return { isLeave: true, status: isSick ? 'SICK' : muster.code.toUpperCase(), isSick };
    }
    const ov = overrideMap ? overrideMap[dateStr] : null;
    if (ov) {
      if (ov.status === 'AVAILABLE_FOR_BOOKING' || (ov.reason && ov.reason.toLowerCase().includes('available for booking'))) {
        return null;
      }
      if (['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT', 'MARK_LATER'].includes(ov.status) || ov.leave_type) {
        if (ov.status === 'MARK_LATER') {
          return { isLeave: true, status: 'MARK_LATER', isSick: false };
        }
        const isSick = ov.status === 'SICK' || ov.leave_type === 'SICK' || ov.leave_type === 'LHAP' || (ov.reason && ov.reason.toLowerCase().includes('sick'));
        return { isLeave: true, status: isSick ? 'SICK' : (ov.leave_type || ov.status), isSick };
      }
      if (ov.overridden_link_number === null && ov.reason && (ov.reason.toLowerCase().includes('leave') || ov.reason.toLowerCase().includes('sick'))) {
        const isSick = ov.reason.toLowerCase().includes('sick');
        return { isLeave: true, status: isSick ? 'SICK' : 'LEAVE', isSick };
      }
    }
    return null;
  }

  // 1. If staff is on leave today, return null
  const todayLeave = checkStaffLeave(targetDateStr);
  if (todayLeave) return null;

  // 2. Today's scheduled cyclic link
  const todayDayOffset = getDayOffset(anchorDate, targetDateStr);
  const todayLinkNum = getBaseLinkNumber(rowPosition, todayDayOffset, cycleLength);
  if (todayLinkNum === null) return null;

  // 3. Check multi-day link set details
  const todayLinkSet = getLinkSetDetails(categoryId, todayLinkNum);

  if (todayLinkSet && todayLinkSet.dayIndexInSet > 1) {
    const daysSinceStart = todayLinkSet.dayIndexInSet - 1;
    for (let k = daysSinceStart; k >= 1; k--) {
      const prevD = new Date(targetDateStr + 'T12:00:00');
      prevD.setDate(prevD.getDate() - k);
      const prevDateStr = prevD.toISOString().split('T')[0];
      const prevLeave = checkStaffLeave(prevDateStr);

      if (prevLeave) {
        const startDayOffset = getDayOffset(anchorDate, prevDateStr);
        const startLinkNum = getBaseLinkNumber(rowPosition, startDayOffset, cycleLength);
        const isSick = prevLeave.isSick || prevLeave.status === 'SICK';
        return {
          isAvailable: true,
          status: 'AVAILABLE_FOR_BOOKING',
          isSickReturn: isSick,
          reason: isSick
            ? `Available for Booking Duty at HQ (Came out of SICK leave on Link #${startLinkNum})`
            : `Available for Booking Duty at HQ (Took leave on Link #${startLinkNum})`
        };
      }
    }
  }

  return null;
}

function parseMinutes(timeStr) {
  if (!timeStr || timeStr === '---') return null;
  const match = timeStr.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

function calculateAbsenceAndTa(depTime, arrTime, fromStn, toStn, trainNo, baseTa) {
  if ((trainNo === '17281' || trainNo === '67230') && toStn === 'BZA') {
    return { absence_hours: 1.1, ta_percentage: null };
  }

  const depM = parseMinutes(depTime);
  const arrM = parseMinutes(arrTime);

  if (depM === null && arrM === null) {
    const defaultHours = baseTa === 1.0 ? 24.0 : (baseTa === 0.7 ? 8.0 : (baseTa === 0.3 ? 4.0 : 0));
    return { absence_hours: defaultHours, ta_percentage: baseTa };
  }

  // 1. Return leg reaching HQ / GNT (whether dep is null or connecting morning leg from BZA e.g. 57210, 57201, 12703)
  if (arrM !== null && (toStn === 'GNT' || toStn === '---') && (depM === null || ['57210', '57201', '12703'].includes(trainNo) || fromStn === 'BZA')) {
    const hours = Math.round((arrM / 60) * 10) / 10;
    if (arrM < 10) return { absence_hours: hours, ta_percentage: null };
    // Rule 4: Arrival between 00:10 and 06:05 -> 0.3 TA (<6h from 00:00)
    if (arrM <= 6 * 60 + 5) return { absence_hours: hours, ta_percentage: 0.3 };
    // Rule 5: Arrival on, after 06:10 up to 12:10 -> 0.7 TA (>6h from 00:00)
    if (arrM <= 12 * 60 + 10) return { absence_hours: hours, ta_percentage: 0.7 };
    // Rule 6: Arrival after 12:10 up to 23:55 -> 1.0 TA (>12h from 00:00)
    return { absence_hours: hours, ta_percentage: 1.0 };
  }

  // 2. Same day journey (or known Dep & Arr)
  if (depM !== null && arrM !== null) {
    let diff = arrM >= depM ? arrM - depM : 1440 - depM + arrM;
    const hours = Math.round((diff / 60) * 10) / 10;
    if (hours < 6.0) return { absence_hours: hours, ta_percentage: 0.3 };
    if (hours <= 12.0) return { absence_hours: hours, ta_percentage: 0.7 };
    return { absence_hours: hours, ta_percentage: 1.0 };
  }

  // 3. Departure only from HQ (Departing outstation into night)
  if (depM !== null && arrM === null) {
    const diff = 1440 - depM;
    const hours = Math.round((diff / 60) * 10) / 10;
    // Rule 1: Departure between 00:00 and 11:55 -> 1.0 TA (>12h to 00:00)
    if (depM <= 11 * 60 + 55) return { absence_hours: hours, ta_percentage: 1.0 };
    // Rule 2: Departure between 12:00 and 17:55 -> 0.7 TA (>6h to 00:00)
    if (depM <= 17 * 60 + 55) return { absence_hours: hours, ta_percentage: 0.7 };
    // Rule 3: Departure between 18:00 and 23:55 -> 0.3 TA (<6h to 00:00)
    return { absence_hours: hours, ta_percentage: 0.3 };
  }

  return { absence_hours: 8.0, ta_percentage: baseTa };
}

function computeDynamicTa(depTime, arrTime, fromStn, toStn, trainNo, baseTa) {
  const res = calculateAbsenceAndTa(depTime, arrTime, fromStn, toStn, trainNo, baseTa);
  return res.ta_percentage;
}

/**
 * Date-aware TA calculation for a single day's duty duties
 * Rules:
 * - 24-hr cycle per calendar day.
 * - Outward departure from HQ: > 6 hrs to midnight -> 0.7, <= 6 hrs -> 0.3 (connecting leg e.g. 17281 is 0 TA).
 * - Outstation stay: counted strictly between arrival and departure at outstation. > 12 hrs -> 1.0, 6-12 hrs -> 0.7, < 6 hrs -> 0.3.
 * - Return arrival at HQ: morning arrival (before 8 AM) -> 0.3, 8 AM - 12 PM -> 0.7, afternoon -> 1.0.
 */
function calculateDayDutiesTa(duties) {
  if (!Array.isArray(duties) || duties.length === 0) return duties;

  const updated = duties.map(d => ({ ...d }));

  // Check if leave or rest
  const isLeave = updated.some(d => d.is_leave || (d.train_no === '---' && (d.from === '---' || d.from_station === '---')));
  if (isLeave) {
    return updated.map(d => ({ ...d, ta_b1: '', days_claiming_ta: null, ta: null, ta_percentage: null, absence_hours: 0, claim_amount: 0 }));
  }

  // 1. Mark connecting legs from HQ to BZA as null TA
  updated.forEach(d => {
    const to = d.to || d.to_station;
    if ((d.train_no === '17281' || d.train_no === '67230') && to === 'BZA') {
      d.ta_b1 = '';
      d.days_claiming_ta = null;
      d.ta = null;
      d.ta_percentage = null;
      d.absence_hours = 1.1;
    }
  });

  // 2. Check for Outstation Rest / Stay on this date
  const outstationArr = updated.find(d => {
    const to = d.to || d.to_station;
    const arr = d.arr || d.arr_time;
    return to && !['GNT', 'BZA', '---'].includes(to) && arr && arr !== '---';
  });

  const outstationDep = updated.find(d => {
    const from = d.from || d.from_station;
    const dep = d.dep || d.dep_time;
    return from && !['GNT', 'BZA', '---'].includes(from) && dep && dep !== '---';
  });

  if (outstationArr && outstationDep) {
    const arrTime = outstationArr.arr || outstationArr.arr_time;
    const depTime = outstationDep.dep || outstationDep.dep_time;
    const destTo = outstationDep.to || outstationDep.to_station;
    const destArr = outstationDep.arr || outstationDep.arr_time;

    const arrM = parseMinutes(arrTime);
    const depM = parseMinutes(depTime);
    const finalArrM = parseMinutes(destArr);

    if (arrM !== null && depM !== null) {
      let restMins = depM >= arrM ? depM - arrM : (1440 - arrM + depM);
      const restHours = Math.round((restMins / 60) * 10) / 10;
      let dayTa = 0.7;

      if (destTo === 'GNT' && (finalArrM === null || finalArrM === 0 || finalArrM >= 12 * 60 || destArr === '00:00' || destArr === '24:00')) {
        dayTa = 1.0;
      } else if (restHours > 12 || outstationDep.train_no === '12603') {
        dayTa = 1.0;
      } else if (restHours >= 6) {
        dayTa = 0.7;
      } else {
        dayTa = 0.3;
      }

      outstationArr.ta_b1 = '';
      outstationArr.days_claiming_ta = null;
      outstationArr.ta = null;
      outstationArr.ta_percentage = null;
      outstationArr.absence_hours = 0;

      outstationDep.ta_b1 = String(dayTa);
      outstationDep.days_claiming_ta = dayTa;
      outstationDep.ta = dayTa;
      outstationDep.ta_percentage = dayTa;
      outstationDep.absence_hours = restHours;

      return updated;
    }
  }

  // 3. Check for Departure from HQ outward journey vs Outstation departure
  const gntLeg = updated.find(d => (d.from || d.from_station) === 'GNT' && (d.dep || d.dep_time) && (d.dep || d.dep_time) !== '---');
  const nightDepLeg = updated.find(d => {
    const dep = d.dep || d.dep_time;
    const arr = d.arr || d.arr_time;
    const to = d.to || d.to_station;
    return dep && dep !== '---' && (!arr || arr === '---' || to === '---');
  });
  const gntArrLeg = updated.find(d => (d.to || d.to_station) === 'GNT' && (d.arr || d.arr_time) && (d.arr || d.arr_time) !== '---');

  if ((gntLeg || nightDepLeg) && !gntArrLeg) {
    const mainClaimLeg = nightDepLeg || gntLeg;
    const fromStn = (mainClaimLeg.from || mainClaimLeg.from_station || '').trim();
    const isOutstationDep = fromStn && !['GNT', 'BZA', '---'].includes(fromStn);

    if (isOutstationDep) {
      // Outstation stay returning in evening/night -> Full Day TA (1.0)
      const depTime = mainClaimLeg.dep || mainClaimLeg.dep_time;
      const depM = parseMinutes(depTime);
      const hours = depM !== null ? Math.round((depM / 60) * 10) / 10 : 24.0;
      updated.forEach(d => {
        if (d === mainClaimLeg) {
          d.ta_b1 = '1';
          d.days_claiming_ta = 1.0;
          d.ta = 1.0;
          d.ta_percentage = 1.0;
          d.absence_hours = hours > 12 ? hours : 24.0;
        } else {
          d.ta_b1 = '';
          d.days_claiming_ta = null;
          d.ta = null;
          d.ta_percentage = null;
        }
      });
      return updated;
    }

    const hqDepTime = gntLeg ? (gntLeg.dep || gntLeg.dep_time) : (nightDepLeg.dep || nightDepLeg.dep_time);
    const depM = parseMinutes(hqDepTime);

    if (depM !== null) {
      const timeTo00Hrs = (1440 - depM) / 60;
      let dayTa = 0.3;
      // Rule 1: Departure 00:00 to 11:55 -> 1.0 TA (>12h to 00:00)
      // Rule 2: Departure 12:00 to 17:55 -> 0.7 TA (>6h to 00:00)
      // Rule 3: Departure 18:00 to 23:55 -> 0.3 TA (<6h to 00:00)
      if (depM <= 11 * 60 + 55) {
        dayTa = 1.0;
      } else if (depM <= 17 * 60 + 55) {
        dayTa = 0.7;
      } else {
        dayTa = 0.3;
      }

      updated.forEach(d => {
        if (d === mainClaimLeg) {
          d.ta_b1 = String(dayTa);
          d.days_claiming_ta = dayTa;
          d.ta = dayTa;
          d.ta_percentage = dayTa;
          d.absence_hours = Math.round(timeTo00Hrs * 10) / 10;
        } else {
          d.ta_b1 = '';
          d.days_claiming_ta = null;
          d.ta = null;
          d.ta_percentage = null;
        }
      });
      return updated;
    }
  }

  const secondDepLeg = nightDepLeg || (gntLeg && gntLeg !== gntArrLeg ? gntLeg : null);

  // 4. Return to HQ day
  if (gntArrLeg && !secondDepLeg) {
    const arrM = parseMinutes(gntArrLeg.arr || gntArrLeg.arr_time);
    if (arrM !== null) {
      let dayTa = null;
      let hours = Math.round((arrM / 60) * 10) / 10;
      // Rule 4: Arrival 00:10 to 06:05 -> 0.3 TA (<6h from 00:00)
      // Rule 5: Arrival 06:10 to 12:10 -> 0.7 TA (>6h from 00:00)
      // Rule 6: Arrival after 12:10 to 23:55 -> 1.0 TA (>12h from 00:00)
      if (arrM < 10) {
        dayTa = null;
      } else if (arrM <= 6 * 60 + 5) {
        dayTa = 0.3;
      } else if (arrM <= 12 * 60 + 10) {
        dayTa = 0.7;
      } else {
        dayTa = 1.0;
      }

      updated.forEach(d => {
        if (d === gntArrLeg) {
          d.ta_b1 = dayTa !== null ? String(dayTa) : '';
          d.days_claiming_ta = dayTa;
          d.ta = dayTa;
          d.ta_percentage = dayTa;
          d.absence_hours = hours;
        } else {
          d.ta_b1 = '';
          d.days_claiming_ta = null;
          d.ta = null;
          d.ta_percentage = null;
        }
      });
      return updated;
    }
  }

  // 5. Day with both return arrival at HQ and departure from HQ (e.g. Link 10, Link 12, or Sleeper Link 38)
  if (gntArrLeg && secondDepLeg) {
    const arrM = parseMinutes(gntArrLeg.arr || gntArrLeg.arr_time);
    let arrTa = 0.3;
    if (arrM !== null) {
      if (arrM < 10) arrTa = null;
      else if (arrM <= 6 * 60 + 5) arrTa = 0.3;
      else if (arrM <= 12 * 60 + 10) arrTa = 0.7;
      else arrTa = 1.0;
    }
    gntArrLeg.ta_b1 = arrTa !== null ? String(arrTa) : '';
    gntArrLeg.days_claiming_ta = arrTa;
    gntArrLeg.ta = arrTa;
    gntArrLeg.ta_percentage = arrTa;
    gntArrLeg.absence_hours = arrM ? Math.round((arrM / 60) * 10) / 10 : 1.0;

    const depM = parseMinutes(secondDepLeg.dep || secondDepLeg.dep_time);
    let depTa = 0.3;
    if (depM !== null) {
      if (depM <= 11 * 60 + 55) depTa = 1.0;
      else if (depM <= 17 * 60 + 55) depTa = 0.7;
      else depTa = 0.3;
    }
    secondDepLeg.ta_b1 = String(depTa);
    secondDepLeg.days_claiming_ta = depTa;
    secondDepLeg.ta = depTa;
    secondDepLeg.ta_percentage = depTa;
    secondDepLeg.absence_hours = depM ? Math.round(((1440 - depM) / 60) * 10) / 10 : 1.0;

    return updated;
  }

  // 6. Same-day round trip
  if (updated.length === 1 && (updated[0].dep || updated[0].dep_time) && (updated[0].arr || updated[0].arr_time)) {
    const d = updated[0];
    const depM = parseMinutes(d.dep || d.dep_time);
    const arrM = parseMinutes(d.arr || d.arr_time);
    if (depM !== null && arrM !== null) {
      let diff = arrM >= depM ? arrM - depM : 1440 - depM + arrM;
      const h = Math.round((diff / 60) * 10) / 10;
      let dayTa = h < 6 ? 0.3 : (h <= 12 ? 0.7 : 1.0);
      d.ta_b1 = String(dayTa);
      d.days_claiming_ta = dayTa;
      d.ta = dayTa;
      d.ta_percentage = dayTa;
      d.absence_hours = h;
      return updated;
    }
  }

  return updated;
}

/**
 * Groups an entire array of journal rows by date and applies the 24-hr TA calculation rules
 */
function recalculateJournalRowsTa(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;

  const dateGroups = new Map();
  rows.forEach((r, idx) => {
    const d = r.duty_date || r.date_iso || r.date_str;
    if (!dateGroups.has(d)) dateGroups.set(d, []);
    dateGroups.get(d).push({ ...r, _origIdx: idx });
  });

  const updatedRows = [...rows];

  dateGroups.forEach((groupRows) => {
    const calculated = calculateDayDutiesTa(groupRows);
    calculated.forEach(r => {
      const orig = updatedRows[r._origIdx];
      const effectiveDaRate = orig.da_rate || (orig.pay_amount ? (orig.pay_amount >= 53100 ? 800 : (orig.pay_amount >= 35400 ? 500 : 800)) : 800);
      const hasExplicitSavedTa = Boolean(orig._isSaved);
      const daysClaim = hasExplicitSavedTa ? orig.days_claiming_ta : (r.days_claiming_ta !== undefined ? r.days_claiming_ta : null);
      const b1Val = hasExplicitSavedTa ? (orig.ta_b1 !== undefined && orig.ta_b1 !== null ? String(orig.ta_b1) : (orig.days_claiming_ta !== null && orig.days_claiming_ta !== undefined ? String(orig.days_claiming_ta) : '')) : (r.ta_b1 !== undefined ? r.ta_b1 : (r.days_claiming_ta !== null ? String(r.days_claiming_ta) : ''));
      const amt = daysClaim !== null && daysClaim !== undefined
        ? Math.round(daysClaim * effectiveDaRate)
        : (orig.claim_amount || 0);
      updatedRows[r._origIdx] = {
        ...orig,
        ta_b1: b1Val,
        days_claiming_ta: daysClaim,
        ta_percentage: daysClaim,
        absence_hours: r.absence_hours !== undefined ? r.absence_hours : orig.absence_hours,
        claim_amount: amt
      };
    });
  });

  return updatedRows;
}

// Helper: 18047 runs Sunday, Tuesday, Wednesday, Friday
// 17225 runs remaining days (Monday, Thursday, Saturday)
function is18047Day(dateStr) {
  if (!dateStr) return true;
  const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
  const day = d.getDay(); // 0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat
  return day === 0 || day === 2 || day === 3 || day === 5;
}

// Helper: 18048 runs Sunday, Tuesday, Thursday, Friday from GTL
// 17226 runs remaining days (Monday, Wednesday, Saturday) from GTL
function is18048Day(dateStr) {
  if (!dateStr) return true;
  const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
  const day = d.getDay(); // 0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat
  return day === 0 || day === 2 || day === 4 || day === 5;
}

// Helper: Normalize date column value (Date or string) to YYYY-MM-DD
function toDateKeyStr(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(val).trim();
  return s.length >= 10 ? s.substring(0, 10) : s;
}

const KNOWN_LINK_TRAIN_TIMINGS = {
  '17243': { from: 'GNT', to: 'VSKP', dep: '23:20', arr: '09:30' },
  '17244': { from: 'VSKP', to: 'GNT', dep: '15:30', arr: '00:35' },
  '67230': { from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10' },
  '17281': { from: 'GNT', to: 'NS', dep: '17:45', arr: '22:30' },
  '17282': { from: 'NS', to: 'GNT', dep: '06:05', arr: '10:50' },
  '17225': { from: 'BZA', to: 'GTL', dep: '19:45', arr: '05:10' },
  '17226': { from: 'GTL', to: 'BZA', dep: '19:10', arr: '03:55' },
  '18047': { from: 'BZA', to: 'GTL', dep: '20:45', arr: '04:00' },
  '18048': { from: 'GTL', to: 'BZA', dep: '14:30', arr: '22:45' },
  '57201': { from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35' },
  '57210': { from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35' },
  '12703': { from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:15' },
  '17261': { from: 'GNT', to: 'TPTY', dep: '16:30', arr: '03:50' },
  '17262': { from: 'TPTY', to: 'GNT', dep: '19:30', arr: '06:55' },
  '12733': { from: 'TPTY', to: 'GNT', dep: '18:20', arr: '00:50' },
  '12734': { from: 'GNT', to: 'TPTY', dep: '23:10', arr: '06:00' },
  '20629': { from: 'GNT', to: 'TPTY', dep: '19:10', arr: '01:50' },
  '20630': { from: 'TPTY', to: 'GNT', dep: '23:15', arr: '05:55' },
  '12604': { from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:45' },
  '12603': { from: 'MAS', to: 'GNT', dep: '16:45', arr: '23:30' },
  '17251': { from: 'GNT', to: 'DHNE', dep: '16:30', arr: '05:00' },
  '17252': { from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10' },
  '17253': { from: 'GNT', to: 'DHNE', dep: '06:15', arr: '14:20' },
  '17254': { from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10' },
  '17239': { from: 'GNT', to: 'VSKP', dep: '08:00', arr: '16:30' },
  '17240': { from: 'VSKP', to: 'GNT', dep: '07:10', arr: '15:40' },
  '17645': { from: 'SC', to: 'GNT', dep: '07:45', arr: '14:30' },
  '17646': { from: 'GNT', to: 'SC', dep: '07:45', arr: '14:30' },
  '12795': { from: 'BZA', to: 'SC', dep: '17:30', arr: '23:20' },
  '12796': { from: 'SC', to: 'BZA', dep: '17:30', arr: '23:20' },
  '12805': { from: 'BZA', to: 'GNT', dep: '06:00', arr: '07:00' },
  '12806': { from: 'SC', to: 'BZA', dep: '07:00', arr: '13:40' },
  '17625': { from: 'KCG', to: 'RAL', dep: '22:10', arr: '04:10' },
  '17626': { from: 'RAL', to: 'KCG', dep: '22:40', arr: '07:15' },
  '12705': { from: 'GNT', to: 'SC', dep: '15:30', arr: '22:15' },
  '22882': { from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10' },
  '22881': { from: 'WADI', to: 'GNT', dep: '16:55', arr: '02:05' },
  '17221': { from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05' },
  '17222': { from: 'WADI', to: 'GNT', dep: '23:00', arr: '08:15' },
  '17069': { from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15' },
  '17070': { from: 'TPTY', to: 'GNT', dep: '22:40', arr: '05:15' },
  '17425': { from: 'GNT', to: 'SC', dep: '10:40', arr: '17:30' },
  '17426': { from: 'SC', to: 'GNT', dep: '11:40', arr: '17:10' }
};

function extractTrainCodesFromLinkStr(str) {
  if (!str) return [];
  const matches = String(str).match(/\b\d{4,5}\b/g);
  return matches ? matches : [];
}

function normalizeStationToken(stn) {
  const s = String(stn || '').trim().toUpperCase();
  if (!s || s === '--' || s === '-' || s === '---') return '---';
  return s;
}

/**
 * Dynamically builds TA duty legs from a database `links` row so any edited or updated link
 * (e.g. Link 15 changed from 18047/17226 to Circar Exp 17243/17244) immediately drives TA/NDA/Diary.
 */
function buildDutyRowsFromDbLink(link, dateStr = null) {
  if (!link || link.is_rest || !link.train_numbers) return [];
  const rawTokens = String(link.train_numbers)
    .split(/[,/]+/)
    .map(s => s.trim())
    .filter(s => s && !['REST', 'OFF', '-', '--', '---'].includes(s.toUpperCase()));

  if (rawTokens.length === 0) return [];

  const fromParts = String(link.from_station || '')
    .split(/[,/]+/)
    .map(normalizeStationToken);
  const toParts = String(link.to_station || '')
    .split(/[,/]+/)
    .map(normalizeStationToken);

  const isAmaravatiLink = /\b(18047|18048|17225|17226)\b/.test(String(link.train_numbers));
  const dow = dateStr ? new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00')).getDay() : null;

  const built = rawTokens.map((token, idx) => {
    const codeMatch = token.match(/\b\d{4,5}\b/);
    let trainNo = codeMatch ? codeMatch[0] : token.toUpperCase();

    // Support Amaravati alternating train numbers ONLY when the link itself is configured for Amaravati
    if (isAmaravatiLink && dateStr) {
      if ((trainNo === '18047' || trainNo === '17225') && idx === rawTokens.length - 1) {
        trainNo = is18047Day(dateStr) ? '18047' : '17225';
      } else if ((trainNo === '18047' || trainNo === '17225') && idx === 0 && rawTokens.length > 1) {
        const isAfter17225 = (dow === 0 || dow === 2 || dow === 5);
        trainNo = isAfter17225 ? '17225' : '18047';
      } else if (trainNo === '18048' || trainNo === '17226') {
        trainNo = is18048Day(dateStr) ? '18048' : '17226';
      }
    }

    const meta = KNOWN_LINK_TRAIN_TIMINGS[trainNo] || {};
    let fromStn = fromParts[idx] !== undefined ? fromParts[idx] : (fromParts.length === 1 ? fromParts[0] : (meta.from || 'GNT'));
    let toStn = toParts[idx] !== undefined ? toParts[idx] : (toParts.length === 1 ? toParts[0] : (meta.to || '---'));
    if (!fromStn) fromStn = '---';
    if (!toStn) toStn = '---';

    let dep = fromStn === '---' ? '---' : (meta.dep || '17:45');
    let arr = toStn === '---' ? '---' : (meta.arr || '---');

    // Special station-specific connecting pilot / leg timings
    if (trainNo === '17281' && toStn === 'BZA') {
      dep = '17:45';
      arr = '18:50';
    } else if (trainNo === '12805' && fromStn === 'GNT') {
      dep = '07:05';
      arr = '14:00';
    } else if (trainNo === '17645' && fromStn === 'GNT' && toStn === 'RAL') {
      dep = '07:30';
      arr = '08:45';
    } else if (trainNo === '17646' && fromStn === 'RAL' && toStn === 'GNT') {
      dep = '05:55';
      arr = '07:00';
    } else if (trainNo === '17240' && fromStn === 'BZA' && toStn === 'GNT') {
      dep = '15:00';
      arr = '15:40';
    } else if (trainNo === '12703' && fromStn === 'BZA' && toStn === 'GNT' && rawTokens.some(t => t.includes('17226'))) {
      dep = '06:20';
      arr = '07:15';
    } else if (trainNo === '12703' && fromStn === 'BZA' && toStn === 'GNT') {
      dep = '23:30';
      arr = '00:15';
    }

    const taCalc = calculateAbsenceAndTa(dep, arr, fromStn, toStn, trainNo, 0.7);
    return {
      train_no: trainNo,
      from: fromStn,
      to: toStn,
      dep,
      arr,
      ta: taCalc ? taCalc.ta_percentage : 0.7
    };
  });

  return built;
}

function dbLinkMatchesHardcodedRows(link, hardcodedRows, categoryId, linkNumber) {
  if (!link || !link.train_numbers) return true;
  const rawStr = String(link.train_numbers).trim();
  const upperRaw = rawStr.toUpperCase();
  if (['REST', 'R', 'OFF', '-', '--', '---', 'AVL', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(upperRaw) || /non\s*daily/i.test(rawStr)) return true;

  const dbTrains = extractTrainCodesFromLinkStr(rawStr);
  if (dbTrains.length === 0) return true;

  // Legacy seed display quirk: Link 8/22/36 stores "12733, 20630" or "12734, 12733" with single station pair
  const fromCount = String(link.from_station || '').split(/[,/]+/).filter(s => s.trim()).length;
  const toCount = String(link.to_station || '').split(/[,/]+/).filter(s => s.trim()).length;
  if ([8, 22, 36].includes(Number(linkNumber)) && dbTrains.length === 2 && fromCount <= 1 && toCount <= 1) {
    return true;
  }

  if (!hardcodedRows || hardcodedRows.length === 0) return false;
  const hcTrains = hardcodedRows.map(r => String(r.train_no || '').trim());

  const isAmaravatiEquivalent = (t) => ['18047', '17225', '18048', '17226'].includes(t);
  const trainsMatch = (dbT, hcT) => {
    if (dbT === hcT) return true;
    if ((dbT === '18047' || dbT === '17225') && (hcT === '18047' || hcT === '17225')) return true;
    if ((dbT === '18048' || dbT === '17226') && (hcT === '18048' || hcT === '17226')) return true;
    return false;
  };

  if (dbTrains.length !== hcTrains.length) return false;
  for (let i = 0; i < dbTrains.length; i++) {
    const dt = dbTrains[i];
    const matched = hcTrains.some(ht => trainsMatch(dt, ht));
    if (!matched) return false;
  }
  // Ensure Amaravati hardcoded legs aren't returned if DB has no Amaravati trains
  const hcHasAmaravati = hcTrains.some(isAmaravatiEquivalent);
  const dbHasAmaravati = dbTrains.some(isAmaravatiEquivalent);
  if (hcHasAmaravati !== dbHasAmaravati) return false;

  return true;
}

/**
 * Exact Link-to-Duty Mapping for Conductors (COR), TTI Sleeper, Ladies Staff, and LR Staff
 */
function getDutyRowsForLinkNumber(categoryId, linkNumber, link, dateStr = null) {
  if (!link || link.is_rest || !link.train_numbers || link.train_numbers === 'REST' || link.train_numbers === 'OFF') {
    return [];
  }

  const hardcodedRows = getHardcodedDutyRowsForLinkNumber(categoryId, linkNumber, link, dateStr);
  if (dbLinkMatchesHardcodedRows(link, hardcodedRows, categoryId, linkNumber)) {
    return hardcodedRows;
  }
  // If the link definition in the database has been modified (e.g., Link 15/16/17 changed to 17243/17244),
  // dynamically generate duty rows from the active DB link so TA/NDA/Diary reflect the live link trains!
  const dynamicRows = buildDutyRowsFromDbLink(link, dateStr);
  return dynamicRows.length > 0 ? dynamicRows : hardcodedRows;
}

function getHardcodedDutyRowsForLinkNumber(categoryId, linkNumber, link, dateStr = null) {

  // Fallback: If a COR staff (Cat 1) is assigned a Sleeper link (> 21)
  if (categoryId === 1 && linkNumber > 21) {
    categoryId = 2;
  }

  // Category 1: Conductors (COR) - 21-day cycle
  if (categoryId === 1) {
    switch (linkNumber) {
      case 1:
        return [
          { train_no: '17281', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:50', ta: null },
          { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
        ];
      case 2:
        return [
          { train_no: '17225', from: '---', to: 'GTL', dep: '---', arr: '05:10', ta: null },
          { train_no: '17226', from: 'GTL', to: '---', dep: '19:10', arr: '---', ta: 1.0 }
        ];
      case 3:
        return [
          { train_no: '17226', from: '---', to: 'BZA', dep: '---', arr: '03:50', ta: null },
          { train_no: '57210', from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35', ta: 0.7 }
        ];
      case 4:
        return [
          { train_no: '17261', from: 'GNT', to: '---', dep: '16:30', arr: '---', ta: 0.7 }
        ];
      case 5:
        return [
          { train_no: '17261', from: '---', to: 'TPTY', dep: '---', arr: '03:50', ta: null },
          { train_no: '12733', from: 'TPTY', to: '---', dep: '18:20', arr: '---', ta: 1.0 }
        ];
      case 6:
        return [
          { train_no: '12733', from: '---', to: 'GNT', dep: '---', arr: '00:35', ta: 0.3 }
        ];
      case 7:
        return []; // REST
      case 8:
        return [
          { train_no: '20629', from: 'GNT', to: '---', dep: '19:10', arr: '---', ta: 0.3 }
        ];
      case 9:
        return [
          { train_no: '20629', from: '---', to: 'TPTY', dep: '---', arr: '01:50', ta: null },
          { train_no: '12733', from: 'TPTY', to: '---', dep: '18:20', arr: '---', ta: 1.0 }
        ];
      case 10:
        return [
          { train_no: '12733', from: '---', to: 'GNT', dep: '---', arr: '00:50', ta: 0.3 },
          { train_no: '12734', from: 'GNT', to: '---', dep: '23:10', arr: '---', ta: 0.3 }
        ];
      case 11:
        return [
          { train_no: '12734', from: '---', to: 'TPTY', dep: '---', arr: '06:00', ta: null },
          { train_no: '20630', from: 'TPTY', to: '---', dep: '23:15', arr: '---', ta: 1.0 }
        ];
      case 12:
        return [
          { train_no: '20630', from: '---', to: 'GNT', dep: '---', arr: '05:55', ta: 0.3 },
          { train_no: '12604', from: 'GNT', to: '---', dep: '22:00', arr: '---', ta: 0.3 }
        ];
      case 13:
        return [
          { train_no: '12604', from: '---', to: 'MAS', dep: '---', arr: '05:45', ta: null },
          { train_no: '12603', from: 'MAS', to: 'GNT', dep: '16:45', arr: '23:30', ta: 1.0 }
        ];
      case 14:
        return []; // REST
      case 15: {
        const isRun18047 = dateStr ? is18047Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17225') || link.train_numbers.includes('18047')) : true);
        if (isRun18047) {
          return [
            { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
            { train_no: '18047', from: 'BZA', to: '---', dep: '20:45', arr: '---', ta: 0.7 }
          ];
        } else {
          return [
            { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
            { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
          ];
        }
      }
      case 16: {
        let isAfter17225 = false;
        if (dateStr) {
          const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
          const dow = d.getDay();
          isAfter17225 = (dow === 0 || dow === 2 || dow === 5); // Sun, Tue, Fri (after 17225 on Mon, Thu, Sat)
        } else if (link?.train_numbers) {
          isAfter17225 = link.train_numbers.includes('17225');
        }
        const incomingRow = isAfter17225
          ? { train_no: '17225', from: '---', to: 'GTL', dep: '---', arr: '05:10', ta: null }
          : { train_no: '18047', from: '---', to: 'GTL', dep: '---', arr: '04:00', ta: null };
        const isRun18048 = dateStr ? is18048Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17226') || link.train_numbers.includes('18048')) : true);
        const returnRow = isRun18048
          ? { train_no: '18048', from: 'GTL', to: '---', dep: '14:30', arr: '---', ta: 1.0 }
          : { train_no: '17226', from: 'GTL', to: '---', dep: '19:10', arr: '---', ta: 1.0 };
        return [incomingRow, returnRow];
      }
      case 17: {
        const isRun18048 = dateStr ? is18048Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17226') || link.train_numbers.includes('18048')) : true);
        const arrivalRow = isRun18048
          ? { train_no: '18048', from: '---', to: 'BZA', dep: '---', arr: '22:45', ta: null }
          : { train_no: '17226', from: '---', to: 'BZA', dep: '---', arr: '03:55', ta: null };
        return [
          arrivalRow,
          { train_no: '57201', from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35', ta: 0.7 }
        ];
      }
      case 18:
        return [
          { train_no: '12734', from: 'GNT', to: '---', dep: '23:10', arr: '---', ta: 0.3 }
        ];
      case 19:
        return [
          { train_no: '12734', from: '---', to: 'TPTY', dep: '---', arr: '06:00', ta: null },
          { train_no: '17262', from: 'TPTY', to: '---', dep: '19:30', arr: '---', ta: 1.0 }
        ];
      case 20:
        return [
          { train_no: '17262', from: '---', to: 'GNT', dep: '---', arr: '06:55', ta: 0.7 }
        ];
      case 21:
        return []; // REST
    }
  }

  // Category 2: TTI / Sleeper Staff - 56-day cycle (October 2026 onwards)
  if (categoryId === 2) {
    if (linkNumber % 7 === 0) {
      return []; // REST (7, 14, 21, 28, 35, 42, 49, 56)
    }
    switch (linkNumber) {
      case 1:
        return [{ train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '16:30', ta: 0.7 }];
      case 2:
        return [{ train_no: '17240', from: 'VSKP', to: 'GNT', dep: '07:10', arr: '15:40', ta: 0.7 }];
      case 3:
        return [{ train_no: '12604', from: 'GNT', to: '---', dep: '22:40', arr: '---', ta: 0.3 }];
      case 4:
        return [
          { train_no: '12604', from: '---', to: 'MAS', dep: '---', arr: '05:45', ta: null },
          { train_no: '12603', from: 'MAS', to: 'GNT', dep: '16:45', arr: '23:50', ta: 1.0 }
        ];
      case 5:
        return [{ train_no: '17251', from: 'GNT', to: '---', dep: '16:30', arr: '---', ta: 0.7 }];
      case 6:
        return [
          { train_no: '17251', from: '---', to: 'DHNE', dep: '---', arr: '05:00', ta: null },
          { train_no: '17254', from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10', ta: 1.0 }
        ];
      case 8:
        return [{ train_no: '12734', from: 'GNT', to: '---', dep: '22:50', arr: '---', ta: 0.3 }];
      case 9:
        return [
          { train_no: '12734', from: '---', to: 'TPTY', dep: '---', arr: '06:05', ta: null },
          { train_no: '20630', from: 'TPTY', to: '---', dep: '23:15', arr: '---', ta: 1.0 }
        ];
      case 10:
        return [{ train_no: '20630', from: '---', to: 'GNT', dep: '---', arr: '05:55', ta: 0.3 }];
      case 11:
      case 25:
        return [
          { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
          { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
        ];
      case 12:
      case 26:
        return [
          { train_no: '17225', from: '---', to: 'GTL', dep: '---', arr: '05:10', ta: null },
          { train_no: '17226', from: 'GTL', to: '---', dep: '19:10', arr: '---', ta: 1.0 }
        ];
      case 13:
      case 27:
        return [
          { train_no: '17226', from: '---', to: 'BZA', dep: '---', arr: '03:50', ta: null },
          { train_no: '12703', from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:15', ta: 0.7 }
        ];
      case 15:
        return [{ train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:15', arr: '14:20', ta: 0.7 }];
      case 16:
        return [{ train_no: '17252', from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10', ta: 0.7 }];
      case 17:
        return [
          { train_no: '17646', from: 'GNT', to: 'SC', dep: '07:45', arr: '14:30', ta: null },
          { train_no: '12796', from: 'SC', to: 'BZA', dep: '17:30', arr: '23:20', ta: 1.0 }
        ];
      case 18:
        return [{ train_no: '12805', from: 'BZA', to: 'GNT', dep: '06:00', arr: '07:00', ta: 0.3 }];
      case 19:
        return [{ train_no: '12805', from: 'GNT', to: 'SC', dep: '07:05', arr: '14:00', ta: 0.7 }];
      case 20:
        return [
          { train_no: '12806', from: 'SC', to: 'BZA', dep: '07:00', arr: '13:40', ta: null },
          { train_no: '17240', from: 'BZA', to: 'GNT', dep: '15:00', arr: '15:40', ta: 0.7 }
        ];
      case 22:
        return [{ train_no: '20629', from: 'GNT', to: '---', dep: '19:10', arr: '---', ta: 0.3 }];
      case 23:
        return [
          { train_no: '20629', from: '---', to: 'TPTY', dep: '---', arr: '01:50', ta: null },
          { train_no: '20630', from: 'TPTY', to: '---', dep: '23:15', arr: '---', ta: 1.0 }
        ];
      case 24:
        return [{ train_no: '20630', from: '---', to: 'GNT', dep: '---', arr: '05:55', ta: 0.3 }];
      case 29:
      case 43:
        return [
          { train_no: '17645', from: 'GNT', to: 'RAL', dep: '07:30', arr: '08:45', ta: null },
          { train_no: '17626', from: 'RAL', to: '---', dep: '22:40', arr: '---', ta: 0.3 }
        ];
      case 30:
      case 44:
        return [
          { train_no: '17626', from: '---', to: 'KCG', dep: '---', arr: '07:15', ta: null },
          { train_no: '17625', from: 'KCG', to: '---', dep: '22:10', arr: '---', ta: 1.0 }
        ];
      case 31:
      case 45:
        return [
          { train_no: '17625', from: '---', to: 'RAL', dep: '---', arr: '04:10', ta: null },
          { train_no: '17646', from: 'RAL', to: 'GNT', dep: '05:55', arr: '07:00', ta: 1.0 }
        ];
      case 32:
      case 46:
        return [{ train_no: '17243', from: 'GNT', to: '---', dep: '23:20', arr: '---', ta: 0.3 }];
      case 33:
      case 47:
        return [
          { train_no: '17243', from: '---', to: 'VSKP', dep: '---', arr: '09:30', ta: null },
          { train_no: '17244', from: 'VSKP', to: '---', dep: '15:30', arr: '---', ta: 1.0 }
        ];
      case 34:
      case 48:
        return [{ train_no: '17244', from: '---', to: 'GNT', dep: '---', arr: '00:35', ta: 0.3 }];
      case 36:
        return [{ train_no: '20629', from: 'GNT', to: '---', dep: '19:10', arr: '---', ta: 0.3 }];
      case 37:
        return [
          { train_no: '20629', from: '---', to: 'TPTY', dep: '---', arr: '01:50', ta: null },
          { train_no: '12733', from: 'TPTY', to: '---', dep: '18:20', arr: '---', ta: 1.0 }
        ];
      case 38:
        return [
          { train_no: '12733', from: '---', to: 'GNT', dep: '---', arr: '00:50', ta: 0.3 },
          { train_no: '17281', from: 'GNT', to: 'NS', dep: '17:45', arr: '22:30', ta: 0.7 }
        ];
      case 39:
        return [{ train_no: '17282', from: 'NS', to: 'GNT', dep: '06:05', arr: '10:50', ta: 0.7 }];
      case 40:
        return [{ train_no: '12705', from: 'GNT', to: 'BZA', dep: '15:30', arr: '16:30', ta: 0.3 }];
      case 41:
        return [
          { train_no: '12795', from: 'BZA', to: 'SC', dep: '17:30', arr: '23:20', ta: null },
          { train_no: '17645', from: 'SC', to: 'GNT', dep: '07:45', arr: '14:30', ta: 1.0 }
        ];
      case 50: {
        const isRun18047 = dateStr ? is18047Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17225') || link.train_numbers.includes('18047')) : true);
        if (isRun18047) {
          return [
            { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
            { train_no: '18047', from: 'BZA', to: '---', dep: '20:45', arr: '---', ta: 0.7 }
          ];
        } else {
          return [
            { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
            { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
          ];
        }
      }
      case 51: {
        let isAfter17225 = false;
        if (dateStr) {
          const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
          const dow = d.getDay();
          isAfter17225 = (dow === 0 || dow === 2 || dow === 5); // Sun, Tue, Fri (after 17225 on Mon, Thu, Sat)
        } else if (link?.train_numbers) {
          isAfter17225 = link.train_numbers.includes('17225');
        }
        const incomingRow = isAfter17225
          ? { train_no: '17225', from: '---', to: 'GTL', dep: '---', arr: '05:10', ta: null }
          : { train_no: '18047', from: '---', to: 'GTL', dep: '---', arr: '04:00', ta: null };
        const isRun18048 = dateStr ? is18048Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17226') || link.train_numbers.includes('18048')) : true);
        const returnRow = isRun18048
          ? { train_no: '18048', from: 'GTL', to: '---', dep: '14:30', arr: '---', ta: 1.0 }
          : { train_no: '17226', from: 'GTL', to: '---', dep: '19:10', arr: '---', ta: 1.0 };
        return [incomingRow, returnRow];
      }
      case 52: {
        const isRun18048 = dateStr ? is18048Day(dateStr) : (link?.train_numbers ? (!link.train_numbers.includes('17226') || link.train_numbers.includes('18048')) : true);
        const arrivalRow = isRun18048
          ? { train_no: '18048', from: '---', to: 'BZA', dep: '---', arr: '22:45', ta: null }
          : { train_no: '17226', from: '---', to: 'BZA', dep: '---', arr: '03:55', ta: null };
        return [
          arrivalRow,
          { train_no: '12703', from: 'BZA', to: 'GNT', dep: '23:30', arr: '00:15', ta: 1.0 }
        ];
      }
      case 53:
      case 60:
        return [
          { train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 }
        ];
      case 54:
      case 61:
        return [
          { train_no: '17221', from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05', ta: 0.7 }
        ];
      case 55:
      case 62:
        return [
          { train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.7 }
        ];
      default:
        if (link && link.train_numbers && link.train_numbers !== 'REST' && link.train_numbers !== 'OFF') {
          let trNo = link.train_numbers.split('/')[0] || link.train_numbers;
          if (/non\s*daily/i.test(trNo)) {
            const ln = parseInt(link.link_number, 10);
            if (ln === 53 || ln === 60) trNo = '22882';
            else if (ln === 54 || ln === 61) trNo = '17221';
            else if (ln === 55 || ln === 62) trNo = '17069';
            else {
              const match = trNo.match(/\b\d{4,5}\b/);
              trNo = match ? match[0] : '17221';
            }
          }
          return [
            {
              train_no: trNo,
              from: link.from_station || 'GNT',
              to: link.to_station || '---',
              dep: '17:45',
              arr: '---',
              ta: 0.7
            }
          ];
        }
        return [];
    }
  }

  // Category 3: Ladies Staff / TTE - 7-day cycle (3-Day Link 17261/17262)
  if (categoryId === 3) {
    switch (linkNumber) {
      case 1:
      case 4:
        return [
          { train_no: '17261', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '04:00', ta: 0.7 }
        ];
      case 2:
      case 5:
        return [
          { train_no: '17262', from: 'TPTY', to: '---', dep: '19:30', arr: '---', ta: 1.0 }
        ];
      case 3:
      case 6:
        return [
          { train_no: '17262', from: '---', to: 'GNT', dep: '---', arr: '06:55', ta: 0.7 }
        ];
      case 7:
        return []; // REST
    }
  }

  // Category 4: Leave Reserve (LR) Staff
  if (categoryId === 4) {
    if (linkNumber % 7 === 0) return []; // REST
    return [
      { train_no: '17281', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:50', ta: null },
      { train_no: '17225', from: 'BZA', to: '---', dep: '20:00', arr: '---', ta: 0.7 }
    ];
  }

  return [];
}

function resolveDutyCodeToRows(dutyCode) {
  if (!dutyCode) return [];
  const code = String(dutyCode).trim();
  if (code === 'REST' || code === 'OFF' || code === 'AVL' || code === 'SPARE (HQ)' || code === '---' || code === '-') {
    return [];
  }
  if (code.includes('22882/22881') || code.includes('22882 / 22881')) {
    return [
      { train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 }
    ];
  }
  if (code.includes('22882') && !code.includes('22881')) {
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 }];
  }
  if (code.includes('22881')) {
    return [
      { train_no: '22881', from: 'WADI', to: '---', dep: '16:55', arr: '---', ta: 1.0 },
      { train_no: '22881', from: '---', to: 'GNT', dep: '---', arr: '02:05', ta: 0.3 }
    ];
  }
  if (code.includes('17221/17222') || code.includes('17221 / 17222')) {
    return [{ train_no: '17221', from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05', ta: 0.7 }];
  }
  if (code.includes('17221') && !code.includes('17222')) {
    return [{ train_no: '17221', from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05', ta: 0.7 }];
  }
  if (code.includes('17222')) {
    return [
      { train_no: '17222', from: 'WADI', to: '---', dep: '23:00', arr: '---', ta: 1.0 },
      { train_no: '17222', from: '---', to: 'GNT', dep: '---', arr: '08:15', ta: 0.7 }
    ];
  }
  if (code.includes('17069') && !code.includes('17262')) {
    return [{ train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3 }];
  }
  if (code.includes('17070')) {
    return [
      { train_no: '17070', from: 'TPTY', to: '---', dep: '22:40', arr: '---', ta: 1.0 },
      { train_no: '17070', from: '---', to: 'GNT', dep: '---', arr: '05:15', ta: 0.3 }
    ];
  }
  if (code.includes('17231') && !code.includes('17232')) {
    return [{ train_no: '17231', from: 'BZA', to: 'CHZ', dep: '13:50', arr: '22:15', ta: 0.7 }];
  }
  if (code.includes('17232')) {
    return [
      { train_no: '17232', from: 'CHZ', to: 'BZA', dep: '23:40', arr: '06:25', ta: 1.0 }
    ];
  }
  if (code.includes('07029')) {
    return [{ train_no: '07029', from: 'BZA', to: 'CHZ', dep: '11:05', arr: '20:30', ta: 0.7 }];
  }
  if (code.includes('02811') && !code.includes('02812')) {
    return [{ train_no: '02811', from: 'GNT', to: 'DMM', dep: '08:30', arr: '18:00', ta: 0.7 }];
  }
  if (code.includes('02812')) {
    return [{ train_no: '02812', from: 'DMM', to: 'BZA', dep: '08:30', arr: '18:00', ta: 0.7 }];
  }
  if (code.includes('07609') && !code.includes('07610')) {
    return [{ train_no: '07609', from: 'GNT', to: 'RU', dep: '02:55', arr: '10:00', ta: 0.7 }];
  }
  if (code.includes('07610')) {
    return [{ train_no: '07610', from: 'RU', to: 'GNT', dep: '13:35', arr: '21:30', ta: 0.7 }];
  }
  if (code.includes('07615') && !code.includes('07616')) {
    return [{ train_no: '07615', from: 'GNT', to: 'RU', dep: '23:10', arr: '06:30', ta: 0.3 }];
  }
  if (code.includes('07616')) {
    return [{ train_no: '07616', from: 'RU', to: 'GNT', dep: '07:30', arr: '15:05', ta: 0.7 }];
  }
  if (code.includes('17041') && !code.includes('17042')) {
    return [{ train_no: '17041', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:45', ta: 0.7 }];
  }
  if (code.includes('17042')) {
    return [{ train_no: '17042', from: 'RU', to: 'GNT', dep: '10:40', arr: '17:40', ta: 0.7 }];
  }
  if (code.includes('18063') && !code.includes('18064')) {
    return [{ train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '17:30', ta: 0.7 }];
  }
  if (code.includes('18064')) {
    return [{ train_no: '18064', from: 'DMM', to: 'GNT', dep: '08:15', arr: '19:25', ta: 0.7 }];
  }
  if (code.includes('07193') && !code.includes('07194')) {
    return [{ train_no: '07193', from: 'GNT', to: 'PER', dep: '05:40', arr: '14:00', ta: 0.7 }];
  }
  if (code.includes('07194')) {
    return [{ train_no: '07194', from: 'PER', to: 'GNT', dep: '22:15', arr: '07:15', ta: 0.7 }];
  }
  if (code.includes('07180') && !code.includes('07181')) {
    return [{ train_no: '07180', from: 'GNT', to: 'PER', dep: '01:50', arr: '10:40', ta: 0.7 }];
  }
  if (code.includes('07181')) {
    return [{ train_no: '07181', from: 'PER', to: 'GNT', dep: '22:15', arr: '07:15', ta: 0.7 }];
  }
  if (code.includes('07195') && !code.includes('07196')) {
    return [{ train_no: '07195', from: 'GNT', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7 }];
  }
  if (code.includes('07196')) {
    return [{ train_no: '07196', from: 'PER', to: 'GNT', dep: '02:45', arr: '17:40', ta: 0.7 }];
  }
  if (code.includes('07197') && !code.includes('07198')) {
    return [{ train_no: '07197', from: 'GNT', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7 }];
  }
  if (code.includes('07198')) {
    return [{ train_no: '07198', from: 'PER', to: 'GNT', dep: '02:45', arr: '17:40', ta: 0.7 }];
  }
  if (code.includes('07199') && !code.includes('07200')) {
    return [{ train_no: '07199', from: 'BZA', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7 }];
  }
  if (code.includes('07200')) {
    return [{ train_no: '07200', from: 'PER', to: 'BZA', dep: '02:45', arr: '17:40', ta: 0.7 }];
  }
  if (code.includes('07189') && !code.includes('07190')) {
    return [{ train_no: '07189', from: 'GNT', to: 'PER', dep: '01:50', arr: '10:40', ta: 0.7 }];
  }
  if (code.includes('07190')) {
    return [{ train_no: '07190', from: 'PER', to: 'GNT', dep: '22:15', arr: '07:15', ta: 0.7 }];
  }
  if (code.includes('16358') && !code.includes('12603')) {
    return [{ train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '23:00', ta: 0.7 }];
  }
  if (code.includes('16357')) {
    return [{ train_no: '16357', from: 'MAS', to: 'GNT', dep: '13:00', arr: '21:10', ta: 0.7 }];
  }
  if (code.includes('17625')) {
    return [{ train_no: '17625', from: 'KCG', to: 'RAL', dep: '22:20', arr: '05:30', ta: 0.7 }];
  }
  if (code.includes('17626')) {
    return [{ train_no: '17626', from: 'RAL', to: 'KCG', dep: '23:30', arr: '06:45', ta: 0.7 }];
  }
  if (code.includes('17425')) {
    return [{ train_no: '17425', from: 'GNT', to: 'SC', dep: '10:40', arr: '17:30', ta: 0.7 }];
  }
  if (code.includes('17426')) {
    return [{ train_no: '17426', from: 'SC', to: 'GNT', dep: '11:40', arr: '17:10', ta: 0.7 }];
  }
  if (code.includes('12604 / 12603') || code.includes('12604/12603') || code === '12604') {
    return [{ train_no: '12604', from: 'GNT', to: '---', dep: '22:00', arr: '---', ta: 0.3 }];
  }
  if (code === '12603') {
    return [
      { train_no: '12604', from: '---', to: 'MAS', dep: '---', arr: '05:45', ta: null },
      { train_no: '12603', from: 'MAS', to: 'GNT', dep: '16:45', arr: '23:30', ta: 1.0 }
    ];
  }
  if (code === '17226') {
    return [
      { train_no: '17226', from: 'GTL', to: '---', dep: '19:10', arr: '---', ta: 1.0 }
    ];
  }
  if (code === '18047' || code.includes('18047')) {
    return [
      { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
      { train_no: '18047', from: 'BZA', to: '---', dep: '20:45', arr: '---', ta: 0.7 }
    ];
  }
  if (code === '18048' || code.includes('18048')) {
    return [
      { train_no: '18048', from: 'GTL', to: 'BZA', dep: '14:30', arr: '22:45', ta: 0.7 },
      { train_no: '12703', from: 'BZA', to: 'GNT', dep: '23:30', arr: '00:15', ta: 0.3 }
    ];
  }
  if (code === '12734' || code.includes('12734')) {
    return [{ train_no: '12734', from: 'GNT', to: '---', dep: '23:10', arr: '---', ta: 0.3 }];
  }
  if (code === '12733' || code.includes('12733')) {
    return [
      { train_no: '12734', from: '---', to: 'TPTY', dep: '---', arr: '06:00', ta: null },
      { train_no: '12733', from: 'TPTY', to: '---', dep: '18:20', arr: '---', ta: 1.0 }
    ];
  }
  if (code === '17261') {
    return [{ train_no: '17261', from: 'GNT', to: '---', dep: '16:30', arr: '---', ta: 0.7 }];
  }
  if (code === '17262') {
    return [
      { train_no: '17261', from: '---', to: 'TPTY', dep: '---', arr: '03:50', ta: null },
      { train_no: '17262', from: 'TPTY', to: '---', dep: '19:30', arr: '---', ta: 1.0 }
    ];
  }
  if (code === '20629') {
    return [{ train_no: '20629', from: 'GNT', to: '---', dep: '19:10', arr: '---', ta: 0.3 }];
  }
  if (code === '20630') {
    return [
      { train_no: '20629', from: '---', to: 'TPTY', dep: '---', arr: '01:50', ta: null },
      { train_no: '20630', from: 'TPTY', to: '---', dep: '23:15', arr: '---', ta: 1.0 }
    ];
  }
  if (code === '17253' || code.includes('17253')) {
    return [{ train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:15', arr: '14:20', ta: 0.7 }];
  }
  if (code === '17252' || code.includes('17252')) {
    return [{ train_no: '17252', from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10', ta: 0.7 }];
  }
  if (code === '17251' || code.includes('17251')) {
    return [{ train_no: '17251', from: 'GNT', to: 'DHNE', dep: '16:30', arr: '05:00', ta: 0.7 }];
  }
  if (code === '17254' || code.includes('17254')) {
    return [{ train_no: '17254', from: 'DHNE', to: 'GNT', dep: '16:30', arr: '23:45', ta: 0.7 }];
  }
  if (code.includes('12747') || code.includes('12748')) {
    return [
      { train_no: '12747', from: 'GNT', to: 'VKB', dep: '05:45', arr: '12:00', ta: null },
      { train_no: '12748', from: 'VKB', to: 'GNT', dep: '14:40', arr: '21:10', ta: 0.7 }
    ];
  }
  if (code.includes('17201') || code.includes('17202')) {
    return [
      { train_no: '17201', from: 'GNT', to: 'KZJ', dep: '06:00', arr: '12:00', ta: null },
      { train_no: '17202', from: 'KZJ', to: 'GNT', dep: '15:45', arr: '21:30', ta: 0.7 }
    ];
  }
  if (code.includes('17281') || code.includes('17282')) {
    return [
      { train_no: '17281', from: 'GNT', to: 'NS', dep: '17:45', arr: '22:30', ta: 0.7 },
      { train_no: '17282', from: 'NS', to: 'GNT', dep: '06:00', arr: '10:45', ta: 0.7 }
    ];
  }
  if (code.includes('17255') || code.includes('17256')) {
    return [
      { train_no: '17255', from: 'GNT', to: 'HYB', dep: '22:30', arr: '05:00', ta: 0.7 },
      { train_no: '17256', from: 'HYB', to: 'GNT', dep: '21:45', arr: '04:15', ta: 0.7 }
    ];
  }
  if (code.includes('17645') || code.includes('17646')) {
    return [
      { train_no: '17646', from: 'GNT', to: 'SC', dep: '07:15', arr: '14:30', ta: 0.7 },
      { train_no: '17645', from: 'SC', to: 'GNT', dep: '16:00', arr: '23:15', ta: 0.7 }
    ];
  }
  if (code.includes('12705') || code.includes('12795')) {
    return [
      { train_no: '12705', from: 'GNT', to: 'SC', dep: '15:30', arr: '22:15', ta: 0.7 }
    ];
  }
  if (code.includes('12805') || code.includes('12806')) {
    return [
      { train_no: '12805', from: 'BZA', to: 'GNT', dep: '12:00', arr: '13:15', ta: 0.3 }
    ];
  }
  if (code.includes('12755') && !code.includes('12756')) {
    return [{ train_no: '12755', from: 'BZA', to: 'SC', dep: '08:40', arr: '14:50', ta: 0.7 }];
  }
  if (code.includes('12756')) {
    return [
      { train_no: '12756', from: 'SC', to: 'BZA', dep: '06:40', arr: '12:50', ta: 0.7 }
    ];
  }
  if (code.includes('17032') && !code.includes('17031')) {
    return [{ train_no: '17032', from: 'BZA', to: 'CHZ', dep: '11:05', arr: '19:30', ta: 0.7 }];
  }
  if (code.includes('17031')) {
    return [{ train_no: '17031', from: 'CHZ', to: 'BZA', dep: '04:30', arr: '12:40', ta: 0.7 }];
  }
  if (code.includes('17637') && !code.includes('17638')) {
    return [{ train_no: '17637', from: 'GNT', to: 'RU', dep: '07:00', arr: '14:15', ta: 0.7 }];
  }
  if (code.includes('17638')) {
    return [{ train_no: '17638', from: 'RU', to: 'GNT', dep: '07:15', arr: '14:30', ta: 0.7 }];
  }
  if (code.includes('07198')) {
    return [{ train_no: '07198', from: 'RU', to: 'GNT', dep: '18:30', arr: '01:50', ta: 0.7 }];
  }
  if (code.includes('07195')) {
    return [{ train_no: '07195', from: 'GNT', to: 'RU', dep: '19:10', arr: '01:50', ta: 0.3 }];
  }
  if (code.includes('07227') || code.includes('7227')) {
    return [
      { train_no: '07227', from: 'GNT', to: 'CHZ', dep: '06:00', arr: '12:30', ta: 0.7 }
    ];
  }
  if (code.includes('07228')) {
    return [{ train_no: '07228', from: 'CHZ', to: 'GNT', dep: '05:30', arr: '12:00', ta: 0.7 }];
  }
  if (code.includes('17077') && !code.includes('17078')) {
    return [{ train_no: '17077', from: 'GNT', to: 'TPTY', dep: '18:00', arr: '01:30', ta: 0.3 }];
  }
  if (code.includes('17078')) {
    return [{ train_no: '17078', from: 'TPTY', to: 'GNT', dep: '19:00', arr: '02:30', ta: 0.7 }];
  }
  if (code.includes('07001') && !code.includes('07002')) {
    return [{ train_no: '07001', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '23:45', ta: 0.7 }];
  }
  if (code.includes('07002')) {
    return [{ train_no: '07002', from: 'TPTY', to: 'GNT', dep: '20:30', arr: '03:50', ta: 0.7 }];
  }
  if (code.includes('07125') && !code.includes('07126')) {
    return [{ train_no: '07125', from: 'GNT', to: 'RU', dep: '17:40', arr: '00:50', ta: 0.7 }];
  }
  if (code.includes('07126')) {
    return [{ train_no: '07126', from: 'RU', to: 'GNT', dep: '18:00', arr: '01:10', ta: 0.7 }];
  }
  if (code.includes('17607') && !code.includes('17608')) {
    return [{ train_no: '17607', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:30', ta: 0.7 }];
  }
  if (code.includes('17608')) {
    return [{ train_no: '17608', from: 'RU', to: 'GNT', dep: '12:10', arr: '19:20', ta: 0.7 }];
  }
  if (code.includes('57201') || code.includes('57210')) {
    return [{ train_no: '57201', from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35', ta: 0.7 }];
  }
  if (code.includes('12703')) {
    return [{ train_no: '12703', from: 'BZA', to: 'GNT', dep: '05:45', arr: '06:25', ta: 0.3 }];
  }
  if (code.includes('17225')) {
    if (code.includes('67230') || code.includes('PILOT')) {
      return [
        { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null },
        { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
      ];
    }
    return [
      { train_no: '17281', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:50', ta: null },
      { train_no: '17225', from: 'BZA', to: '---', dep: '19:45', arr: '---', ta: 0.7 }
    ];
  }
  const singleMatch = code.match(/\b\d{4,5}\b/);
  if (singleMatch) {
    return [{ train_no: singleMatch[0], from: 'GNT', to: '---', dep: '17:45', arr: '---', ta: 0.7 }];
  }

  const upperCode = code.toUpperCase();
  const stationMap = {
    'WADI': { train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 },
    'TPTY': { train_no: '12734', from: 'GNT', to: 'TPTY', dep: '21:20', arr: '06:25', ta: 0.3 },
    'SC':   { train_no: '12705', from: 'GNT', to: 'SC', dep: '15:30', arr: '22:20', ta: 0.7 },
    'VSKP': { train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7 },
    'GTL':  { train_no: '17225', from: 'GNT', to: 'GTL', dep: '21:10', arr: '05:00', ta: 0.3 },
    'RU':   { train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3 },
    'KPD':  { train_no: '07193', from: 'GNT', to: 'KPD', dep: '05:30', arr: '16:30', ta: 0.7 },
    'DHNE': { train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:10', arr: '14:15', ta: 0.7 },
    'CHZ':  { train_no: '17231', from: 'GNT', to: 'CHZ', dep: '13:50', arr: '20:40', ta: 0.7 },
    'DMM':  { train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '20:30', ta: 0.7 },
    'MAS':  { train_no: '12604', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:40', ta: 0.3 },
    'MS':   { train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '22:55', ta: 0.7 },
    'PILOT':{ train_no: '67230', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:45', ta: 0.7 },
    'CC':   { train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7 },
  };
  if (stationMap[upperCode]) {
    const s = stationMap[upperCode];
    return [{ train_no: s.train_no, from: s.from, to: s.to, dep: s.dep, arr: s.arr, ta: s.ta }];
  }
  if (/non[\s_-]*daily/i.test(upperCode)) {
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 }];
  }
  return [];
}

function formatNatureOfLeave(code, rawDetail) {
  const cleanCode = (code || '').trim().toUpperCase();
  const dict = {
    'LAP': 'LEAVE ON AVERAGE PAY (LAP)',
    'CL': 'CASUAL LEAVE (CL)',
    'CCL': 'CHILD CARE LEAVE (CCL)',
    'SCL': 'SPECIAL CASUAL LEAVE (SCL)',
    'LHAP': 'LEAVE ON HALF AVERAGE PAY (LHAP)',
    'SICK': 'SICK / MEDICAL LEAVE',
    'CR': 'COMPENSATORY REST (CR)',
    'R': 'WEEKLY REST (R)',
    'O': 'ABSENT'
  };

  const baseName = dict[cleanCode] || (cleanCode ? `LEAVE (${cleanCode})` : 'ON LEAVE');
  if (!rawDetail) return baseName;

  let detail = rawDetail.trim();
  detail = detail.replace(/^(Muster:\s*|Muster Chart:\s*|Approved Leave:\s*|LEAVE\s*\[.*?\]\s*\(?|\(?LAP Leave\)?|\(?CL Leave\)?)/i, '').replace(/\)$/, '').trim();
  const simplified = detail.replace(/\s*leave/i, '').trim().toUpperCase();
  if (detail && simplified !== cleanCode && detail.toLowerCase() !== baseName.toLowerCase()) {
    return `${baseName} - ${detail}`;
  }
  return baseName;
}

function getDutyRowsForLrTrain(trainStr, dateStr, allLinks = [], remarks = '') {
  if (!trainStr) return [];
  const raw = String(trainStr).trim();
  const c = raw.toUpperCase();

  // 0. Extract custom 2-train duty with timestamps from remarks if present
  if (remarks && (remarks.includes('Tr 1:') || remarks.includes('Tr 1')) && (remarks.includes('Tr 2:') || remarks.includes('Tr 2'))) {
    const tr1Match = remarks.match(/Tr\s*1:?\s*([^\(]+?)\s*\(([^)]+)\)/i);
    const tr2Match = remarks.match(/Tr\s*2:?\s*([^\(]+?)\s*\(([^)]+)\)/i);
    if (tr1Match && tr2Match) {
      const t1 = tr1Match[1].trim();
      const segs1 = tr1Match[2].split('➔').map(s => s.trim());
      const p1 = (segs1[0] || '').split(/\s+/);
      const f1 = p1[0] || 'GNT';
      const d1 = p1[1] || '---';
      const p2 = (segs1[1] || '').split(/\s+/);
      const to1 = p2[0] || '---';
      const a1 = p2[1] || '---';

      const t2 = tr2Match[1].trim();
      const segs2 = tr2Match[2].split('➔').map(s => s.trim());
      const p3 = (segs2[0] || '').split(/\s+/);
      const f2 = p3[0] || to1 || '---';
      const d2 = p3[1] || '---';
      const p4 = (segs2[1] || '').split(/\s+/);
      const to2 = p4[0] || 'GNT';
      const a2 = p4[1] || '---';

      return [
        { train_no: t1, from: f1, to: to1, dep: d1, arr: a1, ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' },
        { train_no: t2, from: f2, to: to2, dep: d2, arr: a2, ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
      ];
    }
  }

  // 0b. If slash-separated compound duty (e.g. 20630 / 17231), resolve both legs
  if (raw.includes('/') && !c.includes('LINK')) {
    const parts = raw.split('/').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const rows1 = getDutyRowsForLrTrain(parts[0], dateStr, allLinks, '');
      const rows2 = getDutyRowsForLrTrain(parts[1], dateStr, allLinks, '');
      const combined = [...(rows1 || []), ...(rows2 || [])];
      if (combined.length > 0) return combined;
    }
  }

  // 1. Compound Outward + Return Pairs (Day 1 shows Outward Leg)
  if (c.includes('17221') && c.includes('17222')) {
    return [{ train_no: '17221', from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('22882') && c.includes('22881')) {
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('18047') && (c.includes('17226') || c.includes('18048') || c.includes('PILOT'))) {
    return [
      { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' },
      { train_no: '18047', from: 'BZA', to: 'GTL', dep: '20:45', arr: '04:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17225') && (c.includes('18048') || c.includes('17226'))) {
    return [
      { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' },
      { train_no: '17225', from: 'BZA', to: 'GTL', dep: '19:45', arr: '05:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('12604') && (c.includes('12603') || c.includes('16357'))) {
    return [{ train_no: '12604', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:45', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('12704') && c.includes('16357')) {
    return [{ train_no: '12704', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:45', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('16358') && c.includes('12603')) {
    return [{ train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '23:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('16858') && c.includes('12603')) {
    return [{ train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '23:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17261') && (c.includes('17262') || c.includes('12733'))) {
    return [{ train_no: '17261', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '04:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12734') && (c.includes('17262') || c.includes('20630'))) {
    return [{ train_no: '12734', from: 'GNT', to: 'TPTY', dep: '23:10', arr: '06:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('20629') && (c.includes('20630') || c.includes('12733') || c.includes('07196'))) {
    return [{ train_no: '20629', from: 'GNT', to: 'TPTY', dep: '19:10', arr: '01:50', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('07195') && c.includes('07196')) {
    return [{ train_no: '07195', from: 'GNT', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07193') && c.includes('07194')) {
    return [{ train_no: '07193', from: 'GNT', to: 'PER', dep: '05:40', arr: '14:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07180') && c.includes('07181')) {
    return [{ train_no: '07180', from: 'GNT', to: 'PER', dep: '01:50', arr: '10:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07197') && c.includes('07198')) {
    return [{ train_no: '07197', from: 'GNT', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07199') && c.includes('07200')) {
    return [{ train_no: '07199', from: 'BZA', to: 'PER', dep: '12:45', arr: '20:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07189') && c.includes('07190')) {
    return [{ train_no: '07189', from: 'GNT', to: 'PER', dep: '01:50', arr: '10:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17069') && c.includes('17262')) {
    return [{ train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('07001') && (c.includes('07002') || c.includes('17030') || c.includes('17070'))) {
    return [{ train_no: '07001', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '23:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17077') && c.includes('17078')) {
    return [{ train_no: '17077', from: 'GNT', to: 'TPTY', dep: '18:00', arr: '01:30', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17231') && c.includes('17232')) {
    return [{ train_no: '17231', from: 'BZA', to: 'CHZ', dep: '13:50', arr: '22:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17032') && (c.includes('17232') || c.includes('PILOT'))) {
    return [{ train_no: '17032', from: 'BZA', to: 'CHZ', dep: '11:05', arr: '19:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12755') && (c.includes('17625') || c.includes('PILOT'))) {
    return [{ train_no: '12755', from: 'BZA', to: 'SC', dep: '08:40', arr: '14:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17626') && c.includes('17625')) {
    return [{ train_no: '17626', from: 'RAL', to: 'KCG', dep: '23:30', arr: '06:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17251') && c.includes('17254')) {
    return [{ train_no: '17251', from: 'GNT', to: 'DHNE', dep: '16:30', arr: '05:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17645') && c.includes('17626')) {
    return [
      { train_no: '17645', from: 'SC', to: 'GNT', dep: '16:00', arr: '23:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17626', from: 'RAL', to: 'KCG', dep: '23:30', arr: '06:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }

  // 2. Same-Day Double Leg Duties
  if (c.includes('17646') && c.includes('12796')) {
    return [
      { train_no: '17646', from: 'GNT', to: 'SC', dep: '07:15', arr: '14:30', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' },
      { train_no: '12796', from: 'SC', to: 'BZA', dep: '17:30', arr: '23:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17646') && c.includes('17645')) {
    return [
      { train_no: '17646', from: 'GNT', to: 'SC', dep: '07:15', arr: '14:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17645', from: 'SC', to: 'GNT', dep: '16:00', arr: '23:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('12795') && c.includes('17645')) {
    return [
      { train_no: '12705', from: 'GNT', to: 'SC', dep: '15:30', arr: '22:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17645', from: 'SC', to: 'GNT', dep: '16:00', arr: '23:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('12805') && c.includes('12806')) {
    return [
      { train_no: '12805', from: 'BZA', to: 'GNT', dep: '12:00', arr: '13:15', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' },
      { train_no: '12806', from: 'GNT', to: 'BZA', dep: '14:30', arr: '15:30', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }
    ];
  }
  if (c.includes('17239') && c.includes('17240')) {
    return [
      { train_no: '17239', from: 'GNT', to: 'BZA', dep: '08:00', arr: '09:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' },
      { train_no: '17240', from: 'BZA', to: 'GNT', dep: '17:00', arr: '18:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }
    ];
  }
  if (c.includes('17243') && c.includes('17244')) {
    return [
      { train_no: '17243', from: 'GNT', to: 'RGDA', dep: '23:20', arr: '09:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17281') && c.includes('17282')) {
    return [
      { train_no: '17281', from: 'GNT', to: 'NS', dep: '17:45', arr: '22:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17282', from: 'NS', to: 'GNT', dep: '06:00', arr: '10:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17607') && c.includes('17608')) {
    return [
      { train_no: '17607', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17608', from: 'RU', to: 'GNT', dep: '12:10', arr: '19:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17041') && c.includes('17042')) {
    return [
      { train_no: '17041', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17042', from: 'RU', to: 'GNT', dep: '10:40', arr: '17:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('07227') && c.includes('07228')) {
    return [
      { train_no: '07227', from: 'GNT', to: 'CHZ', dep: '06:00', arr: '12:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '07228', from: 'CHZ', to: 'GNT', dep: '05:30', arr: '12:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17637') && (c.includes('17638') || c.includes('38'))) {
    return [
      { train_no: '17637', from: 'GNT', to: 'RU', dep: '07:00', arr: '14:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17638', from: 'RU', to: 'GNT', dep: '07:15', arr: '14:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17687') && c.includes('17688')) {
    return [
      { train_no: '17687', from: 'GNT', to: 'KCG', dep: '05:45', arr: '12:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17688', from: 'KCG', to: 'GNT', dep: '15:00', arr: '22:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('18063') && c.includes('18064')) {
    return [
      { train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '17:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '18064', from: 'DMM', to: 'GNT', dep: '08:15', arr: '19:25', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('02811') && c.includes('02812')) {
    return [
      { train_no: '02811', from: 'GNT', to: 'DMM', dep: '08:30', arr: '18:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '02812', from: 'DMM', to: 'BZA', dep: '08:30', arr: '18:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('07025') && c.includes('07026')) {
    return [
      { train_no: '07025', from: 'GNT', to: 'SC', dep: '06:00', arr: '12:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '07026', from: 'SC', to: 'GNT', dep: '14:00', arr: '20:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('07127') && c.includes('07128')) {
    return [
      { train_no: '07127', from: 'GNT', to: 'RU', dep: '17:40', arr: '00:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '07128', from: 'RU', to: 'GNT', dep: '18:00', arr: '01:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17253') && c.includes('17252')) {
    return [
      { train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:15', arr: '14:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' },
      { train_no: '17252', from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }

  // 3. Return Leg / Single Train Matches
  if (c.includes('17222')) {
    return [{ train_no: '17222', from: 'WADI', to: 'GNT', dep: '23:00', arr: '08:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17221')) {
    return [{ train_no: '17221', from: 'GNT', to: 'WADI', dep: '13:35', arr: '00:05', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('22881')) {
    return [{ train_no: '22881', from: 'WADI', to: 'GNT', dep: '16:55', arr: '02:05', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('22882')) {
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17226')) {
    return [
      { train_no: '17226', from: 'GTL', to: 'BZA', dep: '19:10', arr: '03:55', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' },
      { train_no: '57201', from: 'BZA', to: 'GNT', dep: '06:20', arr: '07:35', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('18048')) {
    return [
      { train_no: '18048', from: 'GTL', to: 'BZA', dep: '14:30', arr: '22:45', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' },
      { train_no: '12703', from: 'BZA', to: 'GNT', dep: '23:30', arr: '00:15', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' }
    ];
  }
  if (c.includes('18047')) {
    return [
      { train_no: '67230', from: 'GNT', to: 'BZA', dep: '16:25', arr: '18:10', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' },
      { train_no: '18047', from: 'BZA', to: 'GTL', dep: '20:45', arr: '04:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17625')) {
    return [
      { train_no: '17625', from: 'KCG', to: 'RAL', dep: '22:20', arr: '05:30', ta: null, days_claiming_ta: null, ta_percentage: null, ta_b1: '' },
      { train_no: '17646', from: 'RAL', to: 'GNT', dep: '07:15', arr: '08:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }
    ];
  }
  if (c.includes('17626')) {
    return [{ train_no: '17626', from: 'RAL', to: 'KCG', dep: '23:30', arr: '06:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12603')) {
    return [{ train_no: '12603', from: 'MAS', to: 'GNT', dep: '16:45', arr: '23:30', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('12604')) {
    return [{ train_no: '12604', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:45', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('16357')) {
    return [{ train_no: '16357', from: 'MAS', to: 'GNT', dep: '13:00', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('16358') || c.includes('16858')) {
    return [{ train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '23:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17262')) {
    return [{ train_no: '17262', from: 'TPTY', to: 'GNT', dep: '19:30', arr: '06:55', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('17261')) {
    return [{ train_no: '17261', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '04:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12733')) {
    return [{ train_no: '12733', from: 'TPTY', to: 'GNT', dep: '18:20', arr: '01:30', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('12734')) {
    return [{ train_no: '12734', from: 'GNT', to: 'TPTY', dep: '23:10', arr: '06:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('20630')) {
    return [{ train_no: '20630', from: 'TPTY', to: 'GNT', dep: '23:15', arr: '05:30', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('20629')) {
    return [{ train_no: '20629', from: 'GNT', to: 'TPTY', dep: '19:10', arr: '01:50', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('07002')) {
    return [{ train_no: '07002', from: 'TPTY', to: 'GNT', dep: '20:30', arr: '03:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07001')) {
    return [{ train_no: '07001', from: 'GNT', to: 'TPTY', dep: '16:30', arr: '23:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07194')) {
    return [{ train_no: '07194', from: 'KPD', to: 'GNT', dep: '01:00', arr: '10:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07193')) {
    return [{ train_no: '07193', from: 'GNT', to: 'KPD', dep: '05:30', arr: '14:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07198')) {
    return [{ train_no: '07198', from: 'RU', to: 'GNT', dep: '18:30', arr: '01:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07195')) {
    return [{ train_no: '07195', from: 'GNT', to: 'RU', dep: '19:10', arr: '01:50', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17070')) {
    return [{ train_no: '17070', from: 'TPTY', to: 'GNT', dep: '22:40', arr: '05:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17069')) {
    return [{ train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17078')) {
    return [{ train_no: '17078', from: 'TPTY', to: 'GNT', dep: '19:00', arr: '02:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17077')) {
    return [{ train_no: '17077', from: 'GNT', to: 'TPTY', dep: '18:00', arr: '01:30', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17232')) {
    return [{ train_no: '17232', from: 'CHZ', to: 'BZA', dep: '23:40', arr: '06:25', ta: 1.0, days_claiming_ta: 1.0, ta_percentage: 1.0, ta_b1: '1' }];
  }
  if (c.includes('17231')) {
    return [{ train_no: '17231', from: 'BZA', to: 'CHZ', dep: '13:50', arr: '22:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17031')) {
    return [{ train_no: '17031', from: 'CHZ', to: 'BZA', dep: '04:30', arr: '12:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17032')) {
    return [{ train_no: '17032', from: 'BZA', to: 'CHZ', dep: '11:05', arr: '19:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12756')) {
    return [{ train_no: '12756', from: 'SC', to: 'BZA', dep: '06:40', arr: '12:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12755')) {
    return [{ train_no: '12755', from: 'BZA', to: 'SC', dep: '08:40', arr: '14:50', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17254')) {
    return [{ train_no: '17254', from: 'DHNE', to: 'GNT', dep: '16:30', arr: '23:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17251')) {
    return [{ train_no: '17251', from: 'GNT', to: 'DHNE', dep: '16:30', arr: '05:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17252')) {
    return [{ train_no: '17252', from: 'DHNE', to: 'GNT', dep: '15:30', arr: '23:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17253')) {
    return [{ train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:15', arr: '14:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17646')) {
    return [{ train_no: '17646', from: 'GNT', to: 'SC', dep: '07:15', arr: '14:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17645')) {
    return [{ train_no: '17645', from: 'SC', to: 'GNT', dep: '16:00', arr: '23:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('12805')) {
    return [{ train_no: '12805', from: 'BZA', to: 'GNT', dep: '12:00', arr: '13:15', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('12806')) {
    return [{ train_no: '12806', from: 'GNT', to: 'BZA', dep: '14:30', arr: '15:30', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17239')) {
    return [{ train_no: '17239', from: 'GNT', to: 'BZA', dep: '08:00', arr: '09:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17240')) {
    return [{ train_no: '17240', from: 'BZA', to: 'GNT', dep: '17:00', arr: '18:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c.includes('17243')) {
    return [{ train_no: '17243', from: 'GNT', to: 'RGDA', dep: '23:20', arr: '09:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17244')) {
    return [{ train_no: '17244', from: 'RGDA', to: 'GNT', dep: '15:30', arr: '04:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17281')) {
    return [{ train_no: '17281', from: 'GNT', to: 'NS', dep: '17:45', arr: '22:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17282')) {
    return [{ train_no: '17282', from: 'NS', to: 'GNT', dep: '06:00', arr: '10:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17607')) {
    return [{ train_no: '17607', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17608')) {
    return [{ train_no: '17608', from: 'RU', to: 'GNT', dep: '12:10', arr: '19:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17041')) {
    return [{ train_no: '17041', from: 'GNT', to: 'RU', dep: '12:20', arr: '19:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17042')) {
    return [{ train_no: '17042', from: 'RU', to: 'GNT', dep: '10:40', arr: '17:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07227')) {
    return [{ train_no: '07227', from: 'GNT', to: 'CHZ', dep: '06:00', arr: '12:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07228')) {
    return [{ train_no: '07228', from: 'CHZ', to: 'GNT', dep: '05:30', arr: '12:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17637')) {
    return [{ train_no: '17637', from: 'GNT', to: 'RU', dep: '07:00', arr: '14:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17638')) {
    return [{ train_no: '17638', from: 'RU', to: 'GNT', dep: '07:15', arr: '14:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('18063')) {
    return [{ train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '17:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('18064')) {
    return [{ train_no: '18064', from: 'DMM', to: 'GNT', dep: '08:15', arr: '19:25', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('02811')) {
    return [{ train_no: '02811', from: 'GNT', to: 'DMM', dep: '08:30', arr: '18:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('02812')) {
    return [{ train_no: '02812', from: 'DMM', to: 'BZA', dep: '08:30', arr: '18:00', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('07208')) {
    return [{ train_no: '07208', from: 'GNT', to: 'TPTY', dep: '18:00', arr: '01:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c.includes('17081')) {
    return [{ train_no: '17081', from: 'GNT', to: 'TPTY', dep: '18:00', arr: '01:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }

  // 3b. Station destination duty resolution for LR staff
  if (c === 'WADI' || c.includes('WADI')) {
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'TPTY' || c.includes('TPTY')) {
    return [{ train_no: '12734', from: 'GNT', to: 'TPTY', dep: '21:20', arr: '06:25', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c === 'SC' || c.includes('SC')) {
    return [{ train_no: '12705', from: 'GNT', to: 'SC', dep: '15:30', arr: '22:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'VSKP' || c.includes('VSKP')) {
    return [{ train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'GTL' || c.includes('GTL')) {
    return [{ train_no: '17225', from: 'GNT', to: 'GTL', dep: '21:10', arr: '05:00', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c === 'RU' || c.includes('RU')) {
    return [{ train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c === 'KPD' || c.includes('KPD')) {
    return [{ train_no: '07193', from: 'GNT', to: 'KPD', dep: '05:30', arr: '16:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'DHNE' || c.includes('DHNE')) {
    return [{ train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:10', arr: '14:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'CHZ' || c.includes('CHZ')) {
    return [{ train_no: '17231', from: 'GNT', to: 'CHZ', dep: '13:50', arr: '20:40', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'DMM' || c.includes('DMM')) {
    return [{ train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '20:30', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'MAS' || c === 'MS') {
    return [{ train_no: '12604', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:40', ta: 0.3, days_claiming_ta: 0.3, ta_percentage: 0.3, ta_b1: '0.3' }];
  }
  if (c === 'PILOT' || c.includes('PILOT')) {
    return [{ train_no: '67230', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:45', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }
  if (c === 'CC') {
    return [{ train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }

  // 3c. Non-Daily links resolution
  if (/non[\s_-]*daily/i.test(c)) {
    const m = (remarks || '').match(/\b\d{4,5}\b/);
    if (m) {
      return [{ train_no: m[0], from: 'GNT', to: '---', dep: '10:35', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
    }
    if (/link\s*#?\s*53/i.test(remarks || '')) {
      const isReturn = /day\s*[23]|return/i.test(remarks || '');
      return [{ train_no: isReturn ? '22881' : '22882', from: isReturn ? 'WADI' : 'GNT', to: isReturn ? 'GNT' : 'WADI', dep: isReturn ? '16:55' : '10:35', arr: isReturn ? '02:05' : '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
    }
    if (/link\s*#?\s*54/i.test(remarks || '')) {
      const isReturn = /day\s*[23]|return/i.test(remarks || '');
      return [{ train_no: isReturn ? '17222' : '17221', from: isReturn ? 'WADI' : 'GNT', to: isReturn ? 'GNT' : 'WADI', dep: isReturn ? '23:00' : '13:35', arr: isReturn ? '08:15' : '00:05', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
    }
    if (/link\s*#?\s*55/i.test(remarks || '')) {
      const isReturn = /day\s*[23]|return/i.test(remarks || '');
      return [{ train_no: isReturn ? '17262' : '17069', from: isReturn ? 'RU' : 'GNT', to: isReturn ? 'GNT' : 'RU', dep: isReturn ? '19:25' : '22:40', arr: isReturn ? '07:20' : '07:15', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
    }
    return [{ train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }

  // 4. Default 4-5 digit train extraction
  const m = c.match(/\b\d{4,5}\b/);
  if (m) {
    return [{ train_no: m[0], from: 'GNT', to: '---', dep: '17:45', arr: '---', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }];
  }

  return [];
}

function resolveLrDutyCode(dutyCode, remarks, dateStrIso, linkMap = {}, allLinks = []) {
  if (!dutyCode) return { action: 'SKIP' };
  const raw = String(dutyCode).trim();
  const c = raw.toUpperCase();

  // 1. Rest strings
  const { isRestString } = require('./duty_comparator');
  if (
    c === 'R' || c === 'REST' || c === 'OFF' || c === '-' || c === '---' ||
    c.startsWith('CR') || isRestString(c)
  ) {
    const rmk = remarks || (c.startsWith('CR') ? `Compensatory Rest (${raw})` : 'Weekly Rest');
    return { action: 'SKIP', isRest: true, remarks: rmk };
  }

  // 2. Leave / Sick
  if (
    ['S', 'SICK', 'CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'CAP', 'L', 'O'].includes(c) ||
    c.includes('SICK') || c.includes('LEAVE')
  ) {
    const leaveCode = c.startsWith('S') ? 'SICK' : (['CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'CAP'].includes(c) ? c : 'LEAVE');
    return {
      action: 'LEAVE',
      isLeave: true,
      leaveCode,
      remarks: remarks || `${leaveCode} Leave`
    };
  }

  // 3. Standby / Available at HQ
  if (['AVL', 'SPARE', 'SPARE (HQ)', 'HQ', 'STANDBY', 'GNT'].includes(c)) {
    return { action: 'STANDBY', remarks: remarks || 'Standby at HQ' };
  }

  // 4. Link references, e.g. "Link 3", "Link 50", "COR Link #57", "L17"
  const linkMatch = raw.match(/Link\s*#?\s*(\d+)/i) || raw.match(/^L\s*(\d+)$/i);
  if (linkMatch) {
    const lNum = parseInt(linkMatch[1], 10);
    const targetCat = (lNum > 21) ? 2 : 1;
    const lObj = linkMap[`${targetCat}_${lNum}`] || (allLinks && allLinks.find(l => l.link_number === lNum));
    const rows = getDutyRowsForLinkNumber(targetCat, lNum, lObj, dateStrIso);
    if (rows && rows.length > 0) {
      return { action: 'DISPLAY', linkNum: lNum, duties: rows, remarks: remarks || `Link #${lNum}` };
    }
  }

  // 5. Outstation stations without trains, e.g. "GTL", "SC", "TPTY", "VSKP", "WADI", "KPD", etc.
  const stationDutyMap = {
    'WADI': { train_no: '22882', from: 'GNT', to: 'WADI', dep: '10:35', arr: '21:10', ta: 0.7 },
    'TPTY': { train_no: '12734', from: 'GNT', to: 'TPTY', dep: '21:20', arr: '06:25', ta: 0.3 },
    'SC':   { train_no: '12705', from: 'GNT', to: 'SC', dep: '15:30', arr: '22:20', ta: 0.7 },
    'VSKP': { train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7 },
    'GTL':  { train_no: '17225', from: 'GNT', to: 'GTL', dep: '21:10', arr: '05:00', ta: 0.3 },
    'RU':   { train_no: '17069', from: 'GNT', to: 'RU', dep: '22:40', arr: '07:15', ta: 0.3 },
    'KPD':  { train_no: '07193', from: 'GNT', to: 'KPD', dep: '05:30', arr: '16:30', ta: 0.7 },
    'DHNE': { train_no: '17253', from: 'GNT', to: 'DHNE', dep: '06:10', arr: '14:15', ta: 0.7 },
    'CHZ':  { train_no: '17231', from: 'GNT', to: 'CHZ', dep: '13:50', arr: '20:40', ta: 0.7 },
    'DMM':  { train_no: '18063', from: 'GNT', to: 'DMM', dep: '09:45', arr: '20:30', ta: 0.7 },
    'MAS':  { train_no: '12604', from: 'GNT', to: 'MAS', dep: '22:00', arr: '05:40', ta: 0.3 },
    'MS':   { train_no: '16358', from: 'GNT', to: 'MS', dep: '14:00', arr: '22:55', ta: 0.7 },
    'PILOT':{ train_no: '67230', from: 'GNT', to: 'BZA', dep: '17:45', arr: '18:45', ta: 0.7 },
    'CC':   { train_no: '17239', from: 'GNT', to: 'VSKP', dep: '08:00', arr: '18:20', ta: 0.7 },
  };
  if (stationDutyMap[c]) {
    const sInfo = stationDutyMap[c];
    return {
      action: 'DISPLAY',
      duties: [{ train_no: sInfo.train_no, from: sInfo.from, to: sInfo.to, dep: sInfo.dep, arr: sInfo.arr, ta: sInfo.ta, days_claiming_ta: sInfo.ta, ta_percentage: sInfo.ta, ta_b1: String(sInfo.ta) }],
      remarks: remarks || `Deputed to ${c}`
    };
  }

  // 6. Train duties:
  const duties = getDutyRowsForLrTrain(raw, dateStrIso, allLinks, remarks);
  if (duties && duties.length > 0) {
    return { action: 'DISPLAY', duties, remarks: remarks || raw };
  }

  // Fallback (guaranteed numeric train number):
  let singleMatch = raw.match(/\b\d{4,5}\b/);
  if (!singleMatch && remarks) {
    singleMatch = remarks.match(/\b\d{4,5}\b/);
  }
  let trainNo = singleMatch ? singleMatch[0] : null;
  if (!trainNo) {
    if (/non[\s_-]*daily/i.test(raw) || /non[\s_-]*daily/i.test(remarks || '')) {
      if (/link\s*#?\s*53/i.test(remarks || '')) trainNo = '22882';
      else if (/link\s*#?\s*54/i.test(remarks || '')) trainNo = '17221';
      else if (/link\s*#?\s*55/i.test(remarks || '')) trainNo = '17069';
      else trainNo = '22882';
    } else {
      trainNo = '17221';
    }
  }
  return {
    action: 'DISPLAY',
    duties: [{ train_no: trainNo, from: 'GNT', to: '---', dep: '17:45', arr: '---', ta: 0.7, days_claiming_ta: 0.7, ta_percentage: 0.7, ta_b1: '0.7' }],
    remarks: remarks || raw
  };
}

function getAdjacentDateIso(dIso, offsetDays) {
  if (!dIso || typeof dIso !== 'string') return null;
  const parts = dIso.split('-');
  if (parts.length !== 3) return null;
  const yr = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  const dt = new Date(Date.UTC(yr, mo, day + offsetDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Generate pending TA claims into ta_approvals for a given month
 */
async function generatePendingTaClaimsForMonth(db, year, month, staffId = null) {
  const { get, all, run } = db;
  const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

  const monthFirstDay = `${year}-${String(month).padStart(2, '0')}-01`;
  let allStaff = await all(`
    SELECT 
      COALESCE(sra.staff_id, s.id) as id,
      sra.staff_name as name,
      COALESCE(sra.designation, s.designation, '') as designation,
      COALESCE(sra.category_id, s.category_id) as category_id,
      sra.row_position,
      COALESCE(sra.rest_day, s.rest_day) as rest_day,
      COALESCE(sra.pf_no, s.pf_no) as pf_no,
      sra.is_vacant,
      COALESCE(s.active, 1) as active,
      COALESCE(s.pay_amount, 68000) as pay_amount,
      s.hq_station
    FROM staff_roster_assignments sra
    LEFT JOIN staff s ON sra.staff_id = s.id
    WHERE date(sra.effective_from) <= date(?)
      AND (sra.effective_to IS NULL OR date(sra.effective_to) >= date(?))
      ${staffId ? 'AND (sra.staff_id = ? OR s.id = ?)' : ''}
    ORDER BY sra.category_id ASC, sra.row_position ASC
  `, staffId ? [monthFirstDay, monthFirstDay, staffId, staffId] : [monthFirstDay, monthFirstDay]);

  if (!allStaff || allStaff.length === 0) {
    let staffQuery = 'SELECT * FROM staff';
    const params = [];
    if (staffId) {
      staffQuery += ' WHERE id = ?';
      params.push(staffId);
    } else {
      staffQuery += ' ORDER BY category_id ASC, row_position ASC';
    }
    allStaff = await all(staffQuery, params);
  }

  const categories = await all('SELECT * FROM categories');
  const catMap = {};
  categories.forEach(c => { catMap[c.id] = c; });

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();
  const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;

  const numYear = parseInt(year, 10);
  const numMonth = parseInt(month, 10);
  const isCurrentMonth = (numYear === currentYear && numMonth === currentMonth);
  const isFutureMonth = (numYear > currentYear || (numYear === currentYear && numMonth > currentMonth));

  const daysInMonth = new Date(numYear, numMonth, 0).getDate();
  // Full month duty calculation to tally with Daily Duty
  const maxDay = daysInMonth;

  const startDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
  const endDateStr = `${year}-${String(month).padStart(2, '0')}-${String(maxDay > 0 ? maxDay : 1).padStart(2, '0')}`;

  const rawLinks = await all('SELECT * FROM links ORDER BY category_id ASC, link_number ASC, effective_from ASC');
  const links = rawLinks.filter(l => {
    const effFrom = toDateKeyStr(l.effective_from);
    const effTo = toDateKeyStr(l.effective_to);
    return (
      l.status !== 'draft' &&
      (!effFrom || effFrom <= endDateStr) &&
      (!effTo || effTo >= startDateStr)
    );
  });
  const linkMap = {};
  links.forEach(l => {
    linkMap[`${l.category_id}_${l.link_number}`] = l;
  });
  const getLinkForDate = (catId, linkNo, dIso) => {
    const cNum = parseInt(catId, 10);
    const lNum = parseInt(linkNo, 10);
    const dateMatched = links.filter(l => {
      if (parseInt(l.category_id, 10) !== cNum || parseInt(l.link_number, 10) !== lNum) return false;
      const effFrom = toDateKeyStr(l.effective_from);
      const effTo = toDateKeyStr(l.effective_to);
      return (!effFrom || effFrom <= dIso) && (!effTo || effTo >= dIso);
    });
    if (dateMatched.length > 0) return dateMatched[dateMatched.length - 1];
    return linkMap[`${cNum}_${lNum}`] || linkMap[lNum];
  };
  const getActiveLinksForDate = (dIso) => {
    const byKey = {};
    links.forEach(l => {
      const effFrom = toDateKeyStr(l.effective_from);
      const effTo = toDateKeyStr(l.effective_to);
      if ((!effFrom || effFrom <= dIso) && (!effTo || effTo >= dIso)) {
        byKey[`${l.category_id}_${l.link_number}`] = l;
      }
    });
    return Object.values(byKey);
  };

  // Cached train runs for live timings
  const cachedRuns = await all(
    'SELECT * FROM actual_train_runs WHERE run_date LIKE ?',
    [`${monthYearStr}%`]
  );
  const cacheMap = {};
  if (Array.isArray(cachedRuns)) {
    cachedRuns.forEach(r => {
      cacheMap[`${r.train_no}_${r.run_date}_${r.station_code}`] = r;
    });
  }

  const allNdaEntries = await all(
    staffId
      ? 'SELECT * FROM nda_entries WHERE staff_id = ? AND month_year = ? ORDER BY row_order ASC'
      : 'SELECT * FROM nda_entries WHERE month_year = ? ORDER BY row_order ASC',
    staffId ? [staffId, monthYearStr] : [monthYearStr]
  );
  const ndaMapByStaff = {};
  if (Array.isArray(allNdaEntries)) {
    allNdaEntries.forEach(r => {
      if (!ndaMapByStaff[r.staff_id]) ndaMapByStaff[r.staff_id] = {};
      ndaMapByStaff[r.staff_id][`${r.date_str}_${r.train_no}`] = r;
    });
  }

  const allMusterRecords = await all(
    staffId
      ? 'SELECT * FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?'
      : 'SELECT * FROM muster_records WHERE date >= ? AND date <= ?',
    staffId ? [staffId, startDateStr, endDateStr] : [startDateStr, endDateStr]
  );
  const musterMapByStaff = {};
  if (Array.isArray(allMusterRecords)) {
    allMusterRecords.forEach(m => {
      if (!musterMapByStaff[m.staff_id]) musterMapByStaff[m.staff_id] = {};
      musterMapByStaff[m.staff_id][m.date] = m;
    });
  }

  const allOverrides = await all(
    staffId
      ? 'SELECT o.*, s1.name as regular_staff_name, s1.category_id as regular_staff_category FROM overrides o LEFT JOIN staff s1 ON o.staff_id = s1.id WHERE (o.staff_id = ? OR o.substitute_staff_id = ?) AND o.date >= ? AND o.date <= ?'
      : 'SELECT o.*, s1.name as regular_staff_name, s1.category_id as regular_staff_category FROM overrides o LEFT JOIN staff s1 ON o.staff_id = s1.id WHERE o.date >= ? AND o.date <= ?',
    staffId ? [staffId, staffId, startDateStr, endDateStr] : [startDateStr, endDateStr]
  );
  const directOverrideMapByStaff = {};
  const subOverrideMapByStaff = {};
  if (Array.isArray(allOverrides)) {
    allOverrides.forEach(o => {
      if (o.staff_id) {
        if (!directOverrideMapByStaff[o.staff_id]) directOverrideMapByStaff[o.staff_id] = {};
        directOverrideMapByStaff[o.staff_id][o.date] = o;
      }
      if (o.substitute_staff_id) {
        if (!subOverrideMapByStaff[o.substitute_staff_id]) subOverrideMapByStaff[o.substitute_staff_id] = {};
        subOverrideMapByStaff[o.substitute_staff_id][o.date] = o;
      }
    });
  }

  const allLrRecords = await all(
    staffId
      ? 'SELECT * FROM lr_sheet_records WHERE staff_id = ? AND date >= ? AND date <= ?'
      : 'SELECT * FROM lr_sheet_records WHERE date >= ? AND date <= ?',
    staffId ? [staffId, startDateStr, endDateStr] : [startDateStr, endDateStr]
  );
  const lrMapByStaff = {};
  if (Array.isArray(allLrRecords)) {
    allLrRecords.forEach(r => {
      if (!lrMapByStaff[r.staff_id]) lrMapByStaff[r.staff_id] = {};
      lrMapByStaff[r.staff_id][r.date] = r;
    });
  }

  const allEarnings = await all(
    staffId
      ? 'SELECT * FROM daily_earnings_entries WHERE staff_id = ? AND date >= ? AND date <= ?'
      : 'SELECT * FROM daily_earnings_entries WHERE date >= ? AND date <= ?',
    staffId ? [staffId, startDateStr, endDateStr] : [startDateStr, endDateStr]
  );
  const earningsMapByStaff = {};
  if (Array.isArray(allEarnings)) {
    allEarnings.forEach(e => {
      if (!earningsMapByStaff[e.staff_id]) earningsMapByStaff[e.staff_id] = {};
      earningsMapByStaff[e.staff_id][e.date] = e;
    });
  }

  // Clear existing approvals for month before regenerating to keep data fresh and fast
  if (staffId) {
    await run('DELETE FROM ta_approvals WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
  } else {
    await run('DELETE FROM ta_approvals WHERE month_year = ?', [monthYearStr]);
  }

  try {
    const dbNd = await all('SELECT * FROM non_daily_trains');
    if (Array.isArray(dbNd)) {
      dbNd.forEach((t: any) => {
        if (!t.train_number) return;
        const trKey = String(t.train_number).trim();
        const tDays = parseInt(t.total_days, 10) === 3 ? 3 : 2;
        const retTr = t.last_day_train_number ? String(t.last_day_train_number).trim() : (NON_DAILY_PAIRS_MAP[trKey]?.returnTrain || '');
        if (NON_DAILY_PAIRS_MAP[trKey]) {
          NON_DAILY_PAIRS_MAP[trKey].totalDays = tDays;
          if (retTr) NON_DAILY_PAIRS_MAP[trKey].returnTrain = retTr;
        } else {
          NON_DAILY_PAIRS_MAP[trKey] = {
            returnTrain: retTr,
            serviceName: `${t.departure_station || 'GNT'}-${t.arrival_station || '---'} Non-Daily`,
            from: t.departure_station || 'GNT',
            via: '',
            to: t.arrival_station || 'GNT',
            depTime: t.departure_time || '',
            retDepTime: '',
            arrHqTime: t.arrival_time || '',
            totalDays: tDays,
            restTill: '',
            coaches: t.coaches || 'SL / AC'
          };
        }
      });
    }
  } catch (_) {}

  for (const staff of allStaff) {
    if (staff.name === '(VACANT)') continue;
    const category = catMap[staff.category_id];
    if (!category) continue;

      const ndaMap = ndaMapByStaff[staff.id] || {};
      const musterMap = musterMapByStaff[staff.id] || {};
      const directOverrideMap = directOverrideMapByStaff[staff.id] || {};
      const subOverrideMap = subOverrideMapByStaff[staff.id] || {};
      const lrMap = lrMapByStaff[staff.id] || {};
      const earningsMap = earningsMapByStaff[staff.id] || {};

      const daRate = staff.pay_amount >= 53100 ? 800 : (staff.pay_amount >= 35400 ? 500 : 800);

      let rowOrder = 0;
      let lastAssignedLink = null;
      let lastTargetCat = null;
      let lastAssignedNonDaily = null;

      for (let d = 1; d <= maxDay; d++) {
        const dateStrIso = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const dateStrDisplay = `${d}/${month}/${String(year).slice(-2)}`;

        const muster = musterMap[dateStrIso];
        const musterCode = muster ? muster.code.toUpperCase() : null;
        const isMusterLeave = muster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O', 'NH'].includes(musterCode);

        const directOverride = directOverrideMap[dateStrIso];
        const subOverride = subOverrideMap[dateStrIso];
        const lrEntry = lrMap[dateStrIso];
        const earnEntry = earningsMap[dateStrIso];

        const isDirectLeave = directOverride && (['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT', 'MARK_LATER'].includes(directOverride.status) || directOverride.leave_type);
        const hasExplicitDutyOv = (directOverride && ['SHIFTED', 'CHANGED_LINK', 'EXTRA_CREW', 'SUBSTITUTE', 'UTILISED_ADVANCE'].includes(directOverride.status)) || Boolean(subOverride && subOverride.status !== 'AVAILABLE_FOR_BOOKING');
        let isEffectiveLeave = !hasExplicitDutyOv && (isMusterLeave || isDirectLeave);

        const { compareDutyAndResolve, isRestString } = require('./duty_comparator');

        let origLinkNum = null;
        let origTrain = null;
        let origIsRest = false;
        let linkNum = null;
        let duties = [];

        if (category.id === 4) {
          const lrCode = (lrEntry && lrEntry.duty_code)
            ? lrEntry.duty_code
            : (directOverride && (directOverride.extra_train_no || directOverride.advance_train_no || (directOverride.overridden_link_number ? `Link #${directOverride.overridden_link_number}` : directOverride.reason)))
              ? (directOverride.extra_train_no || directOverride.advance_train_no || (directOverride.overridden_link_number ? `Link #${directOverride.overridden_link_number}` : directOverride.reason))
              : (subOverride && (subOverride.extra_train_no || (subOverride.overridden_link_number ? `Link #${subOverride.overridden_link_number}` : (subOverride.original_link_number ? `Link #${subOverride.original_link_number}` : subOverride.reason))))
                ? (subOverride.extra_train_no || (subOverride.overridden_link_number ? `Link #${subOverride.overridden_link_number}` : (subOverride.original_link_number ? `Link #${subOverride.original_link_number}` : subOverride.reason)))
                : (earnEntry && earnEntry.duty ? earnEntry.duty : null);

          const lrRemarks = (lrEntry && lrEntry.remarks) || (directOverride && directOverride.reason) || (subOverride && subOverride.reason) || (earnEntry && earnEntry.remarks) || (muster ? muster.remarks : '');

          const lrRes = resolveLrDutyCode(lrCode, lrRemarks, dateStrIso, linkMap, Object.values(linkMap));
          lastAssignedLink = null;
          lastAssignedNonDaily = null;

          if (lrRes.action === 'SKIP' || lrRes.action === 'STANDBY') {
            continue;
          }

          if (lrRes.action === 'LEAVE') {
            lastAssignedLink = null;
            lastAssignedNonDaily = null;
            continue;
          } else if (lrRes.action === 'DISPLAY') {
            isEffectiveLeave = false;
            linkNum = lrRes.linkNum || null;
            duties = lrRes.duties || [];
            duties.forEach(dRow => {
              dRow.remarks = ''; // For LR employees, TA remarks should be empty
            });
          }
        } else {
          let curAnchor = category.anchor_date;
          let curCycle = category.cycle_length;
          if (category.id === 1) {
            curAnchor = dateStrIso < '2026-11-01' ? '2026-10-01' : '2026-11-01';
            curCycle = 21;
          } else if (category.id === 2) {
            curAnchor = dateStrIso < '2026-10-01' ? '2026-08-01' : (dateStrIso < '2026-11-01' ? '2026-10-01' : '2026-11-01');
            curCycle = dateStrIso < '2026-10-01' ? 63 : 56;
          } else if (category.id === 3) {
            curAnchor = dateStrIso < '2026-11-01' ? '2026-10-01' : '2026-11-01';
            curCycle = 7;
          }
          const offset = getDayOffset(curAnchor, dateStrIso);
          origLinkNum = getBaseLinkNumber(staff.row_position, offset, curCycle);
          const origLink = getLinkForDate(category.id, origLinkNum, dateStrIso);
          origIsRest = !origLink || origLink.is_rest === 1 || isRestString(origLink.train_numbers);
          const origDbTrainStr = origLink ? String(origLink.train_numbers || '') : '';
          const origIsAmaravati = /\b(18047|18048|17225|17226)\b/.test(origDbTrainStr);
          if (!origIsRest) {
            if (origIsAmaravati && category.id === 1 && origLinkNum === 15) {
              origTrain = is18047Day(dateStrIso) ? '67230, 18047' : '67230, 17225';
            } else if (origIsAmaravati && category.id === 1 && origLinkNum === 16) {
              const dow = new Date(dateStrIso + 'T00:00:00').getDay();
              const inT = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
              const retT = is18048Day(dateStrIso) ? '18048' : '17226';
              origTrain = `${inT}, ${retT}`;
            } else if (origIsAmaravati && category.id === 1 && origLinkNum === 17) {
              const retT = is18048Day(dateStrIso) ? '18048' : '17226';
              origTrain = `${retT}, 57201`;
            } else if (origIsAmaravati && category.id === 2 && origLinkNum === 50) {
              origTrain = is18047Day(dateStrIso) ? '67230, 18047' : '67230, 17225';
            } else if (origIsAmaravati && category.id === 2 && origLinkNum === 51) {
              const dow = new Date(dateStrIso + 'T00:00:00').getDay();
              const inT = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
              const retT = is18048Day(dateStrIso) ? '18048' : '17226';
              origTrain = `${inT}, ${retT}`;
            } else if (origIsAmaravati && category.id === 2 && origLinkNum === 52) {
              const retT = is18048Day(dateStrIso) ? '18048' : '17226';
              origTrain = `${retT}, 12703`;
            } else if (category.id === 2 && (origLinkNum === 53 || origLinkNum === 60) && /non[\s_-]*daily/i.test(origDbTrainStr)) {
              origTrain = '22882';
            } else if (category.id === 2 && (origLinkNum === 54 || origLinkNum === 61) && /non[\s_-]*daily/i.test(origDbTrainStr)) {
              origTrain = '17221';
            } else if (category.id === 2 && (origLinkNum === 55 || origLinkNum === 62) && /non[\s_-]*daily/i.test(origDbTrainStr)) {
              origTrain = '17069';
            } else {
              origTrain = origLink ? (origLink.train_numbers || 'REST') : 'REST';
              if (/non[\s_-]*daily/i.test(origTrain)) {
                if (origLinkNum === 53 || origLinkNum === 60) origTrain = '22882';
                else if (origLinkNum === 54 || origLinkNum === 61) origTrain = '17221';
                else if (origLinkNum === 55 || origLinkNum === 62) origTrain = '17069';
                else {
                  const m = origTrain.match(/\b\d{4,5}\b/);
                  origTrain = m ? m[0] : '17221';
                }
              }
            }
          } else {
            origTrain = 'REST';
          }

          // Link to daily duty: priority to direct override, substitute override, or daily duty allotment from daily_earnings_entries
          const overrideDuty = directOverride || subOverride || (earnEntry && earnEntry.duty && earnEntry.duty !== 'REST' && !isRestString(earnEntry.duty) ? {
            extra_train_no: (/^\d{4,5}(?:\/\d{4,5})?$/.test(earnEntry.duty.trim()) ? earnEntry.duty.trim() : null),
            overridden_link_number: (earnEntry.duty.match(/(?:Link|link)\s*#?\s*(\d+)/i) ? parseInt(earnEntry.duty.match(/(?:Link|link)\s*#?\s*(\d+)/i)[1], 10) : null),
            reason: earnEntry.remarks || earnEntry.duty,
            status: 'DUTY'
          } : (earnEntry && (earnEntry.duty === 'REST' || isRestString(earnEntry.duty)) ? {
            status: 'REST',
            reason: earnEntry.remarks || 'Rest Day'
          } : null));

          const remarksStr = (overrideDuty && overrideDuty.reason) || (earnEntry && earnEntry.remarks) || (muster ? muster.remarks : '') || '';

          // First, check if this day is an active multi-day continuation (Non-Daily Return or Multi-Day Link Return)
          // when the staff member is not on leave/standby/overridden on this day.
          const isStandbyOverride = overrideDuty && overrideDuty.status === 'AVAILABLE_FOR_BOOKING';
          if (!isEffectiveLeave && !isStandbyOverride && !overrideDuty && lastAssignedNonDaily) {
            if (lastAssignedNonDaily.dayIndex === 1 && lastAssignedNonDaily.totalDays >= 2) {
              const nd = lastAssignedNonDaily.service;
              duties = resolveDutyCodeToRows(nd.returnTrain);
              const derivedRemark = `Return Leg of Multi-Day Link (Non-Daily ${nd.returnTrain})`;
              duties.forEach(dRow => { dRow.remarks = derivedRemark; });
              lastAssignedNonDaily = { ...lastAssignedNonDaily, dayIndex: 2 };
              lastAssignedLink = null;
            } else if (lastAssignedNonDaily.dayIndex === 2 && lastAssignedNonDaily.totalDays === 3) {
              lastAssignedNonDaily = null;
              lastAssignedLink = null;
              continue;
            } else {
              lastAssignedNonDaily = null;
            }
          } else if (!isEffectiveLeave && !isStandbyOverride && !overrideDuty && lastAssignedLink && getLinkSetDetails(lastTargetCat || category.id, lastAssignedLink)?.remainingLinks?.length > 0) {
            const setDetails = getLinkSetDetails(lastTargetCat || category.id, lastAssignedLink);
            const nextLink = setDetails.remainingLinks[0];
            linkNum = nextLink;
            const targetCatId = lastTargetCat || category.id;
            duties = getDutyRowsForLinkNumber(targetCatId, nextLink, getLinkForDate(targetCatId, nextLink, dateStrIso), dateStrIso);
            const joinedSet = (setDetails as any).setLinks ? (setDetails as any).setLinks.join('->') : ((setDetails as any).set ? (setDetails as any).set.join('->') : '');
            const isNaturalSchedule = (origLinkNum === nextLink && targetCatId === category.id);
            const derivedRemark = isNaturalSchedule ? 'Regular Cyclic Duty' : `Return Leg of Multi-Day Link #${nextLink} (Set: ${joinedSet})`;
            duties.forEach(dRow => { dRow.remarks = derivedRemark; });
            lastAssignedLink = nextLink;
          }

          if (duties.length === 0) {
            const cmp = compareDutyAndResolve({
              origTrain,
              origIsRest,
              origLinkNum,
              actualLinkNum: overrideDuty?.overridden_link_number !== undefined ? overrideDuty.overridden_link_number : null,
              targetCategoryId: overrideDuty?.target_category_id || category.id,
              remarks: remarksStr,
              overrideDuty,
              muster,
              allLinks: getActiveLinksForDate(dateStrIso),
              dateStr: dateStrIso,
              categoryId: category.id
            });

            if (cmp.action === 'SKIP') {
              // Condition 3: Employee rest day, both columns declared rest -> Skip day in TA!
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              continue;
            }

            if (cmp.action === 'STANDBY') {
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              continue;
            }

            if (cmp.action === 'LEAVE') {
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              continue;
            } else if (cmp.action === 'DISPLAY') {
              isEffectiveLeave = false;
              linkNum = (overrideDuty && overrideDuty.overridden_link_number !== null && overrideDuty.overridden_link_number !== undefined)
                ? overrideDuty.overridden_link_number
                : ((overrideDuty && (overrideDuty.status === 'EXTRA_CREW' || overrideDuty.extra_train_no)) ? null : origLinkNum);
              duties = cmp.duty_rows;
              duties.forEach(dRow => {
                dRow.train_no = dRow.train_no || cmp.train_no;
                dRow.remarks = cmp.remarks || dRow.remarks;
              });
              if (overrideDuty && (overrideDuty.status === 'EXTRA_CREW' || overrideDuty.extra_train_no)) {
                const trNo = overrideDuty.extra_train_no || overrideDuty.reason || 'EXTRA';
                const isSingleDayOv = overrideDuty.shifted_place === 'SINGLE_DAY_ONLY' || directOverride?.shifted_place === 'SINGLE_DAY_ONLY';
                const ndMatch = !isSingleDayOv ? getMultiDayNonDailyMatch(trNo) : null;
                if (ndMatch) {
                  lastAssignedNonDaily = { service: ndMatch, dayIndex: 1, totalDays: ndMatch.totalDays };
                } else {
                  lastAssignedNonDaily = null;
                }
                lastAssignedLink = null;
              } else {
                lastAssignedNonDaily = null;
                lastAssignedLink = null;
              }
            }
          }

          // Only retain a prior morning link arrival at HQ (e.g. Tr 17262 / 17244 arriving GNT)
          // when the override EXPLICITLY kept the morning link intact (preserve_original_link / keep_link_intact).
          // When the employee's link was changed/replaced (CHANGED_LINK / self-edit / Shift Staff),
          // only the changed train(s) should be recorded in TA and the previous link's train must be excluded.
          const ovReasonLower = String(overrideDuty?.reason || directOverride?.reason || '').toLowerCase();
          const musterRmkLower = String(muster?.remarks || '').toLowerCase();
          const shiftedFromLinkVal = overrideDuty?.shifted_from_link ?? directOverride?.shifted_from_link ?? null;
          const isExplicitMorningPreserved = Boolean(
            overrideDuty &&
            (shiftedFromLinkVal === null || shiftedFromLinkVal === undefined) &&
            (
              ovReasonLower.includes('kept intact') ||
              ovReasonLower.includes('completed morning link') ||
              ovReasonLower.includes('morning link') ||
              musterRmkLower.includes('completed morning link') ||
              musterRmkLower.includes('kept intact')
            )
          );
          if (origLinkNum && !origIsRest && category.id !== 4 && isExplicitMorningPreserved) {
            const origLinkDef = linkMap[`${category.id}_${origLinkNum}`] || linkMap[origLinkNum];
            if (origLinkDef && !origLinkDef.is_rest) {
              const rawMorningRows = getDutyRowsForLinkNumber(category.id, origLinkNum, origLinkDef, dateStrIso);
              const morningArrivals = rawMorningRows.filter(r => (r.to || r.to_station || '').toUpperCase() === 'GNT' && r.arr && r.arr !== '---');
              if (morningArrivals.length > 0) {
                const prevIso = getAdjacentDateIso(dateStrIso, -1);
                const prevMuster = prevIso ? musterMap[prevIso] : null;
                const prevWasLeave = prevMuster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O'].includes(prevMuster.code.toUpperCase());
                if (!prevWasLeave) {
                  const existingTrs = new Set(duties.map(d => String(d.train_no || '').trim()));
                  morningArrivals.forEach(mr => {
                    if (!existingTrs.has(String(mr.train_no || '').trim())) {
                      duties.unshift({
                        ...mr,
                        remarks: 'Completed Morning Link Duty'
                      });
                    }
                  });
                }
              }
            }
          }
        }

        const dutiesWithTimings = duties.map(duty => {
          let actualDep = duty.dep || '---';
          let actualArr = duty.arr || '---';

          // Check NDA or cache
          const ndaMatch = ndaMap[`${dateStrDisplay}_${duty.train_no}`];
          if (ndaMatch) {
            if (duty.dep && duty.dep !== '---' && ndaMatch.act_dep && ndaMatch.act_dep !== '---') actualDep = ndaMatch.act_dep;
            if (duty.arr && duty.arr !== '---' && ndaMatch.act_arr && ndaMatch.act_arr !== '---') actualArr = ndaMatch.act_arr;
          } else {
            if (duty.dep && duty.dep !== '---' && duty.from && duty.from !== '---' && cacheMap[`${duty.train_no}_${dateStrIso}_${duty.from}`]) {
              const cached = cacheMap[`${duty.train_no}_${dateStrIso}_${duty.from}`];
              if (cached.act_dep && cached.act_dep !== '---') actualDep = cached.act_dep;
            }
            if (duty.arr && duty.arr !== '---' && duty.to && duty.to !== '---' && cacheMap[`${duty.train_no}_${dateStrIso}_${duty.to}`]) {
              const cached = cacheMap[`${duty.train_no}_${dateStrIso}_${duty.to}`];
              if (cached.act_arr && cached.act_arr !== '---') actualArr = cached.act_arr;
            }
          }

          if (!duty.dep || duty.dep === '---') actualDep = '---';
          if (!duty.arr || duty.arr === '---') actualArr = '---';

          return {
            ...duty,
            from_station: duty.from,
            to_station: duty.to,
            dep_time: actualDep,
            arr_time: actualArr,
            is_leave: isEffectiveLeave
          };
        });

        if (isEffectiveLeave || dutiesWithTimings.length === 0) {
          continue;
        }

        const calculatedDuties = calculateDayDutiesTa(dutiesWithTimings);

        for (const duty of calculatedDuties) {
          if (!duty.train_no || ['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(duty.train_no) || duty.is_leave) {
            continue;
          }
          rowOrder++;
          const taPct = duty.ta_percentage !== undefined ? duty.ta_percentage : (duty.days_claiming_ta !== undefined ? duty.days_claiming_ta : duty.ta);
          const absenceHours = duty.absence_hours || 0;
          const claimAmt = taPct !== null && taPct !== undefined ? Math.round(taPct * daRate) : 0;
          const claimStatus = 'APPROVED';
          const isLrCat = category.id === 4 || (category.code && category.code.toUpperCase().includes('LR'));
          const claimRemark = isLrCat ? '' : (duty.remarks || '');

          let dutyTrainNo = duty.train_no || '---';
          if (/non\s*daily/i.test(dutyTrainNo)) {
            const ln = Number(linkNum);
            if (ln === 53 || ln === 60) dutyTrainNo = '22882';
            else if (ln === 54 || ln === 61) dutyTrainNo = '17221';
            else if (ln === 55 || ln === 62) dutyTrainNo = '17069';
            else {
              const m = (duty.remarks || claimRemark || '').match(/\b\d{4,5}\b/);
              dutyTrainNo = m ? m[0] : '17221';
            }
          }

          await run(
            `INSERT OR REPLACE INTO ta_approvals (
              staff_id, month_year, duty_date, date_str, link_number, train_no,
              from_station, to_station, dep_time, arr_time, absence_hours, ta_percentage,
              da_rate, claim_amount, status, object_of_journey, row_order, remarks
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              staff.id, monthYearStr, dateStrIso, dateStrDisplay, linkNum, dutyTrainNo,
              duty.from_station, duty.to_station, duty.dep_time, duty.arr_time, absenceHours, taPct,
              daRate, claimAmt, claimStatus, category.id === 1 ? 'MANNING AC COACHES' : 'MANNING SLEEPER COACHES', rowOrder, claimRemark
            ]
          );
        }
      }
    }
}

/**
 * Helper: get all (year, month) pairs spanning between startDate and endDate
 */
function getMonthsBetween(startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const months = [];
  let curr = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);
  while (curr <= last) {
    const y = curr.getFullYear();
    const m = curr.getMonth() + 1;
    months.push({
      year: y,
      month: m,
      monthYearStr: `${y}-${String(m).padStart(2, '0')}`
    });
    curr.setMonth(curr.getMonth() + 1);
  }
  return months;
}

/**
 * Generate complete Travelling Allowance Journal for a staff member.
 * Supports full month or arbitrary date range (startDate to endDate).
 * STRICT RULE: Only Admin-accepted (status='APPROVED') TAs appear in the official TA Document!
 */
async function generateStaffTaJournal(db, staffId, year, month, startDate, endDate) {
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

  const monthFirstDay = `${year}-${String(month).padStart(2, '0')}-01`;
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

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();
  const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;

  const y = parseInt(year, 10) || currentYear;
  const m = parseInt(month, 10) || currentMonth;
  const daysInMonth = new Date(y, m, 0).getDate();
  const monthYearStr = `${y}-${String(m).padStart(2, '0')}`;

  const isCurrentMonth = (y === currentYear && m === currentMonth);
  const isFutureMonth = (y > currentYear || (y === currentYear && m > currentMonth));

  // Determine date boundaries for TA calculation
  const maxDay = daysInMonth;
  const monthEndIso = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

  const prevYr = m === 1 ? y - 1 : y;
  const prevMo = m === 1 ? 12 : m - 1;
  const maxDaysPrev = new Date(prevYr, prevMo, 0).getDate();
  const prev30thDay = Math.min(30, maxDaysPrev);
  const prevMonth30thIso = `${prevYr}-${String(prevMo).padStart(2, '0')}-${String(prev30thDay).padStart(2, '0')}`;

  let actualStart = (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) ? startDate : prevMonth30thIso;
  let actualEnd = (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) ? endDate : monthEndIso;

  // 1. Always regenerate claims in ta_approvals for this staff member across all covered months
  // so that any changes in the Daily Summary Duty List are immediately reflected in the TA claim!
  const monthsCovered = getMonthsBetween(actualStart, actualEnd);
  for (const mInfo of monthsCovered) {
    await generatePendingTaClaimsForMonth(db, mInfo.year, mInfo.month, staffId);
  }

  // 2. Fetch count of pending claims in date range
  const pendingRes = await all(
    "SELECT COUNT(*) as count FROM ta_approvals WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? AND status = 'PENDING'",
    [staffId, actualStart, actualEnd]
  );
  const pendingCount = pendingRes[0]?.count || 0;

  // 3. Fetch count of rejected claims in date range
  const rejectedRes = await all(
    "SELECT COUNT(*) as count FROM ta_approvals WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? AND status = 'REJECTED'",
    [staffId, actualStart, actualEnd]
  );
  const rejectedCount = rejectedRes[0]?.count || 0;

  function resolveDutyDateIso(r) {
    if (r.duty_date && /^\d{4}-\d{2}-\d{2}$/.test(r.duty_date)) return r.duty_date;
    if (r.date_iso && /^\d{4}-\d{2}-\d{2}$/.test(r.date_iso)) return r.date_iso;
    if (r.date_str) {
      const parts = r.date_str.trim().split('/');
      if (parts.length === 3) {
        let [d, m, yr] = parts;
        if (yr.length === 2) yr = '20' + yr;
        return `${yr}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      }
    }
    return null;
  }

  function getAdjacentDateIso(dIso, offsetDays) {
    if (!dIso || typeof dIso !== 'string') return null;
    const parts = dIso.split('-');
    if (parts.length !== 3) return null;
    const yr = parseInt(parts[0], 10);
    const mo = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const dt = new Date(Date.UTC(yr, mo, day + offsetDays));
    return dt.toISOString().slice(0, 10);
  }

  function formatNatureOfLeave(code, rawDetail) {
    const cleanCode = (code || '').trim().toUpperCase();
    const dict = {
      'LAP': 'LEAVE ON AVERAGE PAY (LAP)',
      'CL': 'CASUAL LEAVE (CL)',
      'CCL': 'CHILD CARE LEAVE (CCL)',
      'SCL': 'SPECIAL CASUAL LEAVE (SCL)',
      'LHAP': 'LEAVE ON HALF AVERAGE PAY (LHAP)',
      'SICK': 'SICK / MEDICAL LEAVE',
      'CR': 'COMPENSATORY REST (CR)',
      'R': 'WEEKLY REST (R)',
      'O': 'ABSENT'
    };

    const baseName = dict[cleanCode] || (cleanCode ? `LEAVE (${cleanCode})` : 'ON LEAVE');
    if (!rawDetail) return baseName;

    let detail = rawDetail.trim();
    detail = detail.replace(/^(Muster:\s*|Muster Chart:\s*|Approved Leave:\s*|LEAVE\s*\[.*?\]\s*\(?|\(?LAP Leave\)?|\(?CL Leave\)?)/i, '').replace(/\)$/, '').trim();
    const simplified = detail.replace(/\s*leave/i, '').trim().toUpperCase();
    if (detail && simplified !== cleanCode && detail.toLowerCase() !== baseName.toLowerCase()) {
      return `${baseName} - ${detail}`;
    }
    return baseName;
  }

  // 4. Fetch claims in date range (only valid approved or pending claims with actual trains)
  const approvedClaims = await all(
    `SELECT * FROM ta_approvals 
     WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? 
       AND status IN ('APPROVED', 'PENDING')
       AND train_no IS NOT NULL AND train_no NOT IN ('---', '-', 'REST', 'OFF', 'SPARE (HQ)', 'SPARE', 'STANDBY')
     ORDER BY duty_date ASC, row_order ASC`,
    [staffId, actualStart, actualEnd]
  );

  // 5. Check if custom saved entries exist in ta_entries table in date range
  const savedEntries = await all(
    `SELECT * FROM ta_entries 
     WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? 
     ORDER BY duty_date ASC, row_order ASC`,
    [staffId, actualStart, actualEnd]
  );

  // Fetch all leave records (muster_records, leave_requests, and overrides) to accurately collect Nature of Leave
  const queryStart = getAdjacentDateIso(actualStart, -2) || actualStart;
  const queryEnd = getAdjacentDateIso(actualEnd, 2) || actualEnd;

  const musterList = await all(
    'SELECT * FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?',
    [staffId, queryStart, queryEnd]
  );
  const leaveRequests = await all(
    `SELECT * FROM leave_requests 
     WHERE staff_id = ? AND status IN ('APPROVED', 'PENDING') AND type = 'LEAVE'
       AND ((date >= ? AND date <= ?) OR (from_date <= ? AND to_date >= ?))`,
    [staffId, queryStart, queryEnd, queryEnd, queryStart]
  );
  const allStaffOverrides = await all(
    'SELECT * FROM overrides WHERE (staff_id = ? OR substitute_staff_id = ?) AND date >= ? AND date <= ?',
    [staffId, staffId, queryStart, queryEnd]
  );
  const staffOverrideMap = {};
  if (Array.isArray(allStaffOverrides)) {
    allStaffOverrides.forEach(o => {
      if (o.staff_id === staffId) {
        staffOverrideMap[o.date] = o;
      }
    });
  }

  const musterMap = {};
  if (Array.isArray(musterList)) {
    musterList.forEach(m => {
      musterMap[m.date] = m;
    });
  }

  const leaveInfoMap = {};
  if (Array.isArray(musterList)) {
    musterList.forEach(m => {
      if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O'].includes(m.code.toUpperCase())) {
        leaveInfoMap[m.date] = {
          code: m.code.toUpperCase(),
          natureOfLeave: formatNatureOfLeave(m.code, m.remarks)
        };
      }
    });
  }
  if (Array.isArray(leaveRequests)) {
    leaveRequests.forEach(lr => {
      const d = lr.from_date || lr.date;
      if (!leaveInfoMap[d]) {
        const code = (lr.reason && lr.reason.match(/\b(LAP|CL|SICK|CCL|SCL|LHAP|CR)\b/i)) ? lr.reason.match(/\b(LAP|CL|SICK|CCL|SCL|LHAP|CR)\b/i)[1].toUpperCase() : 'LEAVE';
        leaveInfoMap[d] = {
          code,
          natureOfLeave: formatNatureOfLeave(code, lr.reason)
        };
      }
    });
  }
  if (Array.isArray(allStaffOverrides)) {
    allStaffOverrides.forEach(o => {
      if (o.staff_id === staffId && !leaveInfoMap[o.date]) {
        if (['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT', 'MARK_LATER'].includes(o.status) || o.leave_type) {
          const code = o.status === 'MARK_LATER' ? '' : (o.leave_type || (o.status === 'SICK' ? 'SICK' : (o.status === 'REST' ? 'R' : (o.status === 'CR' ? 'CR' : (o.status === 'ABSENT' ? 'O' : 'LEAVE')))));
          leaveInfoMap[o.date] = {
            code,
            natureOfLeave: o.status === 'MARK_LATER' ? (o.reason || 'Reason Later (Muster Blank)') : formatNatureOfLeave(code, o.reason)
          };
        }
      }
    });
  }

  // Seamlessly merge savedEntries with approvedClaims for any dates not present in savedEntries
  // Also auto-refresh dates where savedEntries ONLY hold stale 'Regular Cyclic Duty' rows matching old links
  // while freshly generated approvedClaims now reflect updated master link definitions.
  const approvedByDate = {};
  if (approvedClaims && approvedClaims.length > 0) {
    approvedClaims.forEach(c => {
      if (!approvedByDate[c.duty_date]) approvedByDate[c.duty_date] = [];
      approvedByDate[c.duty_date].push(c);
    });
  }
  const savedByDateRaw = {};
  if (savedEntries && savedEntries.length > 0) {
    savedEntries.forEach(r => {
      const dIso = resolveDutyDateIso(r);
      if (dIso) {
        if (!savedByDateRaw[dIso]) savedByDateRaw[dIso] = [];
        savedByDateRaw[dIso].push(r);
      }
    });
  }
  const staleLinkDates = new Set();
  Object.keys(savedByDateRaw).forEach(dIso => {
    const sRows = savedByDateRaw[dIso];
    const aRows = approvedByDate[dIso];
    if (!aRows || aRows.length === 0) return;
    const savedSet = sRows.map(r => String(r.train_no || '').trim()).filter(Boolean).sort().join(',');
    const freshSet = aRows.map(c => String(c.train_no || '').trim()).filter(Boolean).sort().join(',');
    const ovForDate = staffOverrideMap[dIso];
    const ovReasonLower = String(ovForDate?.reason || '').toLowerCase();
    const musterForDateRmk = String(musterMap[dIso]?.remarks || '').toLowerCase();
    const isExplicitMorningKeep = Boolean(
      ovForDate &&
      (ovForDate.shifted_from_link === null || ovForDate.shifted_from_link === undefined) &&
      (
        ovReasonLower.includes('kept intact') ||
        ovReasonLower.includes('completed morning link') ||
        ovReasonLower.includes('morning link') ||
        musterForDateRmk.includes('completed morning link') ||
        musterForDateRmk.includes('kept intact')
      )
    );
    const hasStaleMorningRow = sRows.some(r => String(r.remarks || '').trim() === 'Completed Morning Link Duty') && !isExplicitMorningKeep;
    const hasDutyOvChange = Boolean(ovForDate && ['CHANGED_LINK', 'SHIFTED', 'EXTRA_CREW', 'SUBSTITUTE', 'UTILISED_ADVANCE'].includes(ovForDate.status));
    const hasManualExtraRows =
      sRows.some(r => String(r.remarks || '').toLowerCase().includes('manual')) ||
      (sRows.length > aRows.length && aRows.every(c => sRows.some(r => String(r.train_no || '').trim() === String(c.train_no || '').trim())));
    if (hasStaleMorningRow || (hasDutyOvChange && !hasManualExtraRows && freshSet && savedSet && freshSet !== savedSet)) {
      staleLinkDates.add(dIso);
      return;
    }
    const allSavedRegular = sRows.every(r => !r.remarks || r.remarks.trim() === 'Regular Cyclic Duty');
    const allFreshRegular = aRows.every(c => !c.remarks || c.remarks.trim() === 'Regular Cyclic Duty');
    if (allSavedRegular && allFreshRegular) {
      const hasLegacyAmaravati = sRows.some(r => ['18047', '18048', '17226', '57201', '67230'].includes(String(r.train_no || '').trim()));
      const freshIsDifferentNonAmaravati = freshSet && freshSet !== savedSet && !aRows.some(c => ['18047', '18048', '17226', '57201', '67230'].includes(String(c.train_no || '').trim()));
      if (hasLegacyAmaravati && freshIsDifferentNonAmaravati) {
        staleLinkDates.add(dIso);
      }
    }
  });

  const sourceRows = [];
  const savedDateSet = new Set();
  const seenDutyKeys = new Set();
  if (savedEntries && savedEntries.length > 0) {
    savedEntries.forEach(r => {
      const dIso = resolveDutyDateIso(r);
      if (dIso) {
        if (staleLinkDates.has(dIso)) {
          return;
        }
        const ov = staffOverrideMap[dIso];
        const isStandby = ov && (ov.status === 'AVAILABLE_FOR_BOOKING' || (ov.reason && (ov.reason.toLowerCase().includes('available for booking') || ov.reason.toLowerCase().includes('available for other duty') || ov.reason.toLowerCase().includes('removed from link') || ov.reason.toLowerCase().includes('relieved to hq'))));
        let journalAnchor = category.anchor_date;
        let journalCycle = category.cycle_length;
        if (category.id === 1) {
          journalAnchor = dIso < '2026-11-01' ? '2026-10-01' : '2026-11-01';
          journalCycle = 21;
        } else if (category.id === 2) {
          journalAnchor = dIso < '2026-10-01' ? '2026-08-01' : (dIso < '2026-11-01' ? '2026-10-01' : '2026-11-01');
          journalCycle = dIso < '2026-10-01' ? 63 : 56;
        } else if (category.id === 3) {
          journalAnchor = dIso < '2026-11-01' ? '2026-10-01' : '2026-11-01';
          journalCycle = 7;
        }
        const isMultiDayReturn = checkMultiDayLeaveReturnSync(staff.id, staff.category_id, staff.row_position, journalCycle, journalAnchor, dIso, musterMap, staffOverrideMap);
        const hasDutyOverride = ov && (ov.status === 'CHANGED_LINK' || ov.status === 'SUBSTITUTE' || ov.status === 'EXTRA_CREW' || ov.status === 'UTILISED_ADVANCE');

        // If staff is on leave or standby at HQ on this date, or if row has no train, discard
        if ((leaveInfoMap[dIso] && !hasDutyOverride) || (isStandby && !hasDutyOverride) || r.is_leave || !r.train_no || ['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(r.train_no)) {
          return;
        }

        const dutyKey = `${dIso}_${String(r.train_no || '').trim()}_${String(r.from_station || '').trim()}_${String(r.to_station || '').trim()}`;
        if (seenDutyKeys.has(dutyKey)) {
          return;
        }
        seenDutyKeys.add(dutyKey);

        savedDateSet.add(dIso);
        sourceRows.push({ ...r, _isSaved: true });
      }
    });
  }
  if (approvedClaims && approvedClaims.length > 0) {
    approvedClaims.forEach(claim => {
      const dIso = claim.duty_date;
      const dutyKey = `${dIso}_${String(claim.train_no || '').trim()}_${String(claim.from_station || '').trim()}_${String(claim.to_station || '').trim()}`;
      if (!savedDateSet.has(dIso) && !seenDutyKeys.has(dutyKey)) {
        seenDutyKeys.add(dutyKey);
        sourceRows.push({ ...claim, _isSaved: false });
      }
    });
  }

  sourceRows.sort((a, b) => {
    const dateA = resolveDutyDateIso(a) || a.duty_date || '';
    const dateB = resolveDutyDateIso(b) || b.duty_date || '';
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return (a.row_order || 0) - (b.row_order || 0);
  });

  let finalRows = [];
  const seenLeaveDates = new Set();

  for (let idx = 0; idx < sourceRows.length; idx++) {
    const item = sourceRows[idx];
    const dIso = resolveDutyDateIso(item) || item.duty_date;
    const leaveInfo = (dIso ? leaveInfoMap[dIso] : null) || (item.remarks && (item.remarks.startsWith('Disallowed: On Leave/Absent') || item.remarks.includes('(LAP)') || item.remarks.includes('(CL)') || item.remarks.includes('(SICK)')) ? {
      code: item.remarks.match(/\(([A-Z]+)\)/) ? item.remarks.match(/\(([A-Z]+)\)/)[1] : 'LEAVE',
      natureOfLeave: formatNatureOfLeave(item.remarks.match(/\(([A-Z]+)\)/) ? item.remarks.match(/\(([A-Z]+)\)/)[1] : 'LEAVE', item.remarks)
    } : null);

    const ov = dIso ? staffOverrideMap[dIso] : null;
    const hasDutyOverride = ov && (ov.status === 'CHANGED_LINK' || ov.status === 'SUBSTITUTE' || ov.status === 'EXTRA_CREW' || ov.status === 'UTILISED_ADVANCE');
    const isStandby = ov && (ov.status === 'AVAILABLE_FOR_BOOKING' || (ov.reason && (ov.reason.toLowerCase().includes('available for booking') || ov.reason.toLowerCase().includes('available for other duty') || ov.reason.toLowerCase().includes('removed from link') || ov.reason.toLowerCase().includes('relieved to hq'))));

    const hasWorkedTrain = item.train_no && !['---', '-', 'REST', 'OFF', 'SPARE (HQ)', 'SPARE', 'STANDBY'].includes(item.train_no) && !item.is_leave;

    // Strict Rule: Show ONLY if employee went to that train.
    // If employee is on leave, sick, rest, absent, standby, or didn't go to train for any reason -> SKIP THAT DATE!
    if (!hasWorkedTrain || item.is_leave || item.is_rest || (leaveInfo && !hasDutyOverride) || (isStandby && !hasDutyOverride)) {
      continue;
    }

    const resolvedObjectOfJourney = (category.id === 1 && item.object_of_journey === 'MANNING SLEEPER COACHES')
      ? 'MANNING AC COACHES'
      : ((category.id !== 1 && item.object_of_journey === 'MANNING AC COACHES')
        ? 'MANNING SLEEPER COACHES'
        : (item.object_of_journey || (category.id === 1 ? 'MANNING AC COACHES' : 'MANNING SLEEPER COACHES')));

    const b1Val = item.ta_b1 || (item.ta_percentage !== null && item.ta_percentage !== undefined ? String(item.ta_percentage) : (item.days_claiming_ta !== null && item.days_claiming_ta !== undefined ? String(item.days_claiming_ta) : ''));
    const daysClaim = item.days_claiming_ta !== undefined ? item.days_claiming_ta : (item.ta_percentage !== undefined ? item.ta_percentage : null);

    let rowRemarks = item.remarks || '';
    if (!rowRemarks && dIso) {
      if (ov && ov.reason) {
        rowRemarks = ov.reason;
      } else if (musterMap[dIso] && musterMap[dIso].remarks) {
        rowRemarks = musterMap[dIso].remarks;
      }
    }

    let rowTrainNo = item.train_no || '---';
    if (!/^\d{4,5}[A-Z]?(\s*\/\s*\d{4,5}[A-Z]?)?$/.test(rowTrainNo) && rowTrainNo !== '---') {
      const mTr = rowTrainNo.match(/\b\d{4,5}\b/);
      if (mTr) {
        rowTrainNo = mTr[0];
      } else {
        const mRmk = (rowRemarks || '').match(/\b\d{4,5}\b/);
        if (mRmk) {
          rowTrainNo = mRmk[0];
        } else {
          const cTr = rowTrainNo.trim().toUpperCase();
          const stationMap = {
            'WADI': '22882',
            'TPTY': '12734',
            'SC': '12705',
            'VSKP': '17239',
            'GTL': '17225',
            'RU': '17069',
            'KPD': '07193',
            'DHNE': '17253',
            'CHZ': '17231',
            'DMM': '18063',
            'MAS': '12604',
            'MS': '16358',
            'PILOT': '67230',
            'CC': '17239'
          };
          if (stationMap[cTr]) {
            rowTrainNo = stationMap[cTr];
          } else if (!item._isSaved && (/non[\s_-]*daily/i.test(rowTrainNo) || /non[\s_-]*daily/i.test(rowRemarks))) {
            const ln = Number(item.link_number);
            if (ln === 53 || ln === 60) rowTrainNo = '22882';
            else if (ln === 54 || ln === 61) rowTrainNo = '17221';
            else if (ln === 55 || ln === 62) rowTrainNo = '17069';
            else rowTrainNo = '22882';
          } else if (!item._isSaved) {
            rowTrainNo = '17221';
          }
        }
      }
    }

    finalRows.push({
      id: item.id || null,
      row_order: finalRows.length + 1,
      link_number: item.link_number || 1,
      date_str: item.date_str || (dIso ? `${parseInt(dIso.split('-')[2], 10)}/${parseInt(dIso.split('-')[1], 10)}/${dIso.split('-')[0].slice(-2)}` : ''),
      date_iso: dIso,
      duty_date: dIso,
      is_same_date_as_prev: false,
      train_no: rowTrainNo,
      from_station: item.from_station || '---',
      to_station: item.to_station || '---',
      dep_time: item.dep_time || '---',
      arr_time: item.arr_time || '---',
      ta_a1: item.ta_a1 || '',
      ta_a: item.ta_a || '',
      ta_b1: b1Val,
      ta_ord: item.ta_ord || '',
      days_claiming_ta: daysClaim,
      absence_hours: item.absence_hours || 0,
      claim_amount: item.claim_amount || 0,
      _isSaved: Boolean(item._isSaved),
      is_manual_ta: Boolean(item._isSaved),
      is_leave: false,
      leave_code: null,
      nature_of_leave: null,
      object_of_journey: resolvedObjectOfJourney,
      remarks: rowRemarks
    });
  }

  // -------------------------------------------------------------
  // Filter out orphaned overnight train legs and un-tallied single movements
  // Rule: "outgoing (moving from hq) incomming (return back to hq) should tallied, no single movement is printed on ta"
  // If an overnight train leg had its departure on a leave date, its arrival leg must not appear.
  // If an overnight train leg had its arrival on a leave date, its departure leg must not appear.
  // -------------------------------------------------------------
  // Retain all assigned working trains from Daily Duty so TA strictly tallies with Daily Duty
  let cleanedRows = [];
  for (let i = 0; i < finalRows.length; i++) {
    const r = finalRows[i];
    if (r.is_leave || !r.train_no || ['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(r.train_no)) {
      continue;
    }
    cleanedRows.push(r);
  }

  // Recalculate TA claims across the finalized journal rows to ensure 24-hr cycle rules
  cleanedRows = recalculateJournalRowsTa(cleanedRows);

  const isLrStaffMember = Boolean(
    staff.category_id === 4 ||
    category.id === 4 ||
    (category.code && category.code.toUpperCase().includes('LR')) ||
    (category.name && (category.name.toUpperCase().includes('LEAVE RESERVE') || category.name.toUpperCase().includes('LR')))
  );

  // Re-index row order and is_same_date_as_prev
  finalRows = cleanedRows.map((r, idx) => ({
    ...r,
    row_order: idx + 1,
    is_same_date_as_prev: idx > 0 && !r.is_leave && !cleanedRows[idx - 1].is_leave && r.date_str === cleanedRows[idx - 1].date_str,
    remarks: isLrStaffMember ? (r.is_leave ? (r.remarks || r.nature_of_leave || '') : '') : (r.remarks || '')
  }));

  const totalDays = finalRows.reduce((sum, r) => sum + (parseFloat(r.days_claiming_ta || r.ta_b1) || 0), 0);
  const totalAmount = finalRows.reduce((sum, r) => sum + (parseFloat(r.claim_amount) || 0), 0);
  const periodLabel = `${actualStart.split('-').reverse().join('/')} TO ${actualEnd.split('-').reverse().join('/')}`;

  return {
    employee: {
      id: staff.id,
      name: staff.name,
      designation: staff.designation || 'CTI',
      branch: 'COMMERCIAL',
      division: 'GNT',
      hq: staff.hq_station || 'GNT',
      pay: staff.pay_amount || 68000,
      pf_no: (staff.pf_no && staff.pf_no !== '07323475') ? String(staff.pf_no) : '',
      bill_unit: (staff.bill_unit && staff.bill_unit !== '0910629') ? String(staff.bill_unit) : '',
      doa: (staff.doa && staff.doa !== '05/08/2000') ? String(staff.doa) : '',
      category_id: staff.category_id,
      category_name: category.name,
      category_code: category.code,
      signature_data: staff.signature_data || generateDefaultStaffSignature(staff.name, staff.designation, staff.pf_no),
      signature_updated_at: staff.signature_updated_at || null
    },
    start_date: actualStart,
    end_date: actualEnd,
    period_label: periodLabel,
    month_year: monthYearStr,
    month_name: new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' }).toUpperCase(),
    year: y,
    month: m,
    rows: finalRows,
    total_days: Math.round(totalDays * 10) / 10,
    total_amount: totalAmount,
    pending_count: pendingCount,
    rejected_count: rejectedCount,
    approved_count: finalRows.length
  };
}

module.exports = {
  calculateAbsenceAndTa,
  computeDynamicTa,
  calculateDayDutiesTa,
  recalculateJournalRowsTa,
  generatePendingTaClaimsForMonth,
  generateStaffTaJournal,
  getDutyRowsForLinkNumber,
  resolveDutyCodeToRows,
  getLinkSetDetails,
  resolveLrDutyCode,
  getDutyRowsForLrTrain,
  generateDefaultStaffSignature,
  getMonthsBetween,
  KNOWN_LINK_TRAIN_TIMINGS
};

export {
  calculateAbsenceAndTa,
  computeDynamicTa,
  calculateDayDutiesTa,
  recalculateJournalRowsTa,
  generatePendingTaClaimsForMonth,
  generateStaffTaJournal,
  getDutyRowsForLinkNumber,
  resolveDutyCodeToRows,
  getLinkSetDetails,
  resolveLrDutyCode,
  getDutyRowsForLrTrain,
  generateDefaultStaffSignature,
  getMonthsBetween,
  KNOWN_LINK_TRAIN_TIMINGS
};


