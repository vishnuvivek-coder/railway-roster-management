import React, { useState, useEffect, useMemo } from 'react';
import { KNOWN_LINK_SETS, getLinkSetDetails } from './DutyEditModal';
import { ShiftLrToLinkModal } from './ShiftLrToLinkModal';

const QUICK_CODES = [
  { code: 'R', label: 'Weekly Rest', color: '#9ca3af', bg: 'rgba(156, 163, 175, 0.15)', border: 'rgba(156, 163, 175, 0.35)' },
  { code: 'S', label: 'Sick / Medical', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.18)', border: 'rgba(239, 68, 68, 0.4)' },
  { code: 'LAP', label: 'Leave on Avg Pay', color: '#f43f5e', bg: 'rgba(244, 63, 94, 0.18)', border: 'rgba(244, 63, 94, 0.4)' },
  { code: 'CL', label: 'Casual Leave', color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.18)', border: 'rgba(6, 182, 212, 0.4)' },
  { code: 'CR', label: 'Compensatory Rest', color: '#a78bfa', bg: 'rgba(139, 92, 246, 0.18)', border: 'rgba(139, 92, 246, 0.4)' },
  { code: 'L', label: 'Leave', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.4)' },
  { code: 'CAP', label: 'Child Care / CAP', color: '#818cf8', bg: 'rgba(99, 102, 241, 0.18)', border: 'rgba(99, 102, 241, 0.4)' }
];

const TWO_TRAIN_PRESETS = [
  { label: '20630 / 17231', t1: '20630', f1: 'GNT', to1: 'BZA', d1: '06:00', a1: '07:15', t2: '17231', f2: 'BZA', to2: 'GNT', d2: '13:50', a2: '15:20', desc: 'GNT-BZA-GNT Connected Day Duty' },
  { label: '17252 / 12604', t1: '17252', f1: 'DHNE', to1: 'GNT', d1: '15:30', a1: '23:10', t2: '12604', f2: 'GNT', to2: 'MAS', d2: '22:00', a2: '05:45', desc: 'DHNE Arr ➔ GNT Dep to MAS' },
  { label: '17244 / 20629', t1: '17244', f1: 'RGDA', to1: 'GNT', d1: '15:30', a1: '04:30', t2: '20629', f2: 'GNT', to2: 'TPTY', d2: '19:10', a2: '01:50', desc: 'RGDA Arr ➔ GNT Dep to TPTY' },
  { label: '12805 / 12806', t1: '12805', f1: 'BZA', to1: 'GNT', d1: '12:00', a1: '13:15', t2: '12806', f2: 'GNT', to2: 'BZA', d2: '14:30', a2: '15:30', desc: 'BZA-GNT-BZA Janmabhoomi' },
  { label: '17239 / 17240', t1: '17239', f1: 'GNT', to1: 'BZA', d1: '08:00', a1: '09:00', t2: '17240', f2: 'BZA', to2: 'GNT', d2: '17:00', a2: '18:00', desc: 'Simhadri Intercity Pair' },
  { label: '17281 / 17282', t1: '17281', f1: 'GNT', to1: 'NS', d1: '17:45', a1: '22:30', t2: '17282', f2: 'NS', to2: 'GNT', d2: '06:00', a2: '10:45', desc: 'GNT-NS-GNT Express' },
  { label: '17646 / 12796', t1: '17646', f1: 'GNT', to1: 'SC', d1: '07:15', a1: '14:30', t2: '12796', f2: 'SC', to2: 'BZA', d2: '17:30', a2: '23:20', desc: 'GNT-SC ➔ SC-BZA Exp' },
  { label: '17041 / 17042', t1: '17041', f1: 'GNT', to1: 'RU', d1: '12:20', a1: '19:45', t2: '17042', f2: 'RU', to2: 'GNT', d2: '10:40', a2: '17:40', desc: 'GNT-RU-GNT Service' },
  { label: '17607 / 17608', t1: '17607', f1: 'GNT', to1: 'RU', d1: '12:20', a1: '19:30', t2: '17608', f2: 'RU', to2: 'GNT', d2: '12:10', a2: '19:20', desc: 'GNT-RU-GNT Return' },
  { label: '07227 / 07228', t1: '07227', f1: 'GNT', to1: 'CHZ', d1: '06:00', a1: '12:30', t2: '07228', f2: 'CHZ', to2: 'GNT', d2: '05:30', a2: '12:00', desc: 'GNT-CHZ-GNT Express' }
];

const NON_DAILY_MULTI_DAY_SERVICES = [
  {
    id: '22882_22881',
    name: 'BBS-PUNE Exp (Link #60)',
    linkNumber: 60,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '22882', from: 'GNT', to: 'WADI', depTime: '10:35', arrTime: '21:10', coaches: 'SL / AC', dutyCode: '22882', remarks: 'BBS-PUNE Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '22881', from: 'WADI', to: 'GNT', depTime: '16:55', arrTime: '02:05', coaches: 'SL / AC', dutyCode: '22881', remarks: 'PUNE-BBS Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '02:05', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 02:05 • 8h HQ Rest till 10:05 • Available (AVL)' }
    ]
  },
  {
    id: '17221_17222_WED',
    name: 'COA-LTT Exp (Link #61 - Wed Run)',
    linkNumber: 61,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '17221', from: 'GNT', to: 'WADI', depTime: '13:35', arrTime: '00:05', coaches: 'SL / AC', dutyCode: '17221', remarks: 'COA-LTT Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '17222', from: 'WADI', to: 'GNT', depTime: '23:00', arrTime: '08:15', coaches: 'SL / AC', dutyCode: '17222', remarks: 'LTT-COA Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '08:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 08:15 • 8h HQ Rest till 16:15 • Available (AVL)' }
    ]
  },
  {
    id: '17221_17222_SAT',
    name: 'COA-LTT Exp (Link #61 - Sat Run)',
    linkNumber: 61,
    serviceDays: ['SAT'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '17221', from: 'GNT', to: 'WADI', depTime: '13:35', arrTime: '00:05', coaches: 'SL / AC', dutyCode: '17221', remarks: 'COA-LTT Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '17222', from: 'WADI', to: 'GNT', depTime: '23:00', arrTime: '08:15', coaches: 'SL / AC', dutyCode: '17222', remarks: 'LTT-COA Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (MON)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '08:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 08:15 • 8h HQ Rest till 16:15 • Available (AVL)' }
    ]
  },
  {
    id: '17069_17262',
    name: 'GNT-TPTY / RU-GNT Exp (Link #62)',
    linkNumber: 62,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '17069', from: 'GNT', to: 'RU', depTime: '22:40', arrTime: '07:15', coaches: 'SL / AC', dutyCode: '17069', remarks: 'GNT-TPTY / RU Exp (GNT-RU)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '17262', from: 'TPTY', to: 'GNT', depTime: '19:25', arrTime: '07:20', coaches: 'SL / AC', dutyCode: '17262', remarks: 'TPTY-GNT Exp (TPTY-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '07:20', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 07:20 • 8h HQ Rest till 15:20 • Available (AVL)' }
    ]
  },
  {
    id: '17261_17070',
    name: 'GNT-TPTY-RU-GNT Exp',
    linkNumber: null,
    serviceDays: ['THU'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (THU)', train: '17261', from: 'GNT', to: 'TPTY', depTime: '16:30', arrTime: '03:50', coaches: 'SL / AC', dutyCode: '17261', remarks: 'GNT-TPTY Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '17070', from: 'RU', to: 'GNT', depTime: '22:40', arrTime: '05:15', coaches: 'SL / AC', dutyCode: '17070', remarks: 'RU-GNT Exp' },
      { dayIndex: 3, dayLabel: 'Day 3 (SAT)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '05:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 05:15 • 8h HQ Rest till 13:15 • Available (AVL)' }
    ]
  },
  {
    id: '17231_17232_SUN',
    name: 'BZA-CHZ-BZA Exp (Sun Run)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '17231', from: 'BZA', to: 'CHZ', depTime: '13:50', arrTime: '20:40', coaches: 'SL / AC', dutyCode: '17231', remarks: 'BZA-CHZ Exp (or 07029)' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '17232', from: 'CHZ', to: 'BZA', depTime: '23:40', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17232', remarks: 'CHZ-BZA Exp (Arr 06:25)' }
    ]
  },
  {
    id: '17231_17232_FRI',
    name: 'BZA-CHZ-BZA Exp (Fri Run)',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '17231', from: 'BZA', to: 'CHZ', depTime: '13:50', arrTime: '20:40', coaches: 'SL / AC', dutyCode: '17231', remarks: 'BZA-CHZ Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SAT)', train: '17232', from: 'CHZ', to: 'BZA', depTime: '23:40', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17232', remarks: 'CHZ-BZA Exp (Arr 06:25)' }
    ]
  },
  {
    id: '02811_02812',
    name: 'GNT-DMM-BZA Spl',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '02811', from: 'GNT', to: 'DMM', depTime: '08:30', arrTime: '21:00', coaches: 'SL / AC', dutyCode: '02811', remarks: 'GNT-DMM Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '02812', from: 'DMM', to: 'BZA', depTime: '08:30', arrTime: '18:00', coaches: 'SL / AC', dutyCode: '02812', remarks: 'DMM-BZA Spl' }
    ]
  },
  {
    id: '07609_07610',
    name: 'GNT-RU-GNT Spl',
    linkNumber: null,
    serviceDays: ['MON'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (MON)', train: '07609', from: 'GNT', to: 'RU', depTime: '02:55', arrTime: '09:30', coaches: 'SL / AC', dutyCode: '07609', remarks: 'GNT-RU Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07610', from: 'RU', to: 'GNT', depTime: '13:35', arrTime: '10:00', coaches: 'SL / AC', dutyCode: '07610', remarks: 'RU-GNT Spl (Arr 10:00)' }
    ]
  },
  {
    id: '07615_07616',
    name: 'GNT-RU-GNT Spl',
    linkNumber: null,
    serviceDays: ['TUE'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (TUE)', train: '07615', from: 'GNT', to: 'RU', depTime: '23:10', arrTime: '08:10', coaches: 'SL / AC', dutyCode: '07615', remarks: 'GNT-RU Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (WED)', train: '07616', from: 'RU', to: 'GNT', depTime: '07:30', arrTime: '15:05', coaches: 'SL / AC', dutyCode: '07616', remarks: 'RU-GNT Spl' }
    ]
  },
  {
    id: '17041_17042',
    name: 'GNT-RU-GNT Exp',
    linkNumber: null,
    serviceDays: ['TUE'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (TUE)', train: '17041', from: 'GNT', to: 'RU', depTime: '12:20', arrTime: '19:20', coaches: 'SL / AC', dutyCode: '17041', remarks: 'GNT-RU Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (WED)', train: '17042', from: 'RU', to: 'GNT', depTime: '10:40', arrTime: '17:40', coaches: 'SL / AC', dutyCode: '17042', remarks: 'RU-GNT Exp' }
    ]
  },
  {
    id: '12604_16357',
    name: 'GNT-MAS-MS-GNT Exp',
    linkNumber: null,
    serviceDays: ['THU'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (THU)', train: '12604', from: 'GNT', to: 'MAS', depTime: '22:00', arrTime: '05:40', coaches: 'SL / AC', dutyCode: '12604', remarks: 'GNT-MAS Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '16357', from: 'MS', to: 'GNT', depTime: '13:00', arrTime: '21:10', coaches: 'SL / AC', dutyCode: '16357', remarks: 'MS-GNT Exp' }
    ]
  },
  {
    id: '18063_18064',
    name: 'GNT-DMM-GNT Exp',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '18063', from: 'GNT', to: 'DMM', depTime: '09:45', arrTime: '20:30', coaches: 'SL / AC', dutyCode: '18063', remarks: 'GNT-DMM Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SAT)', train: '18064', from: 'DMM', to: 'GNT', depTime: '08:15', arrTime: '19:25', coaches: 'SL / AC', dutyCode: '18064', remarks: 'DMM-GNT Exp' }
    ]
  },
  {
    id: '07193_07194',
    name: 'HYB-QLN-HYB Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SAT'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '07193', from: 'GNT', to: 'PER', depTime: '05:40', arrTime: '14:00', coaches: 'SL / AC', dutyCode: '07193', remarks: 'HYB-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '07194', from: 'PER', to: 'GNT', depTime: '22:15', arrTime: '07:15', coaches: 'SL / AC', dutyCode: '07194', remarks: 'QLN-HYB Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07180_07181',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '07180', from: 'GNT', to: 'PER', depTime: '01:50', arrTime: '10:40', coaches: 'SL / AC', dutyCode: '07180', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '07181', from: 'PER', to: 'GNT', depTime: '22:15', arrTime: '07:15', coaches: 'SL / AC', dutyCode: '07181', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07195_07196',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '07195', from: 'GNT', to: 'PER', depTime: '12:45', arrTime: '20:30', coaches: 'SL / AC', dutyCode: '07195', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07196', from: 'PER', to: 'GNT', depTime: '02:45', arrTime: '17:40', coaches: 'SL / AC', dutyCode: '07196', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07197_07198',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['WED'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '07197', from: 'GNT', to: 'PER', depTime: '12:45', arrTime: '20:30', coaches: 'SL / AC', dutyCode: '07197', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '07198', from: 'PER', to: 'GNT', depTime: '02:45', arrTime: '17:40', coaches: 'SL / AC', dutyCode: '07198', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07199_07200',
    name: 'CHZ-QLN-CHZ Special (BZA-PER)',
    linkNumber: null,
    serviceDays: ['WED'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '07199', from: 'BZA', to: 'PER', depTime: '12:45', arrTime: '20:30', coaches: 'SL / AC', dutyCode: '07199', remarks: 'CHZ-QLN Spl • Beat: BZA-PER (BZA Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '07200', from: 'PER', to: 'BZA', depTime: '02:45', arrTime: '17:40', coaches: 'SL / AC', dutyCode: '07200', remarks: 'QLN-CHZ Spl • Beat: PER-BZA (BZA Divn)' }
    ]
  },
  {
    id: '07189_07190',
    name: 'NED-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '07189', from: 'GNT', to: 'PER', depTime: '01:50', arrTime: '10:40', coaches: 'SL / AC', dutyCode: '07189', remarks: 'NED-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07190', from: 'PER', to: 'GNT', depTime: '22:15', arrTime: '07:15', coaches: 'SL / AC', dutyCode: '07190', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '16358_12603',
    name: 'GNT-MS-MAS-GNT Exp',
    linkNumber: null,
    serviceDays: ['SAT'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '16358', from: 'GNT', to: 'MS', depTime: '14:00', arrTime: '22:55', coaches: 'SL / AC', dutyCode: '16358', remarks: 'GNT-MS Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '12603', from: 'MAS', to: 'GNT', depTime: '16:45', arrTime: '23:25', coaches: 'SL / AC', dutyCode: '12603', remarks: 'MAS-GNT Exp' }
    ]
  },
  {
    id: '17646_17625',
    name: 'GNT-SC-KCG-RAL Exp',
    linkNumber: null,
    serviceDays: ['MON'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (MON)', train: '17646', from: 'GNT', to: 'SC', depTime: '08:50', arrTime: '16:00', coaches: 'SL / AC', dutyCode: '17646', remarks: 'GNT-SC Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '17625', from: 'KCG', to: 'RAL', depTime: '22:20', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17625', remarks: 'KCG-RAL Exp' }
    ]
  },
  {
    id: '17425_17426',
    name: 'GNT-SC-GNT Exp',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '17425', from: 'GNT', to: 'SC', depTime: '10:40', arrTime: '16:00', coaches: 'SL / AC', dutyCode: '17425', remarks: 'GNT-SC Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '17426', from: 'SC', to: 'GNT', depTime: '11:40', arrTime: '17:10', coaches: 'SL / AC', dutyCode: '17426', remarks: 'SC-GNT Exp' }
    ]
  }
];

