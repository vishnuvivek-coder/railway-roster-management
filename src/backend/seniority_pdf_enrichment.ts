/**
 * Enriches seniority_list with new columns from the Amenities / GNT status PDF
 * (HRMS ID, Depot, Working Station, Joining Date at Depot, Actually Working Depot,
 * Level, Pay Grade, Present Basic Pay, Total Gross Amount) and cross-checks/corrects
 * PF numbers without disturbing existing details (name, designation, CUG, contact, email).
 */

export interface PdfSeniorityEntry {
  slNo: number;
  pfCorrection?: { oldPf: string; newPf: string };
  hrms_id: string | null;
  depot: string | null;
  working_station: string | null;
  joining_date_depot: string | null;
  actually_working_depot: string | null;
  pay_level: string | null;
  pay_grade: string | null;
  basic_pay: string | null;
  gross_amount: string | null;
}

const clean = (v: string): string | null => {
  const s = (v || '').trim();
  return s ? s : null;
};

const row = (
  slNo: number,
  hrms: string,
  depot: string,
  stn: string,
  doj: string,
  act: string,
  lvl: string,
  pg: string,
  basic: string,
  gross: string,
  oldPf?: string,
  newPf?: string
): PdfSeniorityEntry => ({
  slNo,
  ...(oldPf && newPf ? { pfCorrection: { oldPf, newPf } } : {}),
  hrms_id: clean(hrms.toUpperCase()),
  depot: clean(depot),
  working_station: clean(stn),
  joining_date_depot: clean(doj),
  actually_working_depot: clean(act),
  pay_level: clean(lvl),
  pay_grade: clean(pg),
  basic_pay: clean(basic),
  gross_amount: clean(gross)
});

