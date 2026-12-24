// Adapted from Dela's sjtu/academics queries.
import { z } from 'zod';
import {
  tool,
  CAMPUS_ORIGIN,
  exportDirectory,
  queryTeachingPage,
  readTeachingJson,
  requestTeaching,
  semesterParams,
  teachingPage,
  teachingPost,
  teachingSemester,
} from './teaching-site.mjs';

const cohort = z.string().regex(/^\d{4}$/);
const text = z.string().trim().min(1);
const programInput = z.strictObject({ cohort, major: text.optional(), page: teachingPage });

async function resolveMajor(io, year, major, menu) {
  const list = await requestTeaching(
    io,
    CAMPUS_ORIGIN + '/xtgl/comm_cxZydmList.html?gnmkdm=' + menu + '&njdm_id=' + year,
  );
  const majors = readTeachingJson(
    io,
    list,
    z.array(z.object({ zymc: z.string(), zyh_id: z.string().min(1) })),
  );
  const exact = majors.filter((row) => row.zymc === major);
  const matches = exact.length ? exact : majors.filter((row) => row.zymc.includes(major));
  if (matches.length === 1) return matches[0].zyh_id;
  return {
    cohort: year,
    majorChoices: matches.map((row) => row.zymc),
  };
}

const planUrl = CAMPUS_ORIGIN + '/jxzxjhgl/pyjhkcxxcx_cxPyjhkcxxIndex.html?gnmkdm=N153521';
const planRow = z
  .object({
    njdm_id: z.string(),
    zymc: z.string().optional(),
    jgmc: z.string().optional(),
    zyfxmc: z.string().optional(),
    kch: z.string(),
    kcmc: z.string(),
    xf: z.string().optional(),
    zxs: z.number().optional(),
    kcxzmc: z.string().optional(),
    kclbmc: z.string().optional(),
    xfyqjdmc: z.string().optional(),
    jyxdxnm: z.string().optional(),
    jyxdxqm: z.string().optional(),
    yyxdxnxqmc: z.string().optional(),
    kkbmmc: z.string().optional(),
    zyhxkcbj: z.string().optional(),
  })
  .transform((row) => ({
    cohort: row.njdm_id,
    school: row.jgmc,
    major: row.zymc,
    direction: row.zyfxmc,
    courseCode: row.kch,
    courseName: row.kcmc,
    credits: row.xf,
    hours: row.zxs,
    category: row.kclbmc,
    nature: row.kcxzmc,
    module: row.xfyqjdmc,
    core: row.zyhxkcbj,
    recommendedYear: row.jyxdxnm,
    recommendedTerm: row.jyxdxqm,
    allowedTerms: row.yyxdxnxqmc,
    department: row.kkbmmc,
  }));

export const trainingPlan = tool(
  'training_plan',
  '按入学年份与专业或课程查培养计划。学期筛选建议修读时间。',
  programInput
    .extend({ course: text.optional(), semester: teachingSemester.optional() })
    .refine((input) => input.major || input.course, 'Provide a major or course.'),
  async ({ cohort, major, course, semester, page }, io) => {
    const params = { njdm_id: cohort };
    if (major) {
      const resolved = await resolveMajor(io, cohort, major, 'N153521');
      if (typeof resolved !== 'string') return resolved;
      params.zyh_id = resolved;
    }
    if (course) params.kch = course;
    if (semester) {
      const { xnm, xqm } = semesterParams(semester);
      params.jyxdxnm = xnm;
      params.jyxdxqm = xqm;
    }
    return queryTeachingPage(io, planUrl + '&doType=query', params, planRow, page, planUrl);
  },
);