export interface LRListProps {
  isAdmin?: boolean;
  authToken?: string;
  API_BASE?: string;
  allLinksList?: any[];
  categories?: any[];
}

export default function LRList({ isAdmin, authToken, API_BASE = '/api', allLinksList: propLinksList, categories: propCategories }: LRListProps) {
  const [year, setYear] = useState(2026);
  const [month, setMonth] = useState(9);
  const [sheetData, setSheetData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const getAuthToken = () => authToken || localStorage.getItem('railway_auth_token') || localStorage.getItem('token') || localStorage.getItem('railway_roster_token');

  // Links state: fallback fetch if not passed as prop
  const [internalLinksList, setInternalLinksList] = useState([]);
  const linksList = (Array.isArray(propLinksList) && propLinksList.length > 0) ? propLinksList : internalLinksList;

  useEffect(() => {
    if (!Array.isArray(propLinksList) || propLinksList.length === 0) {
      fetch(`${API_BASE}/links`)
        .then(res => res.json())
        .then(data => { if (Array.isArray(data)) setInternalLinksList(data); })
        .catch(() => {});
    }
  }, [propLinksList, API_BASE]);

  // Active cell edit modal
  const [editModal, setEditModal] = useState(null);
  const [dutyAssignTab, setDutyAssignTab] = useState('LINK'); // 'LINK' | 'NON_DAILY' | 'CUSTOM' | 'TWO_TRAINS' | 'QUICK'
  const [selectedLinkCat, setSelectedLinkCat] = useState(1); // 1 = COR, 2 = Sleeper
  const [linkSearch, setLinkSearch] = useState('');
  const [nonDailySearch, setNonDailySearch] = useState('');
  const [selectedLink, setSelectedLink] = useState(null);
  const [selectedService, setSelectedService] = useState(null);
  const [inputCode, setInputCode] = useState('');
  const [inputRemarks, setInputRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncingDaily, setSyncingDaily] = useState(false);
  const [syncNotice, setSyncNotice] = useState(null);
  const [twoTrainsData, setTwoTrainsData] = useState({
    train1: '',
    from1: 'GNT',
    to1: '',
    dep1: '',
    arr1: '',
    train2: '',
    from2: '',
    to2: 'GNT',
    dep2: '',
    arr2: '',
    additionalRemarks: ''
  });

  // Reference Drawer / Modal for 2-Day & 3-Day Non-Daily Services
  const [showNonDailyRefModal, setShowNonDailyRefModal] = useState(false);
  const [refSearch, setRefSearch] = useState('');
  const [refDayFilter, setRefDayFilter] = useState('ALL');

  // Add LR Member Modal states
  const [showAddMemberModal, setShowAddMemberModal] = useState(false);
  const [addMode, setAddMode] = useState('existing'); // 'existing' | 'new'
  const [allStaffList, setAllStaffList] = useState([]);
  const [loadingStaffList, setLoadingStaffList] = useState(false);
  const [newMemberForm, setNewMemberForm] = useState({
    existing_staff_id: '',
    name: '',
    designation: 'CCTC',
    rest_day: 'MON',
    pf_no: '',
    hrms_id: ''
  });
  const [savingMember, setSavingMember] = useState(false);

  // Edit LR Member Modal states
  const [memberToEdit, setMemberToEdit] = useState(null);
  const [editMemberForm, setEditMemberForm] = useState({
    name: '',
    designation: 'CCTC',
    rest_day: 'MON',
    pf_no: '',
    hrms_id: '',
    is_relieved: false,
    relieved_note: ''
  });
  const [savingEditMember, setSavingEditMember] = useState(false);

  // Remove LR Member Confirmation states
  const [memberToRemove, setMemberToRemove] = useState(null);
  const [removePermanent, setRemovePermanent] = useState(false);
  const [removingStaffId, setRemovingStaffId] = useState(null);

  // Shift LR Member to Regular Link modal target
  const [memberToShift, setMemberToShift] = useState<any>(null);

  // Fetch available staff database to select from
  const fetchAvailableStaff = async () => {
    try {
      setLoadingStaffList(true);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/staff`, {
        headers: {
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        }
      });
      const data = await res.json();
      if (Array.isArray(data)) {
        setAllStaffList(data);
      }
    } catch (err) {
      console.error('Failed to fetch staff list:', err);
    } finally {
      setLoadingStaffList(false);
    }
  };

  // Staff members eligible for transfer to Leave Reserve (exclude members already in Cat 4)
  const nonCat4Staff = useMemo(() => {
    if (!allStaffList || allStaffList.length === 0) return [];
    const currentLrIds = new Set(sheetData?.staff?.map(s => s.staffId) || []);
    return allStaffList.filter(s => s.category_id !== 4 && !currentLrIds.has(s.id));
  }, [allStaffList, sheetData]);

  const handleSelectExistingStaff = (staffId) => {
    const selected = allStaffList.find(s => s.id === parseInt(staffId, 10));
    if (selected) {
      setNewMemberForm(prev => ({
        ...prev,
        existing_staff_id: selected.id,
        name: selected.name || '',
        designation: selected.designation || 'CCTC',
        rest_day: selected.rest_day || 'MON',
        pf_no: selected.pf_no || '',
        hrms_id: selected.hrms_id || ''
      }));
    } else {
      setNewMemberForm(prev => ({ ...prev, existing_staff_id: '' }));
    }
  };

  const handleAddMember = async (e) => {
    if (e) e.preventDefault();
    try {
      setSavingMember(true);
      const token = getAuthToken();
      const payload = addMode === 'existing'
        ? {
            existing_staff_id: parseInt(newMemberForm.existing_staff_id, 10),
            designation: newMemberForm.designation,
            rest_day: newMemberForm.rest_day,
            pf_no: newMemberForm.pf_no,
            hrms_id: newMemberForm.hrms_id
          }
        : {
            name: newMemberForm.name,
            designation: newMemberForm.designation,
            rest_day: newMemberForm.rest_day,
            pf_no: newMemberForm.pf_no,
            hrms_id: newMemberForm.hrms_id
          };

      if (addMode === 'existing' && !payload.existing_staff_id) {
        alert('Please choose an employee to transfer to Leave Reserve.');
        return;
      }
      if (addMode === 'new' && (!payload.name || !payload.name.trim())) {
        alert('Please enter employee name.');
        return;
      }

      const res = await fetch(`${API_BASE}/lr-sheet/add-member`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to add LR member');
      }

      setShowAddMemberModal(false);
      setNewMemberForm({
        existing_staff_id: '',
        name: '',
        designation: 'CCTC',
        rest_day: 'MON',
        pf_no: '',
        hrms_id: ''
      });
      setSyncNotice(data.message || 'Staff member added to Leave Reserve successfully!');
      await fetchSheet(year, month);
      setTimeout(() => setSyncNotice(null), 6000);

      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { source: 'lr_add_member', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error adding LR member: ' + err.message);
    } finally {
      setSavingMember(false);
    }
  };

  const handleRemoveMember = async () => {
    if (!memberToRemove) return;
    try {
      setRemovingStaffId(memberToRemove.staffId);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/lr-sheet/remove-member`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify({
          staff_id: memberToRemove.staffId,
          permanent_delete: removePermanent
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to remove member');
      }

      setMemberToRemove(null);
      setRemovePermanent(false);
      setSyncNotice(data.message || 'Member removed from Leave Reserve successfully.');
      await fetchSheet(year, month);
      setTimeout(() => setSyncNotice(null), 6000);

      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { source: 'lr_remove_member', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error removing LR member: ' + err.message);
    } finally {
      setRemovingStaffId(null);
    }
  };

  const handleOpenEditMember = (staff) => {
    setMemberToEdit(staff);
    setEditMemberForm({
      name: staff.name || '',
      designation: staff.designation || 'CCTC',
      rest_day: staff.restDay && staff.restDay !== '-' ? staff.restDay : 'MON',
      pf_no: staff.pfNo || '',
      hrms_id: staff.hrmsId || '',
      is_relieved: !!staff.isRelieved,
      relieved_note: staff.relievedNote || 'RELIEVED TO ZRTI / MLY'
    });
  };

  const handleSaveEditMember = async (e) => {
    if (e) e.preventDefault();
    if (!memberToEdit) return;
    if (!editMemberForm.name || !editMemberForm.name.trim()) {
      alert('Please enter employee name.');
      return;
    }

    try {
      setSavingEditMember(true);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/lr-sheet/edit-member`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify({
          staff_id: memberToEdit.staffId,
          name: editMemberForm.name,
          designation: editMemberForm.designation,
          rest_day: editMemberForm.is_relieved ? '-' : editMemberForm.rest_day,
          pf_no: editMemberForm.pf_no,
          hrms_id: editMemberForm.hrms_id,
          is_relieved: editMemberForm.is_relieved,
          relieved_note: editMemberForm.relieved_note
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update member');
      }

      setMemberToEdit(null);
      setSyncNotice(data.message || 'Staff member updated successfully!');
      await fetchSheet(year, month);
      setTimeout(() => setSyncNotice(null), 5000);

      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { source: 'lr_edit_member', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error updating LR member: ' + err.message);
    } finally {
      setSavingEditMember(false);
    }
  };

  const fetchSheet = async (targetYear = year, targetMonth = month) => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch(`${API_BASE}/lr-sheet?year=${targetYear}&month=${targetMonth}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to fetch Leave Reserve sheet');
      }
      setSheetData(data);
    } catch (err) {
      console.error('Error loading LR sheet:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSyncFromDailyDuty = async () => {
    try {
      setSyncingDaily(true);
      const res = await fetch(`${API_BASE}/lr-sheet/sync-from-daily-duty`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year, month })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to sync with Daily Duty Sheet');
      }
      setSyncNotice(data.message || 'Daily duty sheet checked and synchronized up to date.');
      await fetchSheet(year, month);
      setTimeout(() => setSyncNotice(null), 6000);
    } catch (err) {
      alert('Sync error: ' + err.message);
    } finally {
      setSyncingDaily(false);
    }
  };

  useEffect(() => {
    fetchSheet(year, month);
  }, [year, month]);

  // Real-time reactive listener: when duties are assigned anywhere in the system, auto-refresh LR sheet
  useEffect(() => {
    const handleDutyUpdate = (e) => {
      if (e && e.detail && e.detail.source === 'lr_sheet') return;
      fetchSheet(year, month);
    };
    window.addEventListener('railway_duty_allotment_updated', handleDutyUpdate);
    window.addEventListener('railway_roster_data_updated', handleDutyUpdate);
    return () => {
      window.removeEventListener('railway_duty_allotment_updated', handleDutyUpdate);
      window.removeEventListener('railway_roster_data_updated', handleDutyUpdate);
    };
  }, [year, month]);

  const handleSaveCell = async (newCode, newRemarks = '', linkNum = null, targetCatId = null) => {
    if (!editModal) return;
    const targetStaffId = editModal.staff.staffId;
    const targetDateStr = editModal.day.dateStr;

    try {
      setSaving(true);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/lr-sheet/cell`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify({
          staff_id: targetStaffId,
          date: targetDateStr,
          duty_code: newCode ? newCode.trim() : '',
          remarks: newRemarks ? newRemarks.trim() : '',
          link_number: linkNum,
          target_category_id: targetCatId
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update cell');
      }

      // Update local state smoothly
      setSheetData(prev => {
        if (!prev) return prev;
        const newRecords = { ...prev.records };
        const key = `${targetStaffId}_${targetDateStr}`;
        if (!newCode || newCode.trim() === '') {
          delete newRecords[key];
        } else {
          newRecords[key] = {
            dutyCode: newCode.trim(),
            remarks: newRemarks,
            link_number: linkNum,
            target_category_id: targetCatId
          };
        }
        return { ...prev, records: newRecords };
      });

      setEditModal(null);
      setSelectedService(null);
      setSelectedLink(null);
      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { staffId: targetStaffId, date: targetDateStr, source: 'lr_sheet', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error updating cell: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Unified save triggered on Enter key or clicking Save button
  const handleModalSave = (e?: any) => {
    if (e && e.preventDefault) e.preventDefault();
    if (saving || !editModal) return;

    if (dutyAssignTab === 'TWO_TRAINS') {
      const t1 = twoTrainsData.train1.trim();
      const t2 = twoTrainsData.train2.trim();
      if (t1 && t2) {
        const code = `${t1} / ${t2}`;
        const parts: string[] = [];
        const f1 = twoTrainsData.from1.trim() || 'GNT';
        const to1 = twoTrainsData.to1.trim() || '---';
        const d1 = twoTrainsData.dep1.trim();
        const a1 = twoTrainsData.arr1.trim();
        parts.push(`Tr 1: ${t1} (${f1}${d1 ? ' ' + d1 : ''} ➔ ${to1}${a1 ? ' ' + a1 : ''})`);

        const f2 = twoTrainsData.from2.trim() || to1 || '---';
        const to2 = twoTrainsData.to2.trim() || 'GNT';
        const d2 = twoTrainsData.dep2.trim();
        const a2 = twoTrainsData.arr2.trim();
        parts.push(`Tr 2: ${t2} (${f2}${d2 ? ' ' + d2 : ''} ➔ ${to2}${a2 ? ' ' + a2 : ''})`);

        if (twoTrainsData.additionalRemarks && twoTrainsData.additionalRemarks.trim()) {
          parts.push(twoTrainsData.additionalRemarks.trim());
        }
        const fullRemarks = parts.join(' • ');
        handleSaveCell(code, fullRemarks);
        return;
      }
    }
    if (dutyAssignTab === 'NON_DAILY' && selectedService) {
      handleApplyMultiDayService(selectedService);
      return;
    }
    if (dutyAssignTab === 'LINK' && linkSetInfo && linkSetInfo.isSet) {
      handleApplyMultiDayLinkSet(linkSetInfo);
      return;
    }
    if (inputCode && inputCode.trim()) {
      handleSaveCell(inputCode, inputRemarks, selectedLink?.link_number || null, selectedLink?.category_id || null);
      return;
    }
    if (selectedLink) {
      handleSaveCell(`Link ${selectedLink.link_number}`, inputRemarks || selectedLink.train_number || '', selectedLink.link_number, selectedLink.category_id);
      return;
    }
  };

  // Multi-day Link Set details computation for the selected regular link
  const linkSetInfo = useMemo(() => {
    if (!selectedLink) return null;
    const catId = selectedLink.category_id;
    const linkNum = selectedLink.link_number;
    const setDetails = getLinkSetDetails(catId, linkNum);
    if (!setDetails || setDetails.setLinks.length <= 1) return null;

    const activeDate = editModal?.day?.dateStr || `${year}-${String(month).padStart(2, '0')}-01`;

    const legs = setDetails.setLinks.map((lNum, idx) => {
      const candidates = (linksList || []).filter(l => l.category_id === catId && l.link_number === lNum);
      const match = candidates.find(l => selectedLink?.link_set_id && l.link_set_id === selectedLink.link_set_id)
        || candidates.find(l => (!l.effective_from || l.effective_from <= activeDate) && (!l.effective_to || l.effective_to >= activeDate))
        || candidates[0];

      return {
        linkNumber: lNum,
        dayOffset: idx,
        dayIndexInSet: idx + 1,
        trainNumbers: match?.train_numbers || `Link #${lNum}`,
        route: match ? `${match.from_station || 'GNT'} ➔ ${match.to_station || '---'}` : '-',
        coaches: match?.coaches || '-',
        dutyCode: `Link ${lNum}`,
        remarks: `${catId === 1 ? 'COR' : 'SL'} Link #${lNum} (Day ${idx + 1} of ${setDetails.setLength}-Day Set)`
      };
    });

    return {
      setLength: setDetails.setLength,
      setLinks: setDetails.setLinks,
      legs
    };
  }, [selectedLink, linksList, editModal, year, month]);

  // Available regular links filtered by selected category (COR or Sleeper) and search query
  const filteredAvailableLinks = useMemo(() => {
    if (!linksList || linksList.length === 0) return [];
    const activeDate = editModal?.day?.dateStr || `${year}-${String(month).padStart(2, '0')}-01`;

    // Filter by category, non-rest, and active date range
    let list = linksList.filter(l => {
      if (l.category_id !== selectedLinkCat || l.is_rest) return false;
      if (l.status === 'draft') return false;
      const effFrom = l.effective_from;
      const effTo = l.effective_to;
      if (effFrom && effFrom > activeDate) return false;
      if (effTo && effTo < activeDate) return false;
      return true;
    });

    // Fallback: If date range filtering removed all links (e.g. untracked or future dates), retain non-rest
    if (list.length === 0) {
      list = linksList.filter(l => l.category_id === selectedLinkCat && !l.is_rest && l.status !== 'draft');
    }

    // Deduplicate by link_number so each link number appears only once, picking the latest/best match
    const dedupedMap = new Map();
    for (const l of list) {
      const existing = dedupedMap.get(l.link_number);
      if (!existing) {
        dedupedMap.set(l.link_number, l);
      } else {
        const existingEff = existing.effective_from || '';
        const currentEff = l.effective_from || '';
        if (currentEff > existingEff || (currentEff === existingEff && (l.id || 0) > (existing.id || 0))) {
          dedupedMap.set(l.link_number, l);
        }
      }
    }
    list = Array.from(dedupedMap.values());

    if (linkSearch.trim()) {
      const q = linkSearch.trim().toLowerCase();
      list = list.filter(l =>
        String(l.link_number).includes(q) ||
        (l.train_numbers && l.train_numbers.toLowerCase().includes(q)) ||
        (l.from_station && l.from_station.toLowerCase().includes(q)) ||
        (l.to_station && l.to_station.toLowerCase().includes(q)) ||
        (l.set_name && l.set_name.toLowerCase().includes(q))
      );
    }
    return list.sort((a, b) => Number(a.link_number) - Number(b.link_number));
  }, [linksList, selectedLinkCat, linkSearch, editModal, year, month]);

  // Filtered Non-Daily 2/3-Day Services for active modal search
  const filteredNonDailyServices = useMemo(() => {
    const allServices = sheetData?.nonDailyServices || NON_DAILY_MULTI_DAY_SERVICES;
    if (!nonDailySearch || !nonDailySearch.trim()) return allServices;
    const q = nonDailySearch.toLowerCase().trim();
    return allServices.filter(service => {
      const nameMatch = (service.name || '').toLowerCase().includes(q);
      const daysMatch = (service.serviceDays || []).some(d => d.toLowerCase().includes(q));
      const legsMatch = (service.legs || []).some(leg =>
        (leg.train || '').toLowerCase().includes(q) ||
        (leg.dutyCode || '').toLowerCase().includes(q) ||
        (leg.from || '').toLowerCase().includes(q) ||
        (leg.to || '').toLowerCase().includes(q) ||
        (leg.remarks || '').toLowerCase().includes(q)
      );
      return nameMatch || daysMatch || legsMatch;
    });
  }, [sheetData?.nonDailyServices, nonDailySearch]);

  // 1-Click Multi-Day Link Set Booking for LR Staff
  const handleAssignLinkSet = async (linkSet) => {
    if (!editModal || !linkSet || !selectedLink) return;
    const staffId = editModal.staff.staffId;
    const startDateObj = new Date(editModal.day.dateStr + 'T12:00:00');

    const updates = [];
    const localRecordUpdates = {};

    for (let i = 0; i < linkSet.legs.length; i++) {
      const leg = linkSet.legs[i];
      const legDate = new Date(startDateObj);
      legDate.setDate(legDate.getDate() + i);
      const y = legDate.getFullYear();
      const m = String(legDate.getMonth() + 1).padStart(2, '0');
      const d = String(legDate.getDate()).padStart(2, '0');
      const legDateStr = `${y}-${m}-${d}`;

      updates.push({
        staff_id: staffId,
        date: legDateStr,
        duty_code: leg.dutyCode,
        remarks: leg.remarks,
        link_number: leg.linkNumber,
        target_category_id: selectedLink.category_id
      });

      localRecordUpdates[`${staffId}_${legDateStr}`] = {
        dutyCode: leg.dutyCode,
        remarks: leg.remarks,
        link_number: leg.linkNumber,
        target_category_id: selectedLink.category_id
      };
    }

    try {
      setSaving(true);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/lr-sheet/batch-update`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify({ updates })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to assign complete link set');
      }

      setSheetData(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          records: {
            ...prev.records,
            ...localRecordUpdates
          }
        };
      });

      const msg = `⚡ LR Duty Booked: Assigned Complete ${linkSet.setLength}-Day Link Set (${linkSet.legs.map(l => `Link #${l.linkNumber}`).join(' ➔ ')}) to ${editModal.staff.name}!`;
      setSyncNotice(msg);
      setTimeout(() => setSyncNotice(null), 6000);
      setEditModal(null);
      setSelectedService(null);
      setSelectedLink(null);

      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { staffId, source: 'lr_sheet', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error booking link set: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // 1-Click Multi-Day Round Trip Booking
  const handleAssignMultiDayService = async (service) => {
    if (!editModal || !service) return;
    const staffId = editModal.staff.staffId;
    const startDateObj = new Date(editModal.day.dateStr + 'T12:00:00');

    const updates = [];
    const localRecordUpdates = {};

    for (let i = 0; i < service.legs.length; i++) {
      const leg = service.legs[i];
      const legDate = new Date(startDateObj);
      legDate.setDate(legDate.getDate() + i);
      const y = legDate.getFullYear();
      const m = String(legDate.getMonth() + 1).padStart(2, '0');
      const d = String(legDate.getDate()).padStart(2, '0');
      const legDateStr = `${y}-${m}-${d}`;

      updates.push({
        staff_id: staffId,
        date: legDateStr,
        duty_code: leg.dutyCode,
        remarks: leg.remarks
      });

      localRecordUpdates[`${staffId}_${legDateStr}`] = {
        dutyCode: leg.dutyCode,
        remarks: leg.remarks,
        isNonDaily: true,
        multiDayInfo: {
          serviceName: service.name,
          dayNumber: i + 1,
          totalDays: service.totalDays,
          dayRole: leg.dayLabel,
          trainNo: leg.train,
          route: `${leg.from} ➔ ${leg.to}`,
          depTime: leg.depTime,
          arrTime: leg.arrTime,
          coaches: leg.coaches
        }
      };
    }

    try {
      setSaving(true);
      const token = getAuthToken();
      const res = await fetch(`${API_BASE}/lr-sheet/batch-update`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify({ updates })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to assign multi-day service');
      }

      setSheetData(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          records: {
            ...prev.records,
            ...localRecordUpdates
          }
        };
      });

      const savedDays = data.savedCount !== undefined ? data.savedCount : service.totalDays;
      const errDays = data.errorCount || 0;
      const errText = Array.isArray(data.errors) && data.errors.length > 0
        ? ` | Errors: ${data.errors.map(e => `${e.date}: ${e.error}`).join('; ')}`
        : '';
      const msg = `⚡ LR Sheet Save for ${editModal.staff.name} (${service.name}): ${savedDays} day(s) saved successfully, ${errDays} had an error.${errText}`;
      setSyncNotice(msg);
      if (errDays > 0) alert(msg);
      setTimeout(() => setSyncNotice(null), errDays > 0 ? 8000 : 6000);
      setEditModal(null);
      setSelectedService(null);
      setSelectedLink(null);

      window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
        detail: { staffId, source: 'lr_sheet', timestamp: Date.now() }
      }));
    } catch (err) {
      alert('Error booking multi-day service: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  // Helper to determine style for badge
  const getBadgeStyle = (code, record = null) => {
    if (!code) return null;
    const clean = code.trim().toUpperCase();
    if (clean === 'AVL' || clean === 'AVAILABLE') {
      return { color: '#34d399', bg: 'rgba(16, 185, 129, 0.25)', border: '#10b981', isAvailable: true };
    }
    if (clean === 'REST_HQ' || clean === 'HQ REST') {
      return { color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.4)', isInHqRest: true };
    }
    if (clean === 'O' || clean === 'ABSENT') {
      return { color: '#ef4444', bg: 'rgba(239, 68, 68, 0.22)', border: 'rgba(239, 68, 68, 0.5)', isAbsent: true };
    }
    if (clean === 'R') {
      return { color: '#9ca3af', bg: 'rgba(156, 163, 175, 0.15)', border: 'rgba(156, 163, 175, 0.4)', isRest: true };
    }
    if (clean === 'S' || clean === 'SICK') {
      return { color: '#ef4444', bg: 'rgba(239, 68, 68, 0.18)', border: 'rgba(239, 68, 68, 0.45)', isSick: true };
    }
    if (clean === 'LAP') {
      return { color: '#f43f5e', bg: 'rgba(244, 63, 94, 0.18)', border: 'rgba(244, 63, 94, 0.45)', isLeave: true };
    }
    if (clean === 'CL') {
      return { color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.18)', border: 'rgba(6, 182, 212, 0.45)', isLeave: true };
    }
    if (clean.startsWith('CR')) {
      return { color: '#a78bfa', bg: 'rgba(139, 92, 246, 0.18)', border: 'rgba(139, 92, 246, 0.45)', isCr: true };
    }
    if (clean === 'L' || clean === 'CAP' || clean === 'LHAP' || clean === 'SCL' || clean === 'CCL' || clean === 'OD') {
      return { color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.45)', isLeave: true };
    }

    // Check if regular link duty (e.g. Link 19, COR Link 1, SL Link 36)
    if (/^(?:(?:COR|SL|CONDUCTOR|SLEEPER)\s*)?(?:LINK|L)[\s#-]*\d+/i.test(code)) {
      const isCor = /COR|CONDUCTOR/i.test(code);
      return {
        color: isCor ? '#facc15' : '#38bdf8',
        bg: isCor ? 'rgba(234, 179, 8, 0.18)' : 'rgba(56, 189, 248, 0.18)',
        border: isCor ? 'rgba(234, 179, 8, 0.5)' : 'rgba(56, 189, 248, 0.5)',
        isTrain: true
      };
    }

    // Check if non-daily train
    const isND = record?.isNonDaily || NON_DAILY_MULTI_DAY_SERVICES.some(s => s.legs.some(l => l.train === clean || l.dutyCode === clean));
    if (isND) {
      return { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.18)', border: 'rgba(56, 189, 248, 0.5)', isTrain: true, isNonDaily: true };
    }

    // Regular train or station duty (e.g. 12603, GTL, TPTY)
    return { color: '#10b981', bg: 'rgba(16, 185, 129, 0.15)', border: 'rgba(16, 185, 129, 0.4)', isTrain: true };
  };

  const filteredStaff = useMemo(() => {
    if (!sheetData?.staff) return [];
    if (!searchQuery.trim()) return sheetData.staff;
    const q = searchQuery.toLowerCase().trim();
    return sheetData.staff.filter(s => 
      s.name.toLowerCase().includes(q) ||
      (s.designation && s.designation.toLowerCase().includes(q)) ||
      (s.restDay && s.restDay.toLowerCase().includes(q))
    );
  }, [sheetData, searchQuery]);

  const filteredRefServices = useMemo(() => {
    const list = sheetData?.nonDailyServices || NON_DAILY_MULTI_DAY_SERVICES;
    return list.filter(s => {
      const matchDay = refDayFilter === 'ALL' || s.serviceDays.includes(refDayFilter);
      const matchQuery = !refSearch.trim() || 
        s.name.toLowerCase().includes(refSearch.toLowerCase()) ||
        s.legs.some(l => l.train.toLowerCase().includes(refSearch.toLowerCase()) || l.from.toLowerCase().includes(refSearch.toLowerCase()) || l.to.toLowerCase().includes(refSearch.toLowerCase()));
      return matchDay && matchQuery;
    });
  }, [sheetData, refDayFilter, refSearch]);

  // Compute staff row statistics
  const getStaffStats = (staff) => {
    if (!sheetData?.days || !sheetData?.records) return { duty: 0, rest: 0, sick: 0, leave: 0, total: 0 };
    let duty = 0, rest = 0, sick = 0, leave = 0;

    sheetData.days.forEach(day => {
      const rec = sheetData.records[`${staff.staffId}_${day.dateStr}`];
      const code = rec ? rec.dutyCode : (day.dayOfWeek === staff.restDay ? 'R' : null);
      if (!code) return;

      const style = getBadgeStyle(code, rec);
      if (style?.isTrain) duty++;
      else if (style?.isRest) rest++;
      else if (style?.isSick) sick++;
      else if (style?.isLeave || style?.isCr) leave++;
    });

    return { duty, rest, sick, leave, total: duty + rest + sick + leave };
  };

  return (
    <div style={{ padding: '4px 0 32px 0' }}>
      {/* Top Header Card */}
      <div className="card" style={{
        padding: '22px',
        marginBottom: '20px',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
        borderRadius: '14px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '1.6rem' }}>🚆</span>
            <div>
              <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0, color: 'var(--primary)' }}>
                LEAVE RESERVE SHEET (LR LIST)
              </h2>
              <p style={{ color: 'var(--color-text-secondary)', margin: '4px 0 0 0', fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span>Monthly Duty & Attendance Register for Leave Reserve Staff • <strong>{sheetData?.monthName || 'September 2026'}</strong></span>
                <span style={{ fontSize: '0.76rem', color: '#10b981', background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.35)', padding: '2px 8px', borderRadius: '12px', fontWeight: 700 }}>
                  ● Live Synced with Daily Duty Sheet
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Controls: Month/Year picker & Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(0,0,0,0.2)', padding: '4px 10px', borderRadius: '8px', border: '1px solid var(--border-glass)' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>Month:</span>
            <select
              className="form-input"
              value={month}
              onChange={(e) => setMonth(parseInt(e.target.value, 10))}
              style={{ padding: '4px 8px', fontSize: '0.84rem', width: 'auto', background: 'transparent', border: 'none' }}
            >
              <option value="1">January</option>
              <option value="2">February</option>
              <option value="3">March</option>
              <option value="4">April</option>
              <option value="5">May</option>
              <option value="6">June</option>
              <option value="7">July</option>
              <option value="8">August</option>
              <option value="9">September</option>
              <option value="10">October</option>
              <option value="11">November</option>
              <option value="12">December</option>
            </select>

            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginLeft: '6px' }}>Year:</span>
            <select
              className="form-input"
              value={year}
              onChange={(e) => setYear(parseInt(e.target.value, 10))}
              style={{ padding: '4px 8px', fontSize: '0.84rem', width: 'auto', background: 'transparent', border: 'none' }}
            >
              <option value="2025">2025</option>
              <option value="2026">2026</option>
              <option value="2027">2027</option>
            </select>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowNonDailyRefModal(true)}
            style={{
              padding: '7px 13px',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: 'rgba(56, 189, 248, 0.14)',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.45)',
              fontWeight: 700
            }}
            title="View 2-Day & 3-Day Non-Daily Services Timetable & Statutory Rest Reference"
          >
            <span>🚆</span> 2/3-Day Non-Daily Schedules
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              if (!sheetData?.days || !sheetData?.staff) return;
              let csv = 'SL. NO,NAME,DESG,REST';
              sheetData.days.forEach(d => { csv += `,${d.dayOfWeek} ${d.dayNum}`; });
              csv += ',DUTY DAYS,REST,SICK,LEAVES,TOTAL\n';

              sheetData.staff.forEach(s => {
                const stats = getStaffStats(s);
                csv += `"${s.slNo}","${s.name}","${s.designation || '-'}","${s.restDay || '-'}"`;
                if (s.isRelieved) {
                  sheetData.days.forEach(() => { csv += ',"RELIEVED TO ZRTI / MLY"'; });
                } else {
                  sheetData.days.forEach(d => {
                    const rec = sheetData.records[`${s.staffId}_${d.dateStr}`];
                    const val = rec ? rec.dutyCode : (d.dayOfWeek === s.restDay ? 'R' : '-');
                    csv += `,"${val}"`;
                  });
                }
                csv += `,${stats.duty},${stats.rest},${stats.sick},${stats.leave},${stats.total}\n`;
              });

              const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
              const link = document.createElement('a');
              link.href = URL.createObjectURL(blob);
              link.setAttribute('download', `LR_Sheet_${sheetData.monthName.replace(/\s+/g, '_')}.csv`);
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
            }}
            style={{ padding: '7px 13px', fontSize: '0.84rem' }}
          >
            📥 Export CSV
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleSyncFromDailyDuty}
            disabled={syncingDaily}
            title="Check and auto-update all LR duties from Daily Duty Sheet up to date"
            style={{
              padding: '7px 13px',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: 'rgba(16, 185, 129, 0.15)',
              color: '#10b981',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              fontWeight: 700
            }}
          >
            <span>⚡</span> {syncingDaily ? 'Checking...' : 'Auto-Sync Duties'}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setShowAddMemberModal(true);
              fetchAvailableStaff();
            }}
            title="Add a new member or transfer existing staff into Leave Reserve (LR)"
            style={{
              padding: '7px 14px',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
              color: '#fff',
              border: '1px solid rgba(59, 130, 246, 0.5)',
              fontWeight: 700,
              boxShadow: '0 2px 8px rgba(37, 99, 235, 0.35)'
            }}
          >
            <span>➕</span> Add LR Member
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fetchSheet(year, month)}
            title="Refresh Leave Reserve sheet from latest daily duty allotments"
            style={{ padding: '7px 13px', fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <span>🔄</span> Refresh
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => window.print()}
            style={{
              padding: '7px 13px',
              fontSize: '0.84rem',
              background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))',
              border: 'none',
              fontWeight: 700
            }}
          >
            📄 Print / PDF
          </button>
        </div>
      </div>

      {/* Sync Notification Banner */}
      {syncNotice && (
        <div style={{
          marginBottom: '16px',
          padding: '12px 18px',
          borderRadius: '10px',
          background: 'rgba(16, 185, 129, 0.15)',
          border: '1px solid rgba(16, 185, 129, 0.4)',
          color: '#10b981',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontWeight: 700,
          fontSize: '0.9rem'
        }}>
          <span>✅ {syncNotice}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            style={{ background: 'none', border: 'none', color: '#10b981', cursor: 'pointer', fontWeight: 800 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Legend & Quick Filter Bar */}
      <div style={{
        marginBottom: '16px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px'
      }}>
        <div style={{ position: 'relative', width: '320px', maxWidth: '100%' }}>
          <input
            type="text"
            className="form-input"
            placeholder="🔍 Search LR employee name or rest..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ borderRadius: '8px', fontSize: '0.85rem', background: 'var(--bg-secondary)', paddingRight: searchQuery ? '32px' : '12px' }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              style={{
                position: 'absolute',
                right: '8px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'none',
                border: 'none',
                color: 'var(--color-text-secondary)',
                cursor: 'pointer'
              }}
            >
              ✕
            </button>
          )}
        </div>

        {/* Legend */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.78rem' }}>
          <span style={{ color: 'var(--color-text-secondary)', fontWeight: 600 }}>Legend:</span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(56, 189, 248, 0.18)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.45)', fontWeight: 700 }}>
            🚆 Multi-Day Non-Daily
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.35)', fontWeight: 700 }}>
            Train / Duty
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(156, 163, 175, 0.15)', color: '#9ca3af', border: '1px solid rgba(156, 163, 175, 0.3)', fontWeight: 700 }}>
            R (Rest)
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(239, 68, 68, 0.18)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.4)', fontWeight: 700 }}>
            S (Sick)
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(244, 63, 94, 0.18)', color: '#f43f5e', border: '1px solid rgba(244, 63, 94, 0.4)', fontWeight: 700 }}>
            LAP (Leave)
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(6, 182, 212, 0.18)', color: '#06b6d4', border: '1px solid rgba(6, 182, 212, 0.4)', fontWeight: 700 }}>
            CL
          </span>
          <span style={{ padding: '2px 8px', borderRadius: '4px', background: 'rgba(139, 92, 246, 0.18)', color: '#a78bfa', border: '1px solid rgba(139, 92, 246, 0.4)', fontWeight: 700 }}>
            CR
          </span>
        </div>
      </div>

      {/* Main Table Container */}
      {loading ? (
        <div className="card" style={{ padding: '40px', textAlign: 'center', background: 'var(--bg-secondary)', border: '1px solid var(--border-glass)' }}>
          <div className="spinner" style={{ margin: '0 auto 12px auto' }}></div>
          <p style={{ color: 'var(--color-text-secondary)' }}>Loading Leave Reserve Sheet...</p>
        </div>
      ) : error ? (
        <div className="card" style={{ padding: '30px', textAlign: 'center', background: 'rgba(239,68,68,0.1)', border: '1px solid #ef4444' }}>
          <p style={{ color: '#ef4444', fontWeight: 700 }}>{error}</p>
          <button className="btn btn-secondary" onClick={() => fetchSheet(year, month)}>Retry</button>
        </div>
      ) : sheetData ? (
        <div className="table-responsive lr-table-container" style={{
          background: 'var(--bg-secondary)',
          borderRadius: '12px',
          border: '1px solid var(--border-glass)',
          overflowX: 'auto',
          boxShadow: '0 8px 32px rgba(0,0,0,0.36)'
        }}>
          <table className="roster-table lr-table" style={{ width: 'max-content', minWidth: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead>
              <tr style={{ background: 'rgba(255, 255, 255, 0.04)', borderBottom: '2px solid var(--border-glass)' }}>
                <th className="lr-col-slno">SL NO</th>
                <th className="lr-col-name">NAME</th>
                <th className="lr-col-desg">DESG</th>
                <th className="lr-col-rest">REST</th>

                {/* Day Columns */}
                {sheetData.days.map(d => (
                  <th
                    key={d.dateStr}
                    style={{
                      width: '78px',
                      minWidth: '72px',
                      textAlign: 'center',
                      padding: '8px 2px',
                      background: d.isSunday ? 'rgba(239, 68, 68, 0.08)' : 'transparent',
                      borderRight: '1px solid var(--border-glass)',
                      color: d.isSunday ? '#f87171' : 'inherit'
                    }}
                  >
                    <div style={{ fontSize: '0.68rem', fontWeight: 700, opacity: 0.85 }}>
                      {d.dayOfWeek}
                    </div>
                    <div style={{ fontSize: '0.95rem', fontWeight: 800 }}>
                      {d.dayNum}
                    </div>
                  </th>
                ))}

                {/* Summary Columns */}
                <th style={{ width: '55px', textAlign: 'center', padding: '8px 4px', background: '#17171a', color: '#10b981', fontWeight: 700 }}>
                  DUTY
                </th>
                <th style={{ width: '50px', textAlign: 'center', padding: '8px 4px', background: '#17171a', color: '#9ca3af', fontWeight: 700 }}>
                  REST
                </th>
                <th style={{ width: '50px', textAlign: 'center', padding: '8px 4px', background: '#17171a', color: '#ef4444', fontWeight: 700 }}>
                  SICK
                </th>
                <th style={{ width: '55px', textAlign: 'center', padding: '8px 4px', background: '#17171a', color: '#f43f5e', fontWeight: 700 }}>
                  LEAVE
                </th>
                <th className="no-print" style={{ width: '145px', textAlign: 'center', padding: '8px 4px', background: '#17171a', color: '#94a3b8', fontWeight: 700 }}>
                  ACTIONS
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredStaff.map((staff, sIdx) => {
                const isEven = sIdx % 2 === 0;
                const stats = getStaffStats(staff);

                return (
                  <tr
                    key={staff.staffId || sIdx}
                    style={{
                      background: isEven ? 'rgba(255,255,255,0.015)' : 'transparent',
                      borderBottom: '1px solid var(--border-glass)'
                    }}
                  >
                    {/* Fixed Columns */}
                    <td className="lr-col-slno">{staff.slNo}</td>
                    <td className="lr-col-name">{staff.name}</td>
                    <td className="lr-col-desg">{staff.designation || '-'}</td>
                    <td className="lr-col-rest">{staff.restDay || '-'}</td>

                    {/* Check if this row is K NAGA NAIK (relieved) */}
                    {staff.isRelieved ? (
                      <td
                        colSpan={sheetData.days.length}
                        style={{
                          textAlign: 'center',
                          padding: '10px',
                          background: 'rgba(239, 68, 68, 0.06)',
                          color: '#f87171',
                          fontWeight: 800,
                          letterSpacing: '2px',
                          fontSize: '0.85rem'
                        }}
                      >
                        ★ ★ ★ ★ ★ {staff.relievedNote || 'RELIEVED TO ZRTI / MLY'} ★ ★ ★ ★ ★
                      </td>
                    ) : (
                      sheetData.days.map(day => {
                        const rec = sheetData.records[`${staff.staffId}_${day.dateStr}`];
                        const isDefaultRest = !rec && (day.dayOfWeek === staff.restDay);
                        const displayCode = rec ? rec.dutyCode : (isDefaultRest ? 'R' : '');
                        const badgeStyle = getBadgeStyle(displayCode, rec);
                        const mdInfo = rec?.multiDayInfo;

                        // Build detailed multi-day tooltip
                        let cellTooltip = rec?.remarks || displayCode || '';
                        if (mdInfo) {
                          cellTooltip = `🚆 ${mdInfo.serviceName} (${mdInfo.totalDays}-Day Service)\n` +
                            `• Day ${mdInfo.dayNumber}: ${mdInfo.dayRole}\n` +
                            `• Train: ${mdInfo.trainNo || displayCode} (${mdInfo.route})\n` +
                            (mdInfo.depTime ? `• Departure: ${mdInfo.depTime}\n` : '') +
                            (mdInfo.arrTime ? `• Arrival: ${mdInfo.arrTime}\n` : '') +
                            (mdInfo.restTill ? `• 8h HQ Rest Completed By: ${mdInfo.restTill}\n` : '') +
                            (mdInfo.coaches && mdInfo.coaches !== '-' ? `• Coaches: ${mdInfo.coaches}\n` : '') +
                            (rec?.remarks ? `• Notes: ${rec.remarks}` : '');
                        } else if (isAdmin) {
                          cellTooltip = `Click to edit ${staff.name} on ${day.dateStr}${cellTooltip ? ' (' + cellTooltip + ')' : ''}`;
                        }

                        return (
                          <td
                            key={day.dateStr}
                            onClick={() => {
                              if (isAdmin) {
                                const rawCode = displayCode || '';
                                const rawRemarks = rec?.remarks || '';
                                setEditModal({ staff, day, currentCode: rawCode, remarks: rawRemarks });
                                setInputCode(rawCode);
                                setInputRemarks(rawRemarks);
                                setSelectedService(null);
                                setSelectedLink(null);
                                setLinkSearch('');

                                if (rawCode.includes('/') && !rawCode.toLowerCase().includes('link')) {
                                  const parts = rawCode.split('/').map(p => p.trim());
                                  const t1 = parts[0] || '';
                                  const t2 = parts[1] || '';

                                  let f1 = 'GNT', to1 = 'BZA', d1 = '', a1 = '';
                                  let f2 = 'BZA', to2 = 'GNT', d2 = '', a2 = '';
                                  let extraNotes = '';

                                  const tr1Match = rawRemarks.match(/Tr\s*1:?\s*([^\(]+?)\s*\(([^)]+)\)/i);
                                  const tr2Match = rawRemarks.match(/Tr\s*2:?\s*([^\(]+?)\s*\(([^)]+)\)/i);

                                  if (tr1Match && tr1Match[2]) {
                                    const segs = tr1Match[2].split('➔').map(s => s.trim());
                                    const p1 = (segs[0] || '').split(/\s+/);
                                    if (p1[0]) f1 = p1[0];
                                    if (p1[1]) d1 = p1[1];
                                    const p2 = (segs[1] || '').split(/\s+/);
                                    if (p2[0]) to1 = p2[0];
                                    if (p2[1]) a1 = p2[1];
                                  }

                                  if (tr2Match && tr2Match[2]) {
                                    const segs = tr2Match[2].split('➔').map(s => s.trim());
                                    const p3 = (segs[0] || '').split(/\s+/);
                                    if (p3[0]) f2 = p3[0];
                                    if (p3[1]) d2 = p3[1];
                                    const p4 = (segs[1] || '').split(/\s+/);
                                    if (p4[0]) to2 = p4[0];
                                    if (p4[1]) a2 = p4[1];
                                  }

                                  const preset = TWO_TRAIN_PRESETS.find(p => (p.t1 === t1 && p.t2 === t2) || (rawCode.includes(p.t1) && rawCode.includes(p.t2)));
                                  if (preset) {
                                    if (!d1 && preset.d1) d1 = preset.d1;
                                    if (!a1 && preset.a1) a1 = preset.a1;
                                    if (!d2 && preset.d2) d2 = preset.d2;
                                    if (!a2 && preset.a2) a2 = preset.a2;
                                    if (f1 === 'GNT' && to1 === 'BZA') { f1 = preset.f1; to1 = preset.to1; }
                                    if (f2 === 'BZA' && to2 === 'GNT') { f2 = preset.f2; to2 = preset.to2; }
                                  }

                                  setTwoTrainsData({
                                    train1: t1,
                                    from1: f1,
                                    to1: to1,
                                    dep1: d1,
                                    arr1: a1,
                                    train2: t2,
                                    from2: f2,
                                    to2: to2,
                                    dep2: d2,
                                    arr2: a2,
                                    additionalRemarks: extraNotes
                                  });
                                  setDutyAssignTab('TWO_TRAINS');
                                } else {
                                  setTwoTrainsData({
                                    train1: '',
                                    from1: 'GNT',
                                    to1: 'BZA',
                                    dep1: '',
                                    arr1: '',
                                    train2: '',
                                    from2: 'BZA',
                                    to2: 'GNT',
                                    dep2: '',
                                    arr2: '',
                                    additionalRemarks: ''
                                  });
                                  setDutyAssignTab('LINK');
                                }
                              }
                            }}
                            style={{
                              textAlign: 'center',
                              padding: '5px 2px',
                              borderRight: '1px solid var(--border-glass)',
                              background: day.isSunday ? 'rgba(239, 68, 68, 0.04)' : 'transparent',
                              cursor: isAdmin ? 'pointer' : 'default',
                              verticalAlign: 'middle',
                              transition: 'background 0.15s'
                            }}
                            title={cellTooltip}
                          >
                            {displayCode === 'AVL' || rec?.isAvailable ? (() => {
                              const arrMatch = rec?.arrivalTime || (rec?.remarks && rec.remarks.match(/arr\s+GNT\s+(\d{1,2}:\d{2})/i)?.[1]) || mdInfo?.arrTime;
                              return (
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '2px 4px',
                                    borderRadius: '5px',
                                    fontSize: '0.67rem',
                                    fontWeight: 700,
                                    color: '#34d399',
                                    background: 'rgba(16, 185, 129, 0.15)',
                                    border: '1px solid rgba(16, 185, 129, 0.4)',
                                    letterSpacing: '0.2px',
                                    whiteSpace: 'nowrap',
                                    lineHeight: 1.15
                                  }}
                                >
                                  <span>Available</span>
                                  {arrMatch && <span style={{ fontSize: '0.58rem', color: '#6ee7b7', fontWeight: 600 }}>Arr {arrMatch}</span>}
                                </span>
                              );
                            })() : displayCode === 'REST_HQ' || rec?.isInHqRest ? (
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 5px',
                                  borderRadius: '5px',
                                  fontSize: '0.68rem',
                                  fontWeight: 700,
                                  background: 'rgba(245, 158, 11, 0.18)',
                                  color: '#fbbf24',
                                  border: '1px solid rgba(245, 158, 11, 0.4)',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                ⏳ HQ Rest
                              </span>
                            ) : displayCode ? (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '2px',
                                  padding: '3px 5px',
                                  borderRadius: '5px',
                                  fontSize: displayCode.length > 8 ? '0.65rem' : '0.74rem',
                                  fontWeight: 700,
                                  lineHeight: 1.2,
                                  maxWidth: '72px',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  background: badgeStyle?.bg || 'rgba(255,255,255,0.06)',
                                  color: badgeStyle?.color || 'inherit',
                                  border: `1px solid ${badgeStyle?.border || 'transparent'}`,
                                  opacity: isDefaultRest ? 0.65 : 1,
                                  boxShadow: badgeStyle?.isNonDaily ? '0 0 6px rgba(56, 189, 248, 0.25)' : 'none'
                                }}
                              >
                                {badgeStyle?.isNonDaily && (
                                  <span style={{ fontSize: '0.60rem' }}>
                                    {mdInfo?.dayNumber === 1 ? '☀️' : (mdInfo?.dayNumber === 2 ? '🌙' : '🚆')}
                                  </span>
                                )}
                                <span>{displayCode}</span>
                              </span>
                            ) : (
                              isAdmin ? (
                                <span style={{ color: 'rgba(255,255,255,0.15)', fontSize: '0.75rem' }}>+</span>
                              ) : null
                            )}
                          </td>
                        );
                      })
                    )}

                    {/* Stats */}
                    <td style={{ textAlign: 'center', fontWeight: 800, color: '#10b981', padding: '6px 2px' }}>
                      {stats.duty}
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#9ca3af', padding: '6px 2px' }}>
                      {stats.rest}
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#ef4444', padding: '6px 2px' }}>
                      {stats.sick}
                    </td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#f43f5e', padding: '6px 2px' }}>
                      {stats.leave}
                    </td>
                    <td className="no-print" style={{ textAlign: 'center', padding: '6px 4px', verticalAlign: 'middle', borderLeft: '1px solid var(--border-glass)', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', justifyContent: 'center' }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenEditMember(staff);
                          }}
                          title={`Edit ${staff.name}'s details (Name, Designation, Rest Day, PF No, HRMS ID)`}
                          style={{
                            background: 'rgba(59, 130, 246, 0.14)',
                            color: '#60a5fa',
                            border: '1px solid rgba(59, 130, 246, 0.38)',
                            borderRadius: '6px',
                            padding: '4px 8px',
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.15s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.background = 'rgba(59, 130, 246, 0.28)';
                            e.currentTarget.style.borderColor = '#60a5fa';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.background = 'rgba(59, 130, 246, 0.14)';
                            e.currentTarget.style.borderColor = 'rgba(59, 130, 246, 0.38)';
                          }}
                        >
                          <span>✏️</span> Edit
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMemberToShift(staff);
                          }}
                          title={`Shift ${staff.name} from LR to a Regular Link (COR / TTI / Ladies)`}
                          style={{
                            background: 'rgba(16, 185, 129, 0.14)',
                            color: '#34d399',
                            border: '1px solid rgba(16, 185, 129, 0.4)',
                            borderRadius: '6px',
                            padding: '4px 8px',
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.15s ease'
                          }}
                        >
                          <span>🔀</span> Shift to Link
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMemberToRemove(staff);
                          }}
                          disabled={removingStaffId === staff.staffId}
                          title={`Remove ${staff.name} from Leave Reserve`}
                          style={{
                            background: 'rgba(239, 68, 68, 0.12)',
                            color: '#ef4444',
                            border: '1px solid rgba(239, 68, 68, 0.35)',
                            borderRadius: '6px',
                            padding: '4px 8px',
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            transition: 'all 0.15s ease'
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.background = 'rgba(239, 68, 68, 0.25)';
                            e.currentTarget.style.borderColor = '#ef4444';
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.background = 'rgba(239, 68, 68, 0.12)';
                            e.currentTarget.style.borderColor = 'rgba(239, 68, 68, 0.35)';
                          }}
                        >
                          <span>🗑️</span> Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* Admin Cell Edit Modal with 2/3-Day Non-Daily Itinerary Selector */}
      {editModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.75)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '16px'
        }}>
          <div className="card"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
                if (tag === 'textarea') return;
                e.preventDefault();
                e.stopPropagation();
                handleModalSave(e);
              }
            }}
            style={{
            background: '#1a1a1d',
            border: '1px solid var(--border-gold)',
            borderRadius: '16px',
            maxWidth: '680px',
            width: '100%',
            padding: '24px',
            boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
            maxHeight: '90vh',
            overflowY: 'auto'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>🛡️</span> Assign LR Staff Duty / Attendance
                </h3>
                <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.84rem', margin: '4px 0 0 0' }}>
                  {editModal.staff.name} ({editModal.staff.designation}) • <strong>{editModal.day.dayOfWeek} {editModal.day.dateStr}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setEditModal(null); setSelectedService(null); setSelectedLink(null); }}
                style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* Clarification banner indicating LR can be booked to ANY duty */}
            <div style={{
              marginBottom: '16px',
              padding: '10px 14px',
              borderRadius: '8px',
              background: 'rgba(56, 189, 248, 0.08)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              fontSize: '0.78rem',
              color: 'var(--color-text-secondary)',
              lineHeight: 1.45
            }}>
              <strong style={{ color: '#38bdf8' }}>💡 LR Allotment Rules:</strong> Leave Reserve staff can be booked to{' '}
              <strong style={{ color: '#fff' }}>ANY Regular Link (COR / Sleeper)</strong>,{' '}
              <strong style={{ color: '#fff' }}>ANY Non-Daily Service</strong>, or{' '}
              <strong style={{ color: '#fff' }}>ANY Specific Train Number / Custom Duty</strong>.
            </div>

            {/* 5-Tab Switcher */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(5, 1fr)',
              gap: '6px',
              marginBottom: '18px',
              background: 'rgba(255, 255, 255, 0.05)',
              padding: '4px',
              borderRadius: '10px'
            }}>
              <button
                type="button"
                onClick={() => { setDutyAssignTab('LINK'); setSelectedService(null); }}
                style={{
                  padding: '9px 4px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: 'none',
                  background: dutyAssignTab === 'LINK' ? 'linear-gradient(135deg, #0284c7, #0369a1)' : 'transparent',
                  color: dutyAssignTab === 'LINK' ? '#fff' : 'var(--color-text-secondary)',
                  boxShadow: dutyAssignTab === 'LINK' ? '0 2px 8px rgba(2, 132, 199, 0.4)' : 'none',
                  transition: 'all 0.15s'
                }}
              >
                🚆 Assign Link
              </button>
              <button
                type="button"
                onClick={() => { setDutyAssignTab('NON_DAILY'); setSelectedLink(null); }}
                style={{
                  padding: '9px 4px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: 'none',
                  background: dutyAssignTab === 'NON_DAILY' ? 'linear-gradient(135deg, #0284c7, #0369a1)' : 'transparent',
                  color: dutyAssignTab === 'NON_DAILY' ? '#fff' : 'var(--color-text-secondary)',
                  boxShadow: dutyAssignTab === 'NON_DAILY' ? '0 2px 8px rgba(2, 132, 199, 0.4)' : 'none',
                  transition: 'all 0.15s'
                }}
              >
                🗓️ Non-Daily
              </button>
              <button
                type="button"
                onClick={() => { setDutyAssignTab('CUSTOM'); setSelectedLink(null); setSelectedService(null); }}
                style={{
                  padding: '9px 4px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: 'none',
                  background: dutyAssignTab === 'CUSTOM' ? 'linear-gradient(135deg, #10b981, #059669)' : 'transparent',
                  color: dutyAssignTab === 'CUSTOM' ? '#fff' : 'var(--color-text-secondary)',
                  boxShadow: dutyAssignTab === 'CUSTOM' ? '0 2px 8px rgba(16, 185, 129, 0.4)' : 'none',
                  transition: 'all 0.15s'
                }}
              >
                🚂 1 Train
              </button>
              <button
                type="button"
                onClick={() => { setDutyAssignTab('TWO_TRAINS'); setSelectedLink(null); setSelectedService(null); }}
                style={{
                  padding: '9px 4px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: 'none',
                  background: dutyAssignTab === 'TWO_TRAINS' ? 'linear-gradient(135deg, #8b5cf6, #7c3aed)' : 'transparent',
                  color: dutyAssignTab === 'TWO_TRAINS' ? '#fff' : 'var(--color-text-secondary)',
                  boxShadow: dutyAssignTab === 'TWO_TRAINS' ? '0 2px 8px rgba(139, 92, 246, 0.4)' : 'none',
                  transition: 'all 0.15s'
                }}
              >
                🔄 2 Trains (Times)
              </button>
              <button
                type="button"
                onClick={() => { setDutyAssignTab('QUICK'); setSelectedLink(null); setSelectedService(null); }}
                style={{
                  padding: '9px 4px',
                  borderRadius: '7px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: 'none',
                  background: dutyAssignTab === 'QUICK' ? 'linear-gradient(135deg, #f59e0b, #d97706)' : 'transparent',
                  color: dutyAssignTab === 'QUICK' ? '#fff' : 'var(--color-text-secondary)',
                  boxShadow: dutyAssignTab === 'QUICK' ? '0 2px 8px rgba(245, 158, 11, 0.4)' : 'none',
                  transition: 'all 0.15s'
                }}
              >
                ⚡ Rest / Leave
              </button>
            </div>

            {/* TAB 1: REGULAR LINK ASSIGNMENT */}
            {dutyAssignTab === 'LINK' && (
              <div style={{
                marginBottom: '18px',
                padding: '14px',
                borderRadius: '10px',
                background: 'rgba(56, 189, 248, 0.06)',
                border: '1px solid rgba(56, 189, 248, 0.3)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => { setSelectedLinkCat(1); setSelectedLink(null); }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: selectedLinkCat === 1 ? '#facc15' : 'rgba(255,255,255,0.06)',
                        color: selectedLinkCat === 1 ? '#000' : 'inherit',
                        border: `1px solid ${selectedLinkCat === 1 ? '#facc15' : 'rgba(255,255,255,0.1)'}`
                      }}
                    >
                      Conductors (COR Links 1–21)
                    </button>
                    <button
                      type="button"
                      onClick={() => { setSelectedLinkCat(2); setSelectedLink(null); }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: selectedLinkCat === 2 ? '#38bdf8' : 'rgba(255,255,255,0.06)',
                        color: selectedLinkCat === 2 ? '#000' : 'inherit',
                        border: `1px solid ${selectedLinkCat === 2 ? '#38bdf8' : 'rgba(255,255,255,0.1)'}`
                      }}
                    >
                      Sleeper Staff (Links 1–52)
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="Search link # or train..."
                    value={linkSearch}
                    onChange={(e) => setLinkSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (filteredAvailableLinks && filteredAvailableLinks.length > 0) {
                          const first = filteredAvailableLinks[0];
                          setSelectedLink(first);
                          setInputCode(`Link ${first.link_number}`);
                          setInputRemarks(first.train_numbers ? `Train ${first.train_numbers}` : '');
                          handleSaveCell(`Link ${first.link_number}`, first.train_numbers ? `Train ${first.train_numbers}` : '', first.link_number, first.category_id);
                        } else {
                          handleModalSave(e);
                        }
                      }
                    }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: '6px',
                      fontSize: '0.75rem',
                      background: 'rgba(0,0,0,0.4)',
                      border: '1px solid rgba(255,255,255,0.15)',
                      color: '#fff',
                      width: '160px'
                    }}
                  />
                </div>

                {/* Available links scrollable grid */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
                  gap: '6px',
                  maxHeight: '160px',
                  overflowY: 'auto',
                  paddingRight: '4px'
                }}>
                  {filteredAvailableLinks.map(l => {
                    const isSelected = selectedLink?.id === l.id && selectedLink?.category_id === l.category_id;
                    const catLabel = l.category_id === 1 ? 'COR' : 'SL';
                    return (
                      <div
                        key={`link-${l.id || `${l.category_id}_${l.link_number}`}`}
                        onClick={() => {
                          setSelectedLink(l);
                          const isCor = l.category_id === 1;
                          const code = isCor ? `COR Link ${l.link_number}` : `Link ${l.link_number}`;
                          const rem = `${catLabel} Link #${l.link_number}${l.train_numbers ? ` (${l.train_numbers})` : ''}`;
                          setInputCode(code);
                          setInputRemarks(rem);
                        }}
                        style={{
                          padding: '7px 9px',
                          borderRadius: '6px',
                          fontSize: '0.75rem',
                          cursor: 'pointer',
                          background: isSelected
                            ? 'rgba(56, 189, 248, 0.25)'
                            : 'rgba(255,255,255,0.03)',
                          border: `1px solid ${isSelected ? '#38bdf8' : 'rgba(255,255,255,0.08)'}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '2px',
                          transition: 'all 0.12s'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{
                            fontWeight: 800,
                            color: l.category_id === 1 ? '#facc15' : '#38bdf8'
                          }}>
                            {catLabel} Link #{l.link_number}
                          </span>
                          <span style={{ fontSize: '0.68rem', color: 'var(--color-text-secondary)' }}>
                            {l.from_station || 'GNT'}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.72rem', color: isSelected ? '#fff' : 'var(--color-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {l.train_numbers || 'Regular Link'}
                        </div>
                      </div>
                    );
                  })}
                  {filteredAvailableLinks.length === 0 && (
                    <div style={{ gridColumn: '1 / -1', padding: '12px', textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: '0.78rem' }}>
                      No links matching "{linkSearch}"
                    </div>
                  )}
                </div>

                {/* Selected Link Preview & Multi-Day Set or Single Day Assignment */}
                {selectedLink && (
                  <div style={{
                    marginTop: '12px',
                    padding: '12px',
                    borderRadius: '8px',
                    background: 'rgba(0,0,0,0.35)',
                    border: '1px solid rgba(56, 189, 248, 0.4)'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontSize: '0.84rem', fontWeight: 800, color: '#38bdf8' }}>
                        Selected: {selectedLink.category_id === 1 ? 'COR' : 'SL'} Link #{selectedLink.link_number} ({selectedLink.train_numbers || 'Regular Link'})
                      </span>
                      <span style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)' }}>
                        {selectedLink.from_station || 'GNT'} ➔ {selectedLink.to_station || '---'}
                      </span>
                    </div>

                    {/* If Multi-Day Link Set, render leg itinerary breakdown */}
                    {linkSetInfo && linkSetInfo.legs.length > 1 && (
                      <div style={{ margin: '8px 0', padding: '8px 10px', background: 'rgba(56, 189, 248, 0.08)', borderRadius: '6px' }}>
                        <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#38bdf8', marginBottom: '4px' }}>
                          📅 Complete {linkSetInfo.setLength}-Day Link Set Breakdown:
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.73rem' }}>
                          {linkSetInfo.legs.map((leg, idx) => {
                            const legDateObj = new Date(editModal.day.dateStr + 'T12:00:00');
                            legDateObj.setDate(legDateObj.getDate() + idx);
                            const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                            const legDow = dayNames[legDateObj.getDay()];
                            const legDateStr = legDateObj.toISOString().split('T')[0];

                            return (
                              <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-text-secondary)' }}>
                                <span>
                                  <strong>Day {leg.dayIndexInSet} ({legDow} {legDateStr}):</strong> Link #{leg.linkNumber} ({leg.trainNumbers})
                                </span>
                                <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                                  {leg.route}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Action buttons for Selected Link */}
                    <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                      {linkSetInfo && linkSetInfo.legs.length > 1 ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={saving}
                            onClick={() => handleAssignLinkSet(linkSetInfo)}
                            style={{
                              flex: 1.3,
                              padding: '8px',
                              fontSize: '0.82rem',
                              fontWeight: 800,
                              background: 'linear-gradient(135deg, #0284c7, #0369a1)',
                              border: 'none',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '6px'
                            }}
                          >
                            <span>⚡</span> Assign Complete {linkSetInfo.setLength}-Day Link Set ({linkSetInfo.legs.map(l => `#${l.linkNumber}`).join(' ➔ ')})
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={saving}
                            onClick={() => handleSaveCell(inputCode, inputRemarks, selectedLink.link_number, selectedLink.category_id)}
                            style={{
                              flex: 1,
                              padding: '8px',
                              fontSize: '0.80rem',
                              fontWeight: 700
                            }}
                          >
                            Assign Single Day Only (Link #{selectedLink.link_number})
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={saving}
                          onClick={() => handleSaveCell(inputCode, inputRemarks, selectedLink.link_number, selectedLink.category_id)}
                          style={{
                            width: '100%',
                            padding: '8px',
                            fontSize: '0.84rem',
                            fontWeight: 800,
                            background: 'linear-gradient(135deg, #0284c7, #0369a1)',
                            border: 'none',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px'
                          }}
                        >
                          <span>⚡</span> Assign {selectedLink.category_id === 1 ? 'COR' : 'SL'} Link #{selectedLink.link_number} ({selectedLink.train_numbers || 'Regular Link'})
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: NON-DAILY SERVICES */}
            {dutyAssignTab === 'NON_DAILY' && (
              <div style={{
                marginBottom: '18px',
                padding: '14px',
                borderRadius: '10px',
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.35)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <span style={{ fontSize: '0.84rem', fontWeight: 800, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>🚆</span> 2-Day & 3-Day Non-Daily Services (One-Click Booking)
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <input
                      type="text"
                      placeholder="Search non-daily trains, route, day..."
                      value={nonDailySearch}
                      onChange={(e) => setNonDailySearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (filteredNonDailyServices && filteredNonDailyServices.length > 0) {
                            const first = filteredNonDailyServices[0];
                            setSelectedService(first);
                            setInputCode(first.legs[0].dutyCode);
                            setInputRemarks(first.legs[0].remarks);
                            handleApplyMultiDayService(first);
                          } else {
                            handleModalSave(e);
                          }
                        }
                      }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '0.76rem',
                        background: 'rgba(0,0,0,0.4)',
                        border: '1px solid rgba(56, 189, 248, 0.35)',
                        color: '#fff',
                        width: '210px',
                        outline: 'none'
                      }}
                    />
                    <span style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)' }}>
                      Day: <strong>{editModal.day.dayOfWeek}</strong>
                    </span>
                  </div>
                </div>

                {/* Service list options */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '160px', overflowY: 'auto', paddingRight: '4px' }}>
                  {filteredNonDailyServices.length === 0 ? (
                    <div style={{ padding: '16px', textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: '0.78rem' }}>
                      No non-daily services matching "{nonDailySearch}". Try train number (e.g. 17221, 12755, 17069).
                    </div>
                  ) : filteredNonDailyServices.map(service => {
                    const isDayMatch = service.serviceDays.includes(editModal.day.dayOfWeek);
                    const isSelected = selectedService?.id === service.id;

                    return (
                      <div
                        key={service.id}
                        onClick={() => {
                          setSelectedService(service);
                          setInputCode(service.legs[0].dutyCode);
                          setInputRemarks(service.legs[0].remarks);
                        }}
                        style={{
                          padding: '7px 10px',
                          borderRadius: '6px',
                          fontSize: '0.78rem',
                          cursor: 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          background: isSelected ? 'rgba(56, 189, 248, 0.25)' : (isDayMatch ? 'rgba(56, 189, 248, 0.12)' : 'rgba(255,255,255,0.03)'),
                          border: `1px solid ${isSelected ? '#38bdf8' : (isDayMatch ? 'rgba(56, 189, 248, 0.4)' : 'rgba(255,255,255,0.08)')}`,
                          transition: 'all 0.15s'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{
                            fontSize: '0.66rem',
                            fontWeight: 800,
                            padding: '2px 5px',
                            borderRadius: '4px',
                            background: isDayMatch ? '#38bdf8' : 'rgba(255,255,255,0.1)',
                            color: isDayMatch ? '#000' : 'inherit'
                          }}>
                            {service.serviceDays.join('/')}
                          </span>
                          <span style={{ fontWeight: 700, color: isSelected ? '#fff' : (isDayMatch ? '#38bdf8' : 'inherit') }}>
                            {service.name}
                          </span>
                        </div>
                        <span style={{ fontSize: '0.70rem', color: 'var(--color-text-secondary)', fontWeight: 600 }}>
                          {service.totalDays} Days ({service.legs[0].train}/{service.legs[1].train})
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Selected Service Preview & One-Click Multi-Day Assignment */}
                {selectedService && (
                  <div style={{
                    marginTop: '12px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid rgba(56, 189, 248, 0.4)'
                  }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#38bdf8', marginBottom: '6px' }}>
                      📅 Itinerary Breakdown for {selectedService.name}:
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem' }}>
                      {selectedService.legs.map((leg, idx) => {
                        const legDateObj = new Date(editModal.day.dateStr + 'T12:00:00');
                        legDateObj.setDate(legDateObj.getDate() + idx);
                        const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                        const legDow = dayNames[legDateObj.getDay()];
                        const legDateStr = legDateObj.toISOString().split('T')[0];

                        return (
                          <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--color-text-secondary)' }}>
                            <span>
                              <strong>Day {leg.dayIndex} ({legDow} {legDateStr}):</strong> {leg.train !== '---' ? `Train ${leg.train} (${leg.from} ➔ ${leg.to})` : 'At Headquarters GNT'}
                            </span>
                            <span style={{ color: leg.dutyCode === 'AVL' ? '#34d399' : '#38bdf8', fontWeight: 700 }}>
                              {leg.dutyCode} {leg.depTime ? `(Dep ${leg.depTime})` : (leg.arrTime ? `(Arr ${leg.arrTime})` : '')}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={saving}
                      onClick={() => handleAssignMultiDayService(selectedService)}
                      style={{
                        marginTop: '10px',
                        width: '100%',
                        padding: '8px',
                        fontSize: '0.84rem',
                        fontWeight: 800,
                        background: 'linear-gradient(135deg, #0284c7, #0369a1)',
                        border: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                    >
                      <span>⚡</span> Assign Complete {selectedService.totalDays}-Day Round Trip ({selectedService.legs.map(l => l.train).filter(t => t !== '---').join(' / ')})
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: ANY TRAIN NUMBER / CUSTOM DUTY */}
            {dutyAssignTab === 'CUSTOM' && (
              <div style={{
                marginBottom: '18px',
                padding: '14px',
                borderRadius: '10px',
                background: 'rgba(16, 185, 129, 0.08)',
                border: '1px solid rgba(16, 185, 129, 0.35)'
              }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#34d399', marginBottom: '8px' }}>
                  🚂 Direct Train Number / Movement Duty
                </div>
                <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.76rem', margin: '0 0 10px 0' }}>
                  Assign LR staff to any specific train (e.g. 12805, 12795, 20629, 17240, 12603), pilot movement, or station duty.
                </p>
                <div style={{ marginBottom: '10px' }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginBottom: '4px', fontWeight: 600 }}>
                    Train Number / Custom Duty Code:
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. 12603, 17221, 22882, 17254 / 12795, GTL, TPTY, STN"
                    value={inputCode}
                    onChange={(e) => setInputCode(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                    style={{ borderRadius: '8px', fontSize: '0.9rem', width: '100%' }}
                    autoFocus
                  />
                </div>
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginBottom: '4px', fontWeight: 600 }}>
                    Duty Remarks / Order Ref:
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. Relieved for extra train, Spl Order 44/2"
                    value={inputRemarks}
                    onChange={(e) => setInputRemarks(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                    style={{ borderRadius: '8px', fontSize: '0.85rem', width: '100%' }}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || !inputCode.trim()}
                  onClick={() => handleSaveCell(inputCode, inputRemarks)}
                  style={{
                    width: '100%',
                    padding: '8px',
                    fontSize: '0.84rem',
                    fontWeight: 800,
                    background: 'linear-gradient(135deg, #10b981, #059669)',
                    border: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <span>💾</span> Save Train Duty ({inputCode || '...'})
                </button>
              </div>
            )}

            {/* TAB 4: 2 TRAINS WITH TIMESTAMPS */}
            {dutyAssignTab === 'TWO_TRAINS' && (
              <div style={{
                marginBottom: '18px',
                padding: '14px',
                borderRadius: '10px',
                background: 'rgba(139, 92, 246, 0.08)',
                border: '1px solid rgba(139, 92, 246, 0.35)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#c084fc', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>🔄</span> Connected 2-Train Duty with Timestamps
                  </div>
                  <span style={{ fontSize: '0.70rem', color: 'var(--color-text-secondary)', background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: '4px' }}>
                    Split / Round Duty
                  </span>
                </div>
                <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.74rem', margin: '0 0 10px 0', lineHeight: 1.4 }}>
                  Assign LR staff to a 2-train duty (e.g. 20630 / 17231). Specify departure and arrival timestamps for exact TA & night allowance calculations.
                </p>

                {/* Quick Presets */}
                <div style={{ marginBottom: '14px' }}>
                  <label style={{ display: 'block', fontSize: '0.72rem', color: '#c084fc', marginBottom: '6px', fontWeight: 700 }}>
                    ⚡ Division Quick Presets (Click to Fill):
                  </label>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {TWO_TRAIN_PRESETS.map(p => {
                      const isMatch = twoTrainsData.train1 === p.t1 && twoTrainsData.train2 === p.t2;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            setTwoTrainsData({
                              train1: p.t1,
                              from1: p.f1,
                              to1: p.to1,
                              dep1: p.d1,
                              arr1: p.a1,
                              train2: p.t2,
                              from2: p.f2,
                              to2: p.to2,
                              dep2: p.d2,
                              arr2: p.a2,
                              additionalRemarks: p.desc
                            });
                          }}
                          style={{
                            padding: '4px 8px',
                            borderRadius: '6px',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            background: isMatch ? 'rgba(139, 92, 246, 0.4)' : 'rgba(255,255,255,0.05)',
                            color: isMatch ? '#fff' : 'inherit',
                            border: `1px solid ${isMatch ? '#a855f7' : 'rgba(255,255,255,0.1)'}`,
                            transition: 'all 0.15s'
                          }}
                          title={p.desc}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Train 1 & Train 2 Dual Cards */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '12px' }}>
                  {/* Train 1 Card */}
                  <div style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid rgba(139, 92, 246, 0.25)'
                  }}>
                    <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#38bdf8', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span>🚂</span> Train 1 (First Leg / Outward)
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '6px', marginBottom: '8px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Train #
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. 20630"
                          value={twoTrainsData.train1}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, train1: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            fontWeight: 700
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          From Stn
                        </label>
                        <input
                          type="text"
                          placeholder="GNT"
                          value={twoTrainsData.from1}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, from1: e.target.value.toUpperCase() }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            textTransform: 'uppercase'
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          To Stn
                        </label>
                        <input
                          type="text"
                          placeholder="BZA"
                          value={twoTrainsData.to1}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, to1: e.target.value.toUpperCase(), from2: prev.from2 || e.target.value.toUpperCase() }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            textTransform: 'uppercase'
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Dep Time (HH:MM)
                        </label>
                        <input
                          type="time"
                          value={twoTrainsData.dep1}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, dep1: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '4px 6px',
                            borderRadius: '5px',
                            fontSize: '0.76rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff'
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Arr Time (HH:MM)
                        </label>
                        <input
                          type="time"
                          value={twoTrainsData.arr1}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, arr1: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '4px 6px',
                            borderRadius: '5px',
                            fontSize: '0.76rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff'
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Train 2 Card */}
                  <div style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid rgba(139, 92, 246, 0.25)'
                  }}>
                    <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#c084fc', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span>🚂</span> Train 2 (Second Leg / Return)
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '6px', marginBottom: '8px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Train #
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. 17231"
                          value={twoTrainsData.train2}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, train2: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            fontWeight: 700
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          From Stn
                        </label>
                        <input
                          type="text"
                          placeholder="BZA"
                          value={twoTrainsData.from2}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, from2: e.target.value.toUpperCase() }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            textTransform: 'uppercase'
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          To Stn
                        </label>
                        <input
                          type="text"
                          placeholder="GNT"
                          value={twoTrainsData.to2}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, to2: e.target.value.toUpperCase() }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '5px 8px',
                            borderRadius: '5px',
                            fontSize: '0.78rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            textTransform: 'uppercase'
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Dep Time (HH:MM)
                        </label>
                        <input
                          type="time"
                          value={twoTrainsData.dep2}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, dep2: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '4px 6px',
                            borderRadius: '5px',
                            fontSize: '0.76rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff'
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.68rem', color: 'var(--color-text-secondary)', marginBottom: '2px' }}>
                          Arr Time (HH:MM)
                        </label>
                        <input
                          type="time"
                          value={twoTrainsData.arr2}
                          onChange={(e) => setTwoTrainsData(prev => ({ ...prev, arr2: e.target.value }))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                          style={{
                            width: '100%',
                            padding: '4px 6px',
                            borderRadius: '5px',
                            fontSize: '0.76rem',
                            background: 'rgba(255,255,255,0.07)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff'
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Additional Notes / Order Reference */}
                <div style={{ marginBottom: '10px' }}>
                  <label style={{ display: 'block', fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginBottom: '3px', fontWeight: 600 }}>
                    Additional Remarks / Spl Memo (Optional):
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Relieved for connected night train, Order 44/2"
                    value={twoTrainsData.additionalRemarks}
                    onChange={(e) => setTwoTrainsData(prev => ({ ...prev, additionalRemarks: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                    style={{
                      width: '100%',
                      padding: '5px 10px',
                      borderRadius: '6px',
                      fontSize: '0.78rem',
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      color: '#fff'
                    }}
                  />
                </div>

                {/* Live Preview Box */}
                <div style={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  background: 'rgba(0,0,0,0.4)',
                  border: '1px solid rgba(139, 92, 246, 0.3)',
                  marginBottom: '12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '6px'
                }}>
                  <div style={{ fontSize: '0.74rem' }}>
                    <span style={{ color: 'var(--color-text-secondary)' }}>Duty Code: </span>
                    <strong style={{ color: '#c084fc' }}>
                      {twoTrainsData.train1 && twoTrainsData.train2 ? `${twoTrainsData.train1} / ${twoTrainsData.train2}` : 'Enter both train numbers...'}
                    </strong>
                  </div>
                  <div style={{ fontSize: '0.70rem', color: '#94a3b8' }}>
                    {twoTrainsData.train1 && twoTrainsData.train2 ? (
                      `Tr 1: ${twoTrainsData.train1} (${twoTrainsData.from1 || 'GNT'}${twoTrainsData.dep1 ? ' ' + twoTrainsData.dep1 : ''} ➔ ${twoTrainsData.to1 || '---'}${twoTrainsData.arr1 ? ' ' + twoTrainsData.arr1 : ''}) • Tr 2: ${twoTrainsData.train2} (${twoTrainsData.from2 || '---'}${twoTrainsData.dep2 ? ' ' + twoTrainsData.dep2 : ''} ➔ ${twoTrainsData.to2 || 'GNT'}${twoTrainsData.arr2 ? ' ' + twoTrainsData.arr2 : ''})`
                    ) : (
                      'Timestamps will be saved to remarks'
                    )}
                  </div>
                </div>

                {/* Save Button */}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || !twoTrainsData.train1.trim() || !twoTrainsData.train2.trim()}
                  onClick={handleModalSave}
                  style={{
                    width: '100%',
                    padding: '8px',
                    fontSize: '0.84rem',
                    fontWeight: 800,
                    background: 'linear-gradient(135deg, #8b5cf6, #7c3aed)',
                    border: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <span>💾</span> Save 2-Train Duty ({twoTrainsData.train1 && twoTrainsData.train2 ? `${twoTrainsData.train1} / ${twoTrainsData.train2}` : 'Enter trains'}) (Enter ↵)
                </button>
              </div>
            )}

            {/* TAB 5: QUICK REST / LEAVE CODES */}
            {dutyAssignTab === 'QUICK' && (
              <div style={{
                marginBottom: '18px',
                padding: '14px',
                borderRadius: '10px',
                background: 'rgba(245, 158, 11, 0.08)',
                border: '1px solid rgba(245, 158, 11, 0.35)'
              }}>
                <label style={{ display: 'block', fontSize: '0.8rem', color: '#fbbf24', marginBottom: '8px', fontWeight: 700 }}>
                  ⚡ Quick Attendance / Rest / Leave Codes:
                </label>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                  {QUICK_CODES.map(q => (
                    <button
                      key={q.code}
                      type="button"
                      onClick={() => {
                        setInputCode(q.code);
                        setInputRemarks(q.label);
                      }}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '6px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: inputCode === q.code ? q.bg : 'rgba(255,255,255,0.06)',
                        color: inputCode === q.code ? q.color : 'inherit',
                        border: `1px solid ${inputCode === q.code ? q.color : 'rgba(255,255,255,0.1)'}`
                      }}
                    >
                      {q.code} ({q.label})
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setInputCode('AVL');
                      setInputRemarks('Available Standby at GNT');
                    }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '6px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: inputCode === 'AVL' ? 'rgba(16, 185, 129, 0.25)' : 'rgba(255,255,255,0.06)',
                      color: inputCode === 'AVL' ? '#34d399' : 'inherit',
                      border: `1px solid ${inputCode === 'AVL' ? '#10b981' : 'rgba(255,255,255,0.1)'}`
                    }}
                  >
                    AVL (Available Standby)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInputCode('REST_HQ');
                      setInputRemarks('HQ Rest after outstation arrival');
                    }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '6px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: inputCode === 'REST_HQ' ? 'rgba(245, 158, 11, 0.25)' : 'rgba(255,255,255,0.06)',
                      color: inputCode === 'REST_HQ' ? '#fbbf24' : 'inherit',
                      border: `1px solid ${inputCode === 'REST_HQ' ? '#f59e0b' : 'rgba(255,255,255,0.1)'}`
                    }}
                  >
                    REST_HQ (HQ Rest)
                  </button>
                </div>
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginBottom: '4px', fontWeight: 600 }}>
                    Remarks:
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. Sanctioned via memo / Leave App"
                    value={inputRemarks}
                    onChange={(e) => setInputRemarks(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                    style={{ borderRadius: '8px', fontSize: '0.85rem', width: '100%' }}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || !inputCode.trim()}
                  onClick={() => handleSaveCell(inputCode, inputRemarks)}
                  style={{
                    width: '100%',
                    padding: '8px',
                    fontSize: '0.84rem',
                    fontWeight: 800,
                    background: 'linear-gradient(135deg, #f59e0b, #d97706)',
                    border: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <span>💾</span> Save Status ({inputCode || '...'})
                </button>
              </div>
            )}

            {/* Quick manual edit fields (visible on Link/Non-Daily tabs too for custom tweaking) */}
            {(dutyAssignTab === 'LINK' || dutyAssignTab === 'NON_DAILY') && (
              <div style={{
                marginBottom: '16px',
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.08)'
              }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: '8px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', color: 'var(--color-text-secondary)', marginBottom: '4px', fontWeight: 600 }}>
                      Duty Code to Save:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Link 19, 12805"
                      value={inputCode}
                      onChange={(e) => setInputCode(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                      style={{ borderRadius: '6px', fontSize: '0.82rem', width: '100%' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', color: 'var(--color-text-secondary)', marginBottom: '4px', fontWeight: 600 }}>
                      Remarks:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Remarks"
                      value={inputRemarks}
                      onChange={(e) => setInputRemarks(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleModalSave(e); } }}
                      style={{ borderRadius: '6px', fontSize: '0.82rem', width: '100%' }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Modal Actions Footer */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '14px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => handleSaveCell('', '')}
                style={{ color: '#ef4444', borderColor: 'rgba(239,68,68,0.4)', fontSize: '0.82rem' }}
              >
                🗑️ Clear Cell / Reset
              </button>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={saving}
                  onClick={() => { setEditModal(null); setSelectedService(null); setSelectedLink(null); setNonDailySearch(''); }}
                  style={{ fontSize: '0.82rem' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || (!inputCode.trim() && !selectedLink && !selectedService)}
                  onClick={(e) => handleModalSave(e)}
                  style={{
                    background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: '0.82rem'
                  }}
                >
                  {saving ? 'Saving...' : '💾 Save Duty'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2-Day & 3-Day Non-Daily Services Reference Drawer / Modal */}
      {showNonDailyRefModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.8)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div className="card"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
                if (tag === 'textarea') return;
                e.preventDefault();
                e.stopPropagation();
                handleModalSave(e);
              }
            }}
            style={{
            background: '#18181b',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            borderRadius: '16px',
            maxWidth: '1050px',
            width: '100%',
            maxHeight: '92vh',
            display: 'flex',
            flexDirection: 'column',
            padding: '24px',
            boxShadow: '0 25px 70px rgba(0,0,0,0.9)'
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border-glass)', paddingBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '1.6rem' }}>🚆</span>
                <div>
                  <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#38bdf8' }}>
                    2-Day & 3-Day Non-Daily Services Reference & Timetable
                  </h3>
                  <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.82rem', margin: '4px 0 0 0' }}>
                    Official Master Multi-Day Train Pairs, Routes, Departure/Arrival Times, and Statutory 8-Hour HQ Rest Schedules
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowNonDailyRefModal(false)}
                style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* Filter Bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                {['ALL', 'WED', 'SAT', 'SUN', 'THU', 'FRI', 'MON', 'TUE'].map(d => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setRefDayFilter(d)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: refDayFilter === d ? '#38bdf8' : 'rgba(255,255,255,0.06)',
                      color: refDayFilter === d ? '#000' : 'inherit',
                      border: `1px solid ${refDayFilter === d ? '#38bdf8' : 'rgba(255,255,255,0.1)'}`
                    }}
                  >
                    {d}
                  </button>
                ))}
              </div>

              <input
                type="text"
                className="form-input"
                placeholder="🔍 Search train number, station or name..."
                value={refSearch}
                onChange={(e) => setRefSearch(e.target.value)}
                style={{ borderRadius: '8px', fontSize: '0.84rem', width: '280px', background: 'rgba(0,0,0,0.3)' }}
              />
            </div>

            {/* Reference Table */}
            <div style={{ overflowY: 'auto', flex: 1, border: '1px solid var(--border-glass)', borderRadius: '10px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.80rem' }}>
                <thead>
                  <tr style={{ background: 'rgba(56, 189, 248, 0.12)', borderBottom: '1px solid rgba(56, 189, 248, 0.3)' }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#38bdf8' }}>Service / Beat</th>
                    <th style={{ padding: '8px 6px', textAlign: 'center', color: '#38bdf8', width: '80px' }}>Days</th>
                    <th style={{ padding: '8px 6px', textAlign: 'center', color: '#38bdf8', width: '70px' }}>Duration</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#38bdf8' }}>Day 1: Outward Leg</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#38bdf8' }}>Day 2: Return Leg</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: '#38bdf8' }}>Day 3: HQ Arrival & Rest</th>
                    <th style={{ padding: '8px 6px', textAlign: 'center', color: '#38bdf8', width: '75px' }}>Coaches</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRefServices.map((service, idx) => {
                    const isEven = idx % 2 === 0;
                    const leg1 = service.legs[0];
                    const leg2 = service.legs[1];
                    const leg3 = service.legs[2];

                    return (
                      <tr
                        key={service.id}
                        style={{
                          background: isEven ? 'rgba(255,255,255,0.02)' : 'transparent',
                          borderBottom: '1px solid var(--border-glass)'
                        }}
                      >
                        <td style={{ padding: '10px', fontWeight: 800, color: '#fff' }}>
                          <div>{service.name}</div>
                          {service.linkNumber && (
                            <span style={{ fontSize: '0.70rem', color: 'var(--primary)', fontWeight: 700 }}>
                              Link #{service.linkNumber} (Sleeper Roster)
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'center' }}>
                          <span style={{ padding: '2px 6px', borderRadius: '4px', background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', fontWeight: 700, fontSize: '0.72rem' }}>
                            {service.serviceDays.join(', ')}
                          </span>
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'center' }}>
                          <span style={{
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background: service.totalDays === 3 ? 'rgba(245, 158, 11, 0.18)' : 'rgba(16, 185, 129, 0.18)',
                            color: service.totalDays === 3 ? '#fbbf24' : '#34d399',
                            fontWeight: 800,
                            fontSize: '0.72rem'
                          }}>
                            {service.totalDays} Days
                          </span>
                        </td>
                        <td style={{ padding: '10px' }}>
                          <div style={{ fontWeight: 700, color: '#38bdf8' }}>
                            Train {leg1.train}
                          </div>
                          <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.74rem' }}>
                            {leg1.from} ({leg1.depTime}) ➔ {leg1.to} ({leg1.arrTime})
                          </div>
                        </td>
                        <td style={{ padding: '10px' }}>
                          <div style={{ fontWeight: 700, color: '#34d399' }}>
                            Train {leg2.train}
                          </div>
                          <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.74rem' }}>
                            {leg2.from} ({leg2.depTime}) ➔ {leg2.to} ({leg2.arrTime})
                          </div>
                        </td>
                        <td style={{ padding: '10px' }}>
                          {leg3 ? (
                            <div>
                              <span style={{ color: '#fbbf24', fontWeight: 700 }}>
                                Arr GNT {leg3.arrTime}
                              </span>
                              <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.72rem' }}>
                                8h HQ Rest • Available (AVL) after rest
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--color-text-secondary)' }}>
                              Returns Day 2 ({leg2.arrTime || 'Evening'})
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'center', fontWeight: 700, color: '#cbd5e1' }}>
                          {service.coaches}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '14px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowNonDailyRefModal(false)}
                style={{ padding: '8px 20px', fontSize: '0.85rem' }}
              >
                Close Reference
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ➕ ADD LR MEMBER MODAL */}
      {showAddMemberModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.78)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '16px'
        }}>
          <div className="card"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
                if (tag === 'textarea') return;
                e.preventDefault();
                e.stopPropagation();
                handleModalSave(e);
              }
            }}
            style={{
            background: '#1a1a1d',
            border: '1px solid rgba(59, 130, 246, 0.45)',
            borderRadius: '16px',
            maxWidth: '560px',
            width: '100%',
            padding: '24px',
            boxShadow: '0 20px 60px rgba(0,0,0,0.85)',
            maxHeight: '92vh',
            overflowY: 'auto'
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>➕</span> Add Leave Reserve (LR) Member
                </h3>
                <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.82rem', margin: '4px 0 0 0' }}>
                  Add a new employee or transfer an existing staff member into Category 4
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddMemberModal(false)}
                style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer', padding: '4px' }}
              >
                ✕
              </button>
            </div>

            {/* Mode Selector Tabs */}
            <div style={{ display: 'flex', gap: '8px', marginBottom: '18px', background: 'rgba(255,255,255,0.05)', padding: '4px', borderRadius: '8px' }}>
              <button
                type="button"
                onClick={() => setAddMode('existing')}
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: 'none',
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: addMode === 'existing' ? '#2563eb' : 'transparent',
                  color: addMode === 'existing' ? '#fff' : 'var(--color-text-secondary)',
                  transition: 'all 0.15s ease'
                }}
              >
                🔄 Transfer Existing Employee
              </button>
              <button
                type="button"
                onClick={() => setAddMode('new')}
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: 'none',
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: addMode === 'new' ? '#2563eb' : 'transparent',
                  color: addMode === 'new' ? '#fff' : 'var(--color-text-secondary)',
                  transition: 'all 0.15s ease'
                }}
              >
                👤 Create New LR Member
              </button>
            </div>

            <form onSubmit={handleAddMember}>
              {addMode === 'existing' ? (
                <div style={{ marginBottom: '16px' }}>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Select Staff Member to Transfer: *
                  </label>
                  {loadingStaffList ? (
                    <div style={{ padding: '10px', fontSize: '0.82rem', color: '#94a3b8' }}>Loading staff database...</div>
                  ) : (
                    <select
                      className="form-input"
                      value={newMemberForm.existing_staff_id}
                      onChange={(e) => handleSelectExistingStaff(e.target.value)}
                      required
                      style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                    >
                      <option value="">-- Choose an employee from database --</option>
                      {nonCat4Staff.map(s => {
                        let catLabel = 'Unassigned';
                        if (s.category_id === 1) catLabel = 'COR';
                        else if (s.category_id === 2) catLabel = 'Sleeper';
                        else if (s.category_id === 3) catLabel = 'Ladies TTE';
                        return (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.designation || 'CCTC'} • {catLabel} • Rest: {s.rest_day || '-'}) {s.pf_no ? `[PF: ${s.pf_no}]` : ''}
                          </option>
                        );
                      })}
                    </select>
                  )}
                  <p style={{ margin: '6px 0 0 0', fontSize: '0.74rem', color: 'var(--color-text-secondary)' }}>
                    Selecting an employee transfers them into Leave Reserve (Category 4) with a dedicated LR link position.
                  </p>
                </div>
              ) : (
                <div style={{ marginBottom: '16px' }}>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Full Employee Name: *
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. M. SURESH BABU"
                    value={newMemberForm.name}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, name: e.target.value.toUpperCase() })}
                    required
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  />
                </div>
              )}

              {/* Designation & Rest Day Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Designation:
                  </label>
                  <select
                    className="form-input"
                    value={newMemberForm.designation}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, designation: e.target.value })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  >
                    <option value="CTI">CTI</option>
                    <option value="Sr.CCTC">Sr.CCTC</option>
                    <option value="CCTC">CCTC</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Weekly Rest Day:
                  </label>
                  <select
                    className="form-input"
                    value={newMemberForm.rest_day}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, rest_day: e.target.value })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  >
                    <option value="SUN">SUN (Sunday)</option>
                    <option value="MON">MON (Monday)</option>
                    <option value="TUE">TUE (Tuesday)</option>
                    <option value="WED">WED (Wednesday)</option>
                    <option value="THU">THU (Thursday)</option>
                    <option value="FRI">FRI (Friday)</option>
                    <option value="SAT">SAT (Saturday)</option>
                  </select>
                </div>
              </div>

              {/* PF No & HRMS ID Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '20px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    PF / Employee No (Optional):
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. 24508932145"
                    value={newMemberForm.pf_no}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, pf_no: e.target.value })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    HRMS ID (Optional):
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. AB1234"
                    value={newMemberForm.hrms_id}
                    onChange={(e) => setNewMemberForm({ ...newMemberForm, hrms_id: e.target.value.toUpperCase() })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  />
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '16px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowAddMemberModal(false)}
                  style={{ padding: '8px 18px', fontSize: '0.85rem' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingMember}
                  style={{
                    padding: '8px 22px',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    boxShadow: '0 2px 8px rgba(37, 99, 235, 0.4)'
                  }}
                >
                  {savingMember ? 'Adding...' : '➕ Add to Leave Reserve'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ✏️ EDIT LR MEMBER MODAL */}
      {memberToEdit && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.78)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 99999,
          padding: '20px'
        }}>
          <div style={{
            background: '#18181b',
            border: '1px solid rgba(59, 130, 246, 0.4)',
            borderRadius: '14px',
            width: '100%',
            maxWidth: '520px',
            padding: '24px',
            boxShadow: '0 20px 40px rgba(0,0,0,0.6)',
            color: '#fff'
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: '#60a5fa', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>✏️</span> Edit LR Member
                </h3>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.78rem', color: '#94a3b8' }}>
                  Update details for Leave Reserve slot #{memberToEdit.slNo} ({memberToEdit.name})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMemberToEdit(null)}
                style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer', padding: '4px' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEditMember}>
              {/* Employee Name */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                  Full Employee Name: *
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. BR MEENA"
                  value={editMemberForm.name}
                  onChange={(e) => setEditMemberForm({ ...editMemberForm, name: e.target.value.toUpperCase() })}
                  required
                  style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                />
              </div>

              {/* Designation & Rest Day Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Designation:
                  </label>
                  <select
                    className="form-input"
                    value={editMemberForm.designation}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, designation: e.target.value })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  >
                    <option value="CTI">CTI</option>
                    <option value="Sr.CCTC">Sr.CCTC</option>
                    <option value="CCTC">CCTC</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    Weekly Rest Day:
                  </label>
                  <select
                    className="form-input"
                    value={editMemberForm.rest_day}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, rest_day: e.target.value })}
                    disabled={editMemberForm.is_relieved}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff', opacity: editMemberForm.is_relieved ? 0.5 : 1 }}
                  >
                    <option value="MON">MON (Monday)</option>
                    <option value="TUE">TUE (Tuesday)</option>
                    <option value="WED">WED (Wednesday)</option>
                    <option value="THU">THU (Thursday)</option>
                    <option value="FRI">FRI (Friday)</option>
                    <option value="SAT">SAT (Saturday)</option>
                    <option value="SUN">SUN (Sunday)</option>
                    <option value="-">- (None / Open)</option>
                  </select>
                </div>
              </div>

              {/* PF No & HRMS ID Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '18px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    PF / Employee No (Optional):
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. 24508932145"
                    value={editMemberForm.pf_no}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, pf_no: e.target.value })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: '6px', color: '#e2e8f0' }}>
                    HRMS ID (Optional):
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="e.g. AB1234"
                    value={editMemberForm.hrms_id}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, hrms_id: e.target.value.toUpperCase() })}
                    style={{ width: '100%', padding: '9px 12px', fontSize: '0.88rem', borderRadius: '8px', background: 'var(--bg-secondary)', color: '#fff' }}
                  />
                </div>
              </div>

              {/* Relieved Status Toggle */}
              <div style={{
                background: editMemberForm.is_relieved ? 'rgba(239, 68, 68, 0.12)' : 'rgba(255,255,255,0.03)',
                border: editMemberForm.is_relieved ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid rgba(255,255,255,0.08)',
                borderRadius: '8px',
                padding: '12px 14px',
                marginBottom: '20px'
              }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={editMemberForm.is_relieved}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, is_relieved: e.target.checked })}
                    style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.85rem', color: editMemberForm.is_relieved ? '#fca5a5' : '#e2e8f0' }}>
                      Mark as Relieved (e.g. Transferred / Training at ZRTI / MLY)
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: '2px' }}>
                      Relieved members are kept at the bottom with a banner and exempted from daily cyclic duties.
                    </div>
                  </div>
                </label>

                {editMemberForm.is_relieved && (
                  <div style={{ marginTop: '12px' }}>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '4px', color: '#f87171' }}>
                      Relieved Note / Reason:
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. RELIEVED TO ZRTI / MLY"
                      value={editMemberForm.relieved_note}
                      onChange={(e) => setEditMemberForm({ ...editMemberForm, relieved_note: e.target.value })}
                      style={{ width: '100%', padding: '8px 12px', fontSize: '0.84rem', borderRadius: '6px', background: 'var(--bg-secondary)', color: '#fff' }}
                    />
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '16px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    const target = memberToEdit;
                    setMemberToEdit(null);
                    setMemberToShift(target);
                  }}
                  style={{
                    padding: '8px 14px',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#34d399',
                    border: '1px solid rgba(16, 185, 129, 0.45)',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                  title="Move this LR member into a Regular Link (Conductors COR, TTI Sleeper, or Ladies Staff)"
                >
                  <span>🔀</span> Shift to Regular Link
                </button>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setMemberToEdit(null)}
                    style={{ padding: '8px 18px', fontSize: '0.85rem' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={savingEditMember}
                    style={{
                      padding: '8px 22px',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '8px',
                      boxShadow: '0 2px 8px rgba(37, 99, 235, 0.4)'
                    }}
                  >
                    {savingEditMember ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 🗑️ REMOVE LR MEMBER CONFIRMATION MODAL */}
      {memberToRemove && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0,0,0,0.78)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '16px'
        }}>
          <div className="card"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
                if (tag === 'textarea') return;
                e.preventDefault();
                e.stopPropagation();
                handleModalSave(e);
              }
            }}
            style={{
            background: '#1a1a1d',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            borderRadius: '16px',
            maxWidth: '520px',
            width: '100%',
            padding: '24px',
            boxShadow: '0 20px 60px rgba(0,0,0,0.85)'
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '12px' }}>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: '#f87171', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>🗑️</span> Remove LR Member
              </h3>
              <button
                type="button"
                onClick={() => { setMemberToRemove(null); setRemovePermanent(false); }}
                style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer', padding: '4px' }}
              >
                ✕
              </button>
            </div>

            {/* Member Card Summary */}
            <div style={{
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              borderRadius: '10px',
              padding: '14px 16px',
              marginBottom: '18px'
            }}>
              <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>
                {memberToRemove.name}
              </div>
              <div style={{ fontSize: '0.82rem', color: '#94a3b8', marginTop: '4px', display: 'flex', gap: '12px' }}>
                <span>Sl No: #{memberToRemove.slNo}</span>
                <span>•</span>
                <span>Desg: {memberToRemove.designation || 'CCTC'}</span>
                <span>•</span>
                <span>Rest: {memberToRemove.restDay || '-'}</span>
              </div>
            </div>

            <p style={{ fontSize: '0.88rem', color: '#e2e8f0', lineHeight: 1.5, marginBottom: '16px' }}>
              Are you sure you want to remove <strong>{memberToRemove.name}</strong> from Leave Reserve (LR)?
            </p>

            {/* Removal Mode Options */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '22px' }}>
              <label style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '10px',
                padding: '10px 12px',
                borderRadius: '8px',
                background: !removePermanent ? 'rgba(59, 130, 246, 0.12)' : 'rgba(255,255,255,0.03)',
                border: !removePermanent ? '1px solid rgba(59, 130, 246, 0.4)' : '1px solid rgba(255,255,255,0.08)',
                cursor: 'pointer'
              }}>
                <input
                  type="radio"
                  name="removeType"
                  checked={!removePermanent}
                  onChange={() => setRemovePermanent(false)}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#93c5fd' }}>
                    Remove from Leave Reserve (Unlink from Category 4)
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '2px' }}>
                    Recommended: Keeps employee profile & history intact in the database, but removes them from the LR monthly sheet.
                  </div>
                </div>
              </label>

              <label style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '10px',
                padding: '10px 12px',
                borderRadius: '8px',
                background: removePermanent ? 'rgba(239, 68, 68, 0.12)' : 'rgba(255,255,255,0.03)',
                border: removePermanent ? '1px solid rgba(239, 68, 68, 0.4)' : '1px solid rgba(255,255,255,0.08)',
                cursor: 'pointer'
              }}>
                <input
                  type="radio"
                  name="removeType"
                  checked={removePermanent}
                  onChange={() => setRemovePermanent(true)}
                  style={{ marginTop: '3px' }}
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.86rem', color: '#f87171' }}>
                    Permanently Delete Employee Record
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: '2px' }}>
                    Warning: Completely deletes the employee and all their Leave Reserve duty records from the database.
                  </div>
                </div>
              </label>
            </div>

            {/* Footer Buttons */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '16px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => { setMemberToRemove(null); setRemovePermanent(false); }}
                style={{ padding: '8px 18px', fontSize: '0.85rem' }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleRemoveMember}
                disabled={removingStaffId === memberToRemove.staffId}
                style={{
                  padding: '8px 22px',
                  fontSize: '0.85rem',
                  fontWeight: 700,
                  background: 'linear-gradient(135deg, #ef4444, #dc2626)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '8px',
                  boxShadow: '0 2px 8px rgba(239, 68, 68, 0.4)'
                }}
              >
                {removingStaffId === memberToRemove.staffId ? 'Removing...' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 🔀 SHIFT LR MEMBER TO REGULAR LINK MODAL */}
      <ShiftLrToLinkModal
        isOpen={!!memberToShift}
        onClose={() => setMemberToShift(null)}
        member={memberToShift}
        authToken={getAuthToken()}
        API_BASE={API_BASE}
        onSuccess={async (msg) => {
          setSyncNotice(msg);
          await fetchSheet(year, month);
          setTimeout(() => setSyncNotice(null), 6000);
          window.dispatchEvent(new CustomEvent('railway_roster_data_updated', {
            detail: { source: 'lr_shift_to_regular_link', timestamp: Date.now() }
          }));
        }}
      />
    </div>
  );
}
