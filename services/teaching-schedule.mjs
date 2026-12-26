// Adapted from Dela's sjtu/timetable queries.
import { z } from 'zod';
import {
  tool,
  CAMPUS_ORIGIN,
  currentSemester,
  queryTeachingPage,
  readTeachingJson,
  requestTeaching,
  semesterParams,
  teachingPage,
  teachingPost,
  teachingSemester,
} from './teaching-site.mjs';

export function scheduleRequest(semester, week) {
  const term = semesterParams(semester);
  const api = `${CAMPUS_ORIGIN}/kbcx/`;
  if (week !== undefined) {
    return {
      url: api + 'xskbcxMobile_cxXsKb.html?gnmkdm=N2154',
      options: teachingPost(
        { ...term, zs: String(week), kblx: '1', doType: 'app', xh: '' },
        api + 'xskbcxZccx_cxXskbcxIndex.html?gnmkdm=N2154',
      ),
    };
  }
  return {
    url: api + 'xskbcx_cxXsgrkb.html?gnmkdm=N2151',
    options: teachingPost({ ...term, kzlx: 'ck', xsdm: '' }, api + 'xskbcx_cxXsgrkbIndex.html?gnmkdm=N2151'),
  };
}

const lesson = z.object({
  kcmc: z.string(),
  kch: z.string().optional(),
  xm: z.string().optional(),
  xf: z.string().optional(),
  xqj: z.string().regex(/^[1-7]$/),
  jc: z.string().optional(),
  jcs: z.string().optional(),
  zcd: z.string().optional(),
  xqmc: z.string().optional(),
  cdmc: z.string().optional(),
  jxbmc: z.string().optional(),
});

const schedule = z.object({
  kbList: z.array(lesson),
  zs: z.coerce.number().int().optional(),
  rqazcList: z.array(z.object({ xqj: z.number(), rq: z.string() })).optional(),
  sjkList: z
    .array(
      z.object({
        kcmc: z.string(),
        jsxm: z.string().optional(),
        sksj: z.string().optional(),
        jxdd: z.string().optional(),
        qsjsz: z.string().optional(),
        xf: z.string().optional(),
      }),
    )
    .optional(),
});

// The full-term endpoint can return weekly text labels instead of individual dates.
const termSchedule = schedule.extend({ rqazcList: z.array(z.unknown()).optional() });

export async function readUndergraduateSchedule(io, semester, week) {
  const { url, options } = scheduleRequest(semester, week);
  const data = readTeachingJson(io, await requestTeaching(io, url, options), week ? schedule : termSchedule);
  if (week !== undefined && data.zs !== week) io.fail('教务网未返回指定教学周，请核对学期和周次');
  return data;
}

export const onlineSchedule = tool(
  'online_schedule',
  '查询本科生本人学期或教学周课表和实践课，默认当前学期。研究生用 sjtu_graduate_schedule。',
  z.strictObject({
    semester: teachingSemester.optional(),
    week: z.int().min(1).max(30).optional(),
  }),
  async ({ semester = currentSemester(), week }, io) => {
    const data = await readUndergraduateSchedule(io, semester, week);
    return {
      semester,
      week,
      items: data.kbList.map((row) => ({
        courseName: row.kcmc,
        courseCode: row.kch,
        className: row.jxbmc,
        teacher: row.xm,
        credits: row.xf,
        weekday: Number(row.xqj),
        date: week ? data.rqazcList?.find((day) => day.xqj === Number(row.xqj))?.rq : undefined,
        periods: row.jc || row.jcs,
        weeks: row.zcd,
        campus: row.xqmc,
        classroom: row.cdmc,
      })),
      practice: data.sjkList?.map((row) => ({
        courseName: row.kcmc,
        teacher: row.jsxm,
        credits: row.xf,
        time: row.sksj,
        weeks: row.qsjsz,
        location: row.jxdd,
      })),
    };
  },
);

const exam = z
  .object({
    kcmc: z.string(),
    kch: z.string().optional(),
    ksmc: z.string().optional(),
    kssj: z.string().optional(),
    cdmc: z.string().optional(),
    cdxqmc: z.string().optional(),
    ksfs: z.string().optional(),
    khfs: z.string().optional(),
    jxbmc: z.string().optional(),
  })
  .transform((row) => ({
    courseName: row.kcmc,
    courseCode: row.kch,
    exam: row.ksmc,
    time: row.kssj,
    campus: row.cdxqmc,
    room: row.cdmc,
    format: row.ksfs,
    assessment: row.khfs,
    className: row.jxbmc,
  }));

export const examSchedule = tool(
  'exam_schedule',
  '查询本人已发布的考试安排、时间和教室，默认当前学期。',
  z.strictObject({ semester: teachingSemester.optional(), page: teachingPage }),
  async ({ semester = currentSemester(), page }, io) => ({
    semester,
    timezone: 'Asia/Shanghai',
    ...(await queryTeachingPage(
      io,
      CAMPUS_ORIGIN + '/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105',
      semesterParams(semester),
      exam,
      page,
    )),
  }),
);
