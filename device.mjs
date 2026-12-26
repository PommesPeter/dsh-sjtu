import { randomUUID } from 'node:crypto';
import { ServiceError, fail } from './runtime.mjs';

// No generic network or shell endpoint. Local downloads and directory arguments are excluded.
const domains = {
  teaching:
    'grades grade_details gpa study_progress training_plan program_plans course_equivalences offerings syllabi syllabus teaching_progress online_schedule exam_schedule',
  graduate: 'graduate_schedule',
  classroom: 'classroom_courses classroom_videos classroom_streams classroom_transcript',
  pan: 'pan_list',
};
export const siteForTool = new Map(
  Object.entries(domains).flatMap(([site, names]) => names.split(' ').map((n) => ['sjtu_' + n, site])),
);
export function createDevice() {
  let peer;
  const queue = [];
  function disconnect() {
    if (peer) {
      clearTimeout(peer.timer);
      peer.waiter?.();
      peer = undefined;
    }
    for (const job of [...queue]) job.finish(null, '本机连接已断开。');
  }
  function open(remembered = false) {
    disconnect();
    const id = randomUUID();
    const timer = setTimeout(disconnect, 45000);
    timer.unref();
    peer = { id, remembered, timer };
    return { id };
  }
  function owner(id) {
    if (!peer || peer.id !== id) fail('此连接已结束，请重新连接本机。');
    peer.timer.refresh();
    return peer;
  }
  async function poll(id, signal) {
    const client = owner(id);
    if (client.waiter) fail('连接正在使用。');
    if (!queue.some((j) => !j.sent))
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timeout);
          signal.removeEventListener('abort', wake);
          client.waiter = null;
          resolve();
        };
        const timeout = setTimeout(wake, 10000);
        client.waiter = wake;
        signal.addEventListener('abort', wake, { once: true });
        if (signal.aborted) wake();
      });
    signal.throwIfAborted();
    owner(id);
    const job = queue.find((j) => !j.sent);
    if (!job) return {};
    job.sent = true;
    return { job: job.request };
  }
  function reply(id, jobId, result) {
    owner(id);
    const job = queue.find((j) => j.request.id === jobId && j.sent);
    if (!job) return;
    if (!result || typeof result !== 'object' || Array.isArray(result))
      job.finish(null, '本机拒绝了请求或查询失败，请在本机确认登录和权限。');
    else job.finish(result);
  }
  function ask(name, args, signal) {
    signal.throwIfAborted();
    if (!peer || !siteForTool.has(name)) fail('请先在交大账号面板连接校园统一登录。');
    if (queue.length) fail('有待确认的本机请求，请先处理后再试。');
    return new Promise((resolve, reject) => {
      const request = { id: randomUUID(), name, args, site: siteForTool.get(name) };
      const abort = () => finish(null, '已取消本机查询。');
      const timeout = setTimeout(() => finish(null, '本机确认超时，请在登录助手页面允许本次查询。'), 120000);
      function finish(data, error) {
        const i = queue.findIndex((j) => j.request === request);
        if (i < 0) return;
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        queue.splice(i, 1);
        if (error) reject(new ServiceError(error));
        else resolve(data);
      }
      queue.push({ request, finish });
      signal.addEventListener('abort', abort, { once: true });
      peer.waiter?.();
    });
  }
  return {
    open,
    disconnect,
    ask,
    poll,
    reply,
    close(id) {
      owner(id);
      disconnect();
    },
    get connected() {
      return !!peer;
    },
    get remembered() {
      return !!peer?.remembered;
    },
  };
}
