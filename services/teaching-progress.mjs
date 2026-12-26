// Adapted from Dela's sjtu/academics queries.
import { z } from 'zod';
import { load } from 'cheerio/slim';
import { tool, CAMPUS_ORIGIN, readTeachingJson, requestTeaching, teachingPost } from './teaching-site.mjs';

const progressUrl = CAMPUS_ORIGIN + '/xjyj/xsxyqk_ckXsXyxxHtmlView.html?gnmkdm=N551225';
const label = z.string().transform((html) => load(html).text().trim());
const requirement = z.object({
  level2: label,
  level3: label,
  level4: label.optional(),
  level5: label.optional(),
  yqzdxf: z.string().optional(),
  hdxf: z.string(),
  xfyqjd_id: z.string().min(1),
});
const course = z.object({
  kch: z.string().optional(),
  kcmc: z.string(),
  xf: z.string().optional(),
  xdzt: z.string().optional(),
  jyxdxnmc: z.string().optional(),
  jyxdxqmc: z.string().optional(),
});
const statuses = {
  1: '在修',
  2: '未过',
  3: '未修',
  4: '已修',
  5: '校内被替代课程',
  6: '校内替代课程',
  7: '校内课程替节点',
  8: '校外课程替代/校外课程替代节点',
  9: '校内被认定课',
};

export const studyProgress = tool(
  'study_progress',
  '查询本人修业要求和已获学分；传入返回的模块编号查看该模块的课程和修读状态。',
  z.strictObject({ module: z.number().int().positive().optional() }),
  async ({ module }, io) => {
    const page = load(await requestTeaching(io, progressUrl));
    const student = page('input#xh_id').attr('value');
    if (!student) io.fail('无法读取本人修业信息，请检查校园登录及修业查询权限');
    const body = { xh_id: student };
    const text = await requestTeaching(io, progressUrl + '&doType=query', teachingPost(body, progressUrl));
    const { items } = readTeachingJson(io, text, z.object({ items: z.array(requirement) }));
    const modules = items.map((row, i) => ({
      module: i + 1,
      path: [row.level2, row.level3, row.level4, row.level5].filter(Boolean),
      requiredCredits: row.yqzdxf ?? null,
      earnedCredits: row.hdxf,
    }));
    if (!module) return { modules };
    const selected = items[module - 1];
    if (!selected) io.fail('修业模块不存在，请先查询模块列表');
    const details = await requestTeaching(
      io,
      CAMPUS_ORIGIN + '/xjyj/xsxyqk_ckDynamicGridData.html?doType=query&gnmkdm=N551225',
      teachingPost({ ...body, xfyqjd_id: selected.xfyqjd_id }, progressUrl),
    );
    const courses = readTeachingJson(io, details, z.object({ items: z.array(course) }));
    return {
      ...modules[module - 1],
      courses: courses.items.map((row) => ({
        courseCode: row.kch,
        courseName: row.kcmc,
        credits: row.xf,
        status: row.xdzt ? (statuses[row.xdzt] ?? '状态码 ' + row.xdzt) : null,
        recommendedYear: row.jyxdxnmc,
        recommendedTerm: row.jyxdxqmc,
      })),
    };
  },
);