// Mapped 1-for-1 from Pages 1-6 (excluding S.No 64 S.V.S Rama Krishna which has no PF/HRMS/Pay details in PDF and isn't SL #95)
export const PDF_SENIORITY_ENTRIES: PdfSeniorityEntry[] = [
  row(1,   'HHSQST',     'Amenities', 'GNT', '01.04.2026', 'AMENITIES/GNT', '8', '4800', '',      ''),
  row(2,   '',           'Amenities', 'GNT', '1/6/2023',   'AMENITIES/GNT', '8', '4800', '78800', '189144'),
  row(3,   '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '8', '4800', '',      ''),
  row(6,   'XUWRWO',     'Amenities', 'GNT', '01.04.2026', 'LOBBY/GNT',     '8', '4800', '74300', '124831'),
  row(8,   'TBZJKN',     'Amenities', 'GNT', '04-04-2026', 'AMENITIES/GNT', '8', '4800', '74300', '185903'),
  row(5,   '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '8', '4800', '72100', '176483'),
  row(9,   '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '8', '4800', '',      ''),
  row(11,  'UMLBJC',     'Amenities', 'GNT', '12.07.2026', 'STN/GNT',       '8', '4800', '70000', '171157'),
  row(12,  'NNYQUM',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '8', '4800', '66000', '153865'),
  row(13,  'YJAPST',     'Amenities', 'GNT', '01.12.2024', 'Sr DCM/OFFICE', '8', '4800', '70000', '150134'),
  row(14,  'TTRUYI',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '8', '4800', '68000', '170587'),
  row(15,  'NGIEYH',     'Amenities', 'GNT', '01.04.2026', 'AMENITIES/GNT', '8', '4800', '68000', '173813'),
  row(17,  'DRJYSB',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '66000', '170714'),
  row(18,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '',      ''),
  row(21,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '',      ''),
  row(24,  'OMOXGO',     'Amenities', 'GNT', '21.06.2021', 'AMENITIES/GNT', '7', '4600', '62200', '121066'),
  row(25,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '',      ''),
  row(26,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '',      ''),
  row(27,  'AXZSWK',     'Amenities', 'GNT', '04-01-25',   'AMENITIES/GNT', '7', '4600', '53600', '143212', '2461K080072', '246IK080072'),
  row(28,  'PYMGQC',     'Amenities', 'GNT', '04-01-25',   'AMENITIES/GNT', '7', '4600', '53600', '149505', '2461K080054', '246IK080054'),
  row(29,  'AUXPM5205C', 'Amenities', 'GNT', '25/12/25',   'SQUAD/GNT',     '7', '4600', '52000', '148981', '2461K080077', '246IK080077'),
  row(30,  'NGUBSM',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '52000', '126863'),
  row(31,  'TMIOYZ',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '68000', '170562'),
  row(32,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(37,  'SLMRDO',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '52000', '121741'),
  row(38,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(39,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(41,  'JGMRGY',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '7', '4600', '50500', '119544', '2461J110060', '246IJ110060'),
  row(43,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(45,  'BTRPTZ',     'Amenities', 'GNT', '02-04-2018', 'AMENITIES/GNT', '7', '4600', '50500', '119540', '2461J110162', '246IJ110162'),
  row(46,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(48,  'SQIAIE',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '46200', '113070', '2461J120120', '246IJ120120'),
  row(50,  'GDGLQZ',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '46200', '131026'),
  row(51,  'REWTSG',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '46200', '119613', '2461J120156', '246IJ120156'),
  row(52,  'RIFJFE',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '46200', '120306', '2461J080293', '246IJ080293'),
  row(53,  'FZIQLP',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '44900', ''),
  row(57,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '44900', '124202', '24511140803', '245II140803'),
  row(61,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(62,  'NXRESF',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '44900', '131092', '24511140870', '245II140870'),
  row(64,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(66,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '43600', '104840'),
  row(67,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(68,  'WEEEZD',     'Amenities', 'GNT', '01/07/2020', 'AMENITIES/GNT', '6', '4200', '42300', '99115',  '2461J150004', '246IJ150004'),
  row(69,  'ZXLHBG',     'Amenities', 'GNT', '01/07/2020', 'AMENITIES/GNT', '6', '4200', '42300', '119965', '2461J150005', '246IJ150005'),
  row(70,  'NWGJMB',     'Amenities', 'GNT', '10/05/2025', 'AMENITIES/GNT', '6', '4200', '43600', '',       '24511150328', '245II150328'),
  row(71,  'FOKKWD',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '42300', '123713', '2461J150006', '246IJ150006'),
  row(73,  'CXPHAU',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '42300', '121102', '2461J150011', '246IJ150011'),
  row(74,  'TWNSCK',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '42300', '80343',  '24511140782', '245II140782'),
  row(75,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(76,  'BNPPHX',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '42300', '82600',  '2421E130864', '242IE130864'),
  row(78,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(79,  'MKSPKO',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '41000', '120795'),
  row(81,  'DZDAMF',     'Amenities', 'GNT', '01-01-2020', 'AMENITIES/GNT', '6', '4200', '39900', '98460',  '2421E150032', '242IE150032'),
  row(83,  'KEGQWH',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '39900', '109667', '2461J150331', '246IJ150331'),
  row(84,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(85,  'NNCZZD',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '39900', '114441', '24211110456', '242II110456'),
  row(86,  'LMJKKE',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '39900', '90794',  '2461J160037', '246IJ160037'),
  row(87,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(88,  'YSUGBH',     'Amenities', 'GNT', '06-06-2017', 'AMENITIES/GNT', '6', '4200', '38700', '108501', '2461J160039', '246IJ160039'),
  row(89,  'JCFJNX',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '39900', '111350'),
  row(90,  'JDTBPK',     'Amenities', 'GNT', '01-06-2024', 'AMENITIES/GNT', '6', '4200', '38700', '112690', '2461J160038', '246IJ160038'),
  row(92,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(93,  'WOYBGU',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '37600', '112472', '24511160455', '245II160455'),
  row(96,  '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '',      ''),
  row(97,  'DSTKTL',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '37600', '',       '2461J160042', '246IJ160042'), // 22-12-2025 struck through in PDF
  row(98,  'TNNJSP',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '37600', '100194', '24511140779', '245II140779'), // 22-12-2025 struck through in PDF
  row(99,  'CCGEOX',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '37600', '115333'), // 05-06-0226 struck through in PDF
  row(100, 'PKCCPM',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '35400', '91654',  '2461J120118', '246IJ120118'), // 28-10-2026 struck through in PDF
  row(101, 'WRXOZM',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '6', '4200', '35400', '80000',  '2461J140052', '246IJ140052'),
  row(105, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(106, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(107, 'WXMAUX',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '37000', '84434',  '2461J060009', '246IJ060009'), // 24/42003 struck through in PDF
  row(108, 'MKIQKC',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '31900', '87466',  '2461J140064', '246IJ140064'),
  row(109, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(110, 'QNNSOX',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '31900', ''),
  row(111, 'MIGLTQ',     'Amenities', 'GNT', '24/04/2023', 'AMENITIES/GNT', '5', '2800', '31900', '71115'),
  row(112, 'YIZGFC',     'Amenities', 'GNT', '24/04/2023', 'AMENITIES/GNT', '5', '2800', '30100', '80315'),
  row(113, 'WHPRBS',     'Amenities', 'GNT', '24/04/2023', 'AMENITIES/GNT', '5', '2800', '31900', '87638'),
  row(114, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(116, 'DGIYLK',     'Amenities', 'GNT', '24/04/2023', 'AMENITIES/GNT', '5', '2800', '31900', ''),
  row(117, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(118, 'ZPEAEK',     'Amenities', 'GNT', '24/04/2023', 'AMENITIES/GNT', '5', '2800', '31900', '82726'),
  row(119, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(120, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(121, 'XAHFYP',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '34900', '75000',  '2461J100092', '246IJ100092'),
  row(122, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(123, 'FKUEPS',     'Amenities', 'GNT', '01/06/2020', 'AMENITIES/GNT', '5', '2800', '38100', '103794', '2461A140052', '246IA140052'),
  row(124, 'OCELEA',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '31900', '90555',  '2461J130586', '246IJ130586'),
  row(125, 'ZWLWIT',     'Amenities', 'GNT', '22/05/2023', 'AMENITIES/GNT', '5', '2800', '31000', '56978',  '2461J140573', '242IE140573'),
  row(126, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(127, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '5', '2800', '',      ''),
  row(128, 'KXAMLH',     'Amenities', 'GNT', '16/05/2024', 'AMENITIES/GNT', '5', '2800', '30100', '80315',  '2461J160040', '246IJ160040'),
  row(129, 'BKLHXT',     'Amenities', 'GNT', '22/05/2023', 'AMENITIES/GNT', '5', '2800', '30100', '73501',  '2461J150237', '246IJ150237'),
  row(130, 'WZYBZK',     'Amenities', 'GNT', '',           'AMENITIES/GNT', '3', '2000', '34000', '74000',  '2461J080039', '246IJ080039'),
  row(137, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '3', '2000', '',      ''),
  row(131, 'BAILDK',     'Amenities', 'GNT', '01/01/24',   'AMENITIES/GNT', '3', '2000', '23800', '55600'),
  row(132, '',           'Amenities', 'GNT', '',           'AMENITIES/GNT', '3', '2000', '',      ''),
  row(133, 'NEDYFJ',     'Amenities', 'GNT', '10/02/2024', 'AMENITIES/GNT', '3', '2000', '23800', '55600'),
  row(138, '',           'Amenities', 'GNT', '15/5/24',    'AMENITIES/GNT', '3', '2000', '29300', '80000',  '2461J140067', '246IJ140067')
];

// PDF S.No 101: K. Danial (CCTC) was missing from seniority_list 1..139
export const NEW_PDF_EMPLOYEE_DANIAL = {
  sl_no: 140,
  name: 'K DANIAL',
  designation: 'CCTC',
  working_designation: 'CCTC',
  cug_number: '--',
  contact_number: '6302625836',
  pf_number: '24629800245',
  email: '--',
  desg_rank: 10,
  hierarchy_tier: 5,
  hrms_id: 'CGADTA',
  depot: 'Amenities',
  working_station: 'GNT',
  joining_date_depot: null,
  actually_working_depot: 'AMENITIES/GNT',
  pay_level: '3',
  pay_grade: '2000',
  basic_pay: '26000',
  gross_amount: '52239'
};

export async function applySeniorityPdfEnrichment(db: {
  run: (sql: string, params?: any[]) => Promise<any>;
  get: (sql: string, params?: any[]) => Promise<any>;
  all: (sql: string, params?: any[]) => Promise<any[]>;
}) {
  const { run, get, all } = db;

  // 1. Add missing employee K. Danial (PDF S.No 101) if not already in seniority_list
  const existingDanial = await get(
    "SELECT id FROM seniority_list WHERE pf_number = ? OR UPPER(TRIM(name)) = 'K DANIAL'",
    [NEW_PDF_EMPLOYEE_DANIAL.pf_number]
  );
  if (!existingDanial) {
    const collidingSl = await get('SELECT id FROM seniority_list WHERE sl_no = ?', [NEW_PDF_EMPLOYEE_DANIAL.sl_no]);
    const targetSlNo = collidingSl
      ? (((await get('SELECT COALESCE(MAX(sl_no), 139) AS m FROM seniority_list'))?.m || 139) + 1)
      : NEW_PDF_EMPLOYEE_DANIAL.sl_no;

    await run(
      `INSERT INTO seniority_list (
        sl_no, name, designation, working_designation, cug_number, contact_number, pf_number, email,
        desg_rank, hierarchy_tier, hrms_id, depot, working_station, joining_date_depot,
        actually_working_depot, pay_level, pay_grade, basic_pay, gross_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        targetSlNo,
        NEW_PDF_EMPLOYEE_DANIAL.name,
        NEW_PDF_EMPLOYEE_DANIAL.designation,
        NEW_PDF_EMPLOYEE_DANIAL.working_designation,
        NEW_PDF_EMPLOYEE_DANIAL.cug_number,
        NEW_PDF_EMPLOYEE_DANIAL.contact_number,
        NEW_PDF_EMPLOYEE_DANIAL.pf_number,
        NEW_PDF_EMPLOYEE_DANIAL.email,
        NEW_PDF_EMPLOYEE_DANIAL.desg_rank,
        NEW_PDF_EMPLOYEE_DANIAL.hierarchy_tier,
        NEW_PDF_EMPLOYEE_DANIAL.hrms_id,
        NEW_PDF_EMPLOYEE_DANIAL.depot,
        NEW_PDF_EMPLOYEE_DANIAL.working_station,
        NEW_PDF_EMPLOYEE_DANIAL.joining_date_depot,
        NEW_PDF_EMPLOYEE_DANIAL.actually_working_depot,
        NEW_PDF_EMPLOYEE_DANIAL.pay_level,
        NEW_PDF_EMPLOYEE_DANIAL.pay_grade,
        NEW_PDF_EMPLOYEE_DANIAL.basic_pay,
        NEW_PDF_EMPLOYEE_DANIAL.gross_amount
      ]
    );
  }

  // 2. Apply ONLY new PDF columns (when blank/missing) & cross-checked PF corrections to existing seniority rows
  let enrichedCount = 0;
  let pfFixedCount = 0;

  for (const entry of PDF_SENIORITY_ENTRIES) {
    const existing = await get('SELECT * FROM seniority_list WHERE sl_no = ?', [entry.slNo]);
    if (!existing) continue;

    // Fill only blank/null new detail fields so existing/manual edits are never overwritten
    const needsNewFields =
      (entry.hrms_id && (!existing.hrms_id || !String(existing.hrms_id).trim())) ||
      (entry.depot && (!existing.depot || !String(existing.depot).trim())) ||
      (entry.working_station && (!existing.working_station || !String(existing.working_station).trim())) ||
      (entry.joining_date_depot && (!existing.joining_date_depot || !String(existing.joining_date_depot).trim())) ||
      (entry.actually_working_depot && (!existing.actually_working_depot || !String(existing.actually_working_depot).trim())) ||
      (entry.pay_level && (!existing.pay_level || !String(existing.pay_level).trim())) ||
      (entry.pay_grade && (!existing.pay_grade || !String(existing.pay_grade).trim())) ||
      (entry.basic_pay && (!existing.basic_pay || !String(existing.basic_pay).trim())) ||
      (entry.gross_amount && (!existing.gross_amount || !String(existing.gross_amount).trim()));

    if (needsNewFields) {
      await run(
        `UPDATE seniority_list
         SET hrms_id = COALESCE(NULLIF(TRIM(hrms_id), ''), ?),
             depot = COALESCE(NULLIF(TRIM(depot), ''), ?),
             working_station = COALESCE(NULLIF(TRIM(working_station), ''), ?),
             joining_date_depot = COALESCE(NULLIF(TRIM(joining_date_depot), ''), ?),
             actually_working_depot = COALESCE(NULLIF(TRIM(actually_working_depot), ''), ?),
             pay_level = COALESCE(NULLIF(TRIM(pay_level), ''), ?),
             pay_grade = COALESCE(NULLIF(TRIM(pay_grade), ''), ?),
             basic_pay = COALESCE(NULLIF(TRIM(basic_pay), ''), ?),
             gross_amount = COALESCE(NULLIF(TRIM(gross_amount), ''), ?)
         WHERE id = ?`,
        [
          entry.hrms_id,
          entry.depot,
          entry.working_station,
          entry.joining_date_depot,
          entry.actually_working_depot,
          entry.pay_level,
          entry.pay_grade,
          entry.basic_pay,
          entry.gross_amount,
          existing.id
        ]
      );
      enrichedCount++;
    }

    // Correct PF number ONLY when it still holds the known OCR/old mismatch
    if (entry.pfCorrection) {
      const currentPf = String(existing.pf_number || '').replace(/\s+/g, '').trim().toUpperCase();
      const oldPfUpper = entry.pfCorrection.oldPf.toUpperCase();
      const newPfUpper = entry.pfCorrection.newPf.toUpperCase();
      if (currentPf === oldPfUpper) {
        await run('UPDATE seniority_list SET pf_number = ? WHERE id = ?', [newPfUpper, existing.id]);
        await syncCorrectedPfAcrossTables(db, oldPfUpper, newPfUpper);
        pfFixedCount++;
      }
    }
  }

  // 3. Ensure CCTC K DANIAL row in staff (previously had bogus copied PF 2461K080062) gets corrected PF & seniority_no
  const cctcDanialSen = await get("SELECT sl_no, pf_number, hrms_id FROM seniority_list WHERE UPPER(TRIM(name)) = 'K DANIAL' AND designation = 'CCTC'");
  if (cctcDanialSen) {
    await run(
      `UPDATE staff
       SET seniority_no = ?, pf_no = ?, hrms_id = COALESCE(NULLIF(TRIM(hrms_id), ''), ?)
       WHERE UPPER(TRIM(name)) = 'K DANIAL' AND designation = 'CCTC' AND (pf_no = '2461K080062' OR pf_no IS NULL OR TRIM(pf_no) = '' OR seniority_no IS NULL)`,
      [cctcDanialSen.sl_no, cctcDanialSen.pf_number, cctcDanialSen.hrms_id]
    ).catch(() => {});
  }

  // 4. Fill blank hrms_id on staff rows matching seniority_list pf_number (without disturbing existing data)
  const senWithHrms = await all("SELECT pf_number, hrms_id FROM seniority_list WHERE hrms_id IS NOT NULL AND TRIM(hrms_id) != '' AND pf_number IS NOT NULL AND TRIM(pf_number) != ''");
  for (const s of senWithHrms) {
    await run(
      `UPDATE staff SET hrms_id = ? WHERE LOWER(TRIM(pf_no)) = ? AND (hrms_id IS NULL OR TRIM(hrms_id) = '')`,
      [s.hrms_id, String(s.pf_number).trim().toLowerCase()]
    ).catch(() => {});
  }

  if (enrichedCount > 0 || pfFixedCount > 0) {
    console.log(`[Seniority PDF Sync] Enriched ${enrichedCount} records with new PDF details and corrected ${pfFixedCount} PF numbers.`);
  }
}

export async function syncCorrectedPfAcrossTables(
  db: { run: (sql: string, params?: any[]) => Promise<any>; get: (sql: string, params?: any[]) => Promise<any> },
  oldPf: string,
  newPf: string
) {
  const { run, get } = db;
  const oldLower = oldPf.trim().toLowerCase();
  const newLower = newPf.trim().toLowerCase();
  const newUpper = newPf.trim().toUpperCase();
  if (!oldLower || !newLower || oldLower === newLower) return;

  await run(
    'UPDATE staff SET pf_no = ? WHERE LOWER(TRIM(pf_no)) = ?',
    [newUpper, oldLower]
  ).catch(() => {});

  const clashUser = await get('SELECT id FROM users WHERE LOWER(TRIM(username)) = ?', [newLower]).catch(() => null);
  if (!clashUser) {
    await run(
      "UPDATE users SET username = ? WHERE LOWER(TRIM(username)) = ? AND role != 'Admin'",
      [newLower, oldLower]
    ).catch(() => {});
  }

  // staff_pins has pf_no as PRIMARY KEY, so update safely if newLower isn't already present
  const existingNewPin = await get('SELECT pf_no FROM staff_pins WHERE LOWER(TRIM(pf_no)) = ?', [newLower]).catch(() => null);
  if (!existingNewPin) {
    await run(
      'UPDATE staff_pins SET pf_no = ? WHERE LOWER(TRIM(pf_no)) = ?',
      [newLower, oldLower]
    ).catch(() => {});
  }
}