const programsUrl = CAMPUS_ORIGIN + '/jxzxjhgl/jxzxjhck_cxJxzxjhckIndex.html?doType=query&gnmkdm=N153540';
const program = z.object({
  jxzxjhxx_id: text,
  njdm: z.string(),
  zymc: z.string(),
  zyh: z.string().optional(),
  xqmc: z.string().optional(),
  xz: z.string().optional(),
  zdxf: z.string().optional(),
  kcs: z.string().optional(),
  fjm: z.string().optional(),
  fjsclj: z.string().optional(),
});

async function findPrograms(io, { cohort, major, page }) {
  const params = { njdm_id: cohort };
  if (major) {
    const resolved = await resolveMajor(io, cohort, major, 'N153540');
    if (typeof resolved !== 'string') return resolved;
    params.zyh_id = resolved;
  }
  return queryTeachingPage(io, programsUrl, params, program, page);
}

export const programPlans = tool(
  'program_plans',
  '按入学年份查培养方案、最低学分与可下载附件，可按专业筛选。',
  programInput,
  async (input, io) => {
    const result = await findPrograms(io, input);
    if ('majorChoices' in result) return result;
    return {
      ...result,
      items: result.items.map((row) => ({
        programId: row.jxzxjhxx_id,
        cohort: row.njdm,
        major: row.zymc,
        majorCode: row.zyh,
        campus: row.xqmc,
        duration: row.xz,
        minimumCredits: row.zdxf,
        courseCount: row.kcs,
        attachment: row.fjsclj ? row.fjm : undefined,
      })),
    };
  },
);

export const downloadPlan = tool(
  'download_plan',
  '下载官方培养方案 PDF 或 DOCX。使用 sjtu_program_plans 相同的年级、专业、页码及返回的编号。',
  programInput.extend({ programId: text, directory: exportDirectory }),
  async (input, io) => {
    const programs = await findPrograms(io, input);
    const row = programs.items?.find(
      (item) => item.jxzxjhxx_id === input.programId && item.njdm === input.cohort,
    );
    if (!row?.fjm || !row.fjsclj) io.fail('没有找到该方案附件，请核对专业、年级和页码。');
    const response = await io.campus(
      CAMPUS_ORIGIN + '/xtgl/file_cxDownFile.html?gnmkdm=N153540',
      teachingPost({ fjm: row.fjm, fjsclj: row.fjsclj }, programsUrl),
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      io.fail('培养方案下载失败，请检查教务网登录状态。');
    }
    const { fileTypeStream } = await import('file-type');
    const body = await fileTypeStream(response.body, { signal: io.signal, sampleSize: 1024 * 1024 });
    const ext = body.fileType?.ext;
    if (!['pdf', 'docx'].includes(ext)) {
      await body.cancel();
      io.fail('培养方案未返回可识别的 PDF 或 DOCX 文件。');
    }
    const name = row.fjm.replace(/\.(pdf|docx)$/i, '') + '.' + ext;
    const file = new Response(body);
    return input.directory ? io.exportFile(input.directory, name, file) : io.save(name, file);
  },
);

const equivalence = z
  .object({
    thkch: z.string(),
    thkcmc: z.string(),
    thxf: z.string().optional(),
    tkkch: z.string(),
    tkkcmc: z.string(),
    tkxf: z.string().optional(),
    ccgx: z.string().optional(),
    tybj: z.string(),
  })
  .transform((row) => ({
    left: { courseCode: row.thkch, courseName: row.thkcmc, credits: row.thxf },
    relation: row.ccgx,
    right: { courseCode: row.tkkch, courseName: row.tkkcmc, credits: row.tkxf },
    enabled: row.tybj === '0',
  }));

export const courseEquivalences = tool(
  'course_equivalences',
  '按课程名称或代码查询校内课程替代关系和启用状态。',
  z.strictObject({ course: text, page: teachingPage }),
  ({ course, page }, io) =>
    queryTeachingPage(
      io,
      CAMPUS_ORIGIN + '/kcthgl/kcthxxwh_cxKcthjbxxIndex.html?doType=query&gnmkdm=N151505',
      { kch: course },
      equivalence,
      page,
    ),
);
