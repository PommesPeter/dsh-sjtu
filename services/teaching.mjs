import { grades, gradeDetails, gpa } from './teaching-grades.mjs';
import { studyProgress } from './teaching-progress.mjs';
import { trainingPlan, programPlans, downloadPlan, courseEquivalences } from './teaching-plans.mjs';
import { offerings, syllabi, syllabus, teachingProgress } from './teaching-catalog.mjs';
import { onlineSchedule, examSchedule } from './teaching-schedule.mjs';
import { graduateSchedule } from './teaching-graduate.mjs';
import { syncSchedule, querySchedule } from './teaching-cache.mjs';
import {
  classroomCourses,
  classroomVideos,
  classroomStreams,
  downloadVideo,
  classroomTranscript,
  downloadTranscripts,
} from './teaching-classroom.mjs';

export default [
  grades,
  gradeDetails,
  gpa,
  studyProgress,
  trainingPlan,
  programPlans,
  downloadPlan,
  courseEquivalences,
  offerings,
  syllabi,
  syllabus,
  teachingProgress,
  onlineSchedule,
  graduateSchedule,
  syncSchedule,
  querySchedule,
  examSchedule,
  classroomCourses,
  classroomVideos,
  classroomStreams,
  downloadVideo,
  classroomTranscript,
  downloadTranscripts,
];
