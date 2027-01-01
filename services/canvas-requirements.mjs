import { load } from 'cheerio/slim';
import { canvasContent, checkId, cleanTime, courseId, list, origin, validId } from './canvas-api.mjs';
import { hideCredentials, plainText } from './canvas-text.mjs';
import { textIndex } from './text-index.mjs';

const clean = (value) => (typeof value === 'string' ? hideCredentials(value.trim()) : '');
const points = (value) => (Number.isFinite(value) ? value : null);
const online = new Set([
  'online_upload',
  'online_text_entry',
  'online_url',
  'media_recording',
  'student_annotation',
]);

export function visibleAssignment(row, course) {
  return (
    validId(row?.id) &&
    row.course_id === course &&
    row.published === true &&
    (row.locked_for_user === false ||
      (row.locked_for_user === true && row.lock_info?.can_view === true && !row.lock_info.context_module))
  );
}

export function assignmentContent(row) {
  const content = canvasContent(load(row.description || ''), row.course_id);
  const field = (value) => {
    const $ = load(typeof value === 'string' ? value : '');
    return plainText($, $.root());
  };
  const describe = (item) => ({
    title: field(item.description),
    detail: field(item.long_description),
    points: row.rubric_settings?.hide_points ? null : points(item.points),
  });
  const rubric = Array.isArray(row.rubric)
    ? row.rubric.map((criterion) => ({
        ...describe(criterion),
        ignoreForScoring: criterion.ignore_for_scoring === true,
        ratings: Array.isArray(criterion.ratings) ? criterion.ratings.map(describe) : [],
      }))
    : [];
  return {
    courseId: row.course_id,
    assignmentId: row.id,
    title: clean(row.name),
    url: origin + '/courses/' + row.course_id + '/assignments/' + row.id,
    ...content,
    rubric,
  };
}

async function requirements({ courseId, assignmentId }, io) {
  checkId(courseId, io);
  checkId(assignmentId, io);
  // Ask for the visible assignment only, without submissions, assessments or grades.
  const rows = await list(
    io,
    'courses/' + courseId + '/assignments?override_assignment_dates=true&assignment_ids[]=' + assignmentId,
  );
  const row = rows.find((item) => item.id === assignmentId && visibleAssignment(item, courseId));
  if (!row) io.fail('找不到该课程下可查看的作业，请核对作业编号和开放状态。', 'SJTU_ASSIGNMENT_UNAVAILABLE');
  const data = assignmentContent(row);
  const methods = (row.submission_types ?? []).map(clean).filter(Boolean);
  const attempts =
    methods.length &&
    methods.every((m) => online.has(m)) &&
    (row.allowed_attempts === -1 || validId(row.allowed_attempts))
      ? row.allowed_attempts
      : null;
  // Keep large rubrics from crowding the answer out of the model context.
  const body = textIndex(data).slice(0, 12000);
  const result = {
    ...data,
    text: body.text,
    unlockAt: cleanTime(row.unlock_at),
    dueAt: cleanTime(row.due_at),
    lockAt: cleanTime(row.lock_at),
    locked: row.locked_for_user,
    submissionTypes: methods,
    allowedExtensions: (row.allowed_extensions ?? []).map(clean).filter(Boolean),
    allowedAttempts: attempts,
    pointsPossible: points(row.points_possible),
    rubricTitle: clean(row.rubric_settings?.title),
    rubricForGrading: typeof row.use_rubric_for_grading === 'boolean' ? row.use_rubric_for_grading : null,
    files: data.files.slice(0, 50),
    rubric: [],
    rubricCount: data.rubric.length,
  };
  let budget = 16000;
  for (const item of data.rubric) {
    budget -= JSON.stringify(item).length;
    if (budget < 0) break;
    result.rubric.push(item);
  }
  if (body.nextOffset || data.files.length > 50 || result.rubric.length < result.rubricCount)
    result.truncated = true;
  return result;
}

export default {
  name: 'sjtu_canvas_assignment_requirements',
  description:
    '查指定 Canvas 作业的要求、评分量规、附件、提交格式和开放/截止/关闭时间。次数是作业设置，-1 不限，null 未知，并非个人剩余次数。',
  parameters: {
    courseId,
    assignmentId: { type: 'integer', required: true, description: 'Canvas 作业列表中的作业数字 ID' },
  },
  run: requirements,
};
